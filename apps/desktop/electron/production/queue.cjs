const { openingRate } = require("./opening-rate.mjs");
const { isDefaultTour } = require("./panorama-sequence.mjs");
const fs = require("node:fs/promises");
const path = require("node:path");
const { renderShotFrame, previewShot } = require("./station-projection.cjs");
const stationViews = require("./station-views.cjs");
const {
  HARD_MAX_SHOTS,
  resolveTemplateShotLimits,
} = require("./shot-framing.mjs");
const { taskContext, failureKind } = require("../observability.cjs");
const { formatUserError } = require("../user-errors.cjs");
const { randomUUID } = require("node:crypto");
const { operationContext } = require("../observability.cjs");
const { scriptChanged, reuseReview } = require("./review-copy.cjs");
const factory = require("./factory.cjs");
const { needsFloorplan } = require("./floorplan-template.mjs");
const { ownedCoverFile, usesTimelineCover } = require("./framecraft.cjs");
const { coverHooks } = require("./cover-hooks.mjs");
const { listingCoverError } = require("./presentation.cjs");
const media = require("../panorama/media.cjs");
const gpuRenderer = require("../panorama/gpu-renderer.cjs");
const {
  ensure,
  hash,
  validateSegments,
  config,
  currentSpeechConfig,
  currentVoiceId,
  renderOverrides,
  renderOverrideKeys,
  defaultConfig,
  backgroundMusic,
} = require("../panorama/domain.cjs");

const MAX_BATCH = 200;
function concurrency(value, max) {
  const limit = Number(value);
  if (/^\d+$/.test(value?.trim()) && limit >= 1 && limit <= max) return limit;
}
function prepareConcurrency() {
  return concurrency(process.env.KEAGENT_PREPARE_CONCURRENCY, 8) ?? 6;
}
const unfinished = new Set([
  "pending",
  "preparing",
  "queued",
  "running",
  "archiving",
]);
const statusOf = {
  running: "running",
  failed: "failed",
  canceled: "canceled",
  succeeded: "done",
};
const filters = {
  preparing: ["pending", "preparing"],
  review: ["review"],
  queued: ["queued"],
  running: ["running"],
  done: ["done", "archiving", "archived"],
  failed: ["failed", "archiveFailed"],
  canceled: ["canceled"],
};
const activeGroups = ["running", "preparing", "queued"];
const groupedStatuses = new Map([
  ["actionable", new Set(["failed", "review", ...activeGroups])],
  ["active_running", new Set(activeGroups)],
]);
const urgency = {
  failed: 0,
  archiveFailed: 0,
  review: 1,
  running: 2,
  preparing: 3,
  queued: 4,
  pending: 5,
};
const groupOf = Object.fromEntries(
  Object.entries(filters).flatMap(([key, phases]) =>
    phases.map((phase) => [phase, key]),
  ),
);
const now = () => new Date().toISOString();
const reason = (error) =>
  formatUserError(error, "制作过程出现异常，请稍后重试");
const validID = (id) =>
  typeof id === "string" && id.length > 0 && id.length <= 160;
const mixKey = ({ id, version }) => JSON.stringify([id, version]);
const isFcId = (id) => typeof id === "string" && id.startsWith("fc-");
const optionalCover = (value) =>
  value === undefined || (typeof value === "string" && value.trim().length > 0);

function framecraftTemplate(pkg, liveRow, version) {
  const parts = pkg.schema?.parts || {};
  const hasPart = (kind) =>
    pkg.kind === kind ||
    Boolean(parts[kind] && !String(parts[kind]).startsWith("builtin.blank-"));
  const canvas = pkg.schema?.canvas || {};
  return {
    id: pkg.id,
    version: String(liveRow.version || version || "1.0.0"),
    name: liveRow.name || pkg.name,
    description: liveRow.description || "",
    engine: "framecraft",
    framecraftPackageId: pkg.id,
    framecraftKey: pkg.key,
    framecraftHasCover: hasPart("cover"),
    schema: pkg.schema,
    production: {
      schemaVersion: 2,
      config: {
        language: "zh-CN",
        videoMode: hasPart("opening") ? "avatar" : "voiceover",
        aspectRatio:
          Number(canvas.width ?? canvas.width_px) >
          Number(canvas.height ?? canvas.height_px)
            ? "16:9"
            : "9:16",
        resolution: "1080p",
        rate: 1,
        speed: 4,
        direction: 1,
        maxSweep: 100,
        subtitles: true,
        design: "short-tour",
        brandColor: "#FFD447",
        subtitleSize: "standard",
      },
      scriptRules: { narrationOnly: true, overall: "" },
    },
  };
}

function taskEstimate(estimate) {
  if (
    Number.isInteger(estimate?.estimatedCredits) &&
    estimate.estimatedCredits >= 0 &&
    estimate.estimatedCredits <= 3_000_000 &&
    typeof estimate.estimateVersion === "string" &&
    /^(default|v[0-9]{1,19})$/.test(estimate.estimateVersion)
  )
    return {
      estimatedCredits: estimate.estimatedCredits,
      estimateVersion: estimate.estimateVersion,
    };
}

function withMixMusic(catalog, preferences) {
  if (!catalog?.library || !preferences) return catalog;
  return {
    ...catalog,
    library: {
      ...catalog.library,
      personal: catalog.library.personal.map((mix) => ({
        ...mix,
        backgroundMusic: preferences[mixKey(mix)],
      })),
    },
  };
}

class ProductionQueue {
  constructor(workflow) {
    this.workflow = workflow;
    this.preparing = new Map();
    this.actions = new Map();
    this.catalogRequests = new WeakMap();
    this.steps = new Set();
    this.renderingJobs = new Map();
    this.prefetching = new Map();
    this.prefetched = new Map();
    this.archiving = false;
    this.generation = 0;
  }

  get rendering() {
    return this.renderingJobs.size > 0;
  }

  renderSlots() {
    if (!this.slotPlan && !this.slotProbe) {
      this.slotProbe = new AbortController();
      const { signal } = this.slotProbe;
      Promise.resolve()
        .then(() => {
          signal.throwIfAborted();
          return this.workflow.renderSlots ?? gpuRenderer.batchPlan(signal);
        })
        .catch(() => ["ffmpeg"])
        .then((plan) => {
          if (signal.aborted) return;
          this.slotProbe = undefined;
          const limit = concurrency(process.env.KEAGENT_RENDER_CONCURRENCY, 4);
          this.slotPlan = Array.from(
            { length: limit ?? plan.length },
            (_, slot) => plan[slot % plan.length],
          );
          if (
            process.versions.electron &&
            this.slotPlan.some((mode) => mode !== "ffmpeg")
          )
            this.watchGpu(require("electron").app);
          this.pump();
        });
    }
    return this.slotPlan;
  }

  watchGpu(app) {
    const onExit = (_, { type }) => {
      if (type !== "GPU") return;
      this.slotPlan = ["ffmpeg"];
      this.pump();
    };
    app.on("child-process-gone", onExit);
    this.unwatchGpu = () => app.off("child-process-gone", onExit);
  }

  data(owner) {
    const state = this.workflow.store(owner);
    if (!state.production) {
      const used = new Set(state.jobs.map((job) => job.draftId));
      const legacy = (value, phase, job) => ({
        id: value.id,
        property: value.property,
        config: value.config,
        templateName: value.templateSnapshot?.name || value.config.templateId,
        templateVersion: value.templateVersion,
        templateSnapshot: value.templateSnapshot,
        createdAt: value.createdAt,
        draftId: job?.draftId || value.id,
        jobId: job?.id,
        approvedRevision: job?.draftRevision,
        phase,
        error: job?.error,
        legacy: true,
      });
      state.production = {
        paused: false,
        interrupted: 0,
        sequence: 0,
        batches: [],
        items: [
          ...state.jobs.map((job) => legacy(job, statusOf[job.status], job)),
          ...state.drafts
            .filter(
              (draft) => draft.confirmation === "whole" && !used.has(draft.id),
            )
            .map((draft) => legacy(draft, "review")),
        ].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      };
      this.workflow.persist(owner);
    }
    const data = state.production;
    if (!this.loaded?.has(owner)) {
      this.loaded ??= new Set();
      this.loaded.add(owner);
      const jobs = new Map(state.jobs.map((job) => [job.id, job]));
      let interrupted = 0;
      for (const item of data.items) {
        if (item.phase === "preparing") {
          item.phase = "pending";
          item.interruptedPreparation = true;
        } else if (item.phase === "running") {
          const job = jobs.get(item.jobId);
          item.phase =
            job?.status === "succeeded"
              ? job.sample
                ? "done"
                : "archiving"
              : "queued";
        } else if (!unfinished.has(item.phase)) continue;
        interrupted++;
      }
      if (interrupted) {
        // Older versions set interrupted on shutdown; a plain saved pause may be manual.
        data.paused = !!(
          data.storageError ||
          data.manualPause ||
          (data.paused && !data.interrupted)
        );
        if (data.paused && !data.storageError) data.manualPause = true;
        data.interrupted = 0;
        this.workflow.persist(owner);
      }
    }
    return data;
  }

  update(owner, target, patch) {
    const previous = Object.fromEntries(
      Object.keys(patch).map((key) => [key, target[key]]),
    );
    Object.assign(target, patch);
    try {
      this.workflow.persist(owner);
    } catch (error) {
      Object.assign(target, previous);
      throw error;
    }
  }

  assertEditable(owner, draftId) {
    const item = this.workflow
      .store(owner)
      .production?.items.find((row) => row.draftId === draftId);
    ensure(!item || item.phase === "review", "请先撤回排队任务，再修改文案");
  }

  assertExecution(owner, draftId, item) {
    const linked = this.workflow
      .store(owner)
      .production?.items.some((row) => row.draftId === draftId);
    ensure(
      !linked || (item?.draftId === draftId && item.phase === "running"),
      "请在工厂任务队列中开始或重试制作",
    );
  }

  summary(item, job, draft) {
    return {
      id: item.id,
      batchId: item.batchId,
      billingEstimate: item.billingEstimate,
      propertyId: item.property.id,
      propertyTitle: item.property.title,
      propertyNumber: item.property.propertyNumber,
      templateName: item.templateName,
      templateVersion: item.templateVersion,
      createdAt: item.createdAt,
      phase: item.phase,
      progress: job?.progress || 0,
      stage: job?.stage,
      error: item.error || (item.phase === "failed" ? job?.error : undefined),
      revision: draft?.revision,
      coverReason: draft?.coverReason,
      sample: !!item.property.sample,
      artifactId: item.artifactId,
      started: !!item.jobId,
    };
  }

  async coverPreview(owner, scene, portrait, shortTour, kind) {
    this.coverRequests ??= new Map();
    const key = owner + ":" + kind;
    this.coverRequests.get(key)?.abort();
    const controller = new AbortController();
    this.coverRequests.set(key, controller);
    this.workflow.previews.add(controller);
    try {
      return await media.previewCoverImage(
        this.workflow.directory(owner),
        scene,
        portrait,
        shortTour,
        controller.signal,
      );
    } finally {
      this.workflow.previews.delete(controller);
      if (this.coverRequests.get(key) === controller)
        this.coverRequests.delete(key);
    }
  }
  async handle(userId, owner, method, input, assertCurrent) {
    ensure(
      input && typeof input === "object" && !Array.isArray(input),
      "请求参数无效",
    );
    if (method === "review-shot") {
      const draft = this.workflow.draft(owner, input.draftId, input.revision);
      const scene = draft.scenes.find((s) => s.id === input.sceneId);
      ensure(scene, "分镜已变更，请重新打开核对稿");
      const dir = this.workflow.directory(owner);
      if (draft.config.cameraMode === "spatial") {
        const spatial = scene.spatial;
        ensure(
          spatial && /^[a-f0-9]{64}$/.test(spatial.workId),
          "分镜缺少本地空间素材",
        );
        const bytes = await fs.readFile(
          path.join(dir, "spatial", spatial.workId, "work.json"),
        );
        ensure(
          hash(bytes) === spatial.workId,
          "本地空间点位已变更，请重新导入",
        );
        const work = JSON.parse(bytes);
        const allowed = new Set([
          spatial.panoIndex,
          ...spatial.targets.map((t) => t.index),
        ]);
        const thumbnails = new Map(
          (work._keagent?.panoramas ?? []).map((p) => [p.index, p.asset]),
        );
        const points = work.observers
          .filter((p) => allowed.has(p.index))
          .map(({ index, position }) => {
            const asset = thumbnails.get(index);
            return {
              index,
              position,
              thumbnail:
                typeof asset === "string" &&
                /^[a-f0-9]{64}\.(jpg|png)$/.test(asset)
                  ? this.workflow.url(owner, "assets/" + asset)
                  : undefined,
            };
          });
        const from = points.find((p) => p.index === spatial.panoIndex);
        ensure(
          from &&
            spatial.targets.every((t) =>
              points.some((p) => p.index === t.index),
            ),
          "本地空间路线不完整",
        );
        assertCurrent();
        const clips = await require("./spatial-render.cjs").cachedRouteClips(
          dir,
          scene,
          draft.config.aspectRatio,
        );
        assertCurrent();
        return {
          points,
          clips: clips.map(({ target, yaw, file }) => ({
            target,
            yaw,
            url: this.workflow.url(owner, "cache/" + file),
          })),
        };
      }
      const cube =
        scene.cubeFaces ??
        (scene.viewAsset && scene.spatial
          ? await stationViews.readCubeFaces(dir, scene, assertCurrent)
          : undefined);
      assertCurrent();
      const url = (asset) => this.workflow.url(owner, "assets/" + asset);
      return {
        pano: cube
          ? {
              kind: "cubemap",
              faces: Object.fromEntries(
                Object.entries(cube).map(([face, asset]) => [face, url(asset)]),
              ),
            }
          : { kind: "equirect", url: url(scene.asset) },
      };
    }
    const data = this.data(owner);
    const state = this.workflow.store(owner);
    const scope = { userId, owner, assertCurrent };
    if (method === "missing-floorplans") {
      ensure(Array.isArray(input.propertyIds) && input.propertyIds.length <= MAX_BATCH &&
        input.propertyIds.every(validID), "请选择要检查户型图的房源");
      const dir = this.workflow.directory(owner);
      const missing = await Promise.all(input.propertyIds.map(async (id) =>
        await factory.propertyFloorplanAsset(dir, state.imports[id]) ? undefined : id));
      assertCurrent();
      return missing.filter(Boolean);
    }
    if (method === "save-mix") {
      const { backgroundMusic: selection, ...bundle } = input;
      const music = backgroundMusic(selection);
      if (music) {
        await this.workflow.batchMusic(owner, music.id);
        assertCurrent();
      }
      const saved = await this.workflow.remote("mix-save", bundle);
      assertCurrent();
      const key = mixKey(saved);
      if (music || state.mixMusic?.[key]) {
        const mixMusic = { ...state.mixMusic };
        if (music) mixMusic[key] = music;
        else delete mixMusic[key];
        this.update(owner, state, { mixMusic });
      }
      return { ...saved, backgroundMusic: music };
    }
    if (method === "scene-preview") {
      const draft = state.drafts.find((d) => d.id === input.draftId);
      const scene = draft?.scenes.find((s) => s.id === input.sceneId);
      ensure(
        scene && Number.isFinite(input.yaw) && Math.abs(input.yaw) <= 180,
        "镜头预览无效",
      );
      const image = await this.coverPreview(
        owner,
        { ...scene, yaw: input.yaw },
        true,
        true,
        method,
      );
      assertCurrent();
      return image;
    }
    if (method === "cover-image") {
      const selected = await stationViews.selectViews(
        this.workflow,
        owner,
        state.imports[input.propertyId]?.scenes?.filter(
          (s) => !s.kind || s.kind === "panorama",
        ) || [],
        input.sceneIds,
        assertCurrent,
      );
      const scene = input.last ? selected.at(-1) : selected[0];
      const image = await this.coverPreview(
        owner,
        scene,
        input.aspectRatio !== "16:9",
        input.shortTour === true,
        method,
      );
      assertCurrent();
      return image;
    }
    if (method === "catalog") {
      const cached = state.factoryCatalog;
      if (input.cachedOnly === true) {
        const data = cached?.data;
        return withMixMusic(
          data?.framecraftPackages
            ? {
                ...data,
                framecraftPackages: data.framecraftPackages.filter(
                  (row) => row.kind === "pack",
                ),
              }
            : (data ?? null),
          state.mixMusic,
        );
      }
      const request = {};
      this.catalogRequests.set(state, request);
      const { catalogVersion, library, framecraftPackages, ...fresh } =
        await this.workflow.capabilities(
          true,
          cached?.version,
          AbortSignal.timeout(10000),
        );
      assertCurrent();
      if (
        !library &&
        !Array.isArray(framecraftPackages) &&
        (!cached || catalogVersion !== cached.version)
      )
        return fresh;
      const version =
        catalogVersion ||
        (library ? hash(library) : cached?.version || hash(framecraftPackages));
      let syncedFc =
        cached?.data?.framecraftPackages ?? state.cloudFramecraftPackages ?? [];
      if (Array.isArray(framecraftPackages)) {
        syncedFc =
          this.workflow.framecraftCloud &&
          this.catalogRequests.get(state) === request
            ? await this.workflow.framecraftCloud.syncPackages(
                owner,
                framecraftPackages,
              )
            : framecraftPackages
                .filter(
                  (row) =>
                    isFcId(row?.id) && (!row.kind || row.kind === "pack"),
                )
                .map((row) => ({ ...row, kind: "pack" }));
        assertCurrent();
      } else if (
        this.workflow.framecraftCloud &&
        this.catalogRequests.get(state) === request &&
        Array.isArray(state.cloudFramecraftPackages)
      ) {
        // An earlier refresh may have kept an unlisted file for a now-finished task.
        await this.workflow.framecraftCloud.pruneUnpublished(
          owner,
          new Set(state.cloudFramecraftPackages.map((row) => row.id)),
        );
        assertCurrent();
      }
      const data = {
        ...fresh,
        library:
          cached?.version === version
            ? (cached.data.library ?? library)
            : (library ?? cached?.data?.library),
        framecraftPackages: syncedFc.filter((row) => row.kind === "pack"),
      };
      if (this.catalogRequests.get(state) !== request)
        return withMixMusic(data, state.mixMusic);
      if (cached?.version === version && hash(data) === hash(cached.data))
        return withMixMusic(cached.data, state.mixMusic);
      state.factoryCatalog = { version, data };
      try {
        this.workflow.persist(owner);
      } catch (error) {
        state.factoryCatalog = cached;
        throw error;
      }
      return withMixMusic(data, state.mixMusic);
    }
    if (
      ["materials", "shot-preview", "download-shot", "download-shots"].includes(
        method,
      )
    ) {
      ensure(validID(input.propertyId), "请选择房源");
      const cached = state.imports[input.propertyId];
      const stationId =
        typeof input.shotId === "string" && input.shotId.split(":")[0];
      const localPreview =
        ((method === "shot-preview" &&
          cached?.scenes?.some((scene) => scene.id === stationId)) ||
          (method === "materials" &&
            (cached?.vrGallery?.source || cached?.spatial?.workId))) &&
        !state.cloudLibrary?.["property:" + input.propertyId]?.evicted;
      let property = localPreview && cached.property;
      if (!property) {
        try {
          const result = await this.workflow.factoryProperties({
            ids: [input.propertyId],
          });
          property = result.rows.find((p) => p.id === input.propertyId);
        } catch (error) {
          if (!cached?.property || !cached.scenes?.length) throw error;
          property = cached.property;
        }
      }
      assertCurrent();
      ensure(property, "房源已移除，请重新选择");
      const scenes = await factory.load(
        this.workflow,
        owner,
        property,
        assertCurrent,
      );
      assertCurrent();
      if (method !== "materials") {
        const preview = method === "shot-preview",
          batch = method === "download-shots";
        const ids = batch ? input.shotIds : [input.shotId];
        ensure(
          Array.isArray(ids) && ids.length > 0 && ids.length <= HARD_MAX_SHOTS,
          `请选择 1 至 ${HARD_MAX_SHOTS} 个镜头`,
        );
        const ratio = preview ? "thumb" : input.ratio;
        ensure(
          preview || ["3:4", "9:16", "16:9"].includes(ratio),
          "下载规格无效",
        );
        const shots = ids.map((id) => {
          const shot = stationViews.parseShotId(id);
          const station = scenes.find((s) => s.id === shot.stationId);
          ensure(station, "机位已失效，请重新选图");
          return { station, shot };
        });
        function filename({ station, shot }, index) {
          const room = station.room
            .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
            .slice(0, 64);
          return (
            String(index).padStart(2, "0") +
            "_" +
            room +
            "_" +
            shot.yaw +
            "deg_" +
            ratio.replace(":", "x") +
            ".jpg"
          );
        }
        const index =
          Number.isInteger(input.index) &&
          input.index >= 1 &&
          input.index <= HARD_MAX_SHOTS
            ? input.index
            : 1;
        const output = preview
          ? null
          : batch
            ? await this.workflow.dialogs.openDirectory()
            : await this.workflow.dialogs.saveImage(filename(shots[0], index));
        if (!preview && !output) return { saved: false };
        const dir = this.workflow.directory(owner);
        for (const [i, { station, shot }] of shots.entries()) {
          assertCurrent();
          const prepare = () =>
            stationViews.resolveCubeFaces(
              this.workflow,
              owner,
              station,
              assertCurrent,
            );
          if (preview) {
            const frame = await previewShot(dir, station, shot, prepare);
            assertCurrent();
            return {
              url: this.workflow.url(owner, "cache/" + path.basename(frame)),
            };
          }
          await prepare();
          const file = await renderShotFrame(
            dir,
            { ...station, yaw: shot.yaw, pitch: shot.pitch },
            ratio,
          );
          assertCurrent();
          if (!batch) await fs.copyFile(file, output);
          else {
            const name = filename(shots[i], i + 1);
            for (let suffix = 0; ; suffix++) {
              const dest = path.join(
                output,
                suffix ? name.slice(0, -4) + " (" + suffix + ").jpg" : name,
              );
              try {
                await fs.copyFile(file, dest, fs.constants.COPYFILE_EXCL);
                break;
              } catch (error) {
                if (error.code !== "EEXIST") throw error;
              }
            }
          }
        }
        return batch
          ? { saved: true, directory: output, count: shots.length }
          : { saved: true, filePath: output };
      }
      if (input.stationId) {
        const station = scenes.find((s) => s.id === input.stationId);
        ensure(station, "机位已失效，请重新选图");
        const views = await stationViews.resolveViews(
          this.workflow,
          owner,
          station,
          assertCurrent,
        );
        assertCurrent();
        const cube = input.includeCube
          ? await stationViews.resolveCubeFaces(
              this.workflow,
              owner,
              station,
              assertCurrent,
            )
          : null;
        assertCurrent();
        return {
          ...(input.includeCube
            ? {
                pano: cube
                  ? {
                      kind: "cubemap",
                      faces: Object.fromEntries(
                        Object.entries(cube).map(([face, asset]) => [
                          face,
                          this.workflow.url(owner, "assets/" + asset),
                        ]),
                      ),
                    }
                  : {
                      kind: "equirect",
                      url: this.workflow.url(owner, "assets/" + station.asset),
                    },
              }
            : {}),
          views: stationViews.options(station).map((view) => ({
            ...view,
            url: this.workflow.url(owner, "assets/" + views[view.face]),
          })),
        };
      }
      return {
        scenes: scenes.map((scene) => ({
          views: stationViews.options(scene).map((v) => ({
            ...v,
            url: scene.views?.[v.face]
              ? this.workflow.url(owner, "assets/" + scene.views[v.face])
              : undefined,
          })),
          id: scene.id,
          room: scene.room,
          url: this.workflow.url(owner, `assets/${scene.asset}`),
        })),
      };
    }
    if (method === "properties") {
      const readyIds = Object.entries(state.imports)
        .filter(
          ([id, value]) =>
            value.scenes?.some(factory.isPanorama) &&
            !factory.materialBlocker(this.workflow, owner, id, value),
        )
        .map(([id]) => id);
      const result = await this.workflow.factoryProperties({
        search: input.search,
        district: input.district,
        exactNumber: input.exactNumber,
        community: input.community,
        layouts: input.layouts,
        minPrice: input.minPrice,
        maxPrice: input.maxPrice,
        minArea: input.minArea,
        maxArea: input.maxArea,
        material: input.material,
        page: input.page,
        all: input.all === true,
        readyIds,
        selectedIds: input.selectedIds,
      });
      if (input.all === true) {
        result.rows = result.rows.filter(
          (row) =>
            !factory.materialBlocker(
              this.workflow,
              owner,
              row.id,
              state.imports[row.id],
            ),
        );
      } else {
        for (const row of result.rows) {
          const scene = state.imports[row.id]?.scenes?.[0];
          if (scene?.asset)
            row.image = this.workflow.url(owner, "assets/" + scene.asset);
          const vrImport = this.workflow.vrImportStatus?.(owner, row.id);
          if (vrImport) row.vrImport = vrImport;
          const blocked = factory.materialBlocker(
            this.workflow,
            owner,
            row.id,
            state.imports[row.id],
          );
          if (blocked) row.importStatus = blocked.importStatus;
        }
      }
      return result;
    }
    if (method === "list") {
      const search = String(input.search || "")
        .trim()
        .toLowerCase();
      const jobs = new Map(state.jobs.map((job) => [job.id, job]));
      const drafts = new Map(state.drafts.map((draft) => [draft.id, draft]));
      const counts = { all: 0 };
      const matched = [];
      const groups = groupedStatuses.get(input.status);
      let after = false;
      let firstReview;
      let nextReview;
      let focused;
      for (const item of data.items) {
        if (item.id === input.afterId) after = true;
        if (item.id === input.focusId) focused = item;
        if (input.batchId && input.batchId !== item.batchId) continue;
        if (
          search &&
          !`${item.property.title} ${item.property.propertyNumber || ""} ${item.templateName}`
            .toLowerCase()
            .includes(search)
        )
          continue;
        const group = groupOf[item.phase];
        counts.all++;
        counts[group] = (counts[group] || 0) + 1;
        if (!input.status || input.status === group || groups?.has(group)) {
          matched.push(item);
          if (item.phase === "review" && item.id !== input.afterId) {
            firstReview ??= item.id;
            if (after) nextReview ??= item.id;
          }
        }
      }
      if (groups)
        matched.sort(
          (a, b) =>
            urgency[a.phase] - urgency[b.phase] ||
            b.createdAt.localeCompare(a.createdAt) ||
            a.id.localeCompare(b.id),
        );
      const page = Math.max(
        1,
        Math.min(
          Math.ceil(matched.length / 50),
          Number.isSafeInteger(input.page) ? input.page : 1,
        ),
      );
      const summarize = (item) =>
        this.summary(item, jobs.get(item.jobId), drafts.get(item.draftId));
      return {
        rows: matched.slice((page - 1) * 50, page * 50).map(summarize),
        total: matched.length,
        page,
        counts,
        batches: data.batches.map(({ id, createdAt, count }) => ({
          id,
          createdAt,
          count,
        })),
        paused: data.paused,
        interrupted: data.interrupted,
        storageError: data.storageError,
        nextReviewId: nextReview || firstReview,
        focused: focused && summarize(focused),
      };
    }
    if (method === "detail") {
      const item = data.items.find((row) => row.id === input.id);
      ensure(item, "视频任务不存在");
      const draft = state.drafts.find((value) => value.id === item.draftId);
      const job = state.jobs.find((value) => value.id === item.jobId);
      return {
        ...this.summary(item, job, draft),
        setup: item.setup ?? {
          sceneIds: stationViews.restoreShotIds(
            state.imports[item.property.id]?.scenes ?? [],
            item.scenes ?? draft?.scenes ?? [],
          ),
        },
        config: item.config,
        legacy: item.legacy,
        draft: draft && this.workflow.draftView(owner, draft),
        job: job && this.workflow.jobView(owner, job),
        openingDuration: state.openingAssets?.[item.config.openingVideo]?.duration,
        openingVideoUrl:
          item.config.openingVideo &&
          this.workflow.openingVideoURL(owner, item.config.openingVideo),
      };
    }
    if (method === "pause" || method === "resume") {
      this.update(owner, data, {
        paused: method === "pause",
        manualPause: method === "pause",
        ...(method === "resume"
          ? { interrupted: 0, storageError: undefined }
          : {}),
      });
      if (method === "resume") this.kick(scope);
      else
        for (const flight of this.prefetching.values())
          flight.controller.abort();
      return null;
    }
    if (method === "create") {
      const result = await this.create(scope, input);
      if (!result.issues.length && !result.requiresRegeneration)
        this.kick(scope);
      return result;
    }
    if (method === "regenerate-script") {
      const item = data.items.find((row) => row.id === input.id);
      ensure(item, "视频任务不存在");
      ensure(item.phase === "review", "只有待核对状态的任务可以重新生成文案");
      ensure(!this.preparing.has(item.id), "文案正在生成中，请稍候");
      const previousDraft = state.drafts.find(
        (value) => value.id === item.draftId,
      );
      const previousRevision = previousDraft?.revision;
      if (!item.scenes && previousDraft?.scenes) {
        item.scenes = previousDraft.scenes;
      }
      const controller = new AbortController();
      this.preparing.set(item.id, {
        propertyId: item.property.id,
        controller,
      });
      try {
        const fresh = await this.latestTemplate(
          owner,
          item,
          assertCurrent,
          controller.signal,
        );
        const checkReview = () => {
          assertCurrent();
          ensure(
            item.phase === "review" &&
              item.draftId === previousDraft?.id &&
              previousDraft?.revision === previousRevision &&
              !controller.signal.aborted,
            "任务状态已变化，请刷新后重试",
          );
        };
        checkReview();
        const draftView = await this.workflow.createDraft(
          owner,
          {
            propertyId: item.property.id,
            config: fresh?.config || item.config,
            templateVersion: fresh?.templateVersion || item.templateVersion,
          },
          item.property,
          true,
          checkReview,
          item,
          controller.signal,
          fresh,
          previousDraft,
        );
        const created = state.drafts.find((d) => d.id === draftView.id);
        const job = state.jobs.find((value) => value.id === item.jobId);
        return {
          ...this.summary(item, job, created),
          setup: item.setup,
          config: item.config,
          legacy: item.legacy,
          draft: created && this.workflow.draftView(owner, created),
          job: job && this.workflow.jobView(owner, job),
          openingDuration: state.openingAssets?.[item.config.openingVideo]?.duration,
          openingVideoUrl:
            item.config.openingVideo &&
            this.workflow.openingVideoURL(owner, item.config.openingVideo),
        };
      } finally {
        this.preparing.delete(item.id);
      }
    }
    if (method === "act") {
      ensure(
        Array.isArray(input.rows) &&
          input.rows.length > 0 &&
          input.rows.length <= MAX_BATCH,
        "请选择 1 至 200 条任务",
      );
      const items = new Map(data.items.map((item) => [item.id, item]));
      const results = [];
      const checks = {};
      // Persist approvals in selection order so confirmation and execution use the same FIFO.
      for (const ref of input.rows) {
        const id = ref?.id;
        try {
          assertCurrent();
          const item = items.get(id);
          ensure(item, "视频任务不存在");
          const key = owner + ":" + id;
          const pending = (this.actions.get(key) ?? Promise.resolve())
            .catch(() => {})
            .then(() => {
              assertCurrent();
              return this.act(
                scope,
                item,
                input.action,
                ref.revision,
                checks,
                input.remake,
                taskEstimate(input.billingEstimate),
              );
            });
          this.actions.set(key, pending);
          let createdId;
          try {
            createdId = await pending;
          } finally {
            if (this.actions.get(key) === pending) this.actions.delete(key);
          }
          this.kick(scope);
          results.push({ id, ok: true, createdId });
        } catch (error) {
          results.push({ id, ok: false, error: reason(error) });
        }
      }
      return results;
    }
    throw new Error("未知的工厂操作");
  }

  async create({ owner, assertCurrent }, input) {
    const data = this.data(owner);
    const overrides = renderOverrides(input.renderOverrides);
    const music = backgroundMusic(input.backgroundMusic);
    const billingEstimate = taskEstimate(input.billingEstimate);
    ensure(optionalCover(input.framecraftCoverImage), "封面底图引用无效");
    ensure(
      validID(input.requestId) &&
        Array.isArray(input.pairs) &&
        input.pairs.length > 0 &&
        input.pairs.length <= MAX_BATCH,
      "每批可提交 1 至 200 条视频",
    );
    ensure(
      (input.voiceId === undefined ||
        input.voiceId === "" ||
        validID(input.voiceId)) &&
        (input.openingVideo === undefined ||
          (typeof input.openingVideo === "string" &&
            /^[a-f0-9]{64}$/.test(input.openingVideo))),
      "音色或开场视频引用无效",
    );
    for (const pair of input.pairs)
      ensure(
        pair &&
          validID(pair.propertyId) &&
          validID(pair.templateId) &&
          validID(pair.version) &&
          optionalCover(pair.framecraftCoverImage) &&
          (pair.coverReason === undefined ||
            (typeof pair.coverReason === "string" &&
              pair.coverReason.trim().length > 0 &&
              pair.coverReason.length <= 24 &&
              !/[\r\n\t]/.test(pair.coverReason))),
        "房源或模板引用无效",
      );
    const mixes = input.mixes;
    if (mixes !== undefined) {
      const required = new Set(
        input.pairs
          .filter((p) => !isFcId(p.templateId))
          .map((p) => JSON.stringify([p.templateId, p.version])),
      );
      ensure(
        Array.isArray(mixes) &&
          mixes.length === required.size &&
          mixes.every(
            (mix) =>
              validID(mix?.id) &&
              validID(mix.version) &&
              required.delete(JSON.stringify([mix.id, mix.version])) &&
              ["edit", "cover", "script"].every(
                (kind) =>
                  validID(mix.parts?.[kind]?.id) &&
                  validID(mix.parts[kind].version),
              ),
          ),
        "搭配版本不完整，请重新选择",
      );
    }
    const fingerprint = hash([
      input.pairs,
      input.sceneIdsByProperty,
      input.voiceId,
      input.openingVideo,
      ...(input.framecraftCoverImage
        ? [{ framecraftCoverImage: input.framecraftCoverImage }]
        : []),
      ...(input.openingFit !== undefined
        ? [{ openingFit: input.openingFit }]
        : []),
      ...(input.pacePreset && input.pacePreset !== "match"
        ? [input.pacePreset]
        : []),
      ...(input.openingCaptions ? [input.openingCaptions] : []),
      ...(music ? [{ backgroundMusic: music }] : []),
      ...(overrides ? [{ renderOverrides: overrides }] : []),
      ...(mixes ? [{ mixes }] : []),
      ...(input.editReview
        ? [input.editReview.revision, input.editReview.edits]
        : []),
    ]);
    const existing = () => {
      if (input.editReview) {
        const source = data.items.find((row) => row.id === input.editReview.id);
        if (source?.setupRequest === input.requestId) {
          ensure(
            source.setupFingerprint === fingerprint,
            "提交标识已用于另一份配置",
          );
          return { batchId: source.batchId, taskId: source.id, issues: [] };
        }
      }
      const previous = data.batches.find(
        (batch) => batch.id === input.requestId,
      );
      if (!previous) return;
      ensure(
        previous.fingerprint === fingerprint,
        "提交标识已用于另一批任务，请重新创建",
      );
      return { batchId: previous.id, issues: [] };
    };
    const previous = existing();
    if (previous) return previous;
    if (music) {
      await this.workflow.batchMusic(owner, music.id);
      assertCurrent();
    }
    ensure(this.workflow.factoryProperties, "房源服务未连接");
    const templateIds = mixes
      ? []
      : [
          ...new Set(
            input.pairs.map((p) => p.templateId).filter((id) => !isFcId(id)),
          ),
        ];
    const [propertyData, caps, voices, resolvedMixes] = await Promise.all([
      this.workflow.factoryProperties({
        ids: [...new Set(input.pairs.map((pair) => pair.propertyId))],
      }),
      this.workflow.capabilities(
        templateIds.length ? { templateIds } : "runtime",
      ),
      this.workflow.remote("voice-list", {}),
      mixes
        ? Promise.all(
            mixes.map(async (mix) => [
              JSON.stringify([mix.id, mix.version]),
              await this.workflow.remote("mix-resolve", mix),
            ]),
          )
        : undefined,
    ]);
    assertCurrent();
    const raced = existing();
    if (raced) return raced;
    const properties = new Map(propertyData.rows.map((p) => [p.id, p]));
    const templates = new Map(
      resolvedMixes ||
        (caps.templates || [])
          .filter((t) => !isFcId(t.id))
          .map((t) => [mixKey(t), t]),
    );
    const defaults = propertyData.defaults || {};
    const publicVoices = voices.publicVoices || [];
    const personalVoices = voices.cloneEnabled
      ? (voices.voices || []).filter((voice) => voice.status === "ready")
      : [];
    const state = this.workflow.store(owner);
    const fcPairs = input.pairs.filter((pair) => isFcId(pair.templateId));
    if (fcPairs.length) {
      const liveFc = this.workflow.framecraftCloud
        ? await this.workflow.framecraftCloud.list(owner, true)
        : state.cloudFramecraftPackages || [];
      assertCurrent();
      const published = new Map(liveFc.map((row) => [row.id, row]));
      for (const pair of fcPairs) {
        const key = JSON.stringify([pair.templateId, pair.version]);
        const row = published.get(pair.templateId);
        if (!row || templates.has(key)) continue;
        ensure(
          row.kind === "pack",
          "仅支持使用成套全流程模板制作视频，请重新选择",
        );
        const pkg = await this.workflow.resolveFrameCraftPackage(
          owner,
          pair.templateId,
        );
        assertCurrent();
        ensure(
          pkg.kind === "pack",
          "仅支持使用成套全流程模板制作视频，请重新选择",
        );
        templates.set(key, framecraftTemplate(pkg, row, pair.version));
      }
    }
    const openingVideo =
      input.openingVideo &&
      (await media.exists(
        await this.workflow.readyOpeningFile(owner, input.openingVideo),
      ))
        ? input.openingVideo
        : undefined;
    assertCurrent();
    const selectedMaterials = new Map();
    const propertyHooks = new Map(
      input.pairs
        .filter((pair) => pair.coverReason)
        .map((pair) => [pair.propertyId, pair.coverReason]),
    );
    const items = [];
    const issues = [];
    const seen = new Set();
    const createdAt = now();
    for (const pair of input.pairs) {
      const key = JSON.stringify([
        pair.propertyId,
        pair.templateId,
        pair.version,
      ]);
      if (seen.has(key)) continue;
      seen.add(key);
      const property = properties.get(pair.propertyId);
      const template = templates.get(
        JSON.stringify([pair.templateId, pair.version]),
      );
      const issue = (error) =>
        issues.push({
          propertyId: pair.propertyId,
          templateId: pair.templateId,
          version: pair.version,
          propertyTitle: property?.title,
          templateName: template?.name,
          error,
        });
      if (!property) {
        issue("房源已移除，请重新选择");
        continue;
      }
      const sample = property.id === "panorama-cc0-sample";
      const blocked = factory.materialBlocker(
        this.workflow,
        owner,
        property.id,
        state.imports[property.id],
      );
      if (blocked) {
        issue(blocked.message);
        continue;
      }
      const remoteMedia =
        Array.isArray(property.panoramas) && property.panoramas.length > 0;
      if (
        !sample &&
        !state.imports[property.id]?.scenes?.some(
          (scene) => !scene.kind || scene.kind === "panorama",
        ) &&
        (property.importStatus !== "ready" || !remoteMedia)
      ) {
        issue("该房源还没有导入 VR 全景图，请先到房源详情导入");
        continue;
      }
      if (!template) {
        issue("模板已更新或下架，请重新选择");
        continue;
      }
      let coverPath;
      let floorplanAsset;
      if (template.engine === "framecraft") {
        if (needsFloorplan(template.schema)) {
          floorplanAsset = await factory.propertyFloorplanAsset(
            this.workflow.directory(owner), state.imports[property.id],
          );
          assertCurrent();
          if (!floorplanAsset) {
            issue("这套房源没有可用的户型图，请选择普通版模板");
            continue;
          }
        }
        const rawCover =
          pair.framecraftCoverImage || input.framecraftCoverImage;
        if (
          !usesTimelineCover(template.schema) &&
          (rawCover || template.framecraftHasCover)
        ) {
          coverPath = await ownedCoverFile(
            this.workflow.directory(owner),
            rawCover,
          );
          assertCurrent();
          if (!coverPath) {
            issue("请选择一张封面底图后再提交");
            continue;
          }
        }
      }
      if (template.cover?.imageSource === "listing-frame") {
        const error = listingCoverError(property);
        if (error) {
          issue(error);
          continue;
        }
      }
      const recipe = template.production.config;
      const pairOverrides = renderOverrides(pair.renderOverrides);
      const taskOverrides = pairOverrides
        ? { ...overrides, ...pairOverrides }
        : overrides;
      const captions =
        recipe.videoMode === "avatar" && openingVideo
          ? (input.openingCaptions ??
            state.openingAssets?.[openingVideo]?.captions)
          : undefined;
      const matchedRate =
        recipe.language === "zh-CN" ? openingRate(captions) : undefined;
      let effectiveOverrides =
        matchedRate !== undefined && taskOverrides?.rate === undefined
          ? { ...taskOverrides, rate: matchedRate }
          : taskOverrides;
      const voiceId = currentVoiceId(input.voiceId || defaults.voiceId);
      if (
        !sample &&
        caps.managedVoices &&
        !input.voiceId &&
        voiceId &&
        !publicVoices.some((voice) => voice.id === voiceId) &&
        !personalVoices.some((voice) => voice.id === voiceId)
      ) {
        issue("默认音色已不可用，请重新选择音色后提交");
        continue;
      }
      const own = personalVoices.filter((v) => v.language === recipe.language);
      const pub = publicVoices.filter((v) => v.language === recipe.language);
      const personal =
        own.find((v) => v.id === voiceId) ||
        (!voiceId &&
        (recipe.videoMode === "avatar" || recipe.ttsProvider === "personal")
          ? own[0]
          : undefined);
      const publicVoice =
        pub.find((v) => v.id === voiceId) ||
        (!input.voiceId ? pub[0] : undefined);
      const system = caps.voices.find(
        (v) =>
          v.language === recipe.language &&
          (!input.voiceId || sample || v.name === input.voiceId),
      );
      if (sample && recipe.videoMode === "avatar") {
        issue("测试房源仅支持配音模板");
        continue;
      }
      if (sample || !caps.managedVoices) {
        if (!system) {
          issue("没有与模板语言匹配的本机音色");
          continue;
        }
      } else if (!personal && !publicVoice) {
        issue("所选音色不可用或与模板语言不匹配，请重新选择音色");
        continue;
      }
      if (!sample && caps.managedVoices && !personal && !caps.bailianTts) {
        issue("公共配音服务未配置");
        continue;
      }
      if (recipe.videoMode === "avatar" && !openingVideo) {
        issue("请选择本机开场视频");
        continue;
      }
      if (!sample && !caps.ai) {
        issue("AI 文案服务未配置");
        continue;
      }
      let pace;
      if (
        recipe.language === "zh-CN" &&
        recipe.videoMode === "avatar" &&
        openingVideo &&
        caps.managedVoices &&
        !sample
      ) {
        const calibrated = await this.workflow.openingPace(
          owner,
          openingVideo,
          captions,
          personal || publicVoice,
          !!personal,
          input.pacePreset,
          taskOverrides?.rate,
          AbortSignal.timeout(90000),
        );
        assertCurrent();
        pace = calibrated.pace;
        effectiveOverrides = { ...taskOverrides, rate: calibrated.rate };
      }
      const resolved = config(
        {
          ...caps.defaultConfig,
          ...recipe,
          ...effectiveOverrides,
          templateId: template.id,
          ...(template.engine === "framecraft" && {
            framecraftPackageId: template.framecraftPackageId,
            framecraftKey: template.framecraftKey,
            ...(coverPath && { framecraftCoverImage: coverPath }),
          }),
          scriptProvider: sample ? "template" : "ai",
          ttsProvider:
            sample || !caps.managedVoices
              ? "system"
              : personal
                ? "personal"
                : "bailian",
          voice:
            sample || !caps.managedVoices
              ? system.name
              : (personal || publicVoice).id,
          openingVideo:
            recipe.videoMode === "avatar" ? openingVideo : undefined,
          openingFit: input.openingFit,
          openingCaptions: captions,
          pace,
          backgroundMusic: music,
        },
        [template],
      );
      const shotLimits = resolveTemplateShotLimits({
        ...template,
        cameraMode: resolved.cameraMode,
      });
      const rawIds = input.sceneIdsByProperty?.[property.id];
      if (isDefaultTour(template) && (!Array.isArray(rawIds) || rawIds.length !== 6)) {
        issue("当前带看模板需要正好 6 张房源图片，请调整选图");
        continue;
      }
      const effectiveIds =
        Array.isArray(rawIds) &&
        rawIds.length > shotLimits.maxShots &&
        rawIds.length <= HARD_MAX_SHOTS &&
        new Set(rawIds).size === rawIds.length
          ? rawIds.slice(0, shotLimits.maxShots)
          : rawIds;
      const materialKey = JSON.stringify([
        property.id,
        shotLimits.minShots,
        shotLimits.maxShots,
      ]);
      let scenes;
      try {
        if (!selectedMaterials.has(materialKey)) {
          const available = await factory.load(
            this.workflow,
            owner,
            property,
            assertCurrent,
          );
          assertCurrent();
          selectedMaterials.set(
            materialKey,
            stationViews.normalizeSelectedScenes(
              this.workflow,
              owner,
              await stationViews.selectViews(
                this.workflow,
                owner,
                available,
                effectiveIds,
                assertCurrent,
                undefined,
                shotLimits,
              ),
            ),
          );
        }
        scenes = selectedMaterials.get(materialKey);
        ensure(
          resolved.cameraMode !== "spatial" ||
            scenes.every((scene) => scene.spatial),
          "空间走动带看需要完整 VR 空间，请先在房源素材中导入 VR 链接",
        );
      } catch (error) {
        assertCurrent();
        issue(reason(error));
        continue;
      }
      const production = { ...template.production };
      delete production.opening;
      const hooks = coverHooks(property);
      const hook =
        pair.coverReason ||
        propertyHooks.get(property.id) ||
        hooks.find((h) => ![...propertyHooks.values()].includes(h)) ||
        hooks[0];
      propertyHooks.set(property.id, hook);
      items.push({
        diagnosticOperationId: operationContext.getStore()?.operationId,
        id: randomUUID(),
        batchId: input.requestId,
        billingEstimate,
        property,
        scenes: structuredClone(scenes),
        config: resolved,
        ...(effectiveOverrides ? { renderOverrides: effectiveOverrides } : {}),
        templateVersion: template.version,
        templateName: template.name,
        templateSnapshot: { ...template, production, ...(floorplanAsset && { floorplanAsset }) },
        setup: {
          ...(coverPath && { framecraftCoverImage: coverPath }),
          sceneIds: rawIds,
          mix: mixes?.find(
            (mix) => mix.id === pair.templateId && mix.version === pair.version,
          ),
          pacePreset: input.pacePreset,
          manualRate: taskOverrides?.rate,
        },
        ...(template.cover?.imageSource === "listing-frame"
          ? { coverReason: hook }
          : {}),
        phase: "pending",
        createdAt,
      });
    }
    if (issues.length) return { issues };
    assertCurrent();
    const completed = existing();
    if (completed) return completed;
    // Selection can take time across a batch. Recheck before committing any tasks.
    for (const item of items) {
      const propertyId = item.property.id;
      const blocked = factory.materialBlocker(
        this.workflow,
        owner,
        propertyId,
        state.imports[propertyId],
      );
      if (blocked)
        issues.push({
          propertyId,
          templateId: item.config.templateId,
          version: item.templateVersion,
          error: blocked.message,
        });
    }
    if (issues.length) return { issues };
    if (input.editReview) {
      return this.applyReviewSetup(
        owner,
        data,
        items,
        input,
        fingerprint,
        createdAt,
      );
    }
    data.batches.unshift({
      id: input.requestId,
      createdAt,
      count: items.length,
      fingerprint,
    });
    data.items.unshift(...items);
    try {
      this.workflow.persist(owner);
    } catch (error) {
      data.batches.shift();
      data.items.splice(0, items.length);
      throw error;
    }
    return { batchId: input.requestId, issues: [] };
  }

  applyReviewSetup(owner, data, items, input, fingerprint, createdAt) {
    const source = data.items.find((row) => row.id === input.editReview.id);
    ensure(
      source?.phase === "review" &&
        !this.actions.has(owner + ":" + source.id) &&
        !this.preparing.has(source.id),
      "任务状态已变化，请重新打开核对页",
    );
    const draft = this.workflow.draft(
      owner,
      source.draftId,
      input.editReview.revision,
    );
    const matching = items.findIndex(
      (i) =>
        i.property.id === source.property.id &&
        i.config.templateId === source.config.templateId,
    );
    const [next] = items.splice(Math.max(0, matching), 1);
    const changed = scriptChanged(draft, next);
    const decision = input.editReview.replaceScript;
    if (changed && typeof decision !== "boolean")
      return { requiresRegeneration: true, issues: [] };
    const regenerate = changed && decision;
    const prior = { ...source };
    const priorDraft = { ...draft };
    const batchId = source.batchId ?? input.requestId;
    const batch = data.batches.find((b) => b.id === batchId);
    const updated = reuseReview(
      this.workflow,
      owner,
      draft,
      source,
      next,
      input.editReview.edits ?? {},
    );
    Object.assign(draft, updated);
    Object.assign(source, next, {
      id: prior.id,
      createdAt: prior.createdAt,
      batchId,
      config: updated.config,
      renderOverrides: next.renderOverrides,
      phase: regenerate ? "pending" : "review",
      draftId: draft.id,
      coverReason: updated.coverReason,
      error: undefined,
      setupRequest: input.requestId,
      setupFingerprint: fingerprint,
    });
    for (const i of items) i.batchId = batchId;
    data.items.unshift(...items);
    if (batch) batch.count += items.length;
    else
      data.batches.unshift({
        id: batchId,
        count: items.length + 1,
        createdAt,
        fingerprint,
      });
    try {
      this.workflow.persist(owner);
    } catch (err) {
      data.items.splice(0, items.length);
      if (batch) batch.count -= items.length;
      else data.batches.shift();
      for (const k of Object.keys(source)) if (!(k in prior)) delete source[k];
      Object.assign(source, prior);
      for (const k of Object.keys(draft))
        if (!(k in priorDraft)) delete draft[k];
      Object.assign(draft, priorDraft);
      throw err;
    }
    return { taskId: source.id, batchId, issues: [] };
  }

  async latestTemplate(owner, item, assertCurrent, signal) {
    const id = item.config.templateId;
    if (isFcId(id)) {
      if (this.workflow.framecraftCloud) {
        const liveFc = await this.workflow.framecraftCloud.list(owner, true);
        assertCurrent();
        const row = liveFc.find((row) => row.id === id);
        ensure(row, "模板已下架，请重新选择");
        ensure(
          row.kind === "pack",
          "仅支持使用成套全流程模板制作视频，请重新选择",
        );
      }
      return null;
    }
    const latest = id.startsWith("mix:")
      ? await this.workflow.remote(
          "mix-resolve",
          { id, version: item.templateVersion },
          signal,
        )
      : await this.workflow.remote(
          "template",
          { id, latest: true, openingRecipe: true },
          signal,
        );
    assertCurrent();
    ensure(latest?.production?.config, "模板没有上架版本，请重新选择");
    if (
      latest.id === id &&
      latest.version === item.templateVersion &&
      item.templateSnapshot
    )
      return null;

    const recipe = latest.production.config;
    const previous = item.templateSnapshot?.production?.config || {};
    const overrides = Object.fromEntries(
      renderOverrideKeys
        .filter(
          (key) =>
            item.config[key] !== (previous[key] ?? defaultConfig[key]) ||
            Object.hasOwn(item.renderOverrides || {}, key),
        )
        .map((key) => [key, item.config[key]]),
    );
    const next = config(
      {
        ...defaultConfig,
        ...recipe,
        ...overrides,
        templateId: latest.id,
        voice: item.config.voice,
        ttsProvider: item.config.ttsProvider,
        scriptProvider: item.config.scriptProvider,
        backgroundMusic: item.config.backgroundMusic,
        ...(item.config.voiceVolume !== undefined
          ? { voiceVolume: item.config.voiceVolume }
          : {}),
        openingVideo:
          recipe.videoMode === "avatar" ? item.config.openingVideo : undefined,
        openingFit: item.config.openingFit,
        pace: item.config.pace,
        openingCaptions:
          recipe.videoMode === "avatar"
            ? item.config.openingCaptions
            : undefined,
      },
      [latest],
    );
    ensure(
      recipe.videoMode !== "avatar" || next.openingVideo,
      "当前模板需要本机开场视频，请重新选择",
    );
    return {
      config: next,
      templateVersion: latest.version,
      templateName: latest.name,
      templateSnapshot: latest,
    };
  }

  async act(
    { userId, owner, assertCurrent },
    item,
    action,
    revision,
    checks,
    remake,
    quote,
  ) {
    const state = this.workflow.store(owner);
    const data = state.production;
    const patch = (values) => this.update(owner, item, values);
    const enqueue = (values) =>
      patch({
        ...values,
        phase: "queued",
        order: ++data.sequence,
        error: undefined,
      });
    if (action === "confirm") {
      ensure(
        Number.isSafeInteger(revision) && revision > 0,
        "文案版本无效，请刷新后重试",
      );
      if (item.approvedRevision === revision && item.phase !== "review") return;
      ensure(item.phase === "review", "任务已离开待审核状态");
      const draft = this.workflow.draft(owner, item.draftId, revision);
      validateSegments(
        draft.segments,
        draft.segments,
        draft.config.language,
        draft.templateSnapshot,
      );
      await this.workflow.preflight(draft, owner, true, checks);
      assertCurrent();
      if (item.approvedRevision === revision && item.phase !== "review") return;
      ensure(item.phase === "review", "任务已离开待审核状态");
      this.workflow.draft(owner, item.draftId, revision);
      if (!draft.sample) {
        const billing = this.workflow.billingContext(draft.id, {
          ...item,
          billingEstimate: quote,
        });
        const estimate = await this.workflow.remote(
          "reserve-video-hold",
          billing,
        );
        try {
          assertCurrent();
          this.workflow.draft(owner, item.draftId, revision);
          ensure(item.phase === "review", "任务状态已变化");
          enqueue({
            approvedRevision: revision,
            billingEstimate:
              taskEstimate(estimate) ?? quote ?? item.billingEstimate,
          });
        } catch (err) {
          await this.workflow.releaseVideoHold(owner, item.id);
          throw err;
        }
      } else enqueue({ approvedRevision: revision });
    } else if (action === "withdraw") {
      ensure(
        item.phase === "queued" && !item.jobId,
        "只有尚未开始的任务可以撤回",
      );
      const draft = this.workflow.draft(
        owner,
        item.draftId,
        item.approvedRevision,
      );
      draft.revision++;
      try {
        patch({ phase: "review", approvedRevision: undefined });
      } catch (error) {
        draft.revision--;
        throw error;
      }
      this.prefetching.get(item.id)?.controller.abort();
      this.prefetched.delete(item.id);
      await this.workflow.releaseVideoHold(owner, item.id);
    } else if (action === "cancel") {
      ensure(
        [
          "pending",
          "preparing",
          "review",
          "queued",
          "running",
          "failed",
          "archiveFailed",
        ].includes(item.phase),
        "当前任务不可取消",
      );
      const job = state.jobs.find((value) => value.id === item.jobId);
      this.prefetching.get(item.id)?.controller.abort();
      this.prefetched.delete(item.id);
      if (job?.status === "running")
        await this.workflow.handle(
          userId,
          "cancel",
          { id: job.id },
          undefined,
          assertCurrent,
          item,
        );
      else {
        const preserveError =
          item.phase === "failed" || item.phase === "archiveFailed";
        patch({
          phase: "canceled",
          ...(preserveError ? {} : { error: undefined }),
        });
        this.preparing.get(item.id)?.controller.abort();
        await this.workflow.releaseVideoHold(owner, item.id);
      }
    } else if (action === "retry") {
      ensure(
        ["failed", "canceled", "archiveFailed"].includes(item.phase),
        "当前任务不可重试",
      );
      if (item.phase === "archiveFailed")
        patch({ phase: "archiving", error: undefined });
      else {
        const phase = item.phase;
        const fresh = await this.latestTemplate(owner, item, assertCurrent);
        ensure(item.phase === phase, "任务状态已变化，请刷新后重试");
        if (fresh)
          patch({
            ...fresh,
            scenes:
              item.scenes ||
              state.drafts.find((d) => d.id === item.draftId)?.scenes,
            phase: "pending",
            draftId: undefined,
            jobId: undefined,
            approvedRevision: undefined,
            error: undefined,
          });
        else if (item.approvedRevision) {
          if (!item.property.sample)
            await this.workflow.remote(
              "reserve-video-hold",
              this.workflow.billingContext(item.draftId, item),
            );
          try {
            assertCurrent();
            enqueue({});
          } catch (err) {
            await this.workflow.releaseVideoHold(owner, item.id);
            throw err;
          }
        } else
          patch({
            phase: item.draftId ? "review" : "pending",
            error: undefined,
          });
      }
    } else if (action === "room-opening") {
      ensure(
        ["failed", "review"].includes(item.phase) &&
          !this.workflow.active.has(item.jobId),
        "请等待任务停止后再调整开场",
      );
      ensure(
        Number.isSafeInteger(revision) && revision > 0,
        "文案版本无效，请刷新后重试",
      );
      const draft = this.workflow.draft(owner, item.draftId, revision);
      ensure(
        !draft.config.openingVideo &&
          (draft.config.openingPhoto ||
            (draft.config.videoMode === "avatar" && !draft.config.roomOpening)),
        "当前任务无法调整开场",
      );
      const previousConfig = draft.config;
      draft.config = { ...draft.config, roomOpening: true };
      delete draft.config.openingClip;
      delete draft.config.openingPhoto;
      delete draft.config.openingLocation;
      draft.revision++;
      try {
        patch({
          config: draft.config,
          phase: "review",
          approvedRevision: undefined,
          jobId: undefined,
          error: undefined,
        });
      } catch (error) {
        draft.config = previousConfig;
        draft.revision--;
        throw error;
      }
    } else if (action === "copy") {
      const estimate = taskEstimate(remake?.billingEstimate);
      const requestId = remake?.requestId;
      if (remake !== undefined)
        ensure(
          typeof requestId === "string" &&
            /^[a-f0-9-]{36}$/.test(requestId) &&
            estimate,
          "请重新确认本次重做的积分预估",
        );
      const previousCopy = () => {
        const existing =
          requestId && data.items.find((row) => row.id === requestId);
        if (existing)
          ensure(existing.copiedFrom === item.id, "重做请求已用于其他任务");
        return existing?.id;
      };
      if (previousCopy()) return requestId;
      const fresh = await this.latestTemplate(owner, item, assertCurrent);
      if (previousCopy()) return requestId;
      const original = state.drafts.find((value) => value.id === item.draftId);
      const copy = {
        ...item,
        config: currentSpeechConfig(item.config),
        ...fresh,
        scenes: item.scenes || original?.scenes,
        id: requestId ?? randomUUID(),
        copiedFrom: item.id,
        batchId: undefined,
        billingEstimate: estimate,
        createdAt: now(),
        jobId: undefined,
        draftId: undefined,
        approvedRevision: undefined,
        artifactId: undefined,
        phase: original && !fresh ? "review" : "pending",
        error: undefined,
        legacy: false,
      };
      const draft = original &&
        !fresh && {
          ...structuredClone(original),
          id: randomUUID(),
          revision: 1,
          createdAt: copy.createdAt,
        };
      if (draft) {
        draft.config = currentSpeechConfig(draft.config);
        copy.draftId = draft.id;
        state.drafts.unshift(draft);
      }
      copy.diagnosticOperationId = operationContext.getStore()?.operationId;
      data.items.unshift(copy);
      try {
        this.workflow.persist(owner);
      } catch (error) {
        data.items.shift();
        if (draft) state.drafts.shift();
        throw error;
      }
      return copy.id;
    } else if (action === "archive") {
      ensure(
        item.legacy && item.phase === "done" && !item.property.sample,
        "当前成片不能登记",
      );
      patch({ phase: "archiving" });
    } else throw new Error("未知的任务操作");
  }

  wake(scope) {
    scope.assertCurrent();
    const data = this.data(scope.owner);
    if (
      data.storageError &&
      !data.manualPause &&
      Date.now() >= (this.storageRetryAt ?? 0)
    ) {
      this.storageRetryAt = Date.now() + 30000;
      try {
        this.update(scope.owner, data, {
          paused: false,
          storageError: undefined,
          interrupted: 0,
        });
      } catch {
        return;
      }
    }
    if (!data.paused && data.items.some((item) => unfinished.has(item.phase)))
      this.kick(scope);
  }

  kick(scope) {
    if (this.scope && this.scope.owner !== scope.owner) this.stop();
    this.scope = scope;
    this.pump();
  }

  pump() {
    if (this.workflow.cloudCleanup) return;
    const scope = this.scope;
    if (!scope) return;
    const { owner } = scope;
    const data = this.data(owner);
    try {
      scope.assertCurrent();
    } catch {
      return;
    }
    const now = Date.now();
    clearTimeout(this.retryTimer);
    const nextRetry = data.items.reduce((time, item) => {
      const at = item.networkRetry?.at;
      return at > now &&
        (item.phase === "archiving" ||
          (!data.paused && item.phase === "pending"))
        ? Math.min(time, at)
        : time;
    }, Infinity);
    if (Number.isFinite(nextRetry)) {
      this.retryTimer = setTimeout(() => this.pump(), nextRetry - now);
      this.retryTimer.unref?.();
    }
    if (!data.paused) {
      while (this.preparing.size < prepareConcurrency() && !data.storageError) {
        const activeProperties = new Set(
          [...this.preparing.values()].map((value) => value.propertyId),
        );
        const next = data.items.reduce(
          (first, item) =>
            item.phase === "pending" &&
            !(item.networkRetry?.at > now) &&
            !this.preparing.has(item.id) &&
            !activeProperties.has(item.property.id) &&
            (!first || item.createdAt < first.createdAt)
              ? item
              : first,
          undefined,
        );
        if (!next) break;
        this.run(scope, next, "prepare");
      }
      if (!data.storageError) this.scheduleRenders(scope, data);
    }
    if (
      !data.interrupted &&
      !data.storageError &&
      !this.archiving &&
      this.workflow.archiveOutput
    ) {
      const next = data.items.find(
        (item) => item.phase === "archiving" && !(item.networkRetry?.at > now),
      );
      if (next) this.run(scope, next, "archive");
    }
  }

  scheduleRenders(scope, data) {
    const queued = data.items
      .filter((item) => item.phase === "queued")
      .sort((a, b) => a.order - b.order);
    if (!queued.length || (!this.rendering && this.workflow.active.size))
      return;
    const slots = this.renderSlots();
    if (!slots) return;
    const occupied = [...this.renderingJobs.values()];
    if (!occupied.some((job) => job.spatial)) {
      for (const [slot, encoderMode] of slots.entries()) {
        if (this.renderingJobs.size >= slots.length) break;
        if (occupied.some((job) => job.slot === slot)) continue;
        const item = queued[0];
        if (!item || this.renderingJobs.has(item.id)) break;
        const spatial = item.config?.cameraMode === "spatial";
        if (spatial && this.rendering) break;
        queued.shift();
        this.renderingJobs.set(item.id, { slot, encoderMode, spatial });
        this.run(scope, item, "render", {
          encoderMode,
          maxConcurrent: slots.length,
        });
        if (spatial) break;
      }
    }
    const next = queued[0];
    if (
      next &&
      this.rendering &&
      !this.renderingJobs.has(next.id) &&
      !this.prefetching.size
    )
      this.prefetch(scope, next);
  }

  prefetch(scope, item) {
    const { owner } = scope;
    const { draftId, approvedRevision: revision } = item;
    const version = `${draftId}:${revision}`;
    if (
      !draftId ||
      !revision ||
      !this.workflow.remote ||
      this.prefetched.get(item.id) === version ||
      (this.failedPrefetch?.item === item &&
        this.failedPrefetch.version === version)
    )
      return;
    const draft = this.workflow
      .store(owner)
      .drafts.find((d) => d.id === draftId && d.revision === revision);
    if (!["bailian", "personal"].includes(draft?.config.ttsProvider)) return;

    const controller = new AbortController();
    const { signal } = controller;
    const cache = path.join(this.workflow.directory(owner), "cache");
    const promise = taskContext.run(item.id, async () => {
      try {
        await fs.mkdir(cache, { recursive: true });
        await require("./station-projection.cjs").prepareTaskPanoramas(
          this.workflow.directory(owner),
          draft,
          signal,
        );
        const billing = this.workflow.billingContext(draftId, item);
        for (const segment of draft.segments) {
          signal.throwIfAborted();
          scope.assertCurrent();
          await require("../panorama/speech-queue.cjs").speechContext.run(
            { background: true },
            () =>
              media.synthesize(
                segment,
                draft.config,
                cache,
                signal,
                this.workflow.remote,
                billing,
              ),
          );
          // Once promoted, hand off the remaining segments to the render job.
          if (item.phase !== "queued") break;
        }
        if (!signal.aborted && item.phase === "queued")
          this.prefetched.set(item.id, version);
      } catch {
        // Leave missing audio for the render rather than retrying on every pump.
        if (!signal.aborted && item.phase === "queued")
          this.failedPrefetch = { item, version };
      } finally {
        if (this.prefetching.get(item.id)?.controller === controller) {
          this.prefetching.delete(item.id);
          this.pump();
        }
      }
    });
    this.prefetching.set(item.id, { draftId, revision, controller, promise });
    this.steps.add(promise);
    promise.finally(() => this.steps.delete(promise)).catch(() => {});
  }

  run(scope, item, step, renderOptions) {
    const pending = taskContext.run(item.id, () =>
      this.runStep(scope, item, step, renderOptions),
    );
    this.steps.add(pending);
    pending.finally(() => this.steps.delete(pending)).catch(() => {});
    return pending;
  }
  runStep(scope, item, step, renderOptions) {
    const controller = step === "prepare" ? new AbortController() : undefined;
    if (controller)
      this.preparing.set(item.id, { propertyId: item.property.id, controller });
    else if (step === "archive") this.archiving = true;
    const { owner, userId } = scope;
    const generation = this.generation;
    const state = this.workflow.store(owner);
    const patch = (values) => this.update(owner, item, values);
    let claimedPhase = step === "archive" ? "archiving" : undefined;
    const assertCurrent = () => {
      scope.assertCurrent();
      controller?.signal.throwIfAborted();
      ensure(
        this.scope?.owner === owner &&
          generation === this.generation &&
          item.phase !== "canceled" &&
          (!claimedPhase || item.phase === claimedPhase),
        "任务已取消或账号已切换",
      );
    };
    const execute = async () => {
      assertCurrent();
      if (step === "prepare") {
        patch({ phase: "preparing" });
        claimedPhase = "preparing";
        await this.workflow.createDraft(
          owner,
          {
            propertyId: item.property.id,
            config: item.config,
            templateVersion: item.templateVersion,
          },
          item.property,
          true,
          assertCurrent,
          item,
          controller.signal,
          undefined,
          item.draftId &&
            state.drafts.find((draft) => draft.id === item.draftId),
        );
      } else if (step === "render") {
        patch({ phase: "running" });
        claimedPhase = "running";
        this.prefetched.delete(item.id);
        if (this.failedPrefetch?.item === item) this.failedPrefetch = undefined;
        const job = item.jobId
          ? await this.workflow.handle(
              userId,
              "retry",
              { id: item.jobId },
              undefined,
              assertCurrent,
              item,
              undefined,
              renderOptions,
            )
          : await this.workflow.handle(
              userId,
              "start",
              {
                id: item.draftId,
                revision: item.approvedRevision,
                confirmed: true,
              },
              undefined,
              assertCurrent,
              item,
              undefined,
              renderOptions,
            );
        await this.workflow.active.get(job.id)?.promise;
        assertCurrent();
        if (job.status === "failed" && job.reviewOpening) {
          const draft = this.workflow.draft(
            owner,
            item.draftId,
            item.approvedRevision,
          );
          draft.revision++;
          try {
            patch({
              phase: "review",
              jobId: undefined,
              approvedRevision: undefined,
              error: job.error,
            });
          } catch (error) {
            draft.revision--;
            throw error;
          }
          return;
        }
        if (job.status !== "succeeded")
          throw new Error(job.error || "视频制作未完成");
        patch({ phase: job.sample ? "done" : "archiving" });
      } else {
        const artifact = await this.workflow.archiveOutput(
          userId,
          item.jobId,
          assertCurrent,
        );
        assertCurrent();
        patch({
          phase: "archived",
          artifactId: artifact.id,
          networkRetry: undefined,
          error: undefined,
        });
      }
    };
    return execute()
      .catch(async (error) => {
        if (
          generation !== this.generation ||
          controller?.signal.aborted ||
          item.phase === "canceled" ||
          (claimedPhase && item.phase !== claimedPhase)
        )
          return;
        const job = state.jobs.find((value) => value.id === item.jobId);
        const phase =
          step === "archive" || job?.status === "succeeded"
            ? job?.sample
              ? "done"
              : "archiveFailed"
            : step === "prepare" && item.draftId
              ? "review"
              : "failed";
        try {
          assertCurrent();
          // A connection refusal precedes submission. Archiving also has a durable source-revision receipt.
          const offline = [
            "ECONNREFUSED",
            "ENETUNREACH",
            "EHOSTUNREACH",
            "ENOTFOUND",
            "EAI_AGAIN",
          ].includes(error?.cause?.code || error?.code);
          const retryable =
            (step === "prepare" && offline) ||
            (step === "archive" &&
              (offline ||
                error?.name === "TimeoutError" ||
                [429, 502, 503, 504].includes(error?.status) ||
                failureKind(error) === "network"));
          const attempts =
            item.networkRetry?.step === step ? item.networkRetry.count : 0;
          if (retryable && attempts < 3) {
            patch({
              phase: step === "archive" ? "archiving" : "pending",
              error: "网络暂时不可用，等待重试",
              networkRetry: {
                step,
                count: attempts + 1,
                at: Date.now() + 5000 * 2 ** attempts,
              },
            });
            return;
          }
          patch({
            phase,
            networkRetry: undefined,
            error: reason(error),
            failureStage: step === "prepare" ? "preparing" : undefined,
            failureKind:
              step === "archive"
                ? "archive"
                : job?.failureKind ||
                  failureKind(
                    error,
                    step === "prepare" ? "preparing" : job?.stage || "render",
                  ),
          });
          if (
            (phase === "failed" && step !== "prepare") ||
            phase === "archiveFailed"
          )
            await this.workflow.releaseVideoHold(owner, item.id);
        } catch (checkpointError) {
          if (generation !== this.generation) return;
          item.phase = phase;
          item.error = reason(error);
          state.production.paused = true;
          state.production.storageError =
            "无法保存生产记录：" + reason(checkpointError);
        }
      })
      .finally(() => {
        if (step === "prepare") this.preparing.delete(item.id);
        else if (step === "render") this.renderingJobs.delete(item.id);
        else this.archiving = false;
        this.pump();
      });
  }

  stop() {
    clearTimeout(this.retryTimer);
    for (const flight of this.prefetching.values()) flight.controller.abort();
    this.prefetching.clear();
    this.prefetched.clear();
    this.failedPrefetch = undefined;
    this.slotPlan = undefined;
    this.unwatchGpu?.();
    this.unwatchGpu = undefined;
    this.slotProbe?.abort();
    this.slotProbe = undefined;
    if (!this.scope) return;
    this.generation++;
    const { owner } = this.scope;
    this.scope = undefined;
    const data = this.data(owner);
    const jobs = new Map(
      this.workflow.store(owner).jobs.map((job) => [job.id, job]),
    );
    const interrupted = data.items.filter((item) => unfinished.has(item.phase));
    for (const item of interrupted) {
      if (item.phase === "preparing") item.phase = "pending";
      if (item.phase === "running") {
        const job = jobs.get(item.jobId);
        item.phase =
          job?.status === "succeeded"
            ? job.sample
              ? "done"
              : "archiving"
            : "queued";
      }
    }
    if (interrupted.length) {
      data.paused = !!(data.manualPause || data.storageError || data.paused);
      data.interrupted = 0;
      try {
        this.workflow.persist(owner);
      } catch (error) {
        console.error(error);
      }
    }
  }
}

module.exports = { ProductionQueue };
