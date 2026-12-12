import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const framecraft = require("./framecraft.cjs");
const {
  panoramaTiming,
  estimateBodyMs,
  timedCopyPlan,
  isDefaultTour,
  bundledTour,
} = require("./panorama-sequence.mjs");
const { resolveTemplateShotLimits } = require("./shot-framing.mjs");
const framecraftPackages = require("./framecraft-packages.cjs");
const { PanoramaWorkflow } = require("../panorama/workflow.cjs");
const { FrameCraftCloud } = require("./framecraft-cloud.cjs");
const media = require("../panorama/media.cjs");

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await require("../panorama/local-store.cjs").closeAllSync();
  for (const root of roots.splice(0)) {
    if (!root.startsWith(path.resolve("output/framecraft-tests") + path.sep))
      throw new Error("Unsafe cleanup path");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot() {
  const parent = path.resolve("output/framecraft-tests");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "case-"));
  roots.push(root);
  return root;
}

function cloudQueueFixture(sample = false, autoCover = false) {
  const root = makeRoot();
  const bytes = fs.readFileSync(
    path.resolve(
      autoCover
        ? "output/framecraft-templates/wendujia-short-tour.zip"
        : "tests/fixtures/framecraft/legacy-short-tour.zip",
    ),
  );
  const sha = createHash("sha256").update(bytes).digest("hex");
  const row = { id: `fc-${sha}.zip`, name: "云端短视频", version: "1.0.0" };
  const published = [row];
  const copy = {
    cover_title: "原始封面",
    cover_subtitle: "示例副标题",
    body: "跟随镜头走进客厅，看看通向其他房间的路线。".repeat(4),
  };
  const remote = vi.fn(async (op: string, input: any) => {
    if (op === "capabilities") {
      expect(input).not.toHaveProperty("templateIds");
      return {
        ai: true,
        ...(input.bundleCatalog && {
          catalogVersion: "v1",
          framecraftPackages: published,
        }),
      };
    }
    if (op === "framecraft-copy") return { copy };
    if (op === "voice-list" || op === "reserve-video-hold") return {};
    throw new Error("Unexpected operation " + op);
  });
  const workflow = new PanoramaWorkflow(root, "", {}, remote);
  workflow.capabilityPromise = Promise.resolve({
    ffmpeg: true,
    ffprobe: true,
    voices: [{ name: "本机测试音色", language: "zh-CN" }],
  });
  const owner = workflow.owner("user-queue");
  const dir = workflow.directory(owner);
  const api = vi.fn(async (route: string, binary: boolean) => {
    if (!binary && route === "/v1/framecraft/packages") return published;
    if (
      binary &&
      published.length &&
      route === `/v1/framecraft/file/${row.id}?delivery=direct`
    )
      return bytes;
    throw new Error("Unexpected route " + route);
  });
  workflow.framecraftCloud = new FrameCraftCloud(workflow, api, () => {});
  vi.spyOn(workflow.queue, "pump").mockImplementation(() => {});
  const property = {
    id: sample ? "panorama-cc0-sample" : "house",
    sample,
    title: "示例两居",
    community: "测试小区",
    sellingPoints: ["南北通透"],
  };
  const state = workflow.store(owner);
  const panorama = fs.readFileSync(
    path.resolve("apps/desktop/public/media/panoramas/lebombo.jpg"),
  );
  const asset = createHash("sha256").update(panorama).digest("hex") + ".jpg";
  fs.mkdirSync(path.join(dir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "assets", asset), panorama);
  const faces = ["front", "left", "right"];
  const scenes = ["客厅", "卧室"].map((room) => ({
    id: randomUUID(),
    kind: "panorama",
    asset,
    room,
    description: "",
    yaw: 0,
    views: Object.fromEntries(faces.map((face) => [face, asset])),
  }));
  state.imports[property.id] = { property, scenes };
  workflow.factoryProperties = async () => ({ rows: [property] });
  const pair = {
    propertyId: property.id,
    templateId: row.id,
    version: row.version,
  };
  const input = {
    requestId: randomUUID(),
    pairs: [pair],
    sceneIdsByProperty: {
      [property.id]: scenes.flatMap((scene) =>
        faces.map((face) => scene.id + ":" + face),
      ),
    },
  };
  const call = (method: string, data = {}) =>
    workflow.handle("user-queue", method, data);
  return {
    workflow,
    state,
    dir,
    call,
    input,
    row,
    published,
    api,
    remote,
    copy,
  };
}

function writeSilentWav(filePath: string, durationSec = 0.6) {
  const sampleRate = 24000;
  const samples = Math.max(2400, Math.round(sampleRate * durationSec));
  const dataSize = samples * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, Buffer.alloc(dataSize)]));
}

describe("FrameCraft desktop integration", () => {
  it("uses the revised public rules for new jobs and keeps existing snapshots pinned", async () => {
    const { workflow } = cloudQueueFixture();
    const owner = workflow.owner("user-queue");
    const id = "fc-f6605f3bcd354a8a0b5185a5ed64c2fef1d249f1e7bdc398b59288fd2092d433.zip";
    const original = path.resolve("tests/fixtures/framecraft/legacy-short-tour.zip");
    vi.spyOn(workflow.framecraftCloud, "resolve").mockResolvedValue(original);
    const revised = await workflow.resolveFrameCraftPackage(owner, id);
    expect(revised.key).toBe("wdj-tour-voice@1.2.0");
    const config = { framecraftPackageId: id };
    const pinned = await workflow.jobFrameCraftPackage(owner, { config, templateSnapshot: { id } });
    expect(pinned.packagePath).toBe(original);
    const current = await workflow.jobFrameCraftPackage(owner, { config, templateSnapshot: revised });
    expect(current.packagePath).toBe(revised.packagePath);
  }, 20000);

  it("stops at narration end inside a shot and only cycles the visuals after 24 seconds", async () => {
    const id = "fc-f6605f3bcd354a8a0b5185a5ed64c2fef1d249f1e7bdc398b59288fd2092d433.zip";
    expect(bundledTour(id)).toBe("wdj-tour-voice");
    expect(bundledTour("fc-" + "a".repeat(64) + ".zip")).toBeUndefined();
    const rules = path.resolve("templates/tours/wdj-tour-voice.zip");
    const schema = await framecraft.inspectPackage(rules);
    const template = { schema };
    expect(isDefaultTour(template)).toBe(true);
    expect(resolveTemplateShotLimits(template)).toMatchObject({ minShots: 6, maxShots: 6, fixed: true });
    const timing = panoramaTiming(schema.panorama_sequence, 6);
    expect(timing.roundMs).toBe(24000);
    for (const ms of [18000, 24000, 24100, 26300, 51000]) {
      expect(estimateBodyMs(timing, ms, template)).toBe(ms);
    }
    const workDir = makeRoot();
    const scenes = Array.from({ length: 6 }, (_, index) => ({
      id: "room-" + index,
      panorama: path.resolve("apps/desktop/public/media/panoramas/lebombo.jpg"),
    }));
    for (const seconds of [18, 24, 26.3]) {
      const file = path.join(workDir, "voice.wav");
      writeSilentWav(file, seconds);
      const text = "房".repeat(110);
      const preview = await framecraft.previewPackage(rules, framecraft.buildFrameCraftPayload({
        property: { community: "示例小区" }, scenes,
        copy: { cover_title: "南北通透", cover_subtitle: "建面89㎡", body: text },
        voiceTrack: { file, text, rate: 1.1, cues: [{ start: 0, end: seconds, text }] },
      }), { workDir, outFrame: path.join(workDir, "frame.jpg") });
      expect(preview.frames / preview.fps).toBeCloseTo(seconds, 2);
      expect(preview.layout).toHaveLength(Math.ceil(seconds / 4));
      if (seconds > 24) expect(preview.layout.at(-1)).toMatchObject({ shot: "room-0", passIndex: 1 });
    }
    const { narrationLength } = require("./narration-length.mjs");
    for (const count of [99, 100, 110, 120, 121]) {
      expect(narrationLength({ kind: "narration", text: "房".repeat(count - 1) + "。" }, "zh-CN", template))
        .toMatchObject({ count, valid: count >= 100 && count <= 120 });
    }
  }, 30000);
  it("checks and pins the same property's available floorplan before creating a tour", async () => {
    const { call, dir, input, row, state, workflow } = cloudQueueFixture(false, true);
    const pkg = await workflow.resolveFrameCraftPackage(workflow.owner("user-queue"), row.id);
    vi.spyOn(workflow, "resolveFrameCraftPackage").mockResolvedValue({
      ...pkg, schema: { ...pkg.schema, inputs: { floorplan: { type: "image" } } },
    });
    const propertyId = input.pairs[0].propertyId;
    const saved = state.imports[propertyId];
    const asset = saved.scenes[0].asset;
    saved.references = [
      { category: "photo", asset },
      { category: "floorplan", asset: "f".repeat(64) + ".png" },
    ];
    const check = () => call("factory-missing-floorplans", { propertyIds: [propertyId, "other"] });
    expect(await check()).toEqual([propertyId, "other"]);
    expect((await call("factory-create", input)).issues[0].error).toContain("普通版");
    expect(state.production.items).toHaveLength(0);
    saved.references.push({ category: "floorplan", asset });
    expect(await check()).toEqual(["other"]);
    expect((await call("factory-create", input)).issues).toEqual([]);
    const snapshot = state.production.items[0].templateSnapshot;
    expect(framecraft.jobFloorplanPath(dir, snapshot)).toBe(path.join(dir, "assets", asset));
    expect(framecraft.jobFloorplanPath(dir, { schema: {} })).toBeUndefined();
    expect(() => framecraft.jobFloorplanPath(dir, { ...snapshot, floorplanAsset: "../other.jpg" })).toThrow(/户型图/);
  }, 30000);
  it("converts eight selected cube views once per station and preserves the camera directions", async () => {
    const root = makeRoot();
    const assets = path.join(root, "assets");
    fs.mkdirSync(assets);
    const { ffmpeg } = framecraft.resolveMediaTools();
    const { preparePanoramaShots } = require("./station-projection.cjs");
    const store = (color: string) => {
      const bytes = execFileSync(ffmpeg, [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=${color}:s=64x64`,
        "-frames:v",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
        "-",
      ]);
      const file = createHash("sha256").update(bytes).digest("hex") + ".png";
      fs.writeFileSync(path.join(assets, file), bytes);
      return file;
    };
    const cube = {
      front: store("red"),
      right: store("lime"),
      left: store("blue"),
      back: store("yellow"),
      up: store("white"),
      down: store("black"),
    };
    const second = { ...cube, front: cube.back, back: cube.front };
    const scenes = [cube, second].flatMap((cubeFaces, i) =>
      [0, 90, 180, -90].map((yaw) => ({
        asset: cubeFaces.front,
        cubeFaces,
        room: `点位 ${i + 1}`,
        yaw,
      })),
    );
    const shots = await preparePanoramaShots(root, scenes);
    expect(shots.map((s: any) => s.yaw_deg)).toEqual(scenes.map((s) => s.yaw));
    expect(new Set(shots.map((s: any) => s.panorama)).size).toBe(2);
    const file = shots[0].panorama;
    const dims = require("../panorama/preview-images.cjs").jpegDimensions(
      fs.readFileSync(file),
      true,
    );
    expect(dims).toEqual({ width: 4096, height: 2048 });
    for (const [yaw, channel] of [
      [0, 0],
      [90, 1],
      [-90, 2],
    ]) {
      const pixel = execFileSync(ffmpeg, [
        "-v",
        "error",
        "-i",
        file,
        "-vf",
        `v360=input=e:output=flat:yaw=${yaw}:w=16:h=16:h_fov=15:v_fov=15,format=rgb24,crop=1:1:8:8`,
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-",
      ]);
      expect(pixel[channel]).toBeGreaterThan(230);
    }
    const before = fs.statSync(file).mtimeMs;
    await preparePanoramaShots(root, scenes);
    expect(fs.statSync(file).mtimeMs).toBe(before);
    await expect(
      preparePanoramaShots(root, [{ asset: cube.front, room: "书房" }]),
    ).rejects.toThrow(/书房.*完整全景/);
    fs.unlinkSync(path.join(assets, cube.back));
    await expect(preparePanoramaShots(root, scenes)).rejects.toThrow(
      /点位 1.*缺少全景/,
    );
  });
  it("resolves legacy, spatial and schema-defined shot counts", () => {
    const vrList = (min_items: number, max_items: number) => ({
      inputs: {
        other: { type: "media_list", max_items: 2 },
        vr: { semantic: "realestate.vr_shots", min_items, max_items },
      },
    });
    const flexible = { minShots: 6, maxShots: 16, fixed: false };
    const six = { minShots: 6, maxShots: 6, fixed: true };
    expect(resolveTemplateShotLimits(null)).toEqual(flexible);
    expect(resolveTemplateShotLimits({
      ...vrList(1, 16), recommended_items: 3, selection_bounds: { min_items: 2, max_items: 5 },
    })).toEqual({ minShots: 2, maxShots: 5, fixed: false, recommendedShots: 3 });
    expect(resolveTemplateShotLimits({ recommended_items: 20 })).toEqual({
      minShots: 6, maxShots: 20, fixed: false, recommendedShots: 20,
    });
    expect(resolveTemplateShotLimits({ engine: "framecraft" })).toEqual(
      flexible,
    );
    expect(
      resolveTemplateShotLimits({ engine: "legacy", schema: vrList(1, 16) }),
    ).toEqual(six);
    expect(
      resolveTemplateShotLimits({
        production: { config: { cameraMode: "spatial" } },
        schema: vrList(1, 16),
      }),
    ).toEqual(six);
    expect(
      resolveTemplateShotLimits({
        engine: "framecraft",
        schema: vrList(1, 16),
      }),
    ).toEqual(flexible);
    expect(resolveTemplateShotLimits(vrList(4, 4))).toEqual({
      minShots: 4,
      maxShots: 4,
      fixed: true,
    });
    expect(resolveTemplateShotLimits(vrList(8, 20))).toEqual({
      minShots: 8,
      maxShots: 20,
      fixed: false,
    });
    expect(
      resolveTemplateShotLimits({
        inputs: { clips: { type: "media_list", max_items: 128 } },
      }),
    ).toEqual({ minShots: 6, maxShots: 64, fixed: false });
  });

  it("keeps ten chosen views when the same property is queued with flexible and fixed templates", async () => {
    const { call, input, workflow, state, published, row } = cloudQueueFixture(
      false,
      true,
    );
    const pair = input.pairs[0];
    const stations = state.imports[pair.propertyId].scenes;
    const ids = input.sceneIdsByProperty[pair.propertyId];
    for (const room of ["厨房", "书房"]) {
      const scene = { ...stations[0], id: randomUUID(), room };
      stations.push(scene);
      ids.push(scene.id + ":front", scene.id + ":right");
    }
    const fixedId = "fc-" + "b".repeat(64) + ".zip";
    published.push({ ...row, id: fixedId });
    const owner = workflow.owner("user-queue");
    const pkg = await workflow.resolveFrameCraftPackage(owner, row.id);
    vi.spyOn(workflow, "resolveFrameCraftPackage").mockImplementation(
      async (_owner, id) => ({
        ...pkg, id, key: "custom@1.0.0",
        schema: {
          ...pkg.schema, key: "custom@1.0.0", recommended_items: null, selection_bounds: null,
          inputs: { vr: { type: "panorama_list", max_items: id === fixedId ? 6 : 16 } },
        },
      }),
    );
    input.pairs.push({ ...pair, templateId: fixedId });
    const fixedOnly = await call("factory-create", {
      ...input,
      requestId: randomUUID(),
      pairs: [input.pairs[1]],
    });
    expect(fixedOnly.issues).toEqual([]);
    expect(state.production.items[0].scenes).toHaveLength(6);
    expect(state.production.items[0].setup.sceneIds).toEqual(ids);
    const result = await call("factory-create", input);
    expect(result.issues).toEqual([]);
    const [flexible, fixed] = state.production.items;
    expect(flexible.scenes).toHaveLength(10);
    expect(fixed.scenes).toEqual(flexible.scenes.slice(0, 6));
    expect(fixed.setup.sceneIds).toEqual(ids);
    expect(flexible.setup.sceneIds).toEqual(ids);

    for (const invalid of [
      [...ids, ids[0]],
      ids.slice(0, 5),
      Array.from({ length: 65 }, (_, i) => String(i)),
    ]) {
      const rejected = await call("factory-create", {
        ...input,
        requestId: randomUUID(),
        sceneIdsByProperty: { [pair.propertyId]: invalid },
      });
      expect(
        rejected.issues.map((issue: { error: string }) => issue.error),
      ).toEqual([
        "每套房源请选择 6 至 16 张不同的方向图",
        "每套房源必须选满 6 张不同的方向图",
      ]);
    }
  }, 30_000);

  it("accepts batch downloads and single-shot filenames up to shot 64", async () => {
    const { input, workflow, call } = cloudQueueFixture();
    const propertyId = input.pairs[0].propertyId;
    const stationId = input.sceneIdsByProperty[propertyId][0].split(":")[0];
    const shots = Array.from(
      { length: 64 },
      (_, index) => `${stationId}:custom:${index}:0`,
    );
    workflow.dialogs.openDirectory = vi.fn().mockResolvedValue(null);
    workflow.dialogs.saveImage = vi.fn().mockResolvedValue(null);
    const batch = (shotIds: string[]) =>
      call("factory-download-shots", { propertyId, shotIds, ratio: "3:4" });
    await expect(batch(shots)).resolves.toEqual({ saved: false });
    await expect(batch([...shots, shots[0]])).rejects.toThrow(
      "请选择 1 至 64 个镜头",
    );
    await call("factory-download-shot", {
      propertyId,
      ratio: "3:4",
      shotId: shots[63],
      index: 64,
    });
    expect(workflow.dialogs.saveImage).toHaveBeenCalledWith(
      expect.stringMatching(/^64_/),
    );
  });

  it("fits the narration target to one pass while retaining template copy limits and whole shots on a loop", () => {
    const plan = {
      body: {
        fields: [{ key: "body", chars: { min: 80, max: 150, target: 100 } }],
      },
    };
    const timing = panoramaTiming(
      { item_duration_ms: 4000, narration_rate: 1.4 },
      10,
      { pace: { baseCps: 5 } },
    );
    expect(timedCopyPlan(plan, timing).body.fields[0].chars).toEqual({
      min: 80,
      max: 150,
      target: 150,
    });
    expect(plan.body.fields[0].chars.target).toBe(100);
    expect(estimateBodyMs(timing, 15300)).toBe(40000);
    expect(estimateBodyMs(timing, 40000)).toBe(40000);
    expect(estimateBodyMs(timing, 40100)).toBe(44000);
    const varied = panoramaTiming(
      {
        item_duration_ms: 4000,
        duration_param: "seconds_ms",
        slot_durations_ms: [2000, null],
      },
      3,
      { framecraftParams: { seconds_ms: 5000 } },
    );
    expect(varied.durations).toEqual([2000, 5000, 2000]);
    expect(estimateBodyMs(varied, 11200)).toBe(16000);
    expect(timedCopyPlan(plan, varied).body.fields[0].chars.target).toBe(80);
  });

  it.each([
    { count: 10, declared: true, explicit: undefined, mode: "narration" },
    { count: 10, declared: true, explicit: 3500 },
    { count: 10, declared: false, mode: "narration" },
    { count: 10, declared: false, mode: "per_shot" },
    { count: 6, declared: false },
  ])(
    "honors template timing for $count panoramas ($declared, $mode, $explicit)",
    async ({ count, declared, explicit, mode }) => {
      const root = makeRoot();
      const file = path.join(root, "audio.wav");
      writeSilentWav(file);
      // Capture the serialized engine input without encoding a video for every schema variant.
      const stop = new Error("captured payload");
      const writes = vi
        .spyOn(fs.promises, "writeFile")
        .mockRejectedValueOnce(stop);
      await expect(
        framecraft.renderJobWithFrameCraft({
          ownerDir: root,
          jobDir: root,
          packagePath: path.resolve(
            "output/framecraft-templates/wendujia-short-tour.zip",
          ),
          audio: [
            { kind: "opening", duration: 10 },
            { file, duration: 24, text: "看客厅" },
          ],
          job: {
            config: {
              framecraftParams:
                explicit === undefined ? {} : { shot_duration_ms: explicit },
            },
            templateSnapshot: {
              schema: {
                cover_source: { mode: "timeline_frame" },
                copy_plan: { body: { mode } },
                params: declared
                  ? {
                      shot_duration_ms: {
                        semantic: "video.render.item_duration_ms",
                        min: 2300,
                        max: 6000,
                      },
                    }
                  : {},
              },
            },
            scenes: [
              ...Array.from({ length: count }, () => ({
                panorama: path.resolve(
                  "apps/desktop/public/media/panoramas/lebombo.jpg",
                ),
              })),
              { kind: "photo", panorama: "photo.jpg" },
            ],
          },
        }),
      ).rejects.toBe(stop);
      const [payloadFile, serialized] = writes.mock.calls[0];
      expect(path.basename(String(payloadFile))).toBe("payload.json");
      const payload = JSON.parse(String(serialized));
      expect(payload.voice).toEqual({
        file: path.join(root, "narration.wav"),
        text: "看客厅",
        rate: 1,
        cues: [{ start: 0, end: 24, text: "看客厅" }],
      });
      expect(payload.params).toEqual(
        explicit === undefined ? undefined : { shot_duration_ms: explicit },
      );
      expect(payload.input.shots).toHaveLength(count);
      for (const shot of payload.input.shots)
        expect(shot.duration_ms).toBeUndefined();
      expect(payload.complete_panorama_shots).toBe(true);
    },
  );

  it.each(["cover", "opening", "body", "ending", "copy"])(
    "hides a cloud %s fragment and rejects it at factory creation",
    async (kind) => {
      const { call, row, input, state, workflow, api } = cloudQueueFixture();
      Object.assign(row, { kind });
      const owner = workflow.owner("user-queue");
      expect(await workflow.framecraftCloud.list(owner, true)).toEqual([]);
      expect((await call("factory-catalog")).framecraftPackages).toEqual([]);
      expect(api.mock.calls.some(([, binary]) => binary)).toBe(false);
      // A stale or incompatible catalog provider must also fail the queue's own check.
      vi.spyOn(workflow.framecraftCloud, "list").mockResolvedValue([row]);
      const message = "仅支持使用成套全流程模板制作视频，请重新选择";
      await expect(call("factory-create", input)).rejects.toThrow(message);
      await expect(
        workflow.queue.latestTemplate(
          owner,
          { config: { templateId: row.id } },
          () => {},
        ),
      ).rejects.toThrow(message);
      expect(state.production.items).toHaveLength(0);
    },
  );

  it("inspects and previews the Go composer's pack with built-in blank stages and fallback copy", async () => {
    const root = makeRoot();
    const go = path.resolve(
      "output/tools/go/bin",
      process.platform === "win32" ? "go.exe" : "go",
    );
    execFileSync(
      fs.existsSync(go) ? go : "go",
      [
        "test",
        "-count=1",
        "-run",
        "^TestFrameCraftComposeSidecarFixture$",
        ".",
      ],
      {
        cwd: path.resolve("services/cloud"),
        env: { ...process.env, FRAMECRAFT_TEST_FIXTURE_DIR: root },
      },
    );
    const file = path.join(root, "pack.zip");
    const schema = await framecraft.inspectPackage(file);
    expect(schema.kind).toBe("pack");
    expect(schema.parts).toMatchObject({
      cover: "test-cover@1.0.0",
      body: "test-body@1.0.0",
      opening: "builtin.blank-opening@1.0.0",
      ending: "builtin.blank-ending@1.0.0",
      copy: expect.stringMatching(/^composed-copy-[0-9a-f]{8}@1\.0\.0$/),
    });
    const outCover = path.join(root, "cover.jpg"),
      outFrame = path.join(root, "frame.jpg");
    await framecraft.previewPackage(
      file,
      framecraft.buildFrameCraftPayload({
        property: {},
        scenes: [],
        ownerDir: root,
      }),
      { workDir: root, outCover, outFrame },
    );
    for (const file of [outCover, outFrame])
      expect(fs.statSync(file).size).toBeGreaterThan(0);
    const workflow = new PanoramaWorkflow(root, "", {});
    const imported = await workflow.handle("pack-user", "framecraft-import", {
      filePath: file,
    });
    const preview = await workflow.handle("pack-user", "framecraft-preview", {
      packageId: imported.id,
    });
    expect(preview.coverUrl).toMatch(
      /^keagent:\/\/media\/.+\/framecraft\/previews\/.+\/cover\.jpg$/,
    );
    expect(preview.frameUrl).toBeTruthy();
  }, 90_000);

  it("rejects fragment imports and hides fragments in an older local index", async () => {
    const root = makeRoot();
    const file = path.join(root, "fragment.zip");
    fs.writeFileSync(file, "fixture");
    vi.spyOn(framecraft, "inspectPackage").mockResolvedValue({
      kind: "opening",
    });
    await expect(framecraftPackages.importPackage(root, file)).rejects.toThrow(
      "仅支持导入成套全流程模板包（.zip）",
    );
    vi.restoreAllMocks();
    const dir = path.join(root, "framecraft");
    fs.mkdirSync(path.join(dir, "packages"), { recursive: true });
    fs.copyFileSync(file, path.join(dir, "packages", "old.zip"));
    fs.writeFileSync(
      path.join(dir, "packages.json"),
      JSON.stringify([{ id: "pkg:old", kind: "body", storedName: "old.zip" }]),
    );
    expect(
      (await framecraftPackages.listPackages(root)).some(
        (p: any) => p.kind !== "pack",
      ),
    ).toBe(false);
  });

  it("refreshes a package-only catalog, retaining unlisted files until their tasks finish", async () => {
    const { state, dir, call, row, published, remote } = cloudQueueFixture();
    const removed = { ...row, id: "fc-" + "b".repeat(64) + ".zip" };
    published.push(removed);
    const catalog = await call("factory-catalog");
    expect(catalog.framecraftPackages).toEqual(state.cloudFramecraftPackages);
    expect(catalog.framecraftPackages.map((pkg: any) => pkg.id)).toEqual([
      row.id,
      removed.id,
    ]);
    const folder = path.join(dir, "framecraft", "cloud");
    fs.mkdirSync(folder, { recursive: true });
    for (const pkg of published)
      fs.writeFileSync(path.join(folder, pkg.id), "cached");
    const task = { phase: "review", config: { framecraftPackageId: row.id } };
    state.production.items.push(task);
    published.length = 0;
    remote.mockResolvedValueOnce({ catalogVersion: "v1" });
    expect((await call("factory-catalog")).framecraftPackages).toEqual(
      catalog.framecraftPackages,
    );
    expect((await call("factory-catalog")).framecraftPackages).toEqual([]);
    expect(state.cloudFramecraftPackages).toEqual([]);
    expect(
      (await call("factory-catalog", { cachedOnly: true })).framecraftPackages,
    ).toEqual([]);
    expect(fs.existsSync(path.join(folder, removed.id))).toBe(false);
    expect(fs.existsSync(path.join(folder, row.id))).toBe(true);
    task.phase = "done";
    remote.mockResolvedValueOnce({ catalogVersion: "v1" });
    await call("factory-catalog");
    expect(fs.existsSync(path.join(folder, row.id))).toBe(false);
  });

  it("rejects unlisted packages and missing, foreign or non-file cover selections at create", async () => {
    const { state, dir, call, input, published, api } = cloudQueueFixture();
    const coverDir = path.join(dir, "framecraft", "covers");
    fs.mkdirSync(coverDir, { recursive: true });
    for (const selection of [
      undefined,
      path.join(coverDir, "missing.jpg"),
      coverDir,
      path.resolve("apps/desktop/public/media/interior-1.jpg"),
    ]) {
      const result = await call("factory-create", {
        ...input,
        mixes: [],
        framecraftCoverImage: selection,
      });
      expect(result.issues).toMatchObject([
        { error: "请选择一张封面底图后再提交" },
      ]);
    }
    published.length = 0;
    api.mockClear();
    const result = await call("factory-create", input);
    expect(result.issues).toMatchObject([
      { error: "模板已更新或下架，请重新选择" },
    ]);
    expect(api).toHaveBeenCalledTimes(1);
    expect(state.production.items).toHaveLength(0);
  }, 30_000);

  it("prepares an automatic cover without requiring a photo or reusing a stale draft photo", async () => {
    const { state, call, input, workflow } = cloudQueueFixture(true, true);
    const result = await call("factory-create", {
      ...input,
      framecraftCoverImage: "expired.jpg",
    });
    expect(result.issues).toEqual([]);
    const [item] = state.production.items;
    expect(item.templateSnapshot.schema.cover_source.mode).toBe(
      "timeline_frame",
    );
    expect(item.setup.framecraftCoverImage).toBeUndefined();
    await workflow.queue.run(workflow.queue.scope, item, "prepare");
    expect(item.phase, item.error).toBe("review");
    expect(state.drafts[0].config.framecraftCoverImage).toBeUndefined();
  }, 30_000);

  it("prepares a single local sample narration using the explicit batch cover", async () => {
    const { state, call, input, workflow, remote } = cloudQueueFixture(true);
    const cover = await call("framecraft-pick-cover", {
      filePath: path.resolve("apps/desktop/public/media/interior-1.jpg"),
    });
    expect(
      await call("factory-create", {
        ...input,
        mixes: [],
        framecraftCoverImage: cover.path,
      }),
    ).toMatchObject({ issues: [] });
    const [item] = state.production.items;
    await workflow.queue.run(workflow.queue.scope, item, "prepare");
    expect(item.phase, item.error).toBe("review");
    const [draft] = state.drafts;
    expect(draft.segments).toEqual([
      {
        id: "narration",
        kind: "narration",
        sceneId: draft.scenes[0].id,
        text: draft.config.framecraftCopy.body,
      },
    ]);
    expect(draft.config.framecraftCopy).toMatchObject({
      cover_title: item.property.title,
      cover_subtitle: "示例实景看房",
    });
    expect(remote.mock.calls.some(([op]) => op === "framecraft-copy")).toBe(
      false,
    );
  });

  it("requires exactly six shots, keeps the 110-character target and blocks invalid drafts", async () => {
    const { workflow, state, call, input, remote, copy } = cloudQueueFixture(
      false,
      true,
    );
    const { propertyId } = input.pairs[0];
    const stations = state.imports[propertyId].scenes;
    const extra = { ...stations[0], id: randomUUID(), room: "书房" };
    stations.push(extra);
    input.sceneIdsByProperty[propertyId].push(
      extra.id + ":front",
      extra.id + ":right",
    );
    const reviewCopy = { ...copy, body: "房".repeat(121) };
    workflow.remote = async (op: string, payload: any) => {
      if (op !== "framecraft-copy") return remote(op, payload);
      expect(payload.forReview).toBe(true);
      expect(payload.copyPlan.body.fields[0].chars).toEqual({ min: 100, target: 110, max: 120 });
      return { reviewCopy };
    };
    expect((await call("factory-create", input)).issues[0].error).toContain("6 张");
    input.sceneIdsByProperty[propertyId].splice(6);
    expect((await call("factory-create", input)).issues).toEqual([]);
    const [item] = state.production.items;
    expect(item.scenes).toHaveLength(6);
    await workflow.queue.run(workflow.queue.scope, item, "prepare");
    expect(item.phase, item.error).toBe("review");
    const [draft] = state.drafts;
    expect(draft.config.framecraftCopy).toEqual(reviewCopy);
    expect(draft.segments[0].text).toBe(reviewCopy.body);
    expect(
      await call("factory-act", {
        action: "confirm",
        rows: [{ id: item.id, revision: draft.revision }],
      }),
    ).toMatchObject([
      { ok: false, error: "配音文案须为 100–120 字，当前 121 字" },
    ]);
    expect(item.phase).toBe("review");
  });

  it("renders the reviewed narration and cover from a queued package even after unlisting", async () => {
    const { workflow, state, dir, call, input, row, published, remote, copy } =
      cloudQueueFixture();
    const cover = await call("framecraft-pick-cover", {
      filePath: path.resolve("apps/desktop/public/media/interior-1.jpg"),
    });
    expect(
      await call("factory-create", {
        ...input,
        pairs: [{ ...input.pairs[0], framecraftCoverImage: cover.path }],
      }),
    ).toMatchObject({ issues: [] });
    const [item] = state.production.items;
    expect(item.setup.framecraftCoverImage).toBe(cover.path);
    const queue = workflow.queue;
    await queue.run(queue.scope, item, "prepare");
    expect(item.phase, item.error).toBe("review");
    expect(remote).toHaveBeenCalledWith(
      "framecraft-copy",
      expect.objectContaining({
        billingContext: expect.any(Object),
        forReview: true,
        property: expect.objectContaining({ title: "示例两居" }),
        copyPlan: expect.objectContaining({ cover: expect.any(Object) }),
        openingText: "",
      }),
      expect.any(AbortSignal),
    );
    const regenerated = await call("factory-regenerate-script", {
      id: item.id,
    });
    const draft = regenerated.draft;
    expect(draft.segments).toMatchObject([
      { kind: "narration", text: copy.body },
    ]);
    expect(draft.config.coverTitle).toBe(copy.cover_title);
    published.length = 0;
    remote.mockClear();
    await expect(
      call("framecraft-render", { packageId: row.id }),
    ).rejects.toThrow("模板已下架");
    await expect(
      call("factory-regenerate-script", { id: item.id }),
    ).rejects.toThrow("模板已下架，请重新选择");
    expect(remote).not.toHaveBeenCalled();
    const config = { ...draft.config, coverTitle: "核对后的标题" };
    for (const key of [
      "framecraftPackageId",
      "framecraftKey",
      "framecraftCoverImage",
      "framecraftCopy",
    ])
      delete config[key];
    const body = "从核对后的客厅镜头开始，可以看清卧室的位置。".repeat(4);
    const saved = await call("save", {
      id: draft.id,
      revision: draft.revision,
      config,
      segments: [{ ...draft.segments[0], text: body }],
    });
    expect(saved.config).toMatchObject({
      framecraftPackageId: row.id,
      framecraftKey: item.templateSnapshot.framecraftKey,
      framecraftCoverImage: cover.path,
      framecraftCopy: copy,
    });
    const confirm = () =>
      call("factory-act", {
        action: "confirm",
        rows: [{ id: item.id, revision: saved.revision }],
      });
    const image = fs.readFileSync(cover.path);
    fs.unlinkSync(cover.path);
    expect(await confirm()).toMatchObject([
      { ok: false, error: "封面底图已失效，请重新选择封面底图" },
    ]);
    fs.writeFileSync(cover.path, image);
    expect(await confirm()).toMatchObject([{ ok: true }]);
    const wav = path.join(dir, "test.wav");
    writeSilentWav(wav);
    vi.spyOn(media, "synthesize").mockImplementation(async (segment: any) => ({
      ...segment,
      file: wav,
      duration: 0.6,
    }));
    const writes = vi.spyOn(fs.promises, "writeFile");
    await queue.run(queue.scope, item, "render", { encoderMode: "ffmpeg" });
    const job = state.jobs.find((j: any) => j.id === item.jobId);
    expect(job?.status, job?.error || item.error).toBe("succeeded");
    await expect(queue.act(queue.scope, item, "copy")).rejects.toThrow(
      "模板已下架",
    );
    const payload = writes.mock.calls.find(
      ([file]) => path.basename(String(file)) === "payload.json",
    );
    expect(JSON.parse(String(payload?.[1]))).toMatchObject({
      input: { cover_image: cover.path },
      copy: {
        body,
        cover_title: config.coverTitle,
        cover_subtitle: copy.cover_subtitle,
      },
    });
    const jobDir = path.join(dir, "jobs", job.id);
    const { ffprobe } = framecraft.resolveMediaTools();
    for (const [file, codec] of [
      ["final.mp4", "h264"],
      ["cover.jpg", "mjpeg"],
    ]) {
      const streams = JSON.parse(
        execFileSync(
          ffprobe,
          [
            "-v",
            "error",
            "-show_streams",
            "-of",
            "json",
            path.join(jobDir, file),
          ],
          { encoding: "utf8" },
        ),
      ).streams;
      expect(streams).toContainEqual(
        expect.objectContaining({
          codec_name: codec,
          width: expect.any(Number),
        }),
      );
    }
  }, 120_000);

  it.each(["wendujia-short-tour", "wendujia-agent-opening"])(
    "resolves sidecar runtime and inspects %s",
    async (name) => {
      const info = framecraft.runtimeInfo();
      expect(info.available).toBe(true);
      expect(info.command).toBeTruthy();

      const pkgPath = path.resolve(`output/framecraft-templates/${name}.zip`);
      expect(fs.existsSync(pkgPath)).toBe(true);

      const schema = await framecraft.inspectPackage(pkgPath);
      expect(schema.key).toBe(`${name}@1.2.0`);
      expect(schema.inputs.vr_shots).toMatchObject({
        type: "panorama_list",
        min_items: 6,
        max_items: 6,
        recommended_items: 6,
      });
      expect(schema.panorama_sequence.item_duration_ms).toBe(4000);
      expect(schema.cover_source).toEqual({ mode: "timeline_frame", at_ms: 0 });
      expect(schema.kind).toBe("pack");
      expect(schema.parts.cover).toBe("wendujia-listing-cover@1.2.0");
      expect(schema.copy_plan.cover.bound_copy_keys).toContain("cover_title");
      expect(schema.copy_plan.cover.bound_copy_keys).toContain(
        "cover_subtitle",
      );
    },
    30_000,
  );

  it.each([1, 2])(
    "renders an agent opening with %i synthesized narration segments from the desktop cache",
    async (count) => {
      const root = makeRoot();
      const cache = path.join(root, "cache");
      const jobDir = path.join(root, "job");
      fs.mkdirSync(cache);
      fs.mkdirSync(jobDir);
      const segments = ["走进客厅。", "看看窗边的采光。"]
        .slice(0, count)
        .map((text, i) => ({ id: String(i), kind: "narration", text }));
      const config = {
        ttsProvider: "personal",
        voice: "test",
        rate: 1.02,
        language: "zh-CN",
      };
      const signal = new AbortController().signal;
      const speech = Buffer.alloc(24000);
      for (let i = 0; i < speech.length / 2; i++)
        speech.writeInt16LE(
          Math.round(9000 * Math.sin((i * 2 * Math.PI * 440) / 24000)),
          i * 2,
        );
      const pcm = speech.toString("base64");
      const audio = await Promise.all(
        segments.map((segment) =>
          media.synthesize(segment, config, cache, signal, async () => ({
            pcm,
          })),
        ),
      );
      const pkg = path.resolve(
        "output/framecraft-templates/wendujia-agent-opening.zip",
      );
      const schema = await framecraft.inspectPackage(pkg);
      const openingVideoPath = path.join(jobDir, "full-opening.mp4");
      execFileSync(framecraft.resolveMediaTools().ffmpeg, [
        "-v",
        "error",
        "-stream_loop",
        "1",
        "-i",
        path.resolve("apps/desktop/public/media/template-samples/opening.mp4"),
        "-c",
        "copy",
        openingVideoPath,
      ]);
      const options = {
        packagePath: pkg,
        musicFile: path.resolve(
          "apps/desktop/electron/panorama/music/warm-v1.mp3",
        ),
        key: schema.key,
        jobDir,
        ownerDir: root,
        signal,
        audio: [{ kind: "opening", audio: "opening.wav" }, ...audio],
        openingVideoPath,
        job: {
          property: { community: "示例小区", areaSqm: 89, layout: "两室一厅" },
          config: {
            ...config,
            backgroundMusic: { id: "warm-v1", volume: 35, ducking: true },
            voiceVolume: 85,
            openingCaptions: [{ start: 0, end: 1, text: "一起看房。" }],
          },
          coverReason: "看看窗边的采光",
          templateSnapshot: { schema },
          segments,
          scenes: Array.from({ length: 6 }, (_, i) => ({
              id: "room-" + i,
              room: "客厅",
              panorama: path.resolve(
                "apps/desktop/public/media/panoramas/lebombo.jpg",
              ),
          })),
        },
      };
      const result = await framecraft.renderJobWithFrameCraft(options);
      const body = result.timeline.filter((row: { role: string }) => row.role === "body");
      expect(body).toHaveLength(1);
      expect(body[0].end - body[0].start).toBeLessThan(4 * 30);
      if (count === 2) {
        const previewAudio = path.join(jobDir, "excerpt.wav");
        const openingSeconds = await framecraft.renderJobWithFrameCraft({
          ...options,
          previewAudio,
        });
        const ranges = result.timeline.filter(
          (row: { role: string }) => row.role === "opening",
        );
        const fps = schema.canvas?.fps ?? 30;
        expect(openingSeconds).toBeGreaterThan(3);
        expect(openingSeconds).toBeCloseTo(ranges.at(-1).end / fps, 1);
        const decode = (file: string) =>
          execFileSync(framecraft.resolveMediaTools().ffmpeg, [
            "-v",
            "error",
            "-i",
            file,
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            "24000",
            "-f",
            "s16le",
            "pipe:1",
          ]);
        const excerpt = decode(previewAudio);
        const liveAudio = path.join(jobDir, "live-preview.wav");
        const liveBoundary = await framecraft.renderJobWithFrameCraft({
          ...options,
          previewAudio: liveAudio,
          previewStems: true,
        });
        expect(liveBoundary).toBe(openingSeconds);
        const liveInfo = await media.probe(liveAudio, jobDir, signal);
        expect(liveInfo.streams[0]).toMatchObject({
          channels: 6,
          codec_name: "pcm_f32le",
        });
        const finalAudio = decode(path.join(jobDir, "final.mp4"));
        // Check both sides of the cut against the encoded final mix (AAC is lossy).
        for (const time of [
          0.35,
          openingSeconds - 0.15,
          openingSeconds + 0.1,
        ]) {
          let error = 0,
            energy = 0;
          for (
            let i = Math.round(time * 24000) * 2, end = i + 4800;
            i < end;
            i += 2
          ) {
            const sample = excerpt.readInt16LE(i);
            energy += sample ** 2;
            error += (finalAudio.readInt16LE(i) - sample) ** 2;
          }
          expect(energy).toBeGreaterThan(2400 * 10 ** 2);
          expect(error / energy).toBeLessThan(0.1);
        }
      }
      expect(result.duration).toBeGreaterThan(2);
      const renderedVoice = path.join(jobDir, "narration.wav");
      const seconds = Number(
        execFileSync(
          framecraft.resolveMediaTools().ffprobe,
          [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            renderedVoice,
          ],
          { encoding: "utf8" },
        ).trim(),
      );
      expect(seconds).toBeCloseTo(
        audio.reduce((sum, segment) => sum + segment.duration, 0),
        2,
      );
      expect(fs.statSync(path.join(jobDir, "final.mp4")).size).toBeGreaterThan(
        5000,
      );
    },
    60_000,
  );

  it("renders standalone cover and full pack with explicit cover image and progress events", async () => {
    const root = makeRoot();
    const pkgPath = path.resolve(
      "tests/fixtures/framecraft/legacy-short-tour.zip",
    );
    const samplePano = path.resolve(
      "apps/desktop/public/media/panoramas/lebombo.jpg",
    );
    const sampleCover = path.resolve(
      "apps/desktop/public/media/interior-1.jpg",
    );
    const wavPath = path.join(root, "narration.wav");
    writeSilentWav(wavPath, 0.5);

    const payload = framecraft.buildFrameCraftPayload({
      property: {
        community: "科技大学家属院",
        areaSqm: 53,
        layout: "两室一厅",
        sellingPoints: ["厨房带窗，连着阳台"],
      },
      scenes: [
        { id: "s1", room: "客厅", panorama: samplePano, yaw: 0, pitch: 0 },
      ],
      ownerDir: root,
      coverImagePath: sampleCover,
      voiceTrack: {
        file: wavPath,
        text: "带你看科技大学家属院这套建面53㎡的两室一厅。",
        rate: 1,
        cues: [
          {
            start: 0,
            end: 0.5,
            text: "带你看科技大学家属院这套建面53㎡的两室一厅。",
          },
        ],
      },
      copy: {
        cover_title: "厨房带窗，连着阳台",
        cover_subtitle: "建面53㎡ · 两室一厅",
        body: "带你看科技大学家属院这套建面53㎡的两室一厅。",
      },
    });

    // 1. Standalone cover render (explicit cover photo)
    const singleCoverOut = path.join(root, "standalone-cover.jpg");
    const coverResult = await framecraft.renderPackage(pkgPath, payload, {
      key: "wendujia-listing-cover@1.0.0",
      outCover: singleCoverOut,
      workDir: root,
    });
    expect(coverResult.cover_path).toBeTruthy();
    expect(coverResult.video_path).toBeNull();
    expect(fs.statSync(singleCoverOut).size).toBeGreaterThan(5000);
    const importedCover = await framecraftPackages.importCoverImage(
      root,
      sampleCover,
    );
    await expect(
      framecraft.renderJobWithFrameCraft({
        packagePath: pkgPath,
        key: "wendujia-listing-cover@1.0.0",
        jobDir: root,
        ownerDir: root,
        job: {
          config: { framecraftCoverImage: importedCover.path },
          property: {},
          scenes: [],
          segments: [],
        },
        audio: [],
      }),
    ).rejects.toThrow("模板未生成视频文件");

    // 2. Full pack render with real NDJSON progress stream
    const progressValues: number[] = [];
    const packVideoOut = path.join(root, "final.mp4");
    const packCoverOut = path.join(root, "cover.jpg");
    const packManifestOut = path.join(root, "timeline.json");
    const packResult = await framecraft.renderPackage(pkgPath, payload, {
      outVideo: packVideoOut,
      outCover: packCoverOut,
      outManifest: packManifestOut,
      workDir: root,
      onProgress: (p: number) => progressValues.push(p),
    });

    expect(packResult.frames).toBeGreaterThan(0);
    expect(fs.statSync(packVideoOut).size).toBeGreaterThan(5000);
    expect(fs.statSync(packCoverOut).size).toBeGreaterThan(5000);
    expect(fs.existsSync(packManifestOut)).toBe(true);
    expect(progressValues.length).toBeGreaterThan(0);
    expect(progressValues.at(-1)).toBe(1);
  }, 60_000);

  it("manages packages, explicit cover images, and workflow IPC handlers cleanly", async () => {
    const root = makeRoot();
    const pkgPath = path.resolve(
      "tests/fixtures/framecraft/legacy-short-tour.zip",
    );
    const sampleCover = path.resolve(
      "apps/desktop/public/media/interior-1.jpg",
    );
    const workflow = new PanoramaWorkflow(
      root,
      path.resolve("apps/desktop/public/media/panoramas"),
      {
        open: async () => [],
        save: async () => null,
        saveImage: async () => null,
        openFrameCraftPackage: async () => pkgPath,
        openCoverImage: async () => sampleCover,
      },
    );

    const status = await workflow.handle("user-1", "framecraft-status", {});
    expect(status.runtime.available).toBe(true);
    expect(status.packages.length).toBeGreaterThanOrEqual(2);

    const imported = await workflow.handle("user-1", "framecraft-import", {});
    expect(imported.id).toMatch(/^pkg:/);
    expect(imported.key).toBe("wendujia-short-tour@1.0.0");

    const cover = await workflow.handle("user-1", "framecraft-pick-cover", {});
    expect(cover.url).toMatch(/^keagent:\/\/media\/.+\/framecraft\/covers\//);
    expect(
      await workflow.handle("user-1", "framecraft-restore-cover", {
        path: cover.path,
      }),
    ).toMatchObject({ path: cover.path, url: cover.url });
    expect(
      await workflow.handle("user-2", "framecraft-restore-cover", {
        path: cover.path,
      }),
    ).toBeNull();
    expect(
      await workflow.handle("user-1", "framecraft-restore-cover", {
        path: cover.path + ".missing",
      }),
    ).toBeNull();

    await expect(
      workflow.handle("user-1", "framecraft-preview", {
        packageId: imported.id,
        key: "wendujia-listing-cover@1.0.0",
        coverImagePath: cover.path,
      }),
    ).rejects.toThrow("仅支持预览或执行成套全流程模板包");

    const manualPreview = await workflow.handle(
      "user-1",
      "framecraft-preview",
      {
        packageId: imported.id,
        coverOnly: true,
        coverImagePath: cover.path,
        property: { community: "示例小区" },
        copy: { cover_title: "采光客厅", cover_subtitle: "南北通透" },
      },
    );
    expect(manualPreview.coverUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(manualPreview.frameUrl).toBeUndefined();

    const automatic = await workflow.handle("user-1", "framecraft-import", {
      filePath: path.resolve(
        "output/framecraft-templates/wendujia-short-tour.zip",
      ),
    });
    const example = await workflow.handle("user-1", "framecraft-preview", {
      packageId: automatic.id,
      coverOnly: true,
      copy: { cover_title: "三行房源封面", cover_subtitle: "示例户型" },
      property: { community: "示例小区" },
    });
    const jpeg = Buffer.from(example.coverUrl.split(",")[1], "base64");
    expect(jpeg.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(jpeg.length).toBeGreaterThan(5_000);
    expect(example.frames).toBe(0);
    expect(example.coverCanvas).toMatchObject({
      width_px: 1080,
      height_px: 1920,
    });
    const getSamples = () =>
      workflow.handle("user-1", "framecraft-samples", {
        packageId: automatic.id,
      });
    const [samples, duplicate] = await Promise.all([
      getSamples(),
      getSamples(),
    ]);
    expect(duplicate).toEqual(samples);
    const captionFile = workflow.mediaFile(
      "user-1",
      new URL(samples.captionUrl),
    );
    expect(fs.readFileSync(captionFile).subarray(0, 2)).toEqual(
      Buffer.from([0xff, 0xd8]),
    );
    const videoFile = workflow.mediaFile("user-1", new URL(samples.videoUrl));
    const probe = JSON.parse(
      execFileSync(
        framecraft.resolveMediaTools().ffprobe,
        ["-v", "error", "-show_streams", "-of", "json", videoFile],
        { encoding: "utf8" },
      ),
    );
    expect(
      probe.streams.map((s: { codec_name: string }) => s.codec_name),
    ).toEqual(expect.arrayContaining(["h264", "aac"]));
    const modified = fs.statSync(videoFile).mtimeMs;
    expect(await getSamples()).toEqual(samples);
    expect(fs.statSync(videoFile).mtimeMs).toBe(modified);
    expect(() =>
      workflow.mediaFile("user-2", new URL(samples.videoUrl)),
    ).toThrow();
    const attachments = (packageId: string) =>
      workflow.handle("user-1", "framecraft-attached-samples", { packageId });
    expect(await attachments(automatic.id)).toEqual({});
    const packaged = path.join(root, "with-samples.zip");
    const runtime = framecraft.resolveRuntime();
    const mediaTools = framecraft.resolveMediaTools();
    execFileSync(
      runtime.command,
      [
        ...runtime.prefixArgs,
        "attach-previews",
        "--package",
        pkgPath,
        "--out",
        packaged,
        "--cover",
        sampleCover,
        "--sample",
        videoFile,
      ],
      {
        env: {
          ...process.env,
          FFPROBE_PATH: mediaTools.ffprobe,
          FFMPEG_PATH: mediaTools.ffmpeg,
        },
      },
    );
    const bundled = await workflow.handle("user-1", "framecraft-import", {
      filePath: packaged,
    });
    const supplied = await attachments(bundled.id);
    expect(Object.keys(supplied).sort()).toEqual(["coverUrl", "videoUrl"]);
    expect(
      fs.readFileSync(workflow.mediaFile("user-1", new URL(supplied.videoUrl))),
    ).toEqual(fs.readFileSync(videoFile));
    expect(
      fs.readFileSync(workflow.mediaFile("user-1", new URL(supplied.coverUrl))),
    ).toEqual(fs.readFileSync(sampleCover));
    expect(
      (await workflow.handle("user-1", "framecraft-status", {})).renders,
    ).toHaveLength(0);

    const removed = await workflow.handle("user-1", "framecraft-remove", {
      id: imported.id,
    });
    expect(removed.removed).toBe(imported.id);
    expect(
      (
        await framecraftPackages.listPackages(
          workflow.directory(workflow.owner("user-1")),
        )
      ).some((p: { id: string }) => p.id === imported.id),
    ).toBe(false);
  }, 90_000);

  it("downloads directly from OSS without credentials and reuses the verified bytes after restart", async () => {
    const { workflow, row } = cloudQueueFixture();
    const owner = workflow.owner("user-queue");
    const bytes = fs.readFileSync(
      "tests/fixtures/framecraft/legacy-short-tour.zip",
    );
    const urls = [
      "https://oss.example.test/file?ticket=1",
      "https://oss.example.test/file?ticket=2",
    ];
    const api = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ url: urls[0] }))
      .mockResolvedValueOnce(Response.json({ url: urls[1] }));
    const storage = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(bytes)));
    const client = () => new FrameCraftCloud(workflow, api, () => {});
    const first = client();
    const [file, concurrent] = await Promise.all([
      first.resolve(owner, row.id),
      first.resolve(owner, row.id),
    ]);
    expect(concurrent).toBe(file);
    expect(fs.readFileSync(file).equals(bytes)).toBe(true);
    expect(await client().resolve(owner, row.id)).toBe(file);
    expect(api).toHaveBeenCalledTimes(2);
    for (const [route, binary] of api.mock.calls) {
      expect(route).toBe(`/v1/framecraft/file/${row.id}?delivery=direct`);
      expect(binary).toBe(true);
    }
    expect(storage.mock.calls.map(([url]) => String(url))).toEqual(urls);
    for (const [, options] of storage.mock.calls) {
      expect(options).toMatchObject({ credentials: "omit", redirect: "error" });
      expect(options?.headers).toBeUndefined();
    }
  });

  it("shares the first download, reuses a verified package across restarts and repairs a damaged cache", async () => {
    const { workflow, row, api } = cloudQueueFixture();
    const owner = workflow.owner("user-queue");
    const newClient = () => new FrameCraftCloud(workflow, api, () => {});
    const downloads = () =>
      api.mock.calls.filter(([, binary]) => binary).length;
    const client = newClient();
    const [first, concurrent] = await Promise.all([
      client.resolve(owner, row.id),
      client.resolve(owner, row.id),
    ]);
    expect(first).toBe(concurrent);
    expect(downloads()).toBe(1);
    const restarted = newClient();
    expect(await restarted.resolve(owner, row.id)).toBe(first);
    expect(downloads()).toBe(1);
    fs.writeFileSync(first, "incomplete");
    await Promise.all([
      restarted.resolve(owner, row.id),
      restarted.resolve(owner, row.id),
    ]);
    expect(downloads()).toBe(2);
    expect(
      "fc-" +
        createHash("sha256").update(fs.readFileSync(first)).digest("hex") +
        ".zip",
    ).toBe(row.id);
  });

  it("syncs cloud FrameCraft packages with SHA-256 verification and invokes AI copy endpoint", async () => {
    const crypto = require("node:crypto");
    const { FrameCraftCloud } = require("./framecraft-cloud.cjs");
    const root = makeRoot();
    const pkgPath = path.resolve(
      "tests/fixtures/framecraft/legacy-short-tour.zip",
    );
    const pkgBytes = fs.readFileSync(pkgPath);
    const sha = crypto.createHash("sha256").update(pkgBytes).digest("hex");
    const cloudId = `fc-${sha}.zip`;

    const remoteCalls: Array<{ op: string; payload: any }> = [];
    const workflow = new PanoramaWorkflow(
      root,
      path.resolve("apps/desktop/public/media/panoramas"),
      { open: async () => [], save: async () => null },
      async (op: string, payload: any) => {
        remoteCalls.push({ op, payload });
        if (op === "framecraft-copy") {
          return {
            copy: {
              cover_title: "南北通透精装两居",
              cover_subtitle: "建面53㎡ · 两室一厅",
              body: "带你看科技大学家属院这套建面53㎡的两室一厅，厨房带窗连着阳台。",
            },
          };
        }
        return {};
      },
    );
    workflow.framecraftCloud = new FrameCraftCloud(
      workflow,
      async (route: string, binary: boolean) => {
        if (route === "/v1/framecraft/packages" && !binary) {
          return [
            {
              id: cloudId,
              templateKey: "wendujia-short-tour@1.0.0",
              kind: "pack",
              name: "云端 · 短视频带看",
              version: "1.0.0",
              description: "云端统一下发模板包",
              filename: "wendujia-short-tour.zip",
              bytes: pkgBytes.length,
              sha256: sha,
            },
          ];
        }
        if (
          route === `/v1/framecraft/file/${cloudId}?delivery=direct` &&
          binary
        ) {
          return new Response(new Uint8Array(pkgBytes));
        }
        throw new Error("Unexpected route: " + route);
      },
      () => {},
    );

    const status = await workflow.handle("user-cloud", "framecraft-status", {
      refresh: true,
    });
    const cloudPkg = status.packages.find((p: any) => p.id === cloudId);
    expect(cloudPkg).toBeTruthy();
    expect(cloudPkg.source).toBe("cloud");
    expect(cloudPkg.name).toBe("云端 · 短视频带看");
    // A newly selected cloud package has no local file yet. The authenticated
    // downloader returns a Fetch Response, including for packs without samples.
    expect(
      await workflow.handle("user-cloud", "framecraft-attached-samples", {
        packageId: cloudId,
      }),
    ).toEqual({});
    const poster = await workflow.handle("user-cloud", "framecraft-preview", {
      packageId: cloudId,
      coverOnly: true,
      property: { community: "示例小区" },
      copy: { cover_title: "看看客厅", cover_subtitle: "两室一厅" },
    });
    expect(poster.coverUrl).toMatch(/^data:image\/jpeg;base64,/);

    const aiCopy = await workflow.handle("user-cloud", "framecraft-ai-copy", {
      packageId: cloudId,
      property: {
        community: "科技大学家属院",
        areaSqm: 53,
        layout: "两室一厅",
      },
    });
    expect(aiCopy.copy.cover_title).toBe("南北通透精装两居");
    expect(remoteCalls[0].op).toBe("framecraft-copy");
    expect(remoteCalls[0].payload.copyPlan.cover.bound_copy_keys).toContain(
      "cover_title",
    );
  }, 45_000);
});
