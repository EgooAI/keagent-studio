const { panDuration } = require("../production/shot-framing.mjs");
const {
  panoramaTiming,
  isDefaultTour,
  bundledTour,
  timedCopyPlan,
} = require("../production/panorama-sequence.mjs");
const stationViews = require("../production/station-views.cjs");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const { linkOrCopy } = require("./cas-link.cjs");
const path = require("node:path");
const crypto = require("node:crypto");
const domain = require("./domain.cjs");
const { createLocalStore } = require("./local-store.cjs");
const {
  resolveTargetCps,
  nativeRate,
  openingRate,
} = require("../production/opening-rate.mjs");
const media = require("./media.cjs");
const { packOpening } = require("./opening-source.cjs");
const previewImages = require("./preview-images.cjs");
const {
  openingCaptionText,
  openingCaptionPages,
} = require("../production/opening-caption-lines.mjs");
const music = require("./music.cjs");
const sources = require("../production/sources.cjs");
const { coverHooks } = require("../production/cover-hooks.mjs");
const templateLibrary = require("../production/templates.cjs");
const factory = require("../production/factory.cjs");
const framecraft = require("../production/framecraft.cjs");
const {
  preparePanoramaShots,
  prepareTaskPanoramas,
} = require("../production/station-projection.cjs");
const {
  renderSamples,
  attachedSamples,
} = require("../production/framecraft-samples.cjs");
const framecraftPackages = require("../production/framecraft-packages.cjs");
const spatialSource = require("../production/spatial-source.cjs");
const spatialRender = require("../production/spatial-render.cjs");
const { reviewCover } = require("../production/review-copy.cjs");
const { usesListingCoverRows } = require("../production/listing-cover-rows.mjs");
const { ProductionQueue } = require("../production/queue.cjs");
const uuid = /^[a-f0-9-]{36}$/;
const assetName = /^[a-f0-9]{64}\.(jpg|png)$/;

// Earlier ASR versions cut at 12 characters, even in the middle of a word.
function joinOpeningTails(cues) {
  if (!cues) return cues;
  const joined = [];
  for (const cue of cues) {
    const previous = joined.at(-1);
    if (
      previous &&
      /^[\p{Script=Han}]{9,12}$/u.test(previous.text) &&
      /^[\p{Script=Han}]{1,5}[，。？！、；]?$/u.test(cue.text) &&
      previous.text.length + cue.text.length > 12 &&
      cue.start >= previous.end &&
      cue.start - previous.end < 0.35
    ) {
      previous.text += cue.text;
      previous.end = cue.end;
    } else joined.push({ ...cue });
  }
  return joined;
}
function cleanOpeningCaptions(cues) {
  return cues
    ?.map((cue) => ({ ...cue, text: openingCaptionText(cue.text) }))
    .filter((cue) => cue.text);
}
const {
  projectTasks,
  operationContext,
  openingStep,
  errorDetail,
  taskContext,
  failureKind,
} = require("../observability.cjs");
const { formatUserError } = require("../user-errors.cjs");
function removeOpeningScratch(scratch) {
  // Cleanup can fail after a successful save or while reporting the original error.
  return openingStep("opening_cleanup", () =>
    fsp.rm(scratch, {
      recursive: true,
      force: true,
      maxRetries: 4,
      retryDelay: 150,
    }),
  ).catch(() => {});
}

class PanoramaWorkflow {
  constructor(root, sampleRoot, dialogs, remote, options = {}) {
    this.notifyEvent =
      typeof options === "function" ? options : options.onEvent;
    this.localStore = createLocalStore(options);
    this.root = root;
    this.sampleRoot = sampleRoot;
    this.dialogs = dialogs;
    this.remote = remote;
    this.stores = new Map();
    this.cachePins = new Set();
    this.cachePinTimes = new Map();
    this.active = new Map();
    this.releaseFlights = new Map();
    this.previews = new Set();
    this.capabilityPromise = null;
    this.sourceFlight = new Map();
    this.imageImports = new Map();
    this.openingFlights = new Map();
    this.openingReviews = new Map();
    this.openingRestores = new Map();
    this.transitionFlights = new Map();
    this.transitionSpeechFlights = new Map();
    this.calibrationFlights = new Map();
    this.vrImports = new Map();
    this.renderSlots = options.renderSlots;
    this.queue = new ProductionQueue(this);
  }
  owner(userId) {
    domain.ensure(
      typeof userId === "string" && userId,
      "请登录后使用全景工作流",
    );
    return domain.hash(userId);
  }
  directory(owner) {
    return path.join(this.root, owner);
  }
  store(owner) {
    if (this.stores.has(owner)) return this.stores.get(owner);
    const dir = this.directory(owner);
    const state = this.localStore.load(dir);
    for (const clip of Object.values(state.openingAssets ?? {})) {
      if (clip.captionLayout === 3) continue;
      for (const key of ["captions", "restoreCaptions"]) {
        const cues =
          clip.captionLayout === 2 ? clip[key] : joinOpeningTails(clip[key]);
        clip[key] = cleanOpeningCaptions(cues);
      }
      clip.captionLayout = 3;
    }
    // Older listing covers stored the reviewed reason in the property snapshot.
    for (const record of [...state.drafts, ...state.jobs]) {
      if (record.templateSnapshot?.cover?.imageSource === "listing-frame")
        record.coverReason ??= record.property.details?.saleReason;
    }
    for (const job of state.jobs) {
      if (job.status === "running") {
        job.status = "failed";
        job.failureKind = "interrupted";
        job.error = "客户端退出导致中断，可重试并复用已完成素材";
      }
      if (job.status !== "succeeded")
        job.config = domain.currentSpeechConfig(job.config);
    }
    for (const record of [
      ...state.drafts,
      ...(state.templates || []),
      ...(state.production?.items || []).filter(
        (item) =>
          !["done", "archiving", "archived", "archiveFailed"].includes(
            item.phase,
          ),
      ),
    ])
      record.config = domain.currentSpeechConfig(record.config);
    this.stores.set(owner, state);
    state.properties ??= [];
    state.imageTasks ??= [];
    state.assetMetadata ??= {};
    state.imports ??= {};
    state.templates ??= [];
    try {
      this.persist(owner);
    } catch (error) {
      this.stores.delete(owner);
      throw error;
    }
    return state;
  }
  persist(owner) {
    const changes = [];
    if (this.observability)
      projectTasks(this.stores.get(owner), (entry) => changes.push(entry));
    this.localStore.save(this.directory(owner), this.stores.get(owner));
    if (changes.length) {
      for (const entry of changes) this.observability.log(owner, entry);
      this.observability.wake(owner);
    }
    this.notifyEvent?.("production");
  }
  async close() {
    await this.localStore.close();
  }
  pinCache(file, now = Date.now()) {
    this.pruneCachePins(now);
    this.cachePins.add(file);
    this.cachePinTimes.delete(file);
    this.cachePinTimes.set(file, now);
    while (this.cachePinTimes.size > 200) {
      const oldest = this.cachePinTimes.keys().next().value;
      this.cachePinTimes.delete(oldest);
      this.cachePins.delete(oldest);
    }
  }
  pruneCachePins(now = Date.now(), ttlMs = 10 * 60_000) {
    for (const [file, at] of this.cachePinTimes) {
      if (now - at >= ttlMs) {
        this.cachePinTimes.delete(file);
        this.cachePins.delete(file);
      }
    }
  }
  url(owner, relative) {
    if (relative.startsWith("cache/"))
      this.pinCache(path.join(this.directory(owner), relative));
    return `keagent://media/${owner}/${relative}`;
  }
  vrImportStatus(owner, propertyId) {
    const job = this.vrImports.get(owner + ":" + propertyId);
    if (!job?.status) return undefined;
    const phase = job.status.phase;
    if (
      job.pending ||
      phase === "downloading" ||
      phase === "converting" ||
      phase === "saving" ||
      phase === "failed"
    )
      return { ...job.status };
    return undefined;
  }
  withPropertyCovers(userId, properties) {
    const owner = this.owner(userId);
    let imports;
    try {
      imports = this.store(owner).imports;
    } catch {
      // The cloud property list remains usable if the local store can't be read.
    }
    return properties.map((property) => {
      const scenes = imports?.[property.id]?.scenes || [];
      const photo =
        scenes.find((scene) => scene.kind === "photo") ||
        scenes.find((scene) => !scene.kind || scene.kind === "panorama");
      const image =
        photo && assetName.test(photo.asset)
          ? this.url(owner, `assets/${photo.asset}`)
          : property.images?.[0] || property.image;
      const hasPanorama =
        scenes.some(factory.isPanorama) ||
        (!!property.panoramas?.length &&
          !factory.clearedRemotePanoramas(
            imports?.[property.id],
            property.panoramas,
          ));
      const vrImport = this.vrImportStatus(owner, property.id);
      const blocked = factory.materialBlocker(
        this,
        owner,
        property.id,
        imports?.[property.id],
      );
      const importStatus =
        blocked?.importStatus ??
        (property.sample || hasPanorama ? "ready" : "incomplete");
      return {
        ...property,
        image,
        importStatus,
        ...(vrImport ? { vrImport } : {}),
      };
    });
  }
  view(owner, state) {
    return {
      ...state,
      assetMetadata: undefined,
      imports: undefined,
      production: undefined,
      factoryCatalog: undefined,
      mixMusic: undefined,
      imageTasks: state.imageTasks.map(({ id, sceneId, status, error }) => ({
        id,
        sceneId,
        status,
        error,
      })),
      drafts: state.drafts.map((d) => ({
        ...d,
        scenes: d.scenes.map((s) => ({
          ...s,
          url: this.url(owner, `assets/${s.viewAsset || s.asset}`),
          originalUrl:
            s.kind === "expanded" && assetName.test(s.sourceAsset || "")
              ? this.url(owner, `assets/${s.sourceAsset}`)
              : undefined,
        })),
      })),
      jobs: state.jobs.slice(0, 100).map((job) => ({
        ...job,
        videoUrl:
          job.status === "succeeded"
            ? this.url(owner, `jobs/${job.id}/final.mp4`)
            : undefined,
        coverUrl:
          job.status === "succeeded"
            ? this.url(owner, `jobs/${job.id}/cover.jpg`)
            : undefined,
        audioUrl: job.duration
          ? this.url(owner, `jobs/${job.id}/narration.wav`)
          : undefined,
      })),
    };
  }
  draftView(owner, draft) {
    const view = this.view(owner, { drafts: [draft], jobs: [], imageTasks: [] })
      .drafts[0];
    if (draft.config.openingVideo && draft.segments.length) {
      const auto = this.reviewPacing(owner, draft, "auto");
      view.automaticNarration = {
        rate: auto.rate,
        matched:
          auto.rate === draft.config.rate &&
          auto.pace?.targetCps === draft.config.pace?.targetCps,
      };
    }
    return view;
  }
  reviewPacing(owner, draft, selection) {
    const c = draft.config;
    domain.ensure(
      c.openingVideo && draft.segments.length,
      "当前任务没有开场与后段配音",
    );
    if (selection === undefined) return { rate: c.rate, pace: c.pace };
    if (selection === "auto") {
      const state = this.store(owner);
      const clip =
        state.openingAssets?.[c.openingVideo] ??
        state.openingVideos?.find((v) => v.id === c.openingVideo);
      if (c.pace) {
        const targetCps = resolveTargetCps(
          c.openingCaptions,
          clip?.speechTiming,
          clip?.timedPhrases,
        );
        return {
          rate: nativeRate(targetCps, c.pace.baseCps),
          pace: { ...c.pace, targetCps },
        };
      }
      const matched =
        c.language === "zh-CN" ? openingRate(c.openingCaptions) : undefined;
      return {
        rate: matched ?? draft.templateSnapshot?.production?.config?.rate ?? 1,
      };
    }
    domain.ensure(
      Number.isFinite(selection) && selection >= 0.5 && selection <= 2,
      "后段配音语速超出范围",
    );
    return {
      rate: selection,
      ...(c.pace && {
        pace: { ...c.pace, targetCps: c.pace.baseCps * selection },
      }),
    };
  }
  jobView(owner, job) {
    return this.view(owner, { drafts: [], jobs: [job], imageTasks: [] })
      .jobs[0];
  }
  async capabilities(mode, catalogVersion, signal) {
    this.capabilityPromise ??= media
      .capabilities(path.join(this.root, "runtime"))
      .catch((error) => {
        this.capabilityPromise = null;
        throw error;
      });
    const [local, desktopConfig] = await Promise.all([
      this.capabilityPromise,
      this.desktopConfig?.(),
    ]);
    const cloud = this.remote
      ? await this.remote(
          "capabilities",
          mode === "runtime"
            ? { runtimeOnly: true }
            : mode === true
              ? {
                  summary: true,
                  openingRecipe: true,
                  bundleCatalog: true,
                  catalogVersion,
                }
              : mode
                ? { ...mode, openingRecipe: true }
                : {},
          signal,
        )
      : {};
    return {
      ...local,
      ...(Array.isArray(cloud.framecraftPackages)
        ? {
            framecraftPackages: cloud.framecraftPackages.filter(
              (row) => row && (!row.kind || row.kind === "pack"),
            ),
          }
        : {}),
      ...(cloud.library ? { library: cloud.library } : {}),
      ...(cloud.catalogVersion ? { catalogVersion: cloud.catalogVersion } : {}),
      templates:
        mode === true || mode === "runtime"
          ? cloud.templates || []
          : (cloud.templates || []).map((template) => ({
              ...template,
              opening: template.production.config.openingTemplate,
              scene: template.production.config.sceneTemplate,
              closing: template.production.config.closingTemplate,
            })),
      catalogRefreshSeconds: desktopConfig?.catalogRefreshSeconds ?? 60,
      defaultConfig: {
        ...domain.defaultConfig,
        ...desktopConfig?.renderDefaults,
      },
      ai: !!cloud.ai,
      bailianTts: !!cloud.bailianTts,
      minimaxOpening: !!cloud.minimaxOpening,
      managedVoices: !!cloud.managedVoices,
      beike: !!cloud.beike,
    };
  }
  async importFile(owner, file, room, kind = "panorama") {
    const stat = await fsp.stat(file);
    domain.ensure(
      stat.isFile() && stat.size <= 50 * 1024 * 1024 && stat.size > 32,
      "图片需小于 50 MB",
    );
    return this.importBytes(owner, await fsp.readFile(file), room, kind);
  }
  async importOpeningClip(
    owner,
    state,
    assertCurrent,
    saveToLibrary,
    seconds,
    selectedFile,
    sourceClip,
  ) {
    const file = selectedFile ?? (await this.dialogs.openIntro());
    assertCurrent();
    if (!file) return null;
    const maxBytes = 50 * 1024 * 1024;
    const ext = path.extname(file).toLowerCase();
    const stat = await fsp.stat(file);
    domain.ensure(
      [".mp4", ".mov", ".mkv"].includes(ext) &&
        stat.isFile() &&
        stat.size > 0 &&
        stat.size <= maxBytes,
      "请选择 50 MB 以内的 MP4、MOV 或 MKV 视频",
    );
    domain.ensure(
      seconds === undefined ||
        (Number.isFinite(seconds) && seconds >= 2 && seconds <= 30),
      "截取时长需为 2–30 秒且不超过原视频长度",
    );
    const scratch = await fsp.mkdtemp(
      path.join(require("node:os").tmpdir(), "keagent-intro-"),
    );
    let waiting = false;
    try {
      const signal = AbortSignal.timeout(120000);
      const snapshot = path.join(scratch, "source" + ext);
      await fsp.copyFile(file, snapshot);
      domain.ensure(
        (await fsp.stat(snapshot)).size <= maxBytes,
        "视频文件超过 50 MB",
      );
      const prepared = await media.prepareOpening(
        snapshot,
        scratch,
        signal,
        seconds,
      );
      assertCurrent();
      const name =
        sourceClip?.name ??
        (seconds === undefined
          ? path.basename(file)
          : path.basename(file, ext) + `-前${seconds}秒.mp4`);
      const entry = {
        ...prepared,
        original: snapshot,
        edited: seconds !== undefined || !!prepared.issue,
        name,
        owner,
        saveToLibrary,
        scratch,
        sourceId: sourceClip?.id,
      };
      if (!prepared.issue) {
        if (sourceClip) return this.openingView(owner, state, sourceClip);
        return await this.storePreparedOpening(state, entry, assertCurrent);
      }
      const token = crypto.randomUUID();
      entry.timer = setTimeout(
        () => this.discardOpeningReview(token),
        20 * 60_000,
      );
      entry.timer.unref();
      this.openingReviews.set(token, entry);
      waiting = true;
      return {
        review: {
          ...prepared.issue,
          token,
          duration: prepared.duration,
          url: this.url(owner, `opening-review/${token}.mp4`),
          ...(prepared.trimmed && {
            trimUrl: this.url(owner, `opening-review/${token}/trim.mp4`),
          }),
        },
      };
    } finally {
      if (!waiting) await removeOpeningScratch(scratch);
    }
  }
  discardOpeningReview(token) {
    const entry = this.openingReviews.get(token);
    if (!entry || entry.saving) return;
    clearTimeout(entry.timer);
    this.openingReviews.delete(token);
    return removeOpeningScratch(entry.scratch);
  }
  async finishOpeningReview(owner, state, input, assertCurrent) {
    const entry = this.openingReviews.get(input.token);
    domain.ensure(entry?.owner === owner, "开场试听已结束，请重新选择视频");
    if (entry.saving) return entry.saving;
    if (input.choice === "cancel") {
      await this.discardOpeningReview(input.token);
      return null;
    }
    const issue = entry.issue;
    domain.ensure(
      issue.kind === "damaged"
        ? input.choice === "recover"
        : (input.choice === "keep" && issue.canKeep) ||
            (input.choice === "trim" && entry.trimmed),
      "请选择可用的开场处理方式",
    );
    entry.saving = (async () => {
      let { file, duration, name } = entry;
      if (input.choice === "trim") ({ file, duration } = entry.trimmed);
      if (entry.sourceId || issue.kind === "damaged") {
        const label = {
          recover: "可播放片段",
          keep: "保留尾音",
          trim: "按画面裁齐",
        }[input.choice];
        name = path.parse(name).name + "-" + label + ".mp4";
      }
      return this.storePreparedOpening(
        state,
        { ...entry, file, duration, name },
        assertCurrent,
      );
    })();
    try {
      return await entry.saving;
    } finally {
      entry.saving = undefined;
      await this.discardOpeningReview(input.token);
    }
  }
  async storePreparedOpening(
    state,
    {
      owner,
      file,
      original,
      videoEnd,
      edited,
      scratch,
      name,
      duration,
      saveToLibrary,
      sourceId,
    },
    assertCurrent,
  ) {
    // Keep original video packets as the durable asset. The reviewed H.264
    // version is a local playback cache and never feeds the final encoder.
    const master =
      original === file
        ? file
        : await openingStep("opening_pack", () =>
            packOpening(
              original,
              file,
              duration,
              videoEnd,
              edited,
              scratch,
              AbortSignal.timeout(120000),
            ),
          );
    const id = await openingStep("opening_store_media", async () => {
      if ((await fsp.stat(master)).size > 50 * 1024 * 1024)
        throw Object.assign(Error("转换后的开场视频超过 50 MB，请缩短片段"), {
          code: "opening_size_limit",
        });
      const bytes = await fsp.readFile(master);
      const directory = path.join(this.directory(owner), "opening");
      await fsp.mkdir(directory, { recursive: true });
      const hash = domain.hash(bytes);
      const temp = path.join(directory, `${crypto.randomUUID()}.part.mp4`);
      const target = path.join(directory, `${hash}.mp4`);
      try {
        await fsp.writeFile(temp, bytes, { flag: "wx" });
        const existing = await fsp.readFile(target).catch((e) => {
          if (e.code !== "ENOENT") throw e;
        });
        assertCurrent();
        if (!existing?.equals(bytes)) await fsp.rename(temp, target);
        return hash;
      } finally {
        await fsp.rm(temp, { force: true });
      }
    });
    if (master !== file)
      await openingStep("opening_store_preview", async () => {
        const cache = path.join(
          this.directory(owner),
          "cache",
          "opening-video-v2",
        );
        await fsp.mkdir(cache, { recursive: true });
        const pending = path.join(cache, crypto.randomUUID() + ".part.mp4");
        try {
          await linkOrCopy(file, pending);
          await fsp.rename(pending, path.join(cache, id + ".mp4"));
        } finally {
          await fsp.rm(pending, { force: true });
        }
      });
    return openingStep("opening_store_index", () => {
      assertCurrent();
      const assets = state.openingAssets;
      const videos = state.openingVideos;
      const savedName =
        sourceId && videos?.find((video) => video.id === id)?.name;
      const clip = { id, name: savedName || name.slice(-120), duration };
      const oldCues = assets?.[sourceId]?.captions;
      const captions = oldCues
        ?.filter((cue) => cue.start < duration)
        .map((cue) => ({ ...cue, end: Math.min(cue.end, duration) }));
      state.openingAssets = {
        ...assets,
        [id]: {
          ...(captions && { captions }),
          ...assets?.[id],
          ...clip,
          captionLayout: 3,
        },
      };
      if (saveToLibrary) {
        state.openingVideos = [
          ...(videos ?? []).filter((video) => video.id !== id),
          clip,
        ];
      }
      try {
        this.persist(owner);
      } catch (e) {
        state.openingAssets = assets;
        state.openingVideos = videos;
        throw e;
      }
      return this.openingView(owner, state, clip);
    });
  }
  openingView(owner, state, clip) {
    return {
      ...clip,
      ...(state.openingAssets?.[clip.id]?.captions && {
        captions: state.openingAssets[clip.id].captions,
        ...(!state.openingAssets[clip.id].timedPhrases && {
          needsWordTiming: true,
        }),
      }),
      url: this.openingVideoURL(owner, clip.id),
    };
  }
  saveOpeningAsset(owner, state, clip) {
    const assets = (state.openingAssets ??= {});
    const previous = assets[clip.id];
    assets[clip.id] = { ...clip, captionLayout: 3 };
    try {
      this.persist(owner);
    } catch (error) {
      if (previous) assets[clip.id] = previous;
      else delete assets[clip.id];
      throw error;
    }
  }
  async openingCaptionAction(owner, state, method, input, assertCurrent) {
    const file = await this.readyOpeningFile(owner, input.id);
    const clip =
      state.openingAssets?.[input.id] ??
      state.openingVideos?.find((v) => v.id === input.id);
    domain.ensure(clip, "开场视频不存在，请重新导入");
    if (method === "opening-video-save") {
      this.saveOpeningVideos(owner, state, [
        ...(state.openingVideos || []).filter((v) => v.id !== clip.id),
        { id: clip.id, name: clip.name, duration: clip.duration },
      ]);
      return null;
    }
    if (method === "opening-captions-save") {
      domain.ensure(
        domain.hash(clip.captions ?? null) ===
          domain.hash(input.previous ?? null),
        "字幕已更新，请重新打开核对",
      );
      const texts = input.texts;
      domain.ensure(
        Array.isArray(texts) &&
          (!texts.length || texts.length === clip.captions?.length),
        "字幕条数已变化，请重新打开核对",
      );
      const captions = texts.map((value, index) => ({
        ...clip.captions[index],
        text: domain.text(
          typeof value === "string" ? openingCaptionText(value) : value,
          "开场字幕",
          100,
        ),
      }));
      const restoreCaptions = clip.captions?.length
        ? clip.captions
        : clip.restoreCaptions;
      this.saveOpeningAsset(owner, state, {
        ...clip,
        captions,
        restoreCaptions: captions.length ? undefined : restoreCaptions,
      });
      return captions;
    }
    const regroup = input.regroup === true;
    if (regroup) {
      domain.ensure(
        domain.hash(clip.captions ?? null) ===
          domain.hash(input.previous ?? null),
        "字幕已更新，请重新打开核对",
      );
      if (clip.timedPhrases) return clip.captions;
    }
    if (!regroup && clip.captions && !(input.retry && !clip.captions.length))
      return clip.captions;
    if (input.retry && clip.restoreCaptions?.length) {
      const captions = clip.restoreCaptions;
      this.saveOpeningAsset(owner, state, {
        ...clip,
        captions,
        restoreCaptions: undefined,
      });
      return captions;
    }
    const pending = this.openingFlights.get(file);
    if (pending) return pending;
    const run = (async () => {
      const signal = AbortSignal.timeout(65000);
      const cache = path.join(this.directory(owner), "cache");
      await fsp.mkdir(cache, { recursive: true });
      const info = await media.probe(file, cache, signal, "mov");
      let captions = [];
      let timedPhrases,
        speechTiming = clip.speechTiming;
      if (info.streams.some((s) => s.codec_type === "audio")) {
        const { audio } = await media.openingAudio(
          file,
          clip.id,
          cache,
          signal,
        );
        speechTiming ??= await media
          .speechTiming(audio, cache, signal)
          .catch(() => undefined);
        const wav = await fsp.readFile(path.join(cache, audio));
        assertCurrent();
        const response = await this.remote(
          "opening-asr",
          { audio: wav.toString("base64"), wordTiming: true },
          signal,
        );
        if (Array.isArray(response)) {
          domain.ensure(!regroup, "本地服务尚未支持逐词识别，请更新服务后重试");
          captions = cleanOpeningCaptions(
            domain.openingCaptions(response, clip.duration),
          );
        } else {
          timedPhrases = response?.phrases;
          captions = domain.openingCaptions(
            openingCaptionPages(timedPhrases, clip.duration),
            clip.duration,
          );
        }
      }
      assertCurrent();
      const current = state.openingAssets?.[clip.id] ?? clip;
      if (current.captions !== clip.captions) {
        domain.ensure(!regroup, "字幕已更新，请重新打开核对");
        return current.captions;
      }
      domain.ensure(
        !regroup || captions.length,
        "未识别到原声，已保留现有字幕",
      );
      this.saveOpeningAsset(owner, state, {
        ...current,
        captions,
        timedPhrases,
        speechTiming,
      });
      return captions;
    })();
    this.openingFlights.set(file, run);
    try {
      return await run;
    } finally {
      this.openingFlights.delete(file);
    }
  }
  async voiceCalibration(owner, voice, personal, signal) {
    const {
      calibrationText,
      defaultShortTourCps,
      speechCharacters,
    } = require("../production/opening-rate.mjs");
    const state = this.store(owner);
    const speaker = voice.paceIdentity || voice.id;
    const key = domain.hash(["pace-v2", voice.id, personal, speaker]);
    const cached = state.voiceCalibrations?.[key];
    if (cached?.baseCps >= 2 && cached.baseCps <= 7) return cached;
    const flightKey = owner + ":" + key;
    if (!this.calibrationFlights.has(flightKey)) {
      const measure = (async () => {
        const cache = path.join(this.directory(owner), "cache");
        await fsp.mkdir(cache, { recursive: true });
        const file = path.join(cache, `calibration-${key}.wav`);
        const response = await this.remote(
          personal ? "calibrate-personal" : "calibrate-public",
          { id: voice.id },
          signal,
        );
        domain.ensure(
          typeof response?.audio === "string" &&
            response.audio.length < 8000000,
          "音色标定试听无效",
        );
        await fsp.writeFile(file, Buffer.from(response.audio, "base64"));
        try {
          const t = await media.speechTiming(file, cache, signal);
          domain.ensure(
            t.voicedSeconds >= 1 && t.voicedSeconds <= 25,
            "音色标定发声时长无效",
          );
          const baseCps = Math.min(
            7,
            Math.max(2, speechCharacters(calibrationText) / t.voicedSeconds),
          );
          const record = {
            baseCps,
            measuredAt: new Date().toISOString(),
            speaker,
          };
          (state.voiceCalibrations ??= {})[key] = record;
          this.persist(owner);
          return record;
        } finally {
          await fsp.rm(file, { force: true });
        }
      })().finally(() => this.calibrationFlights.delete(flightKey));
      this.calibrationFlights.set(flightKey, measure);
    }
    try {
      return await this.calibrationFlights.get(flightKey);
    } catch {
      signal?.throwIfAborted();
      return { baseCps: defaultShortTourCps, speaker, fallback: true };
    }
  }
  async openingPace(
    owner,
    openingId,
    captions,
    voice,
    personal,
    preset,
    manual,
    signal,
  ) {
    const {
      resolveTargetCps,
      nativeRate,
      paceMultiplier,
    } = require("../production/opening-rate.mjs");
    const factor = paceMultiplier(preset);
    const state = this.store(owner),
      clip =
        state.openingAssets?.[openingId] ??
        state.openingVideos?.find((v) => v.id === openingId);
    let timing = clip?.speechTiming;
    if (!timing && clip && !clip.timedPhrases?.length) {
      const cache = path.join(this.directory(owner), "cache");
      await fsp.mkdir(cache, { recursive: true });
      try {
        const file = await this.readyOpeningFile(owner, openingId);
        timing = await media.speechTiming(file, cache, signal);
        this.saveOpeningAsset(owner, state, {
          ...(state.openingAssets?.[openingId] ?? clip),
          speechTiming: timing,
        });
      } catch {
        signal?.throwIfAborted();
      }
    }
    const { baseCps, speaker } = await this.voiceCalibration(
      owner,
      voice,
      personal,
      signal,
    );
    const targetCps =
      manual === undefined
        ? resolveTargetCps(captions, timing, clip?.timedPhrases) * factor
        : baseCps * manual;
    return {
      rate: manual ?? nativeRate(targetCps, baseCps),
      pace: { baseCps, speaker, targetCps },
    };
  }
  saveOpeningVideos(owner, state, videos) {
    const previous = state.openingVideos;
    state.openingVideos = videos;
    try {
      this.persist(owner);
    } catch (error) {
      state.openingVideos = previous;
      throw error;
    }
  }
  async musicTracks(owner, state, refresh = false) {
    await Promise.all(
      music.builtIns.map((track) => this.resolveMusic(owner, track.id)),
    );
    return [
      ...music.builtIns.map((track) => ({ ...track, builtin: true })),
      ...(this.publicMusic ? await this.publicMusic.list(owner, refresh) : []),
      ...(state.musicTracks ?? []),
    ].map((track) => ({ ...track, url: this.url(owner, `music/${track.id}`) }));
  }
  async resolveMusic(owner, id) {
    if (music.publicID.test(id)) {
      domain.ensure(this.publicMusic, "请连接背景音乐库后重试");
      return this.publicMusic.resolve(owner, id);
    }
    if (!music.builtIns.some((track) => track.id === id))
      await this.ensureCloudFile?.(owner, "music", id);
    return music.resolve(this.root, this.directory(owner), id);
  }
  async batchMusic(owner, id) {
    if (music.publicID.test(id)) {
      const tracks = await this.publicMusic?.list(owner, true);
      domain.ensure(
        tracks?.some((track) => track.id === id),
        "所选云端背景音乐已下架，请重新选择",
      );
      await this.resolveMusic(owner, id);
      return;
    }
    domain.ensure(
      music.builtIns.some((track) => track.id === id) ||
        this.store(owner).musicTracks?.some((track) => track.id === id),
      "所选背景音乐已移除，请重新选择",
    );
    await this.resolveMusic(owner, id);
  }
  saveMusicTracks(owner, state, tracks) {
    const previous = state.musicTracks;
    state.musicTracks = tracks;
    try {
      this.persist(owner);
    } catch (error) {
      state.musicTracks = previous;
      throw error;
    }
  }
  openingVideoURL(owner, id) {
    return this.url(owner, `opening/${id}.mp4`);
  }
  async readSavedOpening(owner, id, read) {
    const file = this.openingVideoFile(owner, id);
    await this.ensureCloudFile?.(owner, "opening", id);
    let result, failure;
    try {
      result = await read(file);
      if (result?.issue?.kind !== "damaged") return result;
    } catch (error) {
      failure = error;
    }
    const backup = this.store(owner).cloudLibrary?.["opening:" + id];
    if (backup?.revision && !backup.deleted && this.restoreOpeningCopy) {
      let restore = this.openingRestores.get(file);
      if (!restore) {
        restore = (async () => {
          const bytes = await fsp.readFile(file).catch((error) => {
            if (error.code !== "ENOENT") throw error;
          });
          if (bytes && domain.hash(bytes) === id) return false;
          return this.restoreOpeningCopy(owner, id);
        })();
        this.openingRestores.set(file, restore);
      }
      try {
        if (await restore.catch(() => false)) return await read(file);
      } finally {
        if (this.openingRestores.get(file) === restore)
          this.openingRestores.delete(file);
      }
    }
    if (failure?.code === "ENOENT")
      throw Error("本机找不到这个开场视频，请重新导入完整原片");
    if (failure) throw failure;
    return result;
  }
  async readyOpeningFile(owner, id) {
    const file = await this.readSavedOpening(owner, id, media.playableIntro);
    if (file.startsWith(path.join(this.directory(owner), "cache") + path.sep))
      this.pinCache(file);
    return file;
  }
  openingVideoFile(owner, id) {
    domain.ensure(
      typeof id === "string" && /^[a-f0-9]{64}$/.test(id),
      "开场视频引用无效",
    );
    return path.join(this.directory(owner), "opening", `${id}.mp4`);
  }
  async importBytes(owner, data, room, kind = "panorama") {
    domain.ensure(
      ["panorama", "photo", "reference"].includes(kind),
      "图片类型无效",
    );
    domain.ensure(
      data.length > 32 && data.length <= 50 * 1024 * 1024,
      "图片需小于50MB",
    );
    const jpeg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    const png = data
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    domain.ensure(jpeg || png, "仅支持 JPEG / PNG 图片");
    const asset = `${domain.hash(data)}.${jpeg ? "jpg" : "png"}`;
    const target = path.join(this.directory(owner), "assets");
    await fsp.mkdir(target, { recursive: true });
    const temp = path.join(target, crypto.randomUUID() + path.extname(asset));
    let stream;
    try {
      await fsp.writeFile(temp, data, { mode: 0o600, flag: "wx" });
      const info = await media.probe(temp, target);
      stream = info.streams[0];
      const minSide = kind === "reference" ? 128 : 512;
      domain.ensure(
        stream &&
          ["mjpeg", "png"].includes(stream.codec_name) &&
          stream.width >= minSide &&
          stream.height >= minSide &&
          stream.width <= 16384 &&
          stream.height <= 16384 &&
          (kind !== "panorama" ||
            (stream.width === stream.height * 2 && stream.width >= 2048)),
        "全景图需为2:1且宽度至少2048像素；普通照片短边至少512像素，参考图至少128像素",
      );
      await previewImages.verifyImage(temp, undefined, media.run);
      await fsp.rename(temp, path.join(target, asset));
    } finally {
      await fsp.rm(temp, { force: true });
    }
    const state = this.store(owner);
    const entry = (state.assetMetadata[asset] ??= { kinds: [] });
    Object.assign(entry, {
      width: stream.width,
      height: stream.height,
      byteSize: data.length,
    });
    if (!entry.kinds.includes(kind)) entry.kinds.push(kind);
    this.persist(owner);
    return {
      kind,
      ...(kind === "panorama" && { category: "panorama" }),
      id: crypto.randomUUID(),
      asset,
      room,
      description: "",
      yaw: 0,
      width: stream.width,
      height: stream.height,
      url: this.url(owner, `assets/${asset}`),
    };
  }
  scenes(owner, input) {
    domain.ensure(
      Array.isArray(input) && input.length >= 2 && input.length <= 64,
      "每条视频请选择 2–64 张 VR 全景图",
    );
    const seen = new Set();
    return input.map((s) => {
      domain.ensure(uuid.test(s.id) && !seen.has(s.id), "空间 ID 无效或重复");
      seen.add(s.id);
      const kind = s.kind || "panorama";
      const metadata = this.store(owner).assetMetadata[s.asset];
      domain.ensure(
        kind !== "panorama" || !metadata?.kinds.includes("expanded"),
        "AI扩图结果不能作为真实全景图使用",
      );
      domain.ensure(
        kind === "panorama" &&
          (!metadata || metadata.kinds.includes("panorama") || s.spatial),
        "视频制作仅支持原始 VR 全景图，请到房源详情补充素材后重新生成文案",
      );
      domain.ensure(
        assetName.test(s.asset) &&
          fs.existsSync(path.join(this.directory(owner), "assets", s.asset)),
        `${s.room || "所选机位"}：全景原图不存在，请重新获取素材`,
      );
      domain.ensure(
        typeof s.yaw === "number" &&
          Number.isFinite(s.yaw) &&
          Math.abs(s.yaw) <= 180,
        "初始视角应为 -180° 到 180°",
      );
      if (s.pitch !== undefined)
        domain.ensure(
          Number.isFinite(s.pitch) && Math.abs(s.pitch) <= 18,
          "取景俯仰角无效",
        );
      if (s.cubeFaces)
        domain.ensure(
          require("../production/station-projection.cjs").faces.every(
            (f) =>
              assetName.test(s.cubeFaces[f]) &&
              fs.existsSync(
                path.join(this.directory(owner), "assets", s.cubeFaces[f]),
              ),
          ),
          `${s.room || "所选机位"}：机位六面图已失效，请重新获取素材`,
        );
      if (s.viewAsset)
        domain.ensure(
          assetName.test(s.viewAsset) &&
            fs.existsSync(
              path.join(this.directory(owner), "assets", s.viewAsset),
            ),
          "所选方向图不存在，请重新选图",
        );
      return {
        ...(s.cubeFaces ? { cubeFaces: s.cubeFaces } : {}),
        ...(s.framing ? { framing: s.framing } : {}),
        ...(s.pitch !== undefined || s.framing ? { pitch: s.pitch ?? 0 } : {}),
        ...(s.viewAsset ? { viewAsset: s.viewAsset } : {}),
        kind,
        id: s.id,
        asset: s.asset,
        room: domain.text(s.room, "空间名称", 80),
        description: domain.optionalText(s.description, "空间说明", 1500),
        yaw: s.yaw,
        direction:
          s.direction === undefined
            ? undefined
            : (domain.ensure([1, -1].includes(s.direction), "空间镜头方向无效"),
              s.direction),
        ...(s.spatial
          ? {
              spatial: spatialSource.validateSpatialScene(
                this.directory(owner),
                s,
              ),
            }
          : {}),
      };
    });
  }
  async sample(owner) {
    const manifest = JSON.parse(
      await fsp.readFile(path.join(this.sampleRoot, "manifest.json"), "utf8"),
    );
    const scenes = [];
    for (const asset of manifest.assets) {
      domain.ensure(/^[a-z0-9_]+\.jpg$/.test(asset.file), "测试素材文件名无效");
      const file = path.join(this.sampleRoot, asset.file);
      domain.ensure(
        crypto
          .createHash("md5")
          .update(await fsp.readFile(file))
          .digest("hex") === asset.md5,
        "测试素材校验失败",
      );
      scenes.push({
        ...(await this.importFile(owner, file, asset.name)),
        description: asset.narration.join(""),
        yaw: asset.yawStart,
      });
    }
    return {
      property: {
        id: "panorama-cc0-sample",
        title: "全景工作流测试",
        description: manifest.purpose,
        areaSqm: 0,
        priceCents: 0,
        layout: "",
        sellingPoints: [],
        sample: true,
      },
      scenes,
    };
  }
  async loadSample(owner, assertCurrent = () => {}) {
    const state = this.store(owner);
    if (state.imports["panorama-cc0-sample"])
      return state.imports["panorama-cc0-sample"];
    const sample = await this.sample(owner);
    assertCurrent();
    state.imports["panorama-cc0-sample"] = {
      ...sample,
      materialMode: "panorama",
    };
    this.persist(owner);
    return state.imports["panorama-cc0-sample"];
  }
  draft(owner, id, revision) {
    const draft = this.store(owner).drafts.find((d) => d.id === id);
    domain.ensure(
      draft && draft.revision === revision,
      "草稿已更新，请刷新后重试",
    );
    return draft;
  }
  async handle(
    userId,
    method,
    input = {},
    property,
    assertCurrent = () => {},
    productionItem,
    selectedFiles,
    renderOptions,
  ) {
    assertCurrent();
    domain.ensure(!this.cloudCleanup, "正在释放本机空间，请稍后重试");
    const owner = this.owner(userId);
    const state = this.store(owner);
    if (method.startsWith("factory-"))
      return this.queue.handle(
        userId,
        owner,
        method.slice(8),
        input,
        assertCurrent,
      );
    if (method.startsWith("framecraft-"))
      return this.handleFrameCraft(
        owner,
        method.slice(11),
        input,
        selectedFiles,
        assertCurrent,
      );
    if (method === "template-save") {
      const result = templateLibrary.save(state, input);
      this.persist(owner);
      return result;
    }
    if (method === "property-image-progress") {
      return Object.fromEntries(this.imageImports.get(owner) || []);
    }
    if (method === "property-vr-status") {
      const status = this.vrImports.get(owner + ":" + input.propertyId)?.status;
      const saved = state.imports[input.propertyId];
      if (
        (!status || status.phase === "succeeded") &&
        factory.partialGallery(saved)
      )
        return {
          phase: "failed",
          completed: saved.vrGallery.count,
          total: saved.vrGallery.expectedCount,
          error: "全景图未获取完整，请重新获取",
          notice: `已保存 ${saved.vrGallery.count}/${saved.vrGallery.expectedCount} 个完整拍摄点，请重新获取后再制作视频。`,
        };
      const notice = state.imports[input.propertyId]?.vrGallery?.notice;
      const count =
        state.imports[input.propertyId]?.vrGallery?.count ??
        (input.includeExisting
          ? state.imports[input.propertyId]?.scenes?.filter(factory.isPanorama)
              .length
          : 0);
      return (
        status ??
        (count || notice
          ? {
              phase: "succeeded",
              completed: count,
              total: count,
              ...(notice ? { notice } : {}),
            }
          : null)
      );
    }
    if (method === "property-vr-import")
      return this.importVr(owner, property, input, assertCurrent);
    if (sources.methods.has(method)) {
      const flightKey = [
        "property-floorplans",
        "property-beike-images",
      ].includes(method)
        ? `${owner}:listing-images:${input.propertyId}`
        : `${owner}:${method}`;
      domain.ensure(
        !this.sourceFlight.has(flightKey),
        "素材操作处理中，请稍候",
      );
      const pending = sources.handle(
        this,
        owner,
        method,
        input,
        assertCurrent,
        undefined,
        property,
      );
      this.sourceFlight.set(flightKey, pending);
      try {
        return await pending;
      } finally {
        this.sourceFlight.delete(flightKey);
      }
    }
    if (method === "completed-outputs")
      return state.jobs
        .filter((job) => job.status === "succeeded")
        .map((job) => ({
          taskId: job.id,
          revision: job.draftRevision,
          propertyId: job.property.id,
        }));
    if (method === "state") return this.view(owner, state);
    if (method === "music-tracks")
      return this.musicTracks(owner, state, input.refresh === true);
    if (method === "music-categories") return music.categories(state);
    if (method === "music-category-change") {
      const { action, previous } = input;
      const categories = music.categories(state);
      domain.ensure(
        ["create", "rename", "remove"].includes(action),
        "合集操作无效",
      );
      if (action !== "create")
        domain.ensure(categories.includes(previous), "合集不存在");
      const name =
        action !== "remove"
          ? domain.text(input.name, "合集名称", 30)
          : undefined;
      if (name)
        domain.ensure(
          !["全部", "未分类", "内置音乐", ...categories].includes(name),
          "合集名称已使用",
        );
      const oldCategories = state.musicCategories;
      const oldChanges = state.musicCategoryChanges;
      state.musicCategories = categories.filter(
        (c) => action === "create" || c !== previous,
      );
      if (name) state.musicCategories.push(name);
      state.musicCategoryChanges = [
        ...(oldChanges || []),
        { remove: action === "create" ? undefined : previous, add: name },
      ];
      try {
        this.saveMusicTracks(
          owner,
          state,
          (state.musicTracks ?? []).map((track) =>
            action !== "create" && track.category === previous
              ? { ...track, category: name }
              : track,
          ),
        );
      } catch (e) {
        state.musicCategories = oldCategories;
        state.musicCategoryChanges = oldChanges;
        throw e;
      }
      return null;
    }
    if (method === "music-import") {
      const source = selectedFiles ?? (await this.dialogs.openMusic());
      assertCurrent();
      const result = { imported: [], skipped: 0, failed: [] };
      const pending = [];
      for (const file of Array.isArray(source)
        ? source
        : source
          ? [source]
          : []) {
        try {
          pending.push(
            await music.importTrack(
              this.root,
              this.directory(owner),
              file,
              assertCurrent,
            ),
          );
        } catch (error) {
          assertCurrent();
          if (typeof source === "string") throw error;
          result.failed.push({
            file: path.basename(file),
            reason: error.message,
          });
        }
      }
      assertCurrent();
      if (input.category)
        domain.ensure(
          music.categories(state).includes(input.category),
          "所选合集已变更，请重试",
        );
      const tracks = state.musicTracks ?? [];
      const ids = new Set(tracks.map((track) => track.id));
      for (const track of pending) {
        if (ids.has(track.id)) result.skipped++;
        else {
          ids.add(track.id);
          result.imported.push(
            input.category ? { ...track, category: input.category } : track,
          );
        }
      }
      if (result.imported.length)
        this.saveMusicTracks(owner, state, [...tracks, ...result.imported]);
      if (typeof source === "string")
        return tracks.find((track) => track.id === pending[0].id) ?? pending[0];
      return result;
    }
    if (method === "music-rename" || method === "music-remove") {
      if (method === "music-rename" && input.category)
        domain.ensure(
          music.categories(state).includes(input.category),
          "所选合集不存在",
        );
      const tracks = state.musicTracks ?? [];
      domain.ensure(
        tracks.some((track) => track.id === input.id),
        "本机音乐不存在",
      );
      this.saveMusicTracks(
        owner,
        state,
        method === "music-remove"
          ? // shortcut: retain removed files for task retries until local media cleanup is available.
            tracks.filter((track) => track.id !== input.id)
          : tracks.map((track) =>
              track.id === input.id
                ? {
                    ...track,
                    name: domain.text(input.name, "曲目名称", 80),
                    ...(Object.hasOwn(input, "category") && {
                      category: input.category || undefined,
                    }),
                  }
                : track,
            ),
      );
      return null;
    }
    if (method === "opening-clip-import")
      return this.importOpeningClip(
        owner,
        state,
        assertCurrent,
        input.saveToLibrary === true,
        input.seconds,
        selectedFiles?.[0],
      );
    if (method === "opening-review-finish")
      return this.finishOpeningReview(owner, state, input, assertCurrent);
    if (method === "opening-clip-layout") {
      const { info } = await this.readSavedOpening(
        owner,
        input.id,
        media.storedOpening,
      );
      const video = info.streams.find(
        (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
      );
      domain.ensure(video, "开场视频缺少画面轨");
      const [w, h] = (video.display_aspect_ratio || "").split(":").map(Number);
      const ratio = w > 0 && h > 0 ? w / h : video.width / video.height;
      const rotation =
        video.side_data_list?.find((side) => side.rotation !== undefined)
          ?.rotation || 0;
      return {
        landscape: (Math.abs(rotation) % 180 === 90 ? 1 / ratio : ratio) > 1,
      };
    }
    if (method === "opening-clip-health" || method === "opening-clip-repair") {
      const saved = state.openingVideos?.find((item) => item.id === input.id);
      const clip = state.openingAssets?.[input.id] ?? saved;
      domain.ensure(clip, "找不到这个开场视频");
      const { issue } = await this.readSavedOpening(
        owner,
        clip.id,
        media.storedOpening,
      );
      assertCurrent();
      if (method === "opening-clip-health") return issue ?? null;
      if (!issue) return this.openingView(owner, state, saved ?? clip);
      return this.importOpeningClip(
        owner,
        state,
        assertCurrent,
        !!saved,
        undefined,
        this.openingVideoFile(owner, clip.id),
        saved ?? clip,
      );
    }
    if (method === "opening-original-export") {
      const clip = state.openingVideos?.find((item) => item.id === input.id);
      domain.ensure(clip, "请先选择已保存的开场视频");
      const file = await this.readyOpeningFile(owner, clip.id);
      const cache = path.join(this.directory(owner), "cache");
      await fsp.mkdir(cache, { recursive: true });
      const signal = AbortSignal.timeout(30000);
      const info = await media.probe(file, cache, signal, "mov");
      domain.ensure(
        info.streams.some((stream) => stream.codec_type === "audio"),
        "这个开场没有原声",
      );
      const { audio } = await media.openingAudio(file, clip.id, cache, signal);
      assertCurrent();
      const target = await this.dialogs.saveOpeningAudio(
        path.basename(clip.name, path.extname(clip.name)) + "-原声.wav",
      );
      assertCurrent();
      if (!target) return false;
      await fsp.copyFile(path.join(cache, audio), target);
      return true;
    }
    if (method === "opening-clip-get") {
      const clip = state.openingAssets?.[input.id];
      if (!clip) return null;
      const backup = state.cloudLibrary?.["opening:" + clip.id];
      if (
        !(backup?.revision && !backup.deleted) &&
        !(await media.exists(this.openingVideoFile(owner, clip.id)))
      )
        return null;
      assertCurrent();
      return this.openingView(owner, state, clip);
    }
    if (method === "opening-videos")
      return (state.openingVideos ?? []).map((clip) =>
        this.openingView(owner, state, clip),
      );
    if (
      [
        "opening-captions",
        "opening-captions-save",
        "opening-video-save",
      ].includes(method)
    )
      return this.openingCaptionAction(
        owner,
        state,
        method,
        input,
        assertCurrent,
      );
    if (method === "opening-video-rename") {
      await this.ensureCloudFile?.(owner, "opening", input.id);
      assertCurrent();
      const clips = state.openingVideos ?? [];
      domain.ensure(
        clips.some((clip) => clip.id === input.id),
        "本机开场视频不存在",
      );
      const name = domain.text(input.name, "开场视频名称", 80);
      const details = state.openingAssets?.[input.id];
      if (details) state.openingAssets[input.id] = { ...details, name };
      try {
        this.saveOpeningVideos(
          owner,
          state,
          clips.map((clip) =>
            clip.id === input.id ? { ...clip, name } : clip,
          ),
        );
      } catch (error) {
        if (details) state.openingAssets[input.id] = details;
        throw error;
      }
      return null;
    }
    if (method === "opening-video-remove") {
      this.saveOpeningVideos(
        owner,
        state,
        (state.openingVideos ?? []).filter((clip) => clip.id !== input.id),
      );
      return null;
    }
    if (method === "capabilities") return this.capabilities();
    if (method === "preview-opening-transition") {
      const draft =
        input.draftId === undefined
          ? undefined
          : this.draft(owner, input.draftId, input.revision);
      if (draft) this.queue.assertEditable(owner, draft.id);
      const openingId = draft ? draft.config.openingVideo : input.id;
      const pureNarrationPreview = Boolean(draft && !openingId);
      const clip = openingId
        ? (state.openingAssets?.[openingId] ??
          state.openingVideos?.find((v) => v.id === openingId))
        : undefined;
      if (pureNarrationPreview) {
        domain.ensure(
          draft.segments.length > 0,
          "当前任务没有可试听的口播文案",
        );
      } else {
        domain.ensure(
          (draft || clip) && /^[a-f0-9]{64}$/.test(openingId),
          "请重新选择开场视频",
        );
      }
      domain.ensure(
        input.manualRate === undefined ||
          (Number.isFinite(input.manualRate) &&
            input.manualRate >= 0.85 &&
            input.manualRate <= 1.5),
        "试听倍率无效",
      );
      const controller = new AbortController();
      this.previews.add(controller);
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(90000),
      ]);
      try {
        let config, segment;
        let audioContinues = false;
        if (draft) {
          config = pureNarrationPreview
            ? { ...draft.config }
            : {
                ...draft.config,
                ...this.reviewPacing(owner, draft, input.reviewRate),
              };
          const text = domain.text(input.text, "衔接试听文案", 4001);
          const sentences = domain.sentences(text, true);
          audioContinues = sentences.length > 2 || draft.segments.length > 2;
          segment = {
            kind: draft.segments[0].kind,
            text: sentences.slice(0, 2).join("\n"),
          };
        } else {
          const voices = await this.remote("voice-list", {}, signal);
          const personal =
            voices.cloneEnabled &&
            voices.voices?.find(
              (v) => v.id === input.voiceId && v.status === "ready",
            );
          const voice =
            personal ||
            voices.publicVoices?.find((v) => v.id === input.voiceId);
          domain.ensure(voice?.language === "zh-CN", "请选择可用的中文音色");
          const pace = await this.openingPace(
            owner,
            clip.id,
            clip.captions,
            voice,
            !!personal,
            input.preset,
            input.manualRate,
            signal,
          );
          config = {
            ...pace,
            language: "zh-CN",
            voice: voice.id,
            ttsProvider: personal ? "personal" : "bailian",
          };
          segment = {
            kind: "narration",
            text: "我们先来看看这套房子的客厅。再往前走两步，就是和客厅相连的阳台。",
          };
        }
        const cache = path.join(this.directory(owner), "cache"),
          preview = path.join(this.directory(owner), "preview");
        await fsp.mkdir(preview, { recursive: true });
        await fsp.mkdir(cache, { recursive: true });
        const voiceVolume = input.voiceVolume ?? config.voiceVolume ?? 100;
        domain.ensure(
          Number.isInteger(voiceVolume) &&
            voiceVolume >= 0 &&
            voiceVolume <= 300,
          "配音音量无效",
        );
        const backgroundMusic = domain.backgroundMusic(
          input.backgroundMusic === undefined
            ? config.backgroundMusic
            : (input.backgroundMusic ?? undefined),
        );
        const previewStems = input.liveMix === true;
        // Sliders scale these reference levels in the desktop player.
        config = {
          ...config,
          voiceVolume: previewStems ? 100 : voiceVolume,
          backgroundMusic:
            previewStems && backgroundMusic
              ? { ...backgroundMusic, volume: 15 }
              : backgroundMusic,
        };
        const fcPackage =
          draft?.config.framecraftPackageId ||
          draft?.templateSnapshot?.framecraftPackageId;
        const directPackage = draft?.templateSnapshot?.framecraftPackagePath;
        const name =
          "segment-" +
          domain.hash([
            previewStems
              ? "live-preview-stems-v1"
              : openingId
                ? "full-opening-transition-v3"
                : "mixed-transition-v2",
            audioContinues,
            openingId,
            domain.audioKey(segment, config),
            config.voiceVolume,
            config.backgroundMusic,
            config.design,
            fcPackage,
            directPackage,
            draft?.id,
            draft?.revision,
          ]) +
          ".wav";
        const file = path.join(preview, name);
        const makePreview = async () => {
          if (await media.exists(file)) {
            const meta = await fsp
              .readFile(file + ".json", "utf8")
              .catch(() => null);
            if (meta) return JSON.parse(meta).openingDuration;
          }
          const musicFile = config.backgroundMusic?.volume
            ? await this.resolveMusic(owner, config.backgroundMusic.id)
            : undefined;
          const openingFile = openingId
            ? await this.readyOpeningFile(owner, openingId)
            : undefined;
          const speechKey = path.join(cache, domain.audioKey(segment, config));
          let speech = this.transitionSpeechFlights.get(speechKey);
          if (!speech) {
            speech = media
              .synthesize(
                segment,
                config,
                cache,
                signal,
                (_method, payload, previewSignal) =>
                  this.remote("preview-tts", payload, previewSignal),
              )
              .finally(() => this.transitionSpeechFlights.delete(speechKey));
            this.transitionSpeechFlights.set(speechKey, speech);
          }
          const narration = await speech;
          const scratch = await fsp.mkdtemp(path.join(preview, "mix-"));
          const tmp = path.join(scratch, "preview.wav");
          try {
            let openingDuration;
            if (fcPackage || directPackage) {
              const pkg = await this.jobFrameCraftPackage(owner, draft, signal);
              openingDuration = await framecraft.renderJobWithFrameCraft({
                ...pkg,
                job: { ...draft, config, segments: [segment] },
                audio: [narration],
                ownerDir: this.directory(owner),
                jobDir: scratch,
                signal,
                musicFile,
                openingVideoPath: openingFile,
                previewAudio: tmp,
                previewStems,
                audioContinues,
              });
            } else {
              const opening = openingFile
                ? await media.openingAudio(
                    openingFile,
                    openingId,
                    cache,
                    signal,
                  )
                : undefined;
              openingDuration = await media.mixTransitionPreview(
                opening,
                narration,
                config,
                musicFile,
                tmp,
                cache,
                signal,
                audioContinues,
                previewStems,
              );
            }
            signal.throwIfAborted();
            await fsp.writeFile(
              tmp + ".json",
              JSON.stringify({ openingDuration }),
            );
            await fsp.rename(tmp + ".json", file + ".json");
            await fsp.rename(tmp, file);
            return openingDuration;
          } finally {
            await fsp.rm(scratch, { recursive: true, force: true });
          }
        };
        let pending = this.transitionFlights.get(file);
        if (!pending) {
          pending = makePreview().finally(() =>
            this.transitionFlights.delete(file),
          );
          this.transitionFlights.set(file, pending);
        }
        const openingDuration = await pending;
        assertCurrent();
        return {
          url: this.url(owner, "preview/" + name),
          rate: config.rate,
          openingDuration,
          liveMix: previewStems,
        };
      } finally {
        this.previews.delete(controller);
      }
    }
    if (method === "preview-system") {
      const caps = await this.capabilities();
      domain.ensure(
        !caps.managedVoices,
        "请选择管理员上架的公共音色或本人音色",
      );
      domain.ensure(
        caps.voices.some(
          (v) => v.name === input.voice && v.language === input.language,
        ),
        "系统音色不存在",
      );
      const directory = path.join(this.directory(owner), "preview");
      await fsp.mkdir(directory, { recursive: true });
      const sample =
        input.language === "en-US"
          ? "Hello, let me introduce this property to you."
          : "您好，我是您的房产顾问，欢迎一起了解这套房源。";
      const controller = new AbortController();
      this.previews.add(controller);
      try {
        const result = await media.synthesize(
          { text: sample },
          {
            ...domain.defaultConfig,
            voice: input.voice,
            language: input.language,
          },
          directory,
          controller.signal,
        );
        controller.signal.throwIfAborted();
        assertCurrent();
        return { url: this.url(owner, `preview/${result.audio}`) };
      } finally {
        this.previews.delete(controller);
      }
    }
    if (method === "sample") return this.sample(owner);
    if (method === "property-material-update")
      return factory.updatePropertyMaterial(
        this,
        owner,
        property,
        input,
        assertCurrent,
      );
    if (method === "property-material-remove")
      return factory.removePropertyMaterial(
        this,
        owner,
        property,
        input,
        assertCurrent,
      );
    if (method === "property-import") {
      domain.ensure(
        input.propertyId !== "panorama-cc0-sample" && !property?.sample,
        "内置测试素材不可替换，请为真实房源另外导入素材",
      );
      return factory.importProperty(
        this,
        owner,
        property,
        input,
        assertCurrent,
      );
    }
    if (method === "import") {
      domain.ensure(
        !input.kind || input.kind === "panorama",
        "制作素材仅支持 VR 全景图",
      );
      const files = await this.dialogs.open();
      assertCurrent();
      const results = [];
      for (const file of files.slice(0, 20))
        results.push(
          await this.importFile(
            owner,
            file,
            path.basename(file, path.extname(file)).slice(0, 80),
            "panorama",
          ),
        );
      return results;
    }
    if (method === "generate")
      return this.createDraft(owner, input, property, false, assertCurrent);
    if (method === "prepare") {
      const overrides = domain.renderOverrides(input.renderOverrides);
      const key =
        owner +
        ":prepare:" +
        domain.hash({
          propertyId: input.propertyId,
          config: input.config,
          templateVersion: input.templateVersion,
          sceneIds: input.sceneIds,
          ...(overrides ? { renderOverrides: overrides } : {}),
        });
      const previous = this.sourceFlight.get(key);
      if (previous) return previous;
      const pending = this.createDraft(
        owner,
        input,
        property,
        true,
        assertCurrent,
      );
      this.sourceFlight.set(key, pending);
      try {
        return await pending;
      } finally {
        this.sourceFlight.delete(key);
      }
    }
    if (method === "save") {
      const draft = this.draft(owner, input.id, input.revision);
      this.queue.assertEditable(owner, draft.id);
      const c = domain.config(input.config, [{ id: draft.config.templateId }]);
      if (draft.config.framecraftPackageId) {
        for (const key of [
          "framecraftPackageId",
          "framecraftKey",
          "framecraftParams",
          "framecraftCoverImage",
          "framecraftCopy",
        ]) {
          if (
            input.config[key] === undefined &&
            draft.config[key] !== undefined
          )
            c[key] = draft.config[key];
        }
      }
      if (input.reviewRate !== undefined) {
        domain.ensure(
          c.voice === draft.config.voice &&
            c.ttsProvider === draft.config.ttsProvider,
          "请使用当前任务的音色核对语速",
        );
        Object.assign(c, this.reviewPacing(owner, draft, input.reviewRate));
      } else if (
        draft.config.pace &&
        c.voice === draft.config.voice &&
        c.ttsProvider === draft.config.ttsProvider
      ) {
        c.pace = { ...draft.config.pace };
        if (c.rate !== draft.config.rate)
          c.pace.targetCps = c.pace.baseCps * c.rate;
      } else if (
        draft.config.pace &&
        c.openingVideo &&
        c.language === "zh-CN" &&
        c.ttsProvider !== "system"
      ) {
        const voices = await this.remote("voice-list", {});
        const personal = c.ttsProvider === "personal";
        const voice = (personal ? voices.voices : voices.publicVoices)?.find(
          (v) => v.id === c.voice && v.language === c.language,
        );
        domain.ensure(voice, "请选择可用的中文音色");
        const calibration = await this.voiceCalibration(
          owner,
          voice,
          personal,
          AbortSignal.timeout(90000),
        );
        c.pace = {
          baseCps: calibration.baseCps,
          speaker: calibration.speaker,
          targetCps: draft.config.pace.targetCps,
        };
        c.rate = require("../production/opening-rate.mjs").nativeRate(
          c.pace.targetCps,
          c.pace.baseCps,
        );
        assertCurrent();
      }
      if (draft.sample && draft.property.id === "panorama-cc0-sample")
        domain.ensure(
          c.ttsProvider === draft.config.ttsProvider &&
            c.voice === draft.config.voice,
          "内置测试任务使用本机测试配音，请重新选择测试模板",
        );
      if (draft.templateSnapshot) {
        const recipe = domain.currentSpeechConfig(
          draft.templateSnapshot.production.config,
        );
        domain.ensure(
          Object.entries(recipe).every(
            ([key, value]) =>
              key === "voiceVolume" ||
              domain.renderOverrideKeys.includes(key) ||
              c[key] === value,
          ) &&
            (c.cameraMode ?? "panorama") === (recipe.cameraMode ?? "panorama"),
          "已确认模板的制作规则不可修改，请重新选择模板",
        );
        if (recipe.cameraMode === undefined) delete c.cameraMode;
      }
      if (
        c.backgroundMusic &&
        c.backgroundMusic.id !== draft.config.backgroundMusic?.id
      ) {
        await this.batchMusic(owner, c.backgroundMusic.id);
        assertCurrent();
      }
      domain.ensure(
        c.leadSceneId === (draft.config.leadSceneId || ""),
        "开场镜头改变后，请重新生成文案",
      );
      domain.ensure(
        c.openingVideo === draft.config.openingVideo &&
          domain.hash(c.openingCaptions ?? null) ===
            domain.hash(draft.config.openingCaptions ?? null) &&
          c.openingClip === draft.config.openingClip &&
          c.openingPhoto === draft.config.openingPhoto &&
          domain.hash(c.openingLocation || null) ===
            domain.hash(draft.config.openingLocation || null) &&
          c.roomOpening === draft.config.roomOpening,
        "开场视频已随任务保存，请创建新任务更换",
      );
      domain.ensure(
        !c.coverSceneId || draft.scenes.some((s) => s.id === c.coverSceneId),
        "封面空间不存在",
      );
      domain.ensure(
        c.language === draft.config.language &&
          c.materialMode === (draft.config.materialMode || "panorama") &&
          c.templateId === draft.config.templateId &&
          c.scriptProvider === draft.config.scriptProvider &&
          ["openingTemplate", "sceneTemplate", "closingTemplate"].every(
            (k) => c[k] === draft.config[k],
          ),
        "语言或文案模板改变后，请重新生成分段文案",
      );
      let scenes = draft.scenes;
      if (input.scenes !== undefined) {
        domain.ensure(
          Array.isArray(input.scenes) &&
            input.scenes.length === draft.scenes.length &&
            input.scenes.every(
              (scene, index) =>
                scene?.id === draft.scenes[index].id &&
                ["asset", "kind", "room", "description"].every(
                  (key) =>
                    scene[key] === undefined ||
                    scene[key] === draft.scenes[index][key],
                ),
            ),
          "审核时只能调整镜头角度和方向，不能替换或重排房源素材",
        );
        for (const [index, scene] of input.scenes.entries()) {
          if (scene.spatial === undefined) continue;
          const original = draft.scenes[index].spatial;
          domain.ensure(
            original &&
              scene.spatial &&
              ["workId", "panoIndex", "targets"].every(
                (key) =>
                  domain.hash(scene.spatial[key] ?? null) ===
                  domain.hash(original[key] ?? null),
              ),
            "审核时不能替换 VR 空间或原始拍摄点",
          );
        }
        scenes = this.scenes(
          owner,
          draft.scenes.map((scene, index) => ({
            ...scene,
            yaw: input.scenes[index].yaw,
            pitch: input.scenes[index].pitch ?? scene.pitch,
            direction:
              input.scenes[index].direction === undefined
                ? scene.direction
                : input.scenes[index].direction,
            ...(scene.spatial
              ? {
                  spatial: {
                    ...scene.spatial,
                    targetPanoIndex:
                      input.scenes[index].spatial?.targetPanoIndex ??
                      scene.spatial.targetPanoIndex,
                  },
                }
              : {}),
          })),
        );
      }
      let coverReason = draft.coverReason;
      if (input.coverReason !== undefined) {
        domain.ensure(
          draft.templateSnapshot?.cover?.imageSource === "listing-frame" ||
            usesListingCoverRows(draft.templateSnapshot),
          "该封面没有售卖原因",
        );
        coverReason = domain.text(input.coverReason, "封面第二行短句", 24);
        domain.ensure(
          !/[\r\n\t]/.test(coverReason),
          "封面第二行短句请写在一行",
        );
      }
      const previous = {
        coverReason: draft.coverReason,
        segments: draft.segments,
        scenes: draft.scenes,
        config: draft.config,
        revision: draft.revision,
      };
      draft.segments = domain.validateSegments(
        input.segments,
        draft.segments,
        c.language,
        draft.templateSnapshot,
      );
      draft.scenes = scenes;
      draft.coverReason = coverReason;
      draft.config = c;
      draft.revision++;
      try {
        const item = state.production?.items.find(
          (row) => row.draftId === draft.id,
        );
        if (item) this.queue.update(owner, item, { config: c });
        else this.persist(owner);
      } catch (error) {
        Object.assign(draft, previous);
        throw error;
      }
      return this.draftView(owner, draft);
    }
    const maxConcurrent = (productionItem && renderOptions?.maxConcurrent) || 1;
    if (method === "start") {
      const draft = this.draft(owner, input.id, input.revision);
      this.queue.assertExecution(owner, draft.id, productionItem);
      const existing = state.jobs.find(
        (job) =>
          job.draftId === draft.id &&
          job.draftRevision === draft.revision &&
          job.status !== "canceled",
      );
      if (existing) return existing;
      domain.ensure(
        (draft.confirmation !== "whole" && !draft.config.openingPhoto) ||
          input.confirmed === true,
        "请先确认整条视频的文案",
      );
      domain.validateSegments(
        draft.segments,
        draft.segments,
        draft.config.language,
        draft.templateSnapshot,
      );
      await this.preflight(draft, owner, false, undefined, maxConcurrent);
      this.draft(owner, input.id, input.revision);
      assertCurrent();
      this.queue.assertExecution(owner, draft.id, productionItem);
      domain.ensure(
        this.active.size < maxConcurrent &&
          (productionItem || !this.queue.rendering),
        "本机正在生成视频，请稍后再试",
      );
      const job = {
        id: crypto.randomUUID(),
        draftId: draft.id,
        draftRevision: draft.revision,
        coverReason: draft.coverReason,
        property: structuredClone(draft.property),
        sample: draft.sample,
        confirmation: draft.confirmation,
        confirmedAt:
          draft.confirmation === "whole" || draft.config.openingPhoto
            ? new Date().toISOString()
            : undefined,
        config: structuredClone(draft.config),
        scenes: structuredClone(draft.scenes),
        segments: structuredClone(draft.segments),
        templateVersion: draft.templateVersion,
        templateSnapshot: draft.templateSnapshot
          ? structuredClone(draft.templateSnapshot)
          : undefined,
        status: "running",
        stage: "tts",
        progress: 0,
        createdAt: new Date().toISOString(),
      };
      state.jobs.unshift(job);
      try {
        if (productionItem)
          this.queue.update(owner, productionItem, { jobId: job.id });
        else this.persist(owner);
      } catch (error) {
        state.jobs.shift();
        throw error;
      }
      this.execute(owner, job, productionItem, renderOptions);
      return job;
    }
    const job = state.jobs.find((j) => j.id === input.id);
    domain.ensure(job, "本机任务不存在");
    if (method === "cancel") {
      this.queue.assertExecution(owner, job.draftId, productionItem);
      domain.ensure(job.status === "running", "只有执行中的任务可以取消");
      job.status = "canceled";
      try {
        if (productionItem)
          this.queue.update(owner, productionItem, {
            phase: "canceled",
            error: undefined,
          });
        else this.persist(owner);
      } catch (error) {
        job.status = "running";
        throw error;
      }
      this.active.get(job.id)?.controller.abort();
      return null;
    }
    if (method === "retry") {
      this.queue.assertExecution(owner, job.draftId, productionItem);
      domain.ensure(
        job.status === "failed" || job.status === "canceled",
        "只有失败或已取消任务可以重试",
      );
      domain.ensure(!this.active.has(job.id), "正在停止上一次执行，请稍后重试");
      await this.preflight(job, owner, false, undefined, maxConcurrent);
      assertCurrent();
      this.queue.assertExecution(owner, job.draftId, productionItem);
      domain.ensure(
        this.active.size < maxConcurrent &&
          !this.active.has(job.id) &&
          (productionItem || !this.queue.rendering),
        "本机正在生成视频，请稍后再试",
      );
      const previous = { status: job.status, error: job.error };
      job.status = "running";
      job.error = undefined;
      try {
        this.persist(owner);
      } catch (error) {
        Object.assign(job, previous);
        throw error;
      }
      this.execute(owner, job, productionItem, renderOptions);
      return job;
    }
    if (method === "export") {
      domain.ensure(job.status === "succeeded", "任务尚未生成成片");
      await this.ensureCloudFile?.(owner, "film", job.id);
      const output = await this.dialogs.save("全景讲解.mp4");
      assertCurrent();
      if (output)
        await media.exportVideo(
          path.join(this.directory(owner), "jobs", job.id),
          output,
          job.templateSnapshot?.cover?.imageSource === "listing-frame",
        );
      return !!output;
    }
    throw new Error("未知全景工作流操作");
  }
  async createDraft(
    owner,
    input,
    property,
    preparing,
    assertCurrent,
    item,
    preparationSignal,
    refreshedTemplate,
    previousReview,
  ) {
    const storedItem = item;
    if (refreshedTemplate) item = { ...item, ...refreshedTemplate };
    const state = this.store(owner);
    const draftId = crypto.randomUUID();
    const billingContext = this.billingContext(draftId, item);
    const overrides = domain.renderOverrides(
      item
        ? Object.fromEntries(
            domain.renderOverrideKeys.map((key) => [key, item.config[key]]),
          )
        : input.renderOverrides,
    );
    const controller = new AbortController();
    this.previews.add(controller);
    const signal = preparationSignal
      ? AbortSignal.any([preparationSignal, controller.signal])
      : controller.signal;
    try {
      property ??= state.properties.find((p) => p.id === input.propertyId);
      domain.ensure(
        property && typeof property.title === "string",
        "房源不存在，请重新选择",
      );
      let templateSnapshot;
      if (preparing) {
        domain.ensure(this.remote, "请连接服务并选择管理员已上架的模板");
        templateSnapshot =
          item?.templateSnapshot ||
          (await this.remote(
            "template",
            {
              id: input.config?.templateId,
              version: input.templateVersion,
              openingRecipe: true,
            },
            signal,
          ));
        assertCurrent();
        domain.ensure(
          templateSnapshot?.id === input.config?.templateId &&
            [1, 2].includes(templateSnapshot.production?.schemaVersion),
          "模板制作规则无效，请刷新后重试",
        );
      }
      const resolvedConfig = {
        ...input.config,
        ...(templateSnapshot?.production.config || {}),
        ...overrides,
        ...(previousReview && { coverTitle: "" }),
      };
      // Omitted cameraMode in a published snapshot still means panorama.
      if (
        templateSnapshot &&
        templateSnapshot.production.config.cameraMode === undefined
      )
        delete resolvedConfig.cameraMode;
      const c = domain.config(
        resolvedConfig,
        templateSnapshot ? [templateSnapshot] : state.templates,
      );
      if (preparing && property.id === "panorama-cc0-sample") {
        domain.ensure(
          property.sample === true && c.videoMode === "voiceover",
          "内置测试房源请选择配音模板",
        );
        const caps = await this.capabilities("runtime");
        assertCurrent();
        const voice = caps.voices.find((v) => v.language === c.language);
        domain.ensure(
          voice,
          "内置测试需要对应语言的本机声音，请使用中文模板并安装系统中文语音",
        );
        c.ttsProvider = "system";
        c.voice = voice.name;
        c.scriptProvider = "template";
      }
      if (preparing && !property.sample) c.scriptProvider = "ai";
      domain.ensure(
        !c.openingPhoto &&
          (c.videoMode !== "avatar" ||
            c.openingVideo ||
            (item && (c.openingClip || c.roomOpening))),
        "请选择开场视频后重新创建任务",
      );
      if (c.openingVideo)
        domain.ensure(
          await media.exists(
            await this.readyOpeningFile(owner, c.openingVideo),
          ),
          "本机开场视频已丢失，请重新上传",
        );
      assertCurrent();
      domain.ensure(
        c.scriptProvider !== "ai" || this.remote,
        "未连接云端 AI 服务",
      );
      const scenes = this.scenes(
        owner,
        preparing
          ? item
            ? (previousReview?.scenes ?? item.scenes)
            : await stationViews.selectViews(
                this,
                owner,
                await factory.load(
                  this,
                  owner,
                  property,
                  assertCurrent,
                  signal,
                ),
                input.sceneIds,
                assertCurrent,
                signal,
              )
          : input.scenes,
      );
      domain.ensure(
        c.cameraMode !== "spatial" || scenes.every((scene) => scene.spatial),
        "空间走动带看需要完整 VR 空间，请先在房源素材中导入 VR 链接",
      );
      if (preparing) {
        c.materialMode = "panorama";
        c.leadSceneId = previousReview?.config.leadSceneId ?? "";
        c.coverSceneId = previousReview?.config.coverSceneId ?? "";
        c.coverTitle = "";
        if (!previousReview && c.cameraMode !== "spatial") {
          for (const scene of scenes) {
            scene.direction = 1;
          }
        }
      }
      for (const key of ["leadSceneId", "coverSceneId"])
        domain.ensure(
          !c[key] || scenes.some((scene) => scene.id === c[key]),
          "开场或封面空间已移除，请重新选择",
        );
      const rules = templateSnapshot?.production.scriptRules;
      const isFrameCraft =
        templateSnapshot?.engine === "framecraft" ||
        Boolean(c.framecraftPackageId || templateSnapshot?.framecraftPackageId);
      const wholeNarration =
        isFrameCraft ||
        (preparing &&
          (rules?.narrationOnly === true ||
            (!templateSnapshot?.parts &&
              rules?.narrationOnly === undefined &&
              c.design === "short-tour" &&
              !!c.openingVideo &&
              c.cameraMode !== "spatial")));
      const expected = wholeNarration
        ? [{ id: "narration", kind: "narration", sceneId: scenes[0].id }]
        : domain.segments(property, scenes, c);
      const openingText = Array.from(
        (c.openingCaptions || []).map((cue) => cue.text).join(" "),
      )
        .slice(0, 300)
        .join("");
      const scriptProperty = {
        ...Object.fromEntries(
          [
            "title",
            "propertyNumber",
            "city",
            "district",
            "community",
            "layout",
            "areaSqm",
            "priceCents",
            "description",
            "sellingPoints",
            "lastVerifiedAt",
            ...(!wholeNarration ? ["details", "source"] : []),
          ].map((key) => [key, property[key]]),
        ),
        ...(wholeNarration && property.details
          ? {
              details: Object.fromEntries(
                [
                  "floor",
                  "orientation",
                  "elevator",
                  "buildingAge",
                  "transactionAttributes",
                  "listingStatus",
                ].map((key) => [key, property.details[key]]),
              ),
            }
          : {}),
      };
      let segments;
      if (isFrameCraft) {
        let copy = c.framecraftCopy;
        if (preparing && !property.sample) {
          const packageId =
            c.framecraftPackageId || templateSnapshot.framecraftPackageId;
          if (
            templateSnapshot.schema?.panorama_sequence === undefined &&
            packageId
          ) {
            const pkg = await this.resolveFrameCraftPackage(
              owner,
              packageId,
              signal,
              { useBundledTour: isDefaultTour(templateSnapshot) },
            );
            assertCurrent();
            templateSnapshot = { ...templateSnapshot, schema: pkg.schema };
          }
          const timing = panoramaTiming(
            templateSnapshot.schema?.panorama_sequence,
            scenes.length,
            c,
          );
          const generated = await this.remote(
            "framecraft-copy",
            {
              billingContext,
              property: scriptProperty,
              copyPlan: timedCopyPlan(
                templateSnapshot.schema?.copy_plan || {},
                timing,
                templateSnapshot,
              ),
              openingText,
              forReview: true,
            },
            AbortSignal.any([signal, AbortSignal.timeout(310000)]),
          );
          copy = generated.copy ?? generated.reviewCopy;
        } else if (property.sample) {
          const sampleBody = `一起看看${Array.from(property.title).slice(0, 16).join("")}的实景画面。跟随镜头在几个空间之间走一圈，留意房间的布局和彼此连接的位置。你可以暂停画面，仔细看看窗户的位置、家具的摆放，以及从一个空间走到另一个空间的路线。` +
            (isDefaultTour(templateSnapshot) ? "再想想一家人日常活动时走动是否方便。" : "");
          copy = {
            cover_title: property.title,
            cover_subtitle: "示例实景看房",
            body: sampleBody,
          };
        }
        c.framecraftCopy = { ...copy };
        const bodyText = String(
          copy?.body ||
            copy?.narration ||
            property.description ||
            property.title ||
            "",
        ).trim();
        segments = domain.validateSegments(
          [{ ...expected[0], text: bodyText }],
          expected,
          c.language,
          templateSnapshot,
          { forReview: preparing },
        );
        if (String(copy?.cover_title || "").trim())
          c.coverTitle = String(copy.cover_title).trim().slice(0, 60);
      } else if (preparing && !property.sample) {
        segments = domain.validateSegments(
          await this.remote(
            wholeNarration ? "script-narration" : "script-vision",
            {
              billingContext,
              ...(wholeNarration
                ? {
                    narrationRate: c.rate,
                    ...(c.pace
                      ? {
                          narrationAim: Math.round(
                            scenes.length *
                              panDuration(c.speed) *
                              c.pace.targetCps,
                          ),
                        }
                      : {}),
                    shotCount: scenes.length,
                  }
                : {}),
              property: scriptProperty,
              templateId: templateSnapshot.id,
              templateVersion: templateSnapshot.version,
              openingRecipe:
                !!c.openingVideo || !!templateSnapshot.production.opening,
              ...(c.openingVideo
                ? {
                    omitOpening: true,
                    openingText,
                  }
                : {}),
              ...(wholeNarration
                ? {}
                : {
                    images: await factory.scriptImages(
                      this,
                      owner,
                      scenes,
                      state.imports[property.id]?.references || [],
                      signal,
                      c,
                    ),
                  }),
            },
            AbortSignal.any([signal, AbortSignal.timeout(310000)]),
          ),
          expected,
          c.language,
        );
      } else if (c.scriptProvider === "ai") {
        segments = domain.validateSegments(
          await this.remote(
            "script",
            {
              billingContext,
              property,
              scenes: scenes.map(({ room, description }) => ({
                room,
                description,
              })),
              template: Object.fromEntries(
                Object.entries(c).filter(
                  ([key]) =>
                    key !== "backgroundMusic" &&
                    key !== "openingFit" &&
                    (!c.openingVideo ||
                      (key !== "openingVideo" &&
                        key !== "openingCaptions" &&
                        key !== "openingTemplate")),
                ),
              ),
              language: c.language,
              segments: expected,
            },
            AbortSignal.any([signal, AbortSignal.timeout(310000)]),
          ),
          expected,
        );
      } else {
        segments = domain.validateSegments(expected, expected);
      }
      assertCurrent();
      const draft = {
        id: draftId,
        revision: 1,
        ...(templateSnapshot?.cover?.imageSource === "listing-frame"
          ? {
              coverReason: item?.coverReason ?? coverHooks(property)[0],
            }
          : {}),
        property: structuredClone(property),
        sample: property.sample === true,
        confirmation: preparing ? "whole" : undefined,
        scenes,
        config: c,
        templateSnapshot: templateSnapshot
          ? structuredClone(templateSnapshot)
          : undefined,
        templateVersion: String(
          templateSnapshot?.version ||
            state.templates.find((t) => t.id === c.templateId)?.version ||
            domain.templates.find((t) => t.id === c.templateId)?.version ||
            "1",
        ),
        segments,
        createdAt: new Date().toISOString(),
      };
      if (previousReview) {
        const cover = reviewCover(previousReview, draft, {});
        if (!isFrameCraft || cover.title) {
          draft.config.coverTitle = cover.title;
        }
        draft.coverReason = cover.reason;
      }
      state.drafts.unshift(draft);
      try {
        if (item)
          this.queue.update(owner, storedItem, {
            ...refreshedTemplate,
            draftId: draft.id,
            coverReason: draft.coverReason,
            config: c,
            phase: "review",
            error: undefined,
            networkRetry: undefined,
          });
        else this.persist(owner);
      } catch (error) {
        state.drafts.shift();
        throw error;
      }
      return this.draftView(owner, draft);
    } finally {
      this.previews.delete(controller);
    }
  }
  async preflight(
    draft,
    owner,
    reviewOnly = false,
    checks = {},
    maxConcurrent = 1,
  ) {
    if (draft.templateSnapshot?.cover?.imageSource === "listing-frame")
      domain.text(draft.coverReason, "封面第二行短句", 24);
    domain.ensure(
      draft.config.cameraMode !== "spatial" ||
        draft.scenes.every((scene) => scene.spatial),
      "空间走动带看需要完整 VR 空间，请先导入 VR 链接",
    );
    if (owner) {
      framecraft.jobFloorplanPath(this.directory(owner), draft.templateSnapshot);
      if (
        !framecraft.usesTimelineCover(draft.templateSnapshot?.schema) &&
        (draft.config.framecraftCoverImage ||
          draft.templateSnapshot?.framecraftHasCover)
      )
        domain.ensure(
          await framecraft.ownedCoverFile(
            this.directory(owner),
            draft.config.framecraftCoverImage,
          ),
          "封面底图已失效，请重新选择封面底图",
        );
      this.scenes(owner, draft.scenes);
      await prepareTaskPanoramas(this.directory(owner), draft);
      for (const scene of draft.scenes) {
        const asset = scene.viewAsset || scene.asset;
        const bytes = await fsp.readFile(
          path.join(this.directory(owner), "assets", asset),
        );
        domain.ensure(
          domain.hash(bytes) === asset.split(".")[0],
          "制作素材已改变，请重新导入并审核",
        );
      }
      if (draft.config.cameraMode === "spatial")
        await spatialRender.verifyWorks(
          draft.scenes.map((scene) => ({ scene })),
          this.directory(owner),
        );
    }
    domain.ensure(
      reviewOnly || this.active.size < maxConcurrent,
      "本机正在生成视频，请等待完成后再提交",
    );
    const caps = await (checks.capabilities ??= this.capabilities("runtime"));
    domain.ensure(
      reviewOnly || this.active.size < maxConcurrent,
      "本机正在生成视频，请等待完成后再提交",
    );
    domain.ensure(
      caps.ffmpeg && caps.ffprobe,
      "未找到 FFmpeg / FFprobe，请配置运行时路径后重启客户端",
    );
    if (draft.config.ttsProvider === "system")
      domain.ensure(
        (!caps.managedVoices ||
          (draft.sample === true &&
            draft.property.id === "panorama-cc0-sample")) &&
          caps.voices.some(
            (v) =>
              v.name === draft.config.voice &&
              v.language === draft.config.language,
          ),
        "所选语言没有可用的本机声音，请更换音色或配音服务",
      );
    else if (draft.config.ttsProvider === "personal") {
      domain.ensure(this.remote, "未连接本人音色服务");
      const catalog = await (checks.voices ??= this.remote("voice-list", {}));
      const voice = (catalog.voices || []).find(
        (v) => v.id === draft.config.voice,
      );
      domain.ensure(
        catalog.cloneEnabled &&
          voice?.status === "ready" &&
          voice.language === draft.config.language,
        voice?.error || "本人音色不存在或尚未就绪，请在全景工厂选择可用音色",
      );
    } else {
      domain.ensure(
        caps.bailianTts && draft.config.voice,
        "请选择公共音色，并确认配音服务已配置",
      );
      const catalog = await (checks.voices ??= this.remote("voice-list", {}));
      domain.ensure(
        catalog.publicVoices.some(
          (voice) =>
            voice.id === draft.config.voice &&
            voice.language === draft.config.language,
        ),
        "公共音色已下架或不存在，请在全景工厂重新选择可用音色",
      );
    }
    domain.ensure(
      !draft.config.openingPhoto,
      "旧版生成开场已停用，请改用房源开场，或新建任务选择开场视频",
    );
    const clip = draft.config.openingVideo || draft.config.openingClip;
    if (draft.config.backgroundMusic)
      await this.resolveMusic(owner, draft.config.backgroundMusic.id);
    if (clip) {
      domain.ensure(
        await media.exists(await this.readyOpeningFile(owner, clip)),
        "本机开场视频已丢失，请重新导入原视频后重试",
      );
    } else {
      domain.ensure(
        draft.config.videoMode !== "avatar" || draft.config.roomOpening,
        "请选择开场视频，或改用房源画面开场",
      );
    }
  }
  async releaseVideoHold(owner, taskId) {
    if (!this.remote || !taskId) return;
    const state = this.store(owner);
    const pending = (state.pendingVideoHoldReleases ??= {});
    if (!pending[taskId]) {
      pending[taskId] = crypto.randomUUID();
      this.persist(owner);
    }
    try {
      await this.flushVideoRelease(owner, taskId);
    } catch (error) {
      console.warn("视频任务积分释放未完成", error.message);
    }
  }
  async flushVideoRelease(owner, taskId) {
    const pending = this.store(owner).pendingVideoHoldReleases;
    const releaseId = pending?.[taskId];
    if (!releaseId) return;
    if (this.isCurrentOwner && !this.isCurrentOwner(owner))
      throw Error("请登录原账号释放冻结积分");
    if (this.releaseFlights.has(releaseId))
      return this.releaseFlights.get(releaseId);
    const flight = (async () => {
      await this.remote("release-video-hold", { taskId, releaseId });
      delete pending[taskId];
      try {
        this.persist(owner);
      } catch (error) {
        pending[taskId] = releaseId;
        throw error;
      }
    })().finally(() => this.releaseFlights.delete(releaseId));
    this.releaseFlights.set(releaseId, flight);
    return flight;
  }
  async retryVideoReleases(owner) {
    for (const taskId of Object.keys(
      this.store(owner).pendingVideoHoldReleases ?? {},
    )) {
      if (this.isCurrentOwner && !this.isCurrentOwner(owner)) return;
      try {
        await this.flushVideoRelease(owner, taskId);
      } catch {
        return;
      }
    }
  }
  billingContext(draftId, productionItem) {
    const safeId = (id) =>
      typeof id === "string" && /^[a-zA-Z0-9_.:-]{1,160}$/.test(id);
    return {
      taskId: safeId(productionItem?.id) ? productionItem.id : draftId,
      batchId: safeId(productionItem?.batchId)
        ? productionItem.batchId
        : undefined,
      ...productionItem?.billingEstimate,
    };
  }
  execute(owner, job, productionItem, renderOptions) {
    return taskContext.run(productionItem?.id || job.id, () =>
      this.executeJob(owner, job, productionItem, renderOptions),
    );
  }
  updateJobProgress(owner, job, stage, progress) {
    const changed = job.stage !== stage;
    const previousProgress = job.progress;
    job.stage = stage;
    if (Number.isFinite(progress)) {
      const clamped = Math.max(0, Math.min(100, Math.round(progress)));
      const current = Number.isFinite(job.progress) ? job.progress : 0;
      job.progress = Math.max(current, clamped);
    }
    if (changed) this.persist(owner);
    else if (previousProgress !== job.progress)
      this.notifyEvent?.("production");
  }
  executeJob(owner, job, productionItem, renderOptions) {
    const billingContext = this.billingContext(job.draftId, productionItem);
    const controller = new AbortController();
    const signal = controller.signal;
    this.active.set(job.id, { owner, controller });
    const dir = this.directory(owner);
    const cache = path.join(dir, "cache");
    const jobDir = path.join(dir, "jobs", job.id);
    const update = (stage, progress) => {
      signal.throwIfAborted();
      this.updateJobProgress(owner, job, stage, progress);
    };
    const promise = (async () => {
      const flight = this.queue.prefetching.get(productionItem?.id);
      if (
        flight &&
        flight.draftId === job.draftId &&
        flight.revision === job.draftRevision
      ) {
        await new Promise((resolve, reject) => {
          const abort = () => {
            flight.controller.abort();
            reject(signal.reason);
          };
          signal.addEventListener("abort", abort, { once: true });
          flight.promise
            .then(resolve, reject)
            .finally(() => signal.removeEventListener("abort", abort));
        });
        signal.throwIfAborted();
      }
      await fsp.mkdir(cache, { recursive: true });
      await fsp.mkdir(jobDir, { recursive: true });
      this.scenes(owner, job.scenes);
      domain.ensure(!job.config.openingPhoto, "旧版生成开场已停用");
      const musicFile = job.config.backgroundMusic
        ? await this.resolveMusic(owner, job.config.backgroundMusic.id)
        : undefined;
      const audio = [];
      if (job.config.openingVideo)
        audio.push({
          ...(await media.openingAudio(
            await this.readyOpeningFile(owner, job.config.openingVideo),
            job.config.openingVideo,
            cache,
            signal,
          )),
          id: "opening",
          kind: "opening",
          sceneId: job.scenes[0].id,
          captions: job.config.openingCaptions ?? [],
        });
      for (const [index, segment] of job.segments.entries()) {
        update("tts", 10 + (index / job.segments.length) * 25);
        const narration = await require("./speech-queue.cjs").speechContext.run(
          {
            waiting: (waiting) =>
              update(waiting ? "tts_wait" : "tts", job.progress),
          },
          () =>
            media.synthesize(
              segment,
              job.config,
              cache,
              signal,
              this.remote,
              billingContext,
            ),
        );
        audio.push(narration);
        update("tts", 10 + ((index + 1) / job.segments.length) * 25);
      }
      update("render", 40);
      let spatialClips;
      if (job.config.cameraMode === "spatial") {
        const runs = media.spatialRuns(
          job,
          audio,
          Boolean(job.config.openingVideo || job.config.openingClip),
        );
        const rendered = await spatialRender.renderRuns(
          runs,
          dir,
          job.config,
          signal,
          (fraction) => update("render", 40 + fraction * 40),
        );
        spatialClips = [];
        for (const [index, run] of runs.entries())
          for (const segment of run.segments)
            spatialClips[segment.index] = {
              ...rendered[index],
              offsetFrames: segment.offsetFrames,
              frames: segment.frames,
            };
      }
      const renderStart = spatialClips ? 80 : 40;
      let last = 0;
      const onRenderProgress = (index, fraction, count = audio.length) => {
        if (count <= 0 || !Number.isFinite(fraction)) return;
        const unit = Math.max(0, Math.min(1, fraction));
        if (unit === 0 || Date.now() - last > 1000) {
          last = Date.now();
          update(
            "render",
            renderStart + ((index + unit) / count) * (96 - renderStart),
          );
        }
      };
      let result;
      const fcPackageRef =
        job.config?.framecraftPackageId ||
        job.templateSnapshot?.framecraftPackageId;
      const fcDirectPath = job.templateSnapshot?.framecraftPackagePath;
      if (fcPackageRef || fcDirectPath) {
        const resolvedPkg = await this.jobFrameCraftPackage(owner, job, signal);
        const openingVideoPath = job.config.openingVideo
          ? await this.readyOpeningFile(owner, job.config.openingVideo)
          : undefined;
        result = await framecraft.renderJobWithFrameCraft({
          packagePath: resolvedPkg.packagePath,
          key: resolvedPkg.key,
          job,
          audio,
          ownerDir: dir,
          jobDir,
          signal,
          onProgress: onRenderProgress,
          spatialClips,
          musicFile,
          openingVideoPath,
          encoderMode: renderOptions?.encoderMode,
        });
      } else {
        result = await media.render(
          job,
          audio,
          dir,
          jobDir,
          signal,
          onRenderProgress,
          spatialClips,
          musicFile,
          { encoderMode: renderOptions?.encoderMode },
        );
      }
      signal.throwIfAborted();
      Object.assign(job, result, {
        status: "succeeded",
        stage: "cover",
        progress: 100,
        completedAt: new Date().toISOString(),
      });
      this.persist(owner);
    })()
      .catch(async (error) => {
        await this.releaseVideoHold(owner, billingContext.taskId);
        if (job.status !== "canceled") {
          job.status = "failed";
          job.failureKind = signal.aborted
            ? "interrupted"
            : failureKind(error, job.stage);
          job.error = signal.aborted
            ? "任务已中断；可点击重试并继续使用已完成素材"
            : formatUserError(error, "视频制作失败，请稍后重试");
        }
        this.persist(owner);
      })
      .finally(() => {
        this.active.delete(job.id);
        this.queue.pump();
      });
    this.active.get(job.id).promise = promise;
    return promise;
  }
  importVr(owner, property, input, assertCurrent) {
    domain.ensure(
      property && property.id === input.propertyId && !property.sample,
      "请选择有效房源",
    );
    const key = owner + ":" + property.id;
    const saved = this.store(owner).imports[property.id];
    const current = this.vrImports.get(key);
    if (input.onlyIfMissing && input.background) {
      if (current?.pending) return current.status;
      const count =
        saved?.scenes?.filter(factory.isPanorama).length ||
        (!factory.clearedRemotePanoramas(saved, property.panoramas) &&
          property.panoramas?.length);
      if (count && !factory.partialGallery(saved)) {
        const status = {
          phase: "succeeded",
          completed: count,
          total: count,
          ...(saved?.vrGallery ? { notice: saved.vrGallery.notice } : {}),
        };
        this.vrImports.set(key, { status });
        this.notifyEvent?.("vr");
        return status;
      }
    }
    const source = spatialSource.sourceURL(property.details?.vrUrl).href;
    if (current?.pending) {
      domain.ensure(
        current.source === source,
        "该房源的其他 VR 链接正在导入，请稍后再试",
      );
      return input.background ? current.status : current.pending;
    }
    let imported = [];
    if (saved?.spatial?.source === source && !factory.partialGallery(saved)) {
      imported = saved.scenes.filter(
        (scene) => scene.spatial?.workId === saved.spatial.workId,
      );
    } else if (input.fromListing && saved?.vrGallery?.source === source) {
      const stations = saved.scenes.filter((scene) =>
        Number.isInteger(scene.vrPoint),
      );
      if (stations.length === saved.vrGallery.expectedCount)
        imported = stations;
    }
    if (imported.length) {
      const count = imported.length;
      const status = { phase: "succeeded", completed: count, total: count };
      this.vrImports.set(key, { source, status });
      this.notifyEvent?.("vr");
      return input.background
        ? status
        : { count, scenes: imported, workId: saved.spatial?.workId };
    }
    const job = {
      source,
      controller: new AbortController(),
      status: { phase: "downloading", completed: 0, total: 0 },
    };
    this.vrImports.set(key, job);
    this.notifyEvent?.("vr");
    const record = operationContext.getStore()?.record;
    job.pending = spatialSource
      .importProperty(
        this,
        owner,
        property,
        input,
        () => {
          job.controller.signal.throwIfAborted();
          assertCurrent();
        },
        (phase, completed, total) => {
          if (phase !== job.status.phase)
            record?.(
              phase === "downloading" ? "vr_download" : "vr_save",
              "running",
            );
          job.status = { phase, completed, total };
        },
        job.controller,
      )
      .then((result) => {
        record?.("vr_finish", result.notice ? "partial" : "ok");
        job.status = {
          phase: "succeeded",
          completed: result.count,
          total: result.count,
          ...(result.notice ? { notice: result.notice } : {}),
        };
        return result;
      })
      .catch((error) => {
        record?.(
          job.status.phase === "downloading" ? "vr_download" : "vr_save",
          "failed",
          errorDetail(error.cause || error),
        );
        job.status = {
          ...job.status,
          phase: "failed",
          error: formatUserError(error, "VR 全景图获取失败，请稍后重试"),
        };
        throw error;
      })
      .finally(() => {
        delete job.pending;
        if (this.vrImports.get(key) === job) this.notifyEvent?.("vr");
      });
    if (!input.background) return job.pending;
    // The initiating window can close before a background import settles.
    job.pending.catch(() => {});
    return job.status;
  }
  stop() {
    this.queue.stop();
    for (const token of this.openingReviews.keys())
      void this.discardOpeningReview(token);
    for (const job of this.vrImports.values()) job.controller?.abort();
    if (this.vrImports.size) {
      this.vrImports.clear();
      this.notifyEvent?.("vr");
    }
    this.cachePins.clear();
    this.cachePinTimes.clear();
    for (const { controller } of this.active.values()) controller.abort();
    for (const controller of this.previews) controller.abort();
    const gpuRenderer = require("./gpu-renderer.cjs");
    gpuRenderer.clearCache();
    gpuRenderer.dispose();
    spatialRender.disposeSpatialPool();
    this.localStore?.closeAllSync();
  }
  completedArtifactOutput(userId, jobId) {
    const owner = this.owner(userId);
    domain.ensure(
      typeof jobId === "string" && uuid.test(jobId),
      "制作结果引用无效",
    );
    const state = this.store(owner);
    const job = state.jobs.find((item) => item.id === jobId);
    domain.ensure(job && job.status === "succeeded", "本机制作任务尚未完成");
    domain.ensure(
      !job.sample &&
        !job.property?.sample &&
        job.property?.id !== "panorama-cc0-sample",
      "示例成片不能登记为正式成果",
    );
    // This producer-owned port exports completed files only. Consumers never read checkpoints.
    const productionItem = state.production?.items?.find(
      (item) => item.jobId === job.id,
    );
    return {
      source: {
        producer: "panorama",
        taskId: job.id,
        revision: job.draftRevision,
      },
      billingTaskId: this.billingContext(job.draftId, productionItem).taskId,
      content: {
        title: job.property.title,
        script: job.segments.map((segment) => segment.text).join("\n\n"),
        property: { id: job.property.id, title: job.property.title },
      },
      files: {
        video: path.join(this.directory(owner), "jobs", job.id, "final.mp4"),
        cover: path.join(this.directory(owner), "jobs", job.id, "cover.jpg"),
      },
      sample: false,
    };
  }
  async previewFile(userId, url) {
    const owner = this.owner(userId);
    const thumb = url.pathname.startsWith("/" + owner + "/thumbnail/");
    const source = new URL(url);
    if (thumb)
      source.pathname = source.pathname.replace("/thumbnail/", "/assets/");
    const file = this.mediaFile(userId, source);
    if (!/\.(?:jpg|png)$/i.test(file)) return file;
    try {
      await previewImages.verifyImage(file);
    } catch (error) {
      if (
        path.basename(file) !== "cover.jpg" ||
        !["ENOENT", "IMAGE_DECODE_FAILED"].includes(error.code)
      )
        throw error;
      return previewImages.videoPoster(
        path.join(path.dirname(file), "final.mp4"),
        path.join(this.directory(owner), "cache"),
      );
    }
    if (!thumb) return file;
    return previewImages.thumbnailImage(
      file,
      path.join(this.directory(owner), "cache", "thumb-" + path.basename(file)),
      640,
    );
  }
  mediaFile(userId, url) {
    const owner = this.owner(userId);
    const prefix = `/${owner}/`;
    domain.ensure(url.pathname.startsWith(prefix), "无权访问此素材");
    const relative = url.pathname.slice(prefix.length);
    if (relative.startsWith("opening-review/")) {
      const match = /^opening-review\/([a-f0-9-]{36})(\/trim)?\.mp4$/.exec(
        relative,
      );
      const entry = match && this.openingReviews.get(match[1]);
      domain.ensure(
        entry?.owner === owner && (!match[2] || entry.trimmed),
        "开场试听已结束",
      );
      return match[2] ? entry.trimmed.file : entry.file;
    }
    if (relative.startsWith("music/"))
      return music.file(this.root, this.directory(owner), relative.slice(6));
    domain.ensure(
      /^assets\/[a-f0-9]{64}\.(jpg|png)$/.test(relative) ||
        /^framecraft\/samples\/[a-f0-9]{64}\/(sample\.mp4|caption\.jpg)$/.test(
          relative,
        ) ||
        /^framecraft\/attachments\/[a-f0-9]{64}\/(sample\.mp4|cover\.jpg|caption\.jpg)$/.test(
          relative,
        ) ||
        /^cache\/spatial-[a-f0-9]{64}\.mp4$/.test(relative) ||
        /^cache\/frame-[a-f0-9]{64}\.jpg$/.test(relative) ||
        /^opening\/[a-f0-9]{64}\.mp4$/.test(relative) ||
        /^preview\/segment-[a-f0-9]{64}\.wav$/.test(relative) ||
        /^jobs\/[a-f0-9-]{36}\/(final\.mp4|cover\.jpg|narration\.wav)$/.test(
          relative,
        ) ||
        /^framecraft\/covers\/[a-f0-9]{24}\.(jpg|jpeg|png|webp)$/.test(
          relative,
        ) ||
        /^framecraft\/previews\/[a-f0-9-]{36}\/(cover|frame)\.jpg$/.test(
          relative,
        ) ||
        /^framecraft\/renders\/[a-f0-9-]{36}\/(final\.mp4|cover\.jpg)$/.test(
          relative,
        ),
      "素材地址无效",
    );
    return path.join(this.directory(owner), relative);
  }
  async jobFrameCraftPackage(owner, job, signal) {
    const directPath = job.templateSnapshot?.framecraftPackagePath;
    if (directPath) {
      const schema = await framecraft.inspectPackage(directPath, { signal });
      domain.ensure(
        schema.kind === "pack",
        "仅支持使用成套全流程模板制作视频，请重新选择",
      );
      return { packagePath: directPath, key: schema.key };
    }
    return this.resolveFrameCraftPackage(
      owner,
      job.config.framecraftPackageId ||
        job.templateSnapshot?.framecraftPackageId,
      signal,
      { useBundledTour: isDefaultTour(job.templateSnapshot) },
    );
  }
  async resolveFrameCraftPackage(owner, packageId, signal, { useBundledTour = true } = {}) {
    const dir = this.directory(owner);
    if (
      typeof packageId === "string" &&
      packageId.startsWith("fc-") &&
      this.framecraftCloud
    ) {
      const original = await this.framecraftCloud.resolve(owner, packageId);
      const tour = useBundledTour && bundledTour(packageId);
      const filePath = tour
        ? framecraft.defaultTemplateDirs().map(dir => path.join(dir, tour + ".zip")).find(file => fs.existsSync(file))
        : original;
      domain.ensure(filePath, "未找到内置带看模板，请重新安装温度家");
      const schema = await framecraft.inspectPackage(filePath, { signal });
      domain.ensure(
        schema.kind === "pack",
        "仅支持使用成套全流程模板制作视频，请重新选择",
      );
      const cached = (this.store(owner).cloudFramecraftPackages || []).find(
        (item) => item.id === packageId,
      );
      return {
        id: packageId,
        source: "cloud",
        builtin: false,
        cloud: true,
        filename: cached?.filename || path.basename(filePath),
        packagePath: filePath,
        key: schema.key,
        kind: schema.kind,
        name: cached?.name || schema.name,
        schema,
      };
    }
    return framecraftPackages.resolvePackage(dir, packageId, signal);
  }
  async handleFrameCraft(
    owner,
    action,
    input = {},
    selectedFiles,
    assertCurrent,
  ) {
    const dir = this.directory(owner);
    const state = this.store(owner);
    if (action === "status") {
      const [localPackages, cloudPackages] = await Promise.all([
        framecraftPackages.listPackages(dir),
        this.framecraftCloud
          ? this.framecraftCloud
              .list(owner, Boolean(input.refresh))
              .catch(() => state.cloudFramecraftPackages || [])
          : Promise.resolve([]),
      ]);
      const localTagged = localPackages.map(
        ({ packagePath: _hidden, ...pub }) => ({
          ...pub,
          source: pub.builtin ? "builtin" : "local",
        }),
      );
      const packages = [...cloudPackages, ...localTagged].filter(
        (row) => row.kind === "pack",
      );
      const renders = (state.framecraftRenders || [])
        .slice(0, 20)
        .map((item) => ({
          ...item,
          videoUrl: item.videoRel ? this.url(owner, item.videoRel) : undefined,
          coverUrl: item.coverRel ? this.url(owner, item.coverRel) : undefined,
        }));
      const openingVideos = Object.values(state.openingAssets || {})
        .filter((clip) => clip && clip.id && !clip.deleted)
        .map((clip) => ({
          id: clip.id,
          name: clip.name || "已导入开场视频",
          duration: clip.duration || 0,
        }));
      return {
        runtime: framecraft.runtimeInfo(),
        packages,
        renders,
        openingVideos,
      };
    }
    if (action === "ai-copy") {
      domain.ensure(this.remote, "当前处于离线模式，无法调用云端 AI 生成文案");
      const pkg = await this.resolveFrameCraftPackage(owner, input.packageId);
      assertCurrent();
      const schema = pkg.schema?.copy_plan
        ? pkg.schema
        : await framecraft.inspectPackage(pkg.packagePath, {
            key: pkg.key,
          });
      assertCurrent();
      const res = await this.remote("framecraft-copy", {
        property: input.property || {},
        copyPlan: schema.copy_plan || {},
        openingText: input.openingText || "",
      });
      return res;
    }
    if (action === "import") {
      const source =
        selectedFiles?.[0] ||
        input.filePath ||
        (await this.dialogs.openFrameCraftPackage?.());
      assertCurrent();
      if (!source) return null;
      const imported = await framecraftPackages.importPackage(dir, source);
      assertCurrent();
      const { packagePath: _hidden, ...pub } = imported;
      return pub;
    }
    if (action === "remove") {
      return framecraftPackages.removePackage(dir, input.id);
    }
    if (action === "panorama-sequence") {
      const pkg = await this.resolveFrameCraftPackage(owner, input.packageId);
      assertCurrent();
      return pkg.schema?.panorama_sequence ?? null;
    }
    if (action === "selection-schema") {
      const pkg = await this.resolveFrameCraftPackage(owner, input.packageId);
      assertCurrent();
      const { inputs, canvas, recommended_items, selection_bounds } = pkg.schema || {};
      return {
        ...(isDefaultTour(pkg) && { key: pkg.key }),
        ...(inputs && { inputs }), ...(canvas && { canvas }),
        recommended_items: recommended_items ?? null,
        selection_bounds: selection_bounds ?? null,
      };
    }
    if (action === "canvas") {
      const pkg = await this.resolveFrameCraftPackage(owner, input.packageId);
      assertCurrent();
      return pkg.schema?.canvas || null;
    }
    if (action === "restore-cover") {
      const file = await framecraft.ownedCoverFile(dir, input.path);
      assertCurrent();
      if (!file) return null;
      const relative = path.relative(dir, file).split(path.sep).join("/");
      return {
        path: file,
        relative,
        url: this.url(owner, relative),
        name: path.basename(file),
      };
    }
    if (action === "pick-cover") {
      const source =
        selectedFiles?.[0] ||
        input.filePath ||
        (await this.dialogs.openCoverImage?.());
      assertCurrent();
      if (!source) return null;
      const saved = await framecraftPackages.importCoverImage(dir, source);
      return {
        ...saved,
        url: this.url(owner, saved.relative),
      };
    }
    if (action === "export-file") {
      const target = (state.framecraftRenders || []).find(
        (item) => item.id === input.renderId,
      );
      domain.ensure(target, "找不到对应的生成记录");
      const isCover = input.kind === "cover";
      const rel = isCover ? target.coverRel : target.videoRel;
      domain.ensure(rel, isCover ? "此记录没有封面图" : "此记录没有视频文件");
      const src = path.join(dir, rel);
      const base = (target.packageName || "framecraft").replace(
        /[\\/:*?"<>|]/g,
        "_",
      );
      const dest = isCover
        ? await this.dialogs.saveImage?.(`${base}-cover.jpg`)
        : await this.dialogs.save?.(`${base}.mp4`);
      assertCurrent();
      if (!dest) return { canceled: true };
      await fsp.copyFile(src, dest);
      return { canceled: false, path: dest };
    }
    if (["preview", "render", "samples", "attached-samples"].includes(action)) {
      if (action === "render" && input.packageId?.startsWith("fc-")) {
        const published = await this.framecraftCloud?.list(owner, true);
        assertCurrent();
        domain.ensure(
          published?.some((p) => p.id === input.packageId),
          "模板已下架，请重新选择",
        );
      }
      const pkg = await this.resolveFrameCraftPackage(owner, input.packageId);
      assertCurrent();
      domain.ensure(
        (!input.key || input.key === pkg.key ||
          (bundledTour(pkg.id) && input.key === state.cloudFramecraftPackages?.find(row => row.id === pkg.id)?.key)) &&
          (!input.targetKind || input.targetKind === "pack") &&
          !Object.keys(input.parts || {}).length,
        "仅支持预览或执行成套全流程模板包",
      );
      if (action === "samples" || action === "attached-samples") {
        // The old embedded sample shows the previous layout. Use the normal
        // on-demand renderer for the updated cover, captions and video.
        if (action === "attached-samples" && bundledTour(pkg.id)) return {};
        const controller = new AbortController();
        this.previews.add(controller);
        try {
          if (action === "attached-samples") {
            const attached = await attachedSamples(dir, pkg, controller.signal);
            assertCurrent();
            return Object.fromEntries(
              Object.entries(attached).map(([key, relative]) => [
                key,
                this.url(owner, relative),
              ]),
            );
          }
          const samples = await renderSamples(
            dir,
            pkg,
            path.resolve(this.sampleRoot, ".."),
            controller.signal,
          );
          assertCurrent();
          return {
            videoUrl: this.url(owner, samples.video),
            captionUrl: samples.caption
              ? this.url(owner, samples.caption)
              : null,
          };
        } finally {
          this.previews.delete(controller);
        }
      }
      if (action === "preview" && input.coverOnly) {
        const chosenPhoto =
          !framecraft.usesTimelineCover(pkg.schema) && input.coverImagePath;
        const imageFile = chosenPhoto
          ? await framecraft.ownedCoverFile(dir, chosenPhoto)
          : path.resolve(this.sampleRoot, "..", "interior-1.jpg");
        domain.ensure(imageFile, "请重新选择封面底图");
        const controller = new AbortController();
        this.previews.add(controller);
        try {
          const layout = await framecraft.previewCoverLayout(
            pkg,
            imageFile,
            input.property,
            input.copy,
            controller.signal,
          );
          assertCurrent();
          return layout;
        } finally {
          this.previews.delete(controller);
        }
      }
      let scenes = [];
      let property = input.property || {};
      if (input.propertyId) {
        const savedImport = state.imports?.[input.propertyId];
        if (savedImport?.scenes?.length) {
          scenes = savedImport.scenes;
          property = { ...(savedImport.property || {}), ...property };
        } else if (input.propertyId === "panorama-cc0-sample") {
          const sample = await this.loadSample(owner, assertCurrent);
          scenes = sample.scenes || [];
          property = { ...(sample.property || {}), ...property };
        }
      }
      const openingVideoPath = input.openingVideoId
        ? await this.readyOpeningFile(owner, input.openingVideoId)
        : undefined;
      const openingAsset = input.openingVideoId
        ? state.openingAssets?.[input.openingVideoId]
        : undefined;
      const musicFile = input.musicId
        ? await this.resolveMusic(owner, input.musicId)
        : undefined;

      let coverImagePath;
      if (!framecraft.usesTimelineCover(pkg.schema) && input.coverImagePath) {
        coverImagePath = await framecraft.ownedCoverFile(
          dir,
          input.coverImagePath,
        );
        domain.ensure(coverImagePath, "请重新选择封面底图");
      }

      const controller = new AbortController();
      this.previews.add(controller);
      try {
        let floorplan;
        if (input.propertyId && pkg.schema?.inputs?.floorplan?.type === "image") {
          const floorplanAsset = await factory.propertyFloorplanAsset(dir, state.imports[input.propertyId]);
          assertCurrent();
          floorplan = framecraft.jobFloorplanPath(dir, { schema: pkg.schema, floorplanAsset });
        }
        const payload = framecraft.buildFrameCraftPayload({
          property,
          shots: await preparePanoramaShots(
            dir,
            isDefaultTour(pkg)
              ? scenes.filter(scene => !scene.kind || scene.kind === "panorama").slice(0, 6)
              : scenes,
            controller.signal,
          ),
          ownerDir: dir,
          coverImagePath,
          openingVideoPath,
          openingCaptions:
            input.openingCaptions || openingAsset?.captions || [],
          musicFile,
          copy: input.copy || {},
          inputs: {
            ...input.inputs,
            ...(floorplan && { floorplan }),
          },
          params: input.params,
          coverFields: input.coverFields,
          voiceName: input.autoVoice ? "本机中文语音" : undefined,
        });
        if (scenes.length && !isDefaultTour(pkg)) payload.complete_panorama_shots = true;

        const runId = crypto.randomUUID();
        if (action === "preview") {
          const outDir = path.join(dir, "framecraft", "previews", runId);
          await fsp.mkdir(outDir, { recursive: true });
          const outCover = path.join(outDir, "cover.jpg");
          const outFrame = path.join(outDir, "frame.jpg");
          const res = await framecraft.previewPackage(
            pkg.packagePath,
            payload,
            {
              key: pkg.key,
              frame: input.frame ?? 0,
              outCover,
              outFrame,
              autoCopy: Boolean(input.autoCopy),
              autoVoice: Boolean(input.autoVoice),
              workDir: outDir,
              signal: controller.signal,
            },
          );
          assertCurrent();
          return {
            coverUrl: res.cover_path
              ? this.url(owner, `framecraft/previews/${runId}/cover.jpg`)
              : undefined,
            frameUrl: res.frame_path
              ? this.url(owner, `framecraft/previews/${runId}/frame.jpg`)
              : undefined,
            frames: res.frames,
            fps: res.fps,
            layout: res.layout,
            canvas: res.canvas,
            coverCanvas: res.cover_canvas,
          };
        }

        const outDir = path.join(dir, "framecraft", "renders", runId);
        await fsp.mkdir(outDir, { recursive: true });
        const outVideo = path.join(outDir, "final.mp4");
        const outCover = path.join(outDir, "cover.jpg");
        const outManifest = path.join(outDir, "timeline.json");

        const res = await framecraft.renderPackage(pkg.packagePath, payload, {
          key: pkg.key,
          outVideo,
          outCover,
          outManifest,
          autoCopy: Boolean(input.autoCopy),
          autoVoice: Boolean(input.autoVoice),
          workDir: outDir,
          signal: controller.signal,
        });
        assertCurrent();

        const record = {
          id: runId,
          packageId: pkg.id,
          packageName: pkg.name,
          key: res.key,
          kind: pkg.kind,
          digest: res.digest,
          frames: res.frames,
          fps: res.fps,
          duration: res.fps > 0 ? Number((res.frames / res.fps).toFixed(2)) : 0,
          videoRel: res.video_path
            ? `framecraft/renders/${runId}/final.mp4`
            : undefined,
          coverRel: res.cover_path
            ? `framecraft/renders/${runId}/cover.jpg`
            : undefined,
          createdAt: new Date().toISOString(),
        };
        state.framecraftRenders = [
          record,
          ...(state.framecraftRenders || []),
        ].slice(0, 30);
        this.persist(owner);
        return {
          ...record,
          videoUrl: record.videoRel
            ? this.url(owner, record.videoRel)
            : undefined,
          coverUrl: record.coverRel
            ? this.url(owner, record.coverRel)
            : undefined,
        };
      } finally {
        this.previews.delete(controller);
      }
    }
    throw new Error("不支持的 FrameCraft 操作：" + action);
  }
}
module.exports = { PanoramaWorkflow };
