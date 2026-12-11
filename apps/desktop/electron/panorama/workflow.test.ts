import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const domain = require("./domain.cjs");
const providers = require("./providers.cjs");
const media = require("./media.cjs");
const { PanoramaWorkflow } = require("./workflow.cjs");
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await require("./local-store.cjs").closeAllSync();
  for (const root of roots.splice(0)) {
    expect(
      root.startsWith(path.resolve("output/workflow-unit-tests") + path.sep),
    ).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
  }
});
const property = {
  id: "p",
  title: "测试房源",
  areaSqm: 80,
  priceCents: 280000000,
  layout: "两室",
  sellingPoints: ["已核实的装修"],
};
it("keeps percentage ticks in memory and checkpoints each render stage transition once", () => {
  const { workflow, owner } = fixture();
  const persist = vi.spyOn(workflow, "persist");
  const job = { stage: "tts", progress: 5 };
  workflow.updateJobProgress(owner, job, "render", 40);
  for (let i = 41; i <= 98; i++)
    workflow.updateJobProgress(owner, job, "render", i);
  // Invalid or lower progress samples (e.g. FFmpeg N/A or stale callbacks) never reset progress to 0.
  workflow.updateJobProgress(owner, job, "render", Number.NaN);
  workflow.updateJobProgress(owner, job, "render", -10);
  workflow.updateJobProgress(owner, job, "render", 12);
  expect(job.progress).toBe(98);
  expect(persist).toHaveBeenCalledTimes(1);
  workflow.updateJobProgress(owner, job, "cover", 99);
  expect(persist).toHaveBeenCalledTimes(2);
});
function sixViews(scenes: { id: string }[]) {
  return scenes
    .flatMap((s) =>
      ["front", "right", "back", "left"].map((f) => s.id + ":" + f),
    )
    .slice(0, 6);
}
function fixture(options = {}) {
  const testRoot = path.resolve("output/workflow-unit-tests");
  fs.mkdirSync(testRoot, { recursive: true });
  const root = fs.mkdtempSync(path.join(testRoot, "case-"));
  roots.push(root);
  const workflow = new PanoramaWorkflow(
    root,
    "",
    {
      open: async () => [],
      save: async () => null,
    },
    undefined,
    options,
  );
  const owner = workflow.owner("user-a");
  workflow.store(owner);
  fs.mkdirSync(path.join(root, owner, "assets"));
  const asset = `${domain.hash("fake image")}.jpg`;
  fs.writeFileSync(path.join(root, owner, "assets", asset), "fake image");
  const scenes = [
    {
      id: "11111111-1111-4111-8111-111111111111",
      asset,
      views: { front: asset, right: asset, left: asset, back: asset },
      room: "客厅",
      description: "白色墙面",
      yaw: -30,
    },
  ];
  scenes.push({
    ...scenes[0],
    id: "99999999-9999-4999-8999-999999999999",
    room: "餐厅",
  });
  const config = { ...domain.defaultConfig, voice: "test" };
  vi.spyOn(workflow, "capabilities").mockResolvedValue({
    ffmpeg: true,
    ffprobe: true,
    voices: [{ name: "test", language: "zh-CN" }],
  });
  return { workflow, owner, scenes, config };
}
it("releases SQLite on stop and drains snapshots from before and after stop on shutdown", async () => {
  const { workflow, owner } = fixture();
  const dir = workflow.directory(owner);
  const file = path.join(dir, "workspace.json");
  const state = workflow.store(owner);
  state.revision = 1;
  workflow.persist(owner);
  // Hold the first export open while a settling job checkpoints another revision.
  let resume!: () => void;
  const blocked = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const rename = fs.promises.rename.bind(fs.promises);
  const write = vi
    .spyOn(fs.promises, "rename")
    .mockImplementationOnce(async (from, to) => {
      await blocked;
      return rename(from, to);
    });
  const db = workflow.localStore.directories.get(dir).db;
  workflow.stop();
  let shutdown: Promise<void> | undefined;
  try {
    expect(() => db.prepare("SELECT 1")).toThrow();
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    state.revision = 2;
    workflow.persist(owner);
    const reopened = workflow.localStore.directories.get(dir).db;
    shutdown = workflow.close();
    expect(() => reopened.prepare("SELECT 1")).toThrow();
  } finally {
    resume();
    await shutdown;
  }
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toStrictEqual(state);
  expect(write).toHaveBeenCalledTimes(2);
  expect(workflow.localStore.directories.size).toBe(0);
});
it("cleans only unused render cache, skips active previews and preserves originals", async () => {
  const { workflow, owner } = fixture();
  const dir = workflow.directory(owner);
  const cache = path.join(dir, "cache");
  fs.mkdirSync(cache, { recursive: true });
  const file = path.join(cache, "clip-test.mp4");
  fs.writeFileSync(file, "test");
  fs.writeFileSync(path.join(cache, "notes.txt"), "keep");
  const { renderCache } = require("./render-cache.cjs");
  const c = { dir, state: workflow.store(owner), assert: () => {} };
  const preview = new AbortController();
  workflow.previews.add(preview);
  expect((await renderCache(c, workflow, "clean")).bytes).toBe(0);
  workflow.previews.delete(preview);
  workflow.cachePins.add(file);
  expect((await renderCache(c, workflow, "clean")).bytes).toBe(0);
  workflow.cachePins.delete(file);
  const old = new Date(Date.now() - 8 * 86400000);
  fs.utimesSync(file, old, old);
  expect(await renderCache(c, workflow, "auto")).toEqual({
    total: 8,
    bytes: 4,
  });
  expect(fs.existsSync(path.join(cache, "notes.txt"))).toBe(true);
  expect(fs.existsSync(path.join(dir, "assets"))).toBe(true);
});
it("cleans native TTS subdirs, orphaned pace dirs, and json manifests while honoring pin TTL and companion references", async () => {
  const { workflow, owner } = fixture();
  const dir = workflow.directory(owner);
  const cache = path.join(dir, "cache");
  const nativeDir = path.join(cache, "native-" + "a".repeat(64));
  const paceDir = path.join(cache, "pace-stale1");
  fs.mkdirSync(nativeDir, { recursive: true });
  fs.mkdirSync(paceDir, { recursive: true });
  const nativeAudio = path.join(nativeDir, "audio-1.wav");
  const paceAudio = path.join(paceDir, "paced.wav");
  const paceMeta = path.join(paceDir, "meta.json");
  const segAudio = path.join(cache, "segment-abc.wav");
  const segJson = path.join(cache, "segment-abc.json");
  const spatialMp4 = path.join(cache, "spatial-" + "b".repeat(64) + ".mp4");
  const spatialJson = spatialMp4 + ".json";
  for (const [target, content] of [
    [nativeAudio, "1234"],
    [paceAudio, "12345"],
    [paceMeta, "{}"],
    [segAudio, "123"],
    [segJson, "{}"],
    [spatialMp4, "123456"],
    [spatialJson, "{}"],
  ])
    fs.writeFileSync(target, content);

  const { renderCache } = require("./render-cache.cjs");
  const c = { dir, state: workflow.store(owner), assert: () => {} };

  // Fresh pin protects both spatial mp4 and its companion .mp4.json; expired pin is unpinned and cleaned.
  const now = Date.now();
  workflow.pinCache(spatialMp4, now);
  workflow.pinCache(segAudio, now - 11 * 60_000);
  const first = await renderCache(c, workflow, "clean");
  expect(first.bytes).toBe(4 + 5 + 2 + 3 + 2);
  expect(fs.existsSync(nativeDir)).toBe(false);
  expect(fs.existsSync(paceDir)).toBe(false);
  expect(fs.existsSync(segAudio)).toBe(false);
  expect(fs.existsSync(segJson)).toBe(false);
  expect(fs.existsSync(spatialMp4)).toBe(true);
  expect(fs.existsSync(spatialJson)).toBe(true);

  // Once the spatial pin expires, both the mp4 and its manifest are cleaned.
  workflow.cachePinTimes.set(spatialMp4, now - 11 * 60_000);
  const second = await renderCache(c, workflow, "clean");
  expect(second.bytes).toBe(6 + 2);
  expect(fs.existsSync(spatialMp4)).toBe(false);
  expect(fs.existsSync(spatialJson)).toBe(false);
});
it("aborts a background VR download when the workflow stops and only returns after the download observes cancellation", async () => {
  const { workflow, owner } = fixture();
  const source = require("../production/spatial-source.cjs");
  let signal!: AbortSignal;
  vi.spyOn(source, "importProperty").mockImplementation(
    (...args: unknown[]) => {
      signal = (args[6] as AbortController).signal;
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    },
  );
  const house = {
    ...property,
    details: { vrUrl: "https://realsee.cn/example" },
  };
  expect(
    workflow.importVr(
      owner,
      house,
      { propertyId: house.id, background: true },
      () => {},
    ),
  ).toMatchObject({ phase: "downloading" });
  const pending = workflow.vrImports.get(owner + ":" + house.id).pending;
  workflow.stop();
  expect(signal.aborted).toBe(true);
  await expect(pending).rejects.toThrow();
});
it("cancels the previous cover preview when a slider requests a replacement", async () => {
  const { workflow, owner } = fixture();
  let first!: AbortSignal;
  vi.spyOn(media, "previewCoverImage")
    .mockImplementationOnce((...args: unknown[]) => {
      first = args[4] as AbortSignal;
      return new Promise((_, reject) =>
        first.addEventListener("abort", () => reject(first.reason), {
          once: true,
        }),
      );
    })
    .mockResolvedValue("new-cover");
  const prior = workflow.queue.coverPreview(owner, {}, true, false, "test");
  const latest = workflow.queue.coverPreview(owner, {}, true, false, "test");
  await expect(prior).rejects.toThrow();
  await expect(latest).resolves.toBe("new-cover");
  expect(workflow.previews.size).toBe(0);
});
it("persists an offline video release and replays the same receipt after restart", async () => {
  const { workflow, owner } = fixture();
  workflow.remote = vi.fn().mockRejectedValue(Error("offline"));
  await workflow.releaseVideoHold(owner, "task");
  const releaseId = workflow.store(owner).pendingVideoHoldReleases.task;
  const remote = vi.fn().mockResolvedValue({ ok: true });
  const reopened = new PanoramaWorkflow(workflow.root, "", {}, remote);
  reopened.isCurrentOwner = () => false;
  await reopened.retryVideoReleases(owner);
  expect(remote).not.toHaveBeenCalled();
  reopened.isCurrentOwner = () => true;
  await reopened.retryVideoReleases(owner);
  expect(remote).toHaveBeenCalledWith("release-video-hold", {
    taskId: "task",
    releaseId,
  });
  expect(reopened.store(owner).pendingVideoHoldReleases).toEqual({});
});
describe("panorama domain", () => {
  it("normalizes only finite allowlisted task pacing values using config bounds", () => {
    expect(domain.renderOverrides(undefined)).toBeUndefined();
    expect(domain.renderOverrides({})).toBeUndefined();
    for (const pacing of [
      { speed: 0.5, rate: 0.5, maxSweep: 1 },
      { speed: 45, rate: 2, maxSweep: 180 },
    ]) {
      expect(domain.renderOverrides(pacing)).toEqual(pacing);
      expect(
        domain.config({ ...domain.defaultConfig, ...pacing }),
      ).toMatchObject(pacing);
    }
    for (const value of [
      null,
      [],
      "fast",
      new Date(),
      { cameraMode: "spatial" },
      { direction: -1 },
      { design: "short-tour" },
      { speed: 46 },
      { speed: 0.49 },
      { speed: NaN },
      { rate: Infinity },
      { rate: 2.1 },
      { rate: 0.4 },
      { maxSweep: 0 },
      { maxSweep: 181 },
      { speed: null },
      { rate: "1" },
      { speed: undefined },
    ])
      expect(() => domain.renderOverrides(value)).toThrow();
  });
  it("reuses the local catalog across restarts and replaces it only when the server version changes", async () => {
    const { workflow, owner } = fixture();
    const first = { recommended: [{ id: "old" }], parts: [], personal: [] };
    const second = { recommended: [{ id: "new" }], parts: [], personal: [] };
    const version = "a".repeat(64);
    const updatedVersion = "b".repeat(64);
    vi.mocked(workflow.capabilities).mockRestore();
    workflow.capabilityPromise = Promise.resolve({ ffmpeg: true });
    workflow.remote = vi
      .fn()
      .mockResolvedValue({ catalogVersion: version, library: first });
    expect(
      await workflow.handle("user-a", "factory-catalog", { cachedOnly: true }),
    ).toBeNull();
    expect(workflow.remote).not.toHaveBeenCalled();
    expect(await workflow.handle("user-a", "factory-catalog")).toMatchObject({
      library: first,
    });
    expect(workflow.remote).toHaveBeenCalledWith(
      "capabilities",
      expect.objectContaining({ bundleCatalog: true }),
      expect.any(AbortSignal),
    );

    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    restarted.capabilityPromise = workflow.capabilityPromise;
    restarted.remote = vi.fn().mockResolvedValue({ catalogVersion: version });
    const call = (input = {}) =>
      restarted.handle("user-a", "factory-catalog", input);
    expect(await call({ cachedOnly: true })).toMatchObject({ library: first });
    expect(
      await restarted.handle("user-b", "factory-catalog", { cachedOnly: true }),
    ).toBeNull();
    expect(restarted.remote).not.toHaveBeenCalled();
    const persist = vi.spyOn(restarted, "persist");
    expect(await call()).toMatchObject({ library: first });
    expect(restarted.remote).toHaveBeenCalledWith(
      "capabilities",
      expect.objectContaining({ catalogVersion: version }),
      expect.any(AbortSignal),
    );
    expect(persist).not.toHaveBeenCalled();

    restarted.remote.mockResolvedValue({
      catalogVersion: updatedVersion,
      library: second,
    });
    expect(await call()).toMatchObject({ library: second });
    expect(persist).toHaveBeenCalledOnce();
    expect(restarted.store(owner).factoryCatalog.version).toBe(updatedVersion);
    restarted.remote.mockRejectedValue(new Error("offline"));
    await expect(call()).rejects.toThrow("offline");
    expect(await call({ cachedOnly: true })).toMatchObject({ library: second });
    expect(persist).toHaveBeenCalledOnce();
  });

  it("stores personal mix music outside the cloud catalog and restores it from the local cache", async () => {
    const { workflow } = fixture();
    const saved = { id: "mine:weekend", version: "1.0.0", name: "周末带看" };
    const backgroundMusic = { id: "warm-v1", volume: 19 };
    const input = { name: saved.name, parts: {} };
    const library = { recommended: [], parts: [], personal: [saved] };
    const capability = { catalogVersion: "1", library };
    vi.mocked(workflow.capabilities).mockResolvedValue(capability);
    workflow.remote = vi.fn().mockResolvedValue(saved);

    expect(
      await workflow.handle("user-a", "factory-save-mix", {
        ...input,
        backgroundMusic,
      }),
    ).toEqual({ ...saved, backgroundMusic });
    expect(workflow.remote).toHaveBeenCalledWith("mix-save", input);
    expect(await workflow.handle("user-a", "factory-catalog")).toMatchObject({
      library: { personal: [{ ...saved, backgroundMusic }] },
    });
    expect(saved).not.toHaveProperty("backgroundMusic");
    expect(await workflow.handle("user-b", "factory-catalog")).toMatchObject({
      library: { personal: [saved] },
    });

    const restarted = new PanoramaWorkflow(
      workflow.root,
      "",
      {},
      workflow.remote,
    );
    const cached = (user: string) =>
      restarted.handle(user, "factory-catalog", { cachedOnly: true });
    expect(
      (await cached("user-a")).library.personal[0].backgroundMusic,
    ).toEqual(backgroundMusic);
    expect(
      (await cached("user-b")).library.personal[0].backgroundMusic,
    ).toBeUndefined();
    await restarted.handle("user-a", "factory-save-mix", input);
    expect(
      (await cached("user-a")).library.personal[0].backgroundMusic,
    ).toBeUndefined();
  });

  it("saves reusable templates without property-specific or identity fields and freezes draft versions", async () => {
    const { workflow, scenes, config } = fixture();
    const template = await workflow.handle("user-a", "template-save", {
      name: "门店带看",
      config: {
        ...config,
        agentName: "本人",
        agentContact: "测试联系方式",
        coverTitle: "本套房屋",
        leadSceneId: scenes[0].id,
      },
    });
    for (const key of [
      "voice",
      "avatarId",
      "agentName",
      "agentContact",
      "coverTitle",
      "coverSceneId",
      "leadSceneId",
      "materialMode",
      "templateId",
    ])
      expect(template.config).not.toHaveProperty(key);
    const draft = await workflow.handle(
      "user-a",
      "generate",
      {
        scenes,
        config: { ...config, ...template.config, templateId: template.id },
      },
      property,
    );
    expect(draft.templateVersion).toBe("1");
    const updated = await workflow.handle("user-a", "template-save", {
      id: template.id,
      version: 1,
      name: "门店带看",
      config: { ...draft.config, brandColor: "#CC5522" },
    });
    expect(updated.version).toBe(2);
    const reopened = new PanoramaWorkflow(workflow.root, "", {});
    expect(
      (await reopened.handle("user-a", "state")).templates[0].version,
    ).toBe(2);
    expect(
      (await reopened.handle("user-a", "state")).drafts[0].templateVersion,
    ).toBe("1");
    expect(draft.config.brandColor).toBe(config.brandColor);
    expect(draft.templateVersion).toBe("1");
    await expect(
      workflow.handle("user-a", "template-save", {
        id: template.id,
        version: 1,
        name: "覆盖旧版",
        config,
      }),
    ).rejects.toThrow("已更新");
    await expect(
      workflow.handle(
        "user-b",
        "generate",
        { scenes, config: { ...config, templateId: template.id } },
        property,
      ),
    ).rejects.toThrow("模板不存在");
  });
  it("uses the selected lead scene and skips absent descriptions and unknown facts", async () => {
    const { workflow, scenes, config } = fixture();
    const second = {
      ...scenes[0],
      id: "22222222-2222-4222-8222-222222222222",
      room: "卧室",
      description: "",
    };
    const draft = await workflow.handle(
      "user-a",
      "generate",
      {
        scenes: [...scenes, second],
        config: {
          ...config,
          leadSceneId: second.id,
          coverSceneId: scenes[0].id,
        },
      },
      { ...property, areaSqm: 0, priceCents: 0, layout: "" },
    );
    expect(draft.segments[0].sceneId).toBe(second.id);
    expect(draft.segments.at(-1).sceneId).toBe(second.id);
    expect(draft.segments[3].text).toBe("这里是卧室。");
    expect(draft.segments[0].text).not.toMatch(/0平方米|0万元/);
    await expect(
      workflow.handle(
        "user-a",
        "generate",
        { scenes, config: { ...config, coverSceneId: second.id } },
        property,
      ),
    ).rejects.toThrow("已移除");
    expect(() =>
      domain.config({ ...config, brandColor: "red\\Ninjection" }),
    ).toThrow("品牌色");
  });
  it("exports only the owning user's completed real output through the registration port", () => {
    const { workflow, owner } = fixture();
    const job = {
      id: "11111111-1111-4111-8111-111111111111",
      draftRevision: 2,
      property,
      segments: [{ text: "最终文案" }],
      status: "succeeded",
      sample: false,
    };
    workflow.store(owner).jobs.push(job);
    const output = workflow.completedArtifactOutput("user-a", job.id);
    expect(output.source).toEqual({
      producer: "panorama",
      taskId: job.id,
      revision: 2,
    });
    expect(output.content.script).toBe("最终文案");
    expect(output.files.video).toBe(
      path.join(workflow.directory(owner), "jobs", job.id, "final.mp4"),
    );
    expect(() => workflow.completedArtifactOutput("user-b", job.id)).toThrow(
      "尚未完成",
    );
    job.status = "running";
    expect(() => workflow.completedArtifactOutput("user-a", job.id)).toThrow(
      "尚未完成",
    );
    job.status = "succeeded";
    job.sample = true;
    expect(() => workflow.completedArtifactOutput("user-a", job.id)).toThrow(
      "示例成片",
    );
    expect(() =>
      workflow.completedArtifactOutput("user-a", "../../private"),
    ).toThrow("引用无效");
  });
  it("cancels a system-voice preview on logout before exposing its media URL", async () => {
    const { workflow } = fixture();
    let complete: (result: unknown) => void = () => {};
    let signal: AbortSignal | undefined;
    vi.spyOn(media, "synthesize").mockImplementation((...args: unknown[]) => {
      signal = args[3] as AbortSignal;
      return new Promise((resolve) => {
        complete = resolve;
      });
    });
    const preview = workflow.handle("user-a", "preview-system", {
      voice: "test",
      language: "zh-CN",
    });
    await vi.waitFor(() => expect(media.synthesize).toHaveBeenCalled());
    workflow.stop();
    expect(signal?.aborted).toBe(true);
    complete({ audio: "segment-example.wav" });
    await expect(preview).rejects.toThrow();
    expect(workflow.previews.size).toBe(0);
  });
  it("retries a temporary checkpoint sharing violation without removing the previous file", () => {
    const { workflow, owner } = fixture({ storageEngine: "json" });
    const original = fs.renameSync;
    const rename = vi
      .spyOn(fs, "renameSync")
      .mockImplementationOnce(() => {
        throw Object.assign(new Error("temporary sharing violation"), {
          code: "EPERM",
        });
      })
      .mockImplementation(original);
    workflow.persist(owner);
    expect(rename).toHaveBeenCalledTimes(2);
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(workflow.directory(owner), "workspace.json"),
          "utf8",
        ),
      ).schemaVersion,
    ).toBe(1);
    rename.mockImplementation(() => {
      throw Object.assign(new Error("disk failure"), { code: "EIO" });
    });
    expect(() => workflow.persist(owner)).toThrow("disk failure");
  });
  it("uses verified facts and rejects unknown template variables", () => {
    const segments = domain.segments(
      property,
      [{ id: "s", room: "客厅", description: "白墙" }],
      domain.config(domain.defaultConfig),
    );
    expect(segments[0].text).toContain("280万元");
    expect(segments[1]).toMatchObject({
      id: "s",
      sceneId: "s",
      text: "这里是客厅。白墙",
    });
    expect(() => domain.fill("{school}", {})).toThrow("未知模板变量");
    expect(() =>
      domain.config({ ...domain.defaultConfig, speed: NaN }),
    ).toThrow();
    expect(() => domain.config({ ...domain.defaultConfig, rate: 0 })).toThrow();
    expect(() =>
      domain.validateSegments([{ id: "wrong", text: "x" }], [{ id: "s" }]),
    ).toThrow();
  });
  it("caps movement while retaining audio duration and invalidates only affected audio", () => {
    expect(
      domain.motion(150, 30, { speed: 4, direction: -1, maxSweep: 80 }),
    ).toEqual({ start: 150, end: 70, sweep: -80, duration: 30 });
    const c = domain.defaultConfig;
    expect(domain.audioKey({ text: "介绍" }, c)).toBe(
      domain.audioKey(
        { text: "介绍" },
        { ...c, speed: 8, maxSweep: 30, avatarId: "new" },
      ),
    );
    expect(domain.audioKey({ text: "介绍" }, c)).not.toBe(
      domain.audioKey({ text: "介绍" }, { ...c, rate: 1.2 }),
    );
    expect(domain.sentences("一。二！三？")).toEqual(["一。", "二！", "三？"]);
    const longSentence =
      "北纬40度一期这套房是两居，厨房带窗还连着阳台，做完饭可以开窗透透气。";
    expect(domain.sentences(longSentence + "想看看吗？", true)).toEqual([
      longSentence,
      "想看看吗？",
    ]);
    expect(
      domain.audioKey({ text: longSentence, kind: "narration" }, c),
    ).not.toBe(domain.audioKey({ text: longSentence }, c));
    const atLimit = "房".repeat(32);
    expect(domain.sentences(atLimit + "。")).toEqual([atLimit + "。"]);
    expect(domain.sentences("面积80.5平方米。总价280万元。")).toEqual([
      "面积80.5平方米。",
      "总价280万元。",
    ]);
    const english =
      "This spacious living room has a large window and a wooden floor.";
    expect(domain.sentences(english).join(" ").replace(/\s+/g, " ")).toBe(
      english,
    );
    expect(media.escapeASS("{\\pos(1,1)}\n字")).toBe("｛＼pos(1,1)｝\\N字");
  });
  it("accepts legacy and faster camera speeds while rejecting unsafe bounds", () => {
    for (const speed of [0.5, 4, 8, 12, 36, 45])
      expect(domain.config({ ...domain.defaultConfig, speed }).speed).toBe(
        speed,
      );
    for (const speed of [
      0,
      46,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ])
      expect(() => domain.config({ ...domain.defaultConfig, speed })).toThrow();
  });
  it("keeps binary hashes stable and rejects private CDN addresses", () => {
    expect(domain.hash(Buffer.from("abc"))).toBe(domain.hash("abc"));
    for (const address of [
      "127.0.0.1",
      "10.0.0.1",
      "169.254.169.254",
      "::1",
      "::ffff:7f00:1",
    ])
      expect(providers.privateAddress(address)).toBe(true);
    expect(providers.privateAddress("8.8.8.8")).toBe(false);
  });
});
describe("persistent local workflow", () => {
  it.each([1, 2])(
    "keeps omitted camera mode locked to panorama for schema %s snapshots",
    async (schemaVersion) => {
      const { workflow, owner, scenes, config } = fixture();
      const template = JSON.parse(
        fs.readFileSync("services/cloud/video_templates_legacy.json", "utf8"),
      ).find(
        (resource: any) =>
          resource.production.schemaVersion === schemaVersion &&
          resource.production.config.videoMode === "voiceover",
      );
      workflow.store(owner).imports[property.id] = { property, scenes };
      vi.spyOn(
        require("../production/factory.cjs"),
        "scriptImages",
      ).mockImplementation(async (...args: unknown[]) => args[2]);
      workflow.remote = vi.fn(async (method: string, input: any) => {
        if (method === "template") return template;
        if (method === "script-vision")
          return domain.segments(property, input.images, {
            ...config,
            ...template.production.config,
          });
        throw new Error("unexpected provider " + method);
      });
      const draft = await workflow.handle(
        "user-a",
        "prepare",
        {
          propertyId: property.id,
          sceneIds: sixViews(scenes),
          templateVersion: template.version,
          config: { ...config, templateId: template.id, cameraMode: "spatial" },
        },
        property,
      );
      expect(draft.config).not.toHaveProperty("cameraMode");
      expect(draft.templateSnapshot.production.config).toEqual(
        template.production.config,
      );
      const input = {
        id: draft.id,
        revision: draft.revision,
        segments: draft.segments,
      };
      await expect(
        workflow.handle("user-a", "save", {
          ...input,
          config: { ...draft.config, cameraMode: "spatial" },
        }),
      ).rejects.toThrow("制作规则不可修改");
      const saved = await workflow.handle("user-a", "save", {
        ...input,
        config: { ...draft.config, cameraMode: "panorama" },
      });
      expect(saved.config).not.toHaveProperty("cameraMode");
      expect(saved.revision).toBe(2);
    },
  );

  it("saves a spatial destination without allowing its source work or route list to change", async () => {
    const { workflow, scenes, config } = fixture();
    const spatialSource = require("../production/spatial-source.cjs");
    const spatial = {
      workId: "a".repeat(64),
      panoIndex: 0,
      targetPanoIndex: 1,
      targets: [
        { index: 1, label: "点位 2" },
        { index: 2, label: "点位 3" },
      ],
    };
    vi.spyOn(spatialSource, "validateSpatialScene").mockImplementation(
      (_, value) => {
        const scene = value as { spatial: typeof spatial };
        if (
          !scene.spatial.targets.some(
            (target) => target.index === scene.spatial.targetPanoIndex,
          )
        )
          throw new Error("目标拍摄点无效");
        return structuredClone(scene.spatial);
      },
    );
    const draft = await workflow.handle(
      "user-a",
      "generate",
      {
        scenes: scenes.map((scene) => ({ ...scene, spatial })),
        config: { ...config, cameraMode: "spatial" },
      },
      property,
    );
    const input = {
      id: draft.id,
      revision: 1,
      config: draft.config,
      segments: draft.segments,
      scenes: draft.scenes.map((scene: object) => ({
        ...scene,
        spatial: { ...spatial, targetPanoIndex: 2 },
      })),
    };
    const saved = await workflow.handle("user-a", "save", input);
    expect(saved.scenes[0].spatial).toEqual({ ...spatial, targetPanoIndex: 2 });
    for (const change of [
      { workId: "b".repeat(64) },
      { panoIndex: 1 },
      { targets: [] },
      { targetPanoIndex: 99 },
    ]) {
      await expect(
        workflow.handle("user-a", "save", {
          ...input,
          revision: saved.revision,
          scenes: saved.scenes.map((scene: { spatial: typeof spatial }) => ({
            ...scene,
            spatial: { ...scene.spatial, ...change },
          })),
        }),
      ).rejects.toThrow();
    }
    expect(workflow.store(workflow.owner("user-a")).drafts[0].revision).toBe(2);
  });
  it("rejects spatial production from panorama-only materials before generating narration", async () => {
    const { workflow, scenes, config } = fixture();
    await expect(
      workflow.handle(
        "user-a",
        "generate",
        {
          scenes,
          config: { ...config, cameraMode: "spatial" },
        },
        property,
      ),
    ).rejects.toThrow("完整 VR 空间");
  });
  it("persists reviewed camera angles while freezing existing job scenes", async () => {
    const { workflow, owner, scenes, config } = fixture();
    const draft = await workflow.handle(
      "user-a",
      "generate",
      { scenes, config },
      property,
    );
    vi.spyOn(workflow, "execute").mockImplementation(() => {});
    const job = await workflow.handle("user-a", "start", {
      id: draft.id,
      revision: 1,
    });
    const source = await workflow.handle("user-a", "factory-review-shot", {
      draftId: draft.id,
      revision: 1,
      sceneId: draft.scenes[0].id,
    });
    expect(source.pano).toEqual({
      kind: "equirect",
      url: workflow.url(owner, "assets/" + draft.scenes[0].asset),
    });
    const updated = await workflow.handle("user-a", "save", {
      id: draft.id,
      revision: 1,
      config,
      segments: draft.segments,
      scenes: draft.scenes.map((scene: { id: string }) => ({
        id: scene.id,
        yaw: 150,
        pitch: -7,
        direction: -1,
      })),
    });
    expect(updated.scenes[0]).toMatchObject({
      asset: scenes[0].asset,
      room: "客厅",
      yaw: 150,
      pitch: -7,
      direction: -1,
    });
    expect(job.scenes[0].yaw).toBe(-30);
    const reopened = new PanoramaWorkflow(workflow.root, "", {});
    try {
      expect(reopened.store(owner).drafts[0].scenes[0].yaw).toBe(150);
    } finally {
      await reopened.close();
    }
    const textOnly = await workflow.handle("user-a", "save", {
      id: draft.id,
      revision: updated.revision,
      config,
      segments: updated.segments,
    });
    expect(textOnly.scenes).toEqual(updated.scenes);
    await workflow.close();
  });
  it("rejects replacing, reordering or corrupting reviewed camera media", async () => {
    const { workflow, scenes, config } = fixture();
    const draft = await workflow.handle(
      "user-a",
      "generate",
      { scenes, config },
      property,
    );
    const invalid = [
      draft.scenes.slice(0, 1),
      [...draft.scenes].reverse(),
      draft.scenes.map((scene: object) => ({
        ...scene,
        asset: "a".repeat(64) + ".jpg",
      })),
      draft.scenes.map((scene: object) => ({ ...scene, kind: "photo" })),
      draft.scenes.map((scene: object) => ({ ...scene, room: "另一套房" })),
      draft.scenes.map((scene: object) => ({ ...scene, yaw: 181 })),
      draft.scenes.map((scene: object) => ({ ...scene, yaw: Number.NaN })),
      draft.scenes.map((scene: object) => ({ ...scene, direction: null })),
    ];
    for (const cameraScenes of invalid) {
      await expect(
        workflow.handle("user-a", "save", {
          id: draft.id,
          revision: 1,
          config,
          segments: draft.segments,
          scenes: cameraScenes,
        }),
      ).rejects.toThrow();
    }
    expect(workflow.store(workflow.owner("user-a")).drafts[0].revision).toBe(1);
  });
  it("restores camera edits when saving the checkpoint fails", async () => {
    const { workflow, owner, scenes, config } = fixture();
    const draft = await workflow.handle(
      "user-a",
      "generate",
      { scenes, config },
      property,
    );
    vi.spyOn(workflow, "persist").mockImplementation(() => {
      throw new Error("disk full");
    });
    await expect(
      workflow.handle("user-a", "save", {
        id: draft.id,
        revision: 1,
        config,
        segments: draft.segments,
        scenes: draft.scenes.map((scene: object) => ({ ...scene, yaw: 150 })),
      }),
    ).rejects.toThrow("disk full");
    expect(workflow.store(owner).drafts[0]).toMatchObject({
      revision: 1,
      scenes: [
        expect.objectContaining({ yaw: -30 }),
        expect.objectContaining({ yaw: -30 }),
      ],
    });
  });
  it("rejects an approval superseded while preflight is awaiting runtime checks", async () => {
    const { workflow, scenes, config } = fixture();
    const draft = await workflow.handle(
      "user-a",
      "generate",
      { scenes, config },
      property,
    );
    let release: () => void = () => {};
    vi.spyOn(workflow, "preflight").mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const pending = workflow.handle("user-a", "start", {
      id: draft.id,
      revision: 1,
    });
    await workflow.handle("user-a", "save", {
      id: draft.id,
      revision: 1,
      config,
      segments: draft.segments.map((s: { text: string }) => ({
        ...s,
        text: s.text + "已修改。",
      })),
    });
    release();
    await expect(pending).rejects.toThrow("草稿已更新");
  });
  it("reports progress callback failures without crashing the main process", async () => {
    await expect(
      media.run(
        process.execPath,
        [
          "-e",
          "process.stdout.write('out_time_us=1000000\\n');setTimeout(()=>{},1000)",
        ],
        process.cwd(),
        undefined,
        () => {
          throw new Error("checkpoint failed");
        },
      ),
    ).rejects.toThrow("checkpoint failed");
  });
  it("freezes the approved revision, rejects conflicts, and keeps user media isolated", async () => {
    const { workflow, owner, scenes, config } = fixture();
    const draft = await workflow.handle(
      "user-a",
      "generate",
      { scenes, config },
      property,
    );
    const updated = await workflow.handle("user-a", "save", {
      id: draft.id,
      revision: 1,
      segments: draft.segments.map((s: { text: string }) => ({
        ...s,
        text: s.text + "已确认。",
      })),
      config,
    });
    await expect(
      workflow.handle("user-a", "save", {
        id: draft.id,
        revision: 1,
        segments: draft.segments,
        config,
      }),
    ).rejects.toThrow("草稿已更新");
    const execute = vi.spyOn(workflow, "execute").mockImplementation(() => {});
    const job = await workflow.handle("user-a", "start", {
      id: updated.id,
      revision: 2,
    });
    expect(
      (
        await workflow.handle("user-a", "start", {
          id: updated.id,
          revision: 2,
        })
      ).id,
    ).toBe(job.id);
    expect(execute).toHaveBeenCalledTimes(1);
    await workflow.handle("user-a", "save", {
      id: updated.id,
      revision: 2,
      segments: updated.segments,
      config: { ...config, speed: 6 },
    });
    expect(job.config.speed).toBe(4);
    expect((await workflow.handle("user-b", "state")).drafts).toHaveLength(0);
    expect(() =>
      workflow.mediaFile(
        "user-b",
        new URL(`keagent://media/${owner}/assets/${scenes[0].asset}`),
      ),
    ).toThrow("无权");
    expect(() =>
      workflow.mediaFile(
        "user-a",
        new URL(`keagent://media/${owner}/workspace.json`),
      ),
    ).toThrow("素材地址无效");
    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    expect((await restarted.handle("user-a", "state")).jobs[0]).toMatchObject({
      status: "failed",
      error: expect.stringContaining("中断"),
    });
  });
  it("does not retry a retired opening without a new source", async () => {
    const { workflow, owner, scenes, config } = fixture();
    workflow.remote = vi.fn();
    workflow.store(owner).jobs.push({
      id: "j",
      status: "failed",
      property,
      scenes,
      config: { ...config, videoMode: "avatar" },
      avatar: { submitting: true },
    });
    await expect(
      workflow.handle("user-a", "retry", { id: "j" }),
    ).rejects.toThrow("改用房源画面开场");
    expect(workflow.remote).not.toHaveBeenCalled();
  });
  it("a canceled render cannot publish success", async () => {
    const { workflow, owner, scenes, config } = fixture();
    const draft = await workflow.handle(
      "user-a",
      "generate",
      { scenes, config },
      property,
    );
    vi.spyOn(media, "synthesize").mockImplementation(async (s: unknown) => s);
    let resolveRender: (value: unknown) => void = () => {};
    vi.spyOn(media, "render").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRender = resolve;
        }),
    );
    const job = await workflow.handle("user-a", "start", {
      id: draft.id,
      revision: 1,
    });
    const running = workflow.active.get(job.id).promise;
    await vi.waitFor(() => expect(media.render).toHaveBeenCalled());
    await workflow.handle("user-a", "cancel", { id: job.id });
    resolveRender({ duration: 12 });
    await running;
    expect(workflow.store(owner).jobs[0].status).toBe("canceled");
    expect(job.duration).toBeUndefined();
  });
});

describe("production queue", () => {
  function batchFixture() {
    const env = fixture();
    const { workflow, owner, scenes, config } = env;
    const state = workflow.store(owner);
    const properties = Array.from({ length: 20 }, (_, i) => ({
      ...property,
      id: "property-" + i,
      title: "房源 " + i,
      importStatus: "ready",
    }));
    const templates = Array.from({ length: 3 }, (_, i) => ({
      id: "template-" + i,
      name: "模板 " + i,
      version: "1.0.0",
      production: {
        schemaVersion: 1,
        config: {
          language: "zh-CN",
          videoMode: "voiceover",
          openingTemplate: "开场介绍",
          sceneTemplate: i === 1 ? "换个角度介绍空间" : "空间介绍",
          closingTemplate: "结束介绍",
        },
      },
    }));
    for (const p of properties) state.imports[p.id] = { property: p, scenes };
    workflow.factoryProperties = vi.fn(async () => ({
      rows: properties,
      defaults: { voiceId: "voice-1" },
    }));
    const mediaFactory = require("../production/factory.cjs");
    vi.spyOn(mediaFactory, "scriptImages").mockImplementation(
      async (...args: unknown[]) => args[2],
    );
    let releaseScripts: () => void = () => {};
    const scripts = new Promise<void>((resolve) => {
      releaseScripts = resolve;
    });
    let scriptCalls = 0;
    workflow.remote = vi.fn(async (method: string, input: any) => {
      if (method === "reserve-video-hold")
        return { estimatedCredits: 180, estimateVersion: "v1" };
      if (method === "release-video-hold") return {};
      if (method === "template")
        return templates.find((t) => t.id === input.id);
      if (method === "voice-list")
        return { publicVoices: [{ id: "voice-1", language: "zh-CN" }] };
      if (method === "script-vision") {
        scriptCalls++;
        await scripts;
        return domain.segments(property, input.images, {
          ...config,
          ...templates[0].production.config,
        });
      }
      throw new Error("unexpected provider " + method);
    });
    vi.mocked(workflow.capabilities).mockResolvedValue({
      ffmpeg: true,
      ffprobe: true,
      ai: true,
      managedVoices: true,
      bailianTts: true,
      voices: [],
      templates,
      defaultConfig: config,
    });
    const pairs = properties.flatMap((p) =>
      templates.map((template) => ({
        propertyId: p.id,
        templateId: template.id,
        version: template.version,
      })),
    );
    const call = (method: string, input?: unknown) =>
      workflow.handle(
        "user-a",
        "factory-" + method,
        method === "create"
          ? {
              sceneIdsByProperty: Object.fromEntries(
                properties.map((p) => [p.id, sixViews(scenes)]),
              ),
              ...(input as object),
            }
          : input,
      );
    const act = (
      action: string,
      ...rows: { id: string; revision?: number }[]
    ) => call("act", { action, rows });
    return {
      ...env,
      call,
      act,
      pairs,
      templates,
      releaseScripts,
      scriptCalls: () => scriptCalls,
    };
  }

  it("returns to the same review with the edited script, checks changed shots and reserves only on approval", async () => {
    const {
      workflow,
      owner,
      call,
      pairs,
      scenes,
      scriptCalls,
      releaseScripts,
    } = batchFixture();
    const input = { pairs: [pairs[0]], pacePreset: "match" };
    await call("create", { ...input, requestId: "draft-initial" });
    releaseScripts();
    const state = workflow.store(owner);
    const item = state.production.items[0];
    await vi.waitFor(() => expect(item.phase).toBe("review"));
    await call("pause");
    const draft = state.drafts[0];
    const reviewed = await workflow.handle("user-a", "save", {
      id: draft.id,
      revision: draft.revision,
      config: { ...draft.config, coverTitle: "已修改的标题" },
      segments: draft.segments,
    });
    const update = {
      ...input,
      backgroundMusic: { id: "warm-v1", volume: 19, ducking: true },
      requestId: "draft-options",
      editReview: { id: item.id, revision: reviewed.revision },
    };
    const result = await call("create", update);
    expect(result).toMatchObject({
      taskId: item.id,
      batchId: "draft-initial",
      issues: [],
    });
    expect(await call("create", update)).toEqual(result);
    expect(draft.config.coverTitle).toBe("已修改的标题");
    expect(draft.config.backgroundMusic).toEqual(update.backgroundMusic);
    expect(item.draftId).toBe(draft.id);
    expect(scriptCalls()).toBe(1);
    expect(state.production.items).toHaveLength(1);
    delete item.setup;
    expect((await call("detail", { id: item.id })).setup.sceneIds).toEqual(
      sixViews(scenes),
    );
    const different = {
      ...input,
      requestId: "draft-change",
      pairs: [pairs[1]],
      editReview: { id: item.id, revision: draft.revision },
    };
    expect(await call("create", different)).toMatchObject({
      requiresRegeneration: true,
    });
    expect(item.phase).toBe("review");
    expect(
      workflow.remote.mock.calls.some(
        ([op]: [string]) => op === "reserve-video-hold",
      ),
    ).toBe(false);
    vi.spyOn(workflow, "preflight").mockResolvedValue(undefined);
    const confirm = () =>
      call("act", {
        action: "confirm",
        rows: [{ id: item.id, revision: draft.revision }],
        billingEstimate: { estimatedCredits: 180, estimateVersion: "v1" },
      });
    workflow.remote.mockRejectedValueOnce(new Error("积分不足"));
    expect(await confirm()).toMatchObject([{ ok: false, error: "积分不足" }]);
    expect(item.phase).toBe("review");
    const approvals = await Promise.all([confirm(), confirm()]);
    for (const response of approvals)
      expect(response).toMatchObject([{ ok: true }]);
    expect(
      workflow.remote.mock.calls.filter(
        ([op]: [string]) => op === "reserve-video-hold",
      ),
    ).toHaveLength(2);
    expect(item.phase).toBe("queued");
  });

  it("compares only the versioned script part when the edit or cover part changes", () => {
    const { scriptChanged } = require("../production/review-copy.cjs");
    const mix = (id: string, scriptVersion: string) => ({
      config: { templateId: id },
      templateSnapshot: {
        parts: {
          cover: { id: id + "-cover", version: "1" },
          edit: { id: id + "-edit", version: "1" },
          script: { id: "shared-script", version: scriptVersion },
        },
      },
    });
    expect(scriptChanged(mix("a", "1"), mix("b", "1"))).toBe(false);
    expect(scriptChanged(mix("a", "1"), mix("a", "2"))).toBe(true);
  });

  it("reuses review copy across property, shot and cover changes and rewrites only on consent", async () => {
    const {
      workflow,
      owner,
      call,
      scenes,
      pairs,
      templates,
      releaseScripts,
      scriptCalls,
    } = batchFixture();
    const state = workflow.store(owner);
    const request = (
      requestId: string,
      pair: (typeof pairs)[number],
      extra = {},
    ) => call("create", { requestId, pairs: [pair], ...extra });
    await request("first-review", pairs[0]);
    releaseScripts();
    const item = state.production.items[0];
    await vi.waitFor(() => expect(item.phase).toBe("review"));
    const draft = state.drafts[0];
    const texts = draft.segments.map(
      (_: unknown, i: number) => "这是我手动修改的第" + i + "段口播",
    );
    const headline = "这里可以直接看花园";
    const sellingPoint = "南向大客厅";
    const edits = { texts, coverTitle: headline + "\n" + sellingPoint };
    const setup = () => ({ id: item.id, revision: draft.revision });
    const otherProperty = pairs[5];
    const selected = sixViews(scenes).reverse();
    Object.assign(templates[2], { cover: { imageSource: "listing-frame" } });
    state.imports[otherProperty.propertyId].property.community = "新小区";
    const result = await request("change-shots-and-cover", otherProperty, {
      sceneIdsByProperty: { [otherProperty.propertyId]: selected },
      editReview: { ...setup(), edits },
    });
    expect(result).toMatchObject({ taskId: item.id, issues: [] });
    expect(draft.property.id).toBe(otherProperty.propertyId);
    expect(draft.scenes.map((s: any) => s.id)).toEqual(
      item.scenes.map((s: any) => s.id),
    );
    expect(
      draft.segments
        .filter((s: any) => s.kind === "scene")
        .map((s: any) => s.sceneId),
    ).toEqual(draft.scenes.map((s: any) => s.id));
    expect(draft.segments.map((s: any) => s.text)).toEqual(texts);
    expect(draft.config.coverTitle).toBe(headline + "\n");
    expect(draft.coverReason).toBe(sellingPoint);
    expect(scriptCalls()).toBe(1);
    Object.assign(templates[1], { cover: { imageSource: "listing-frame" } });
    const otherScript = pairs[4];
    expect(
      await request("keep-copy", otherScript, { editReview: setup() }),
    ).toMatchObject({ requiresRegeneration: true });
    expect(
      await request("keep-copy", otherScript, {
        editReview: { ...setup(), replaceScript: false },
      }),
    ).toMatchObject({ taskId: item.id });
    expect(item.config.templateId).toBe(otherScript.templateId);
    expect(draft.segments.map((s: any) => s.text)).toEqual(texts);
    expect(
      await request("round-trip", otherScript, { editReview: setup() }),
    ).toMatchObject({ taskId: item.id });
    expect(scriptCalls()).toBe(1);
    const coverTitle = headline + "\n建面八十平方米";
    const rewrite = {
      editReview: {
        ...setup(),
        replaceScript: true,
        edits: { coverTitle, coverReason: "步行可到公园" },
      },
    };
    await request("rewrite-copy", otherProperty, rewrite);
    await request("rewrite-copy", otherProperty, rewrite);
    await vi.waitFor(() => expect(item.phase).toBe("review"));
    expect(scriptCalls()).toBe(2);
    const replacement = state.drafts.find((d: any) => d.id === item.draftId);
    expect(replacement.id).not.toBe(draft.id);
    expect(replacement.config.coverTitle).toBe(coverTitle);
    expect(replacement.coverReason).toBe("步行可到公园");
    expect(state.production.items).toHaveLength(1);
    const provider = workflow.remote.getMockImplementation();
    workflow.remote.mockImplementation((method: string, input: any) => {
      if (method === "script-vision") throw new Error("本地模拟生成失败");
      return provider(method, input);
    });
    await request("failed-rewrite", otherScript, {
      editReview: {
        id: item.id,
        revision: replacement.revision,
        replaceScript: true,
      },
    });
    await vi.waitFor(() => expect(item.error).toContain("本地模拟生成失败"));
    expect(item.phase).toBe("review");
    expect(item.draftId).toBe(replacement.id);
    expect(replacement.config.coverTitle).toBe(coverTitle);
  });

  it("draws a cover suggestion without a property reason and renders the reviewed revision", async () => {
    const {
      workflow,
      owner,
      call,
      act,
      pairs,
      templates,
      releaseScripts,
      scriptCalls,
    } = batchFixture();
    const properties = (await workflow.factoryProperties()).rows;
    properties[0].community = "测试小区";
    Object.assign(templates[0], { cover: { imageSource: "listing-frame" } });
    vi.spyOn(workflow, "execute").mockImplementation(() => {});
    await call("pause");
    const created = await call("create", {
      requestId: "cover-review",
      pairs: [{ ...pairs[0], coverReason: "新家交付 准备搬家" }],
    });
    expect(created.issues).toEqual([]);
    releaseScripts();
    await call("resume");
    const state = workflow.store(owner);
    await vi.waitFor(() =>
      expect(state.production.items[0].phase).toBe("review"),
    );
    const draft = state.drafts[0];
    const bank = require("../production/cover-reasons.json");
    expect(new Set(bank).size).toBe(bank.length);
    expect(bank).toContain(draft.coverReason);
    expect(draft.coverReason).toBe("新家交付 准备搬家");
    expect(draft.property.details?.saleReason).toBeUndefined();
    const item = state.production.items[0];
    expect((await call("detail", { id: item.id })).draft.coverReason).toBe(
      draft.coverReason,
    );
    const save = (coverReason: string) =>
      workflow.handle("user-a", "save", {
        id: draft.id,
        revision: draft.revision,
        config: draft.config,
        segments: draft.segments,
        coverReason,
      });
    await expect(save(" ")).rejects.toThrow("封面第二行短句");
    await expect(save("理由一\n理由二")).rejects.toThrow("一行");
    const reviewed = await save("搬去和父母同住");
    await act("confirm", { id: item.id, revision: reviewed.revision });
    await vi.waitFor(() => expect(state.jobs).toHaveLength(1));
    const job = state.jobs[0];
    expect(job.coverReason).toBe(reviewed.coverReason);
    expect(
      require("../production/presentation.cjs").card(job, "cover").rows[1],
    ).toBe("搬去和父母同住");
    expect(scriptCalls()).toBe(1);
  });

  it("writes one property-only script for short tour editing without an opening or picture upload", async () => {
    const { workflow, owner, call, templates, pairs } = batchFixture();
    const template = templates[0];
    Object.assign(template.production, {
      schemaVersion: 2,
      scriptRules: { narrationOnly: true, overall: "经纪人随口聊" },
    });
    Object.assign(template.production.config, {
      design: "short-tour",
      videoMode: "voiceover",
    });
    Object.assign(template, {
      parts: { script: { id: "chat", version: "1.0.0" } },
      cover: { imageSource: "listing-frame" },
    });
    const properties = await workflow.factoryProperties({});
    Object.assign(properties.rows[0], { community: "测试小区", areaSqm: 80 });
    const remote = workflow.remote;
    workflow.remote = vi.fn(async (method: string, input: any) => {
      if (method === "script-narration") {
        expect(input.images).toBeUndefined();
        expect(input.openingText).toBeUndefined();
        expect(input.property.community).toBe("测试小区");
        return [
          { id: "narration", text: "从房源资料写一篇完整口播。".repeat(8) },
        ];
      }
      return remote(method, input);
    });
    expect(
      await call("create", {
        requestId: "text-without-opening",
        pairs: [pairs[0]],
      }),
    ).toMatchObject({ issues: [] });
    const item = workflow.store(owner).production.items[0];
    await vi.waitFor(() => expect(item.phase).toBe("review"));
    expect(
      (await call("detail", { id: item.id })).draft.segments,
    ).toMatchObject([{ kind: "narration" }]);
    expect(
      require("../production/factory.cjs").scriptImages,
    ).not.toHaveBeenCalled();
  });

  it("resolves a personal mix once per batch and sends the pinned recipe to script generation for every property", async () => {
    const { workflow, owner, call, templates, releaseScripts } = batchFixture();
    const source = {
      id: "mine:test",
      version: "1.0.0",
      parts: Object.fromEntries(
        ["edit", "cover", "script"].map((kind) => [
          kind,
          { id: kind + "-version", version: "1.0.0" },
        ]),
      ),
    };
    const snapshot = {
      ...templates[0],
      id: "mix:task-recipe",
      name: "我的搭配",
      parts: source.parts,
      cover: {
        kind: "cover",
        design: "classic",
        imageSource: "last",
        titleSource: "property",
        showFacts: false,
        brandColor: "#446688",
      },
    };
    const previousRemote = workflow.remote;
    workflow.remote = vi.fn((method: string, input: unknown) =>
      method === "mix-resolve"
        ? Promise.resolve(snapshot)
        : previousRemote(method, input),
    );
    await call("pause");
    const input = {
      requestId: "pinned-batch",
      pairs: ["property-0", "property-1"].map((propertyId) => ({
        propertyId,
        templateId: source.id,
        version: source.version,
      })),
      mixes: [source],
    };
    expect(await call("create", input)).toMatchObject({
      issues: [],
      batchId: input.requestId,
    });
    expect(await call("create", input)).toMatchObject({
      batchId: input.requestId,
    });
    expect(
      workflow.remote.mock.calls.filter(
        ([method]: string[]) => method === "mix-resolve",
      ),
    ).toHaveLength(1);
    await expect(
      call("create", {
        ...input,
        mixes: [
          {
            ...source,
            parts: {
              ...source.parts,
              cover: { id: "another-cover", version: "1.0.0" },
            },
          },
        ],
      }),
    ).rejects.toThrow("另一批");
    releaseScripts();
    await call("resume");
    await vi.waitFor(() =>
      expect(
        workflow
          .store(owner)
          .production.items.every((i: any) => i.phase === "review"),
      ).toBe(true),
    );
    const scripts = workflow.remote.mock.calls.filter(
      ([method]: string[]) => method === "script-vision",
    );
    expect(scripts).toHaveLength(2);
    for (const [, payload] of scripts)
      expect(payload).toMatchObject({
        templateId: snapshot.id,
        templateVersion: snapshot.version,
      });
    for (const draft of workflow.store(owner).drafts)
      expect(draft.templateSnapshot).toEqual(snapshot);
  });

  it("upgrades the previous stock default and asks users to replace unavailable custom defaults", async () => {
    const { workflow, owner, call, pairs } = batchFixture();
    const selected = await workflow.factoryProperties();
    workflow.remote = vi.fn(async () => ({
      publicVoices: [
        { id: "builtin-public-zh-qwen-lingxin", language: "zh-CN" },
        { id: "voice-1", language: "zh-CN" },
      ],
    }));
    await call("pause");
    const input = { requestId: "voice-migration", pairs: [pairs[0]] };
    workflow.factoryProperties = vi.fn(async () => ({
      ...selected,
      defaults: { voiceId: "retired-custom-voice" },
    }));
    expect(await call("create", input)).toMatchObject({
      issues: [{ error: "默认音色已不可用，请重新选择音色后提交" }],
    });
    expect(workflow.store(owner).production.items).toHaveLength(0);
    for (const voiceId of [
      "builtin-public-zh-vv-v2",
      "builtin-public-zh-qwen-plus",
    ]) {
      workflow.factoryProperties = vi.fn(async () => ({
        ...selected,
        defaults: { voiceId },
      }));
      expect(
        await call("create", { ...input, requestId: voiceId }),
      ).toMatchObject({
        batchId: voiceId,
      });
      expect(workflow.store(owner).production.items[0].config).toMatchObject({
        ttsProvider: "bailian",
        voice: "builtin-public-zh-qwen-lingxin",
      });
    }
  });

  it("resolves the current template when regenerating and remaking without changing the original draft", async () => {
    const { workflow, owner, call, act, pairs, templates, releaseScripts } =
      batchFixture();
    releaseScripts();
    await call("create", { requestId: "upgrade", pairs: [pairs[0]] });
    const state = workflow.store(owner);
    const item = state.production.items[0];
    await vi.waitFor(() => expect(item.phase).toBe("review"));
    await call("pause");
    const first = state.drafts.find((draft: any) => draft.id === item.draftId);
    templates[0] = structuredClone(templates[0]);
    templates[0].version = "2.0.0";
    Object.assign(templates[0].production.config, { rate: 1.5 });
    const regenerated = await call("regenerate-script", { id: item.id });
    expect(regenerated.draft.templateVersion).toBe("2.0.0");
    expect(regenerated.draft.config.rate).toBe(1.5);
    expect(first.templateVersion).toBe("1.0.0");
    templates[0].version = "3.0.0";
    const [result] = await act("copy", item);
    expect(result.ok).toBe(true);
    const copy = state.production.items.find(
      (row: any) => row.id === result.createdId,
    );
    expect(copy).toMatchObject({ phase: "pending", templateVersion: "3.0.0" });
    expect(copy.draftId).toBeUndefined();
    expect(item.templateVersion).toBe("2.0.0");
  });

  it("persists the confirmed remake quote once across concurrent requests and retries", async () => {
    const { workflow, owner, call, pairs, releaseScripts } = batchFixture();
    releaseScripts();
    const oldQuote = { estimatedCredits: 120, estimateVersion: "v1" };
    const quote = { estimatedCredits: 240, estimateVersion: "v2" };
    await call("create", {
      requestId: "remake-estimate",
      pairs: [pairs[0]],
      billingEstimate: oldQuote,
    });
    const state = workflow.store(owner);
    const original = state.production.items[0];
    await vi.waitFor(() => expect(original.phase).toBe("review"));
    await call("pause");
    const requestId = "599406a1-6c65-4af1-bc76-e12db80f430e";
    const payload = {
      action: "copy",
      rows: [{ id: original.id }],
      remake: { requestId, billingEstimate: quote },
    };
    const [first, retry] = await Promise.all([
      call("act", payload),
      call("act", payload),
    ]);
    expect(first).toEqual([
      { id: original.id, ok: true, createdId: requestId },
    ]);
    expect(retry).toEqual(first);
    expect(state.production.items).toHaveLength(2);
    expect(original.billingEstimate).toEqual(oldQuote);
    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    expect(await restarted.handle("user-a", "factory-act", payload)).toEqual(
      first,
    );
    const copy = await restarted.handle("user-a", "factory-detail", {
      id: requestId,
    });
    expect(copy.billingEstimate).toEqual(quote);
    expect(copy.draft.id).not.toBe(original.draftId);
    expect(restarted.billingContext(copy.draft.id, copy)).toMatchObject({
      taskId: requestId,
      ...quote,
    });
  });

  it("applies a portrait shot speed to its own pair in a mixed batch", async () => {
    const { workflow, owner, call, pairs } = batchFixture();
    await call("pause");
    await call("create", {
      requestId: "panorama-pacing",
      pairs: [{ ...pairs[0], renderOverrides: { speed: 25 } }, pairs[1]],
      renderOverrides: { speed: 10, rate: 1.1 },
    });
    const items = workflow.store(owner).production.items;
    expect(
      items.map((item: any) => [item.config.speed, item.config.rate]),
    ).toEqual([
      [25, 1.1],
      [10, 1.1],
    ]);
  });

  it("freezes task pacing separately from templates and preserves it across pending retry, copy and review", async () => {
    const { workflow, owner, call, act, pairs, templates, releaseScripts } =
      batchFixture();
    Object.assign(templates[0].production.config, {
      speed: 8,
      rate: 1,
      maxSweep: 100,
    });
    await call("pause");
    const base = { requestId: "pacing-default", pairs: [pairs[0]] };
    await call("create", base);
    expect(
      (await call("create", { ...base, renderOverrides: {} })).batchId,
    ).toBe(base.requestId);
    const input = {
      ...base,
      requestId: "pacing-custom",
      renderOverrides: { speed: 24, rate: 1.2, maxSweep: 160 },
    };
    await call("create", input);
    expect(
      (
        await call("create", {
          ...input,
          renderOverrides: { maxSweep: 160, rate: 1.2, speed: 24 },
        })
      ).batchId,
    ).toBe(input.requestId);
    await expect(
      call("create", { ...input, renderOverrides: { speed: 25 } }),
    ).rejects.toThrow("提交标识");
    for (const renderOverrides of [
      { speed: 46 },
      { cameraMode: "spatial" },
      null,
    ])
      await expect(
        call("create", { ...base, requestId: "invalid", renderOverrides }),
      ).rejects.toThrow();
    const state = workflow.store(owner);
    const item = state.production.items.find(
      (row: any) => row.batchId === input.requestId,
    );
    const snapshot = structuredClone(item.templateSnapshot);
    expect(item.config).toMatchObject(input.renderOverrides);
    expect(snapshot.production.config).toMatchObject({
      speed: 8,
      rate: 1,
      maxSweep: 100,
    });
    const copied = (await act("copy", item))[0];
    expect(copied.ok).toBe(true);
    const pendingCopy = state.production.items.find(
      (row: any) => row.id === copied.createdId,
    );
    expect(pendingCopy.config).toMatchObject(input.renderOverrides);
    await act("cancel", item);
    expect((await act("retry", item))[0].ok).toBe(true);
    releaseScripts();
    await call("resume");
    await vi.waitFor(() =>
      expect(
        state.production.items.every((row: any) => row.phase === "review"),
      ).toBe(true),
    );
    await call("pause");
    for (const row of [item, pendingCopy]) {
      const draft = state.drafts.find((entry: any) => entry.id === row.draftId);
      expect(draft.config).toMatchObject(input.renderOverrides);
      expect(draft.templateSnapshot).toEqual(snapshot);
    }
    const draft = state.drafts.find((entry: any) => entry.id === item.draftId);
    const beforeInvalidSave = structuredClone({
      revision: draft.revision,
      config: draft.config,
      itemConfig: item.config,
    });
    for (const rate of [null, undefined, "1", NaN, Infinity]) {
      await expect(
        workflow.handle("user-a", "save", {
          id: draft.id,
          revision: draft.revision,
          config: { ...draft.config, rate },
          segments: draft.segments,
        }),
      ).rejects.toThrow("配音语速超出允许范围");
      expect({
        revision: draft.revision,
        config: draft.config,
        itemConfig: item.config,
      }).toEqual(beforeInvalidSave);
    }
    const pacing = { speed: 32, rate: 1.4, maxSweep: 120 };
    const saved = await workflow.handle("user-a", "save", {
      id: draft.id,
      revision: draft.revision,
      config: { ...draft.config, ...pacing },
      segments: draft.segments,
    });
    expect(item.config).toMatchObject(pacing);
    expect(saved.templateSnapshot).toEqual(snapshot);
    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    restarted.capabilities = workflow.capabilities;
    restarted.remote = workflow.remote;
    const restored = restarted
      .store(owner)
      .production.items.find((row: any) => row.id === item.id);
    expect(restored.config).toMatchObject(pacing);
    expect(restored.templateSnapshot).toEqual(snapshot);
    const resumedCall = (method: string, input: unknown) =>
      restarted.handle("user-a", "factory-" + method, input);
    const resumedAct = (action: string, revision?: number) =>
      resumedCall("act", { action, rows: [{ id: item.id, revision }] });
    const reviewCopy = (await resumedAct("copy"))[0];
    const copiedDraft = (
      await resumedCall("detail", { id: reviewCopy.createdId })
    ).draft;
    expect(copiedDraft.config).toMatchObject(pacing);
    expect(copiedDraft.templateSnapshot).toEqual(snapshot);
    expect((await resumedAct("cancel"))[0].ok).toBe(true);
    expect((await resumedAct("retry"))[0].ok).toBe(true);
    expect((await resumedAct("confirm", saved.revision))[0].ok).toBe(true);
    expect(restored.phase).toBe("queued");
    expect(restored.config).toMatchObject(pacing);
    expect(templates[0].production.config).toEqual(snapshot.production.config);
  });

  it("blocks submission with old selected shots while VR is downloading or all materials are missing", async () => {
    const { workflow, owner, scenes, call, pairs } = batchFixture();
    const pair = pairs[0];
    const input = {
      requestId: "check-materials",
      pairs: [pair],
      sceneIdsByProperty: { [pair.propertyId]: sixViews(scenes) },
    };
    workflow.vrImports.set(owner + ":" + pair.propertyId, {
      status: { phase: "downloading", completed: 15, total: 143 },
    });
    expect((await call("create", input)).issues[0].error).toContain(
      "VR 全景图正在获取中",
    );
    workflow.vrImports.clear();
    delete workflow.store(owner).imports[pair.propertyId];
    const rows = (await workflow.factoryProperties({})).rows;
    workflow.factoryProperties = async () => ({
      rows: rows.map((p: any) => ({ ...p, panoramas: [] })),
    });
    expect((await call("create", input)).issues[0].error).toContain(
      "还没有导入 VR 全景图",
    );
    expect(workflow.store(owner).production.items).toHaveLength(0);
  });

  it("validates selections per property and freezes them for every selected template", async () => {
    const { workflow, owner, scenes, call, pairs } = batchFixture();
    await call("pause");
    const propertyId = pairs[0].propertyId;
    const saved = workflow.store(owner).imports[propertyId];
    const extra = {
      ...scenes[0],
      id: "88888888-8888-4888-8888-888888888888",
      room: "额外房间",
    };
    saved.scenes = [...scenes, extra];
    saved.recommendation = {
      data: { scenes: [{ id: extra.id, room: "旧推荐名称" }] },
    };
    const materials = await call("materials", { propertyId });
    expect(materials.scenes.map((s: { id: string }) => s.id)).toEqual([
      ...scenes.map((s) => s.id),
      extra.id,
    ]);
    await expect(
      call("materials", { propertyId: "not-owned" }),
    ).rejects.toThrow("房源已移除");
    for (const ids of [
      [],
      [scenes[0].id],
      [scenes[0].id, "not-owned-scene"],
      Array(8).fill(scenes[0].id),
    ]) {
      const result = await call("create", {
        requestId: "selection-batch",
        pairs: pairs.slice(0, 2),
        sceneIdsByProperty: { [propertyId]: ids },
      });
      expect(result.batchId).toBeUndefined();
      expect(result.issues).toHaveLength(2);
    }
    expect(workflow.store(owner).production.items).toHaveLength(0);
    const input = {
      requestId: "selection-batch",
      pairs: pairs.slice(0, 2),
      sceneIdsByProperty: { [propertyId]: sixViews([extra, scenes[0]]) },
    };
    await call("create", input);
    saved.scenes = scenes;
    extra.room = "之后修改的名称";
    const items = workflow.store(owner).production.items;
    for (const item of items) {
      expect(item.scenes.map((s: { room: string }) => s.room)).toEqual([
        "额外房间 · 前方",
        "额外房间 · 右侧",
        "额外房间 · 后方",
        "额外房间 · 左侧",
        "客厅 · 前方",
        "客厅 · 右侧",
      ]);
    }
    expect((await call("create", input)).batchId).toBe("selection-batch");
    await expect(
      call("create", {
        ...input,
        sceneIdsByProperty: { [propertyId]: scenes.map((s) => s.id) },
      }),
    ).rejects.toThrow("提交标识");
    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    expect(restarted.store(owner).production.items[0].scenes).toEqual(
      items[0].scenes,
    );
  });

  it("lets a legacy opening draft switch to room footage", async () => {
    const { workflow, owner, scenes, config, call, act, pairs } =
      batchFixture();
    await call("pause");
    await call("create", { requestId: "legacy-opening", pairs: [pairs[0]] });
    const state = workflow.store(owner);
    const draft = await workflow.handle(
      "user-a",
      "generate",
      { scenes, config },
      property,
    );
    const saved = state.drafts.find(
      (value: { id: string }) => value.id === draft.id,
    );
    saved.config.videoMode = "avatar";
    saved.config.openingPhoto = domain.hash("old photo");
    const item = state.production.items[0];
    Object.assign(item, {
      phase: "review",
      draftId: draft.id,
      config: saved.config,
    });
    expect(
      await act("room-opening", { id: item.id, revision: draft.revision }),
    ).toMatchObject([{ ok: true }]);
    expect(saved.config).toMatchObject({ roomOpening: true });
    expect(saved.revision).toBe(draft.revision + 1);
    expect(item.phase).toBe("review");
  });

  it("upgrades old captions explicitly and reuses timed recognition after restart", async () => {
    vi.spyOn(media, "playableIntro").mockImplementation(
      async (file: unknown) => file,
    );
    const { workflow, owner } = fixture();
    const id = domain.hash("old opening");
    const original = [{ text: "校对过的字幕", start: 0.1, end: 1.2 }];
    const clip = { id, name: "opening.mp4", duration: 3 };
    workflow.saveOpeningAsset(owner, workflow.store(owner), {
      ...clip,
      captions: original,
    });
    workflow.saveOpeningVideos(owner, workflow.store(owner), [clip]);
    const video = workflow.openingVideoFile(owner, id);
    fs.mkdirSync(path.dirname(video), { recursive: true });
    fs.writeFileSync(video, "fixture");
    vi.spyOn(media, "probe").mockResolvedValue({
      streams: [{ codec_type: "audio" }],
    });
    vi.spyOn(media, "openingAudio").mockImplementation(
      async (...args: unknown[]) => {
        fs.writeFileSync(
          path.join(args[2] as string, "fixture.wav"),
          "audio fixture",
        );
        return { audio: "fixture.wav" };
      },
    );
    const phrases = [
      [
        { text: "请", start: 0.22, end: 0.43 },
        { text: "进。", start: 0.43, end: 1.19 },
      ],
    ];
    workflow.remote = vi
      .fn()
      .mockResolvedValueOnce({ phrases: [] })
      .mockResolvedValue({ phrases });
    const read = (extra = {}) =>
      workflow.handle("user-a", "opening-captions", { id, ...extra });
    const upgrade = { regroup: true, previous: original };
    expect(await read()).toEqual(original);
    expect(workflow.remote).not.toHaveBeenCalled();
    await expect(read(upgrade)).rejects.toThrow("保留现有字幕");
    expect(await read()).toEqual(original);
    const [caption, concurrent] = await Promise.all([
      read(upgrade),
      read(upgrade),
    ]);
    expect(caption).toEqual([{ text: "请进", start: 0.22, end: 1.19 }]);
    expect(concurrent).toEqual(caption);
    expect(workflow.remote).toHaveBeenCalledTimes(2);
    expect(workflow.remote).toHaveBeenCalledWith(
      "opening-asr",
      expect.objectContaining({ wordTiming: true }),
      expect.anything(),
    );
    const reopened = new PanoramaWorkflow(workflow.root, "", {});
    expect(await reopened.handle("user-a", "opening-captions", { id })).toEqual(
      caption,
    );
    expect(reopened.store(owner).openingAssets[id].timedPhrases).toEqual(
      phrases,
    );
    expect(
      (await reopened.handle("user-a", "opening-videos"))[0].needsWordTiming,
    ).toBeUndefined();
  });

  it("keeps the local opening library account-scoped and requires an explicit selection for each batch", async () => {
    const { workflow, owner, call, pairs, templates } = batchFixture();
    templates[0].production.config.videoMode = "avatar";
    await call("pause");
    const input = { requestId: "face-batch", pairs: [pairs[0]] };
    const source = path.join(workflow.root, "intro.mp4");
    workflow.dialogs.openIntro = vi.fn().mockResolvedValue(source);
    vi.spyOn(media, "probe").mockResolvedValue({
      format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "3.0" },
      streams: [
        { codec_type: "video", codec_name: "h264", pix_fmt: "yuv420p" },
      ],
    });
    vi.spyOn(media, "prepareOpening").mockImplementation(
      async (file: unknown) => ({
        file,
        duration: 3,
      }),
    );
    vi.spyOn(media, "playableIntro").mockImplementation(
      async (file: unknown) => file,
    );
    const save = (contents: string, saveToLibrary: boolean) => {
      fs.writeFileSync(source, contents.repeat(10));
      return workflow.handle("user-a", "opening-clip-import", {
        saveToLibrary,
      });
    };
    const first = await save("first clip", true);
    const second = await save("second clip", true);
    const temporary = await save("temporary clip", false);

    expect(
      await workflow.handle("user-a", "opening-captions", { id: first.id }),
    ).toEqual([]);
    const original = [{ start: 0.8, end: 2, text: "欢迎看访" }];
    workflow.store(owner).openingAssets[first.id].captions = original;
    const cues = [{ ...original[0], text: "欢迎看房" }];
    expect(
      await workflow.handle("user-a", "opening-captions-save", {
        id: first.id,
        previous: original,
        texts: ["“欢迎，看房！”"],
      }),
    ).toEqual(cues);
    await expect(
      workflow.handle("user-a", "opening-captions-save", {
        id: first.id,
        previous: cues,
        texts: ["欢迎", "看房"],
      }),
    ).rejects.toThrow("字幕条数");
    await expect(
      workflow.handle("user-a", "opening-captions-save", {
        id: first.id,
        previous: [],
        texts: [],
      }),
    ).rejects.toThrow("字幕已更新");
    const previousAsset = workflow.store(owner).openingAssets[second.id];
    const lastVersion = workflow.store(owner).openingAssets[temporary.id];
    lastVersion.captionLayout = 2;
    lastVersion.captions = [
      { start: 0.2, end: 2.4, text: "建面89.5平方米，得房率80%！" },
    ];
    delete previousAsset.captionLayout;
    previousAsset.captions = [
      { start: 0, end: 1.4, text: "今天带大家看一套朝南的三" },
      { start: 1.4, end: 2, text: "居室，" },
      { start: 2.5, end: 3, text: "请进。" },
    ];
    workflow.persist(owner);
    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    expect(
      await restarted.handle("user-a", "opening-captions", { id: second.id }),
    ).toEqual([
      { start: 0, end: 2, text: "今天带大家看一套朝南的三居室" },
      { start: 2.5, end: 3, text: "请进" },
    ]);
    expect(
      await restarted.handle("user-a", "opening-captions", { id: first.id }),
    ).toEqual(cues);
    expect(
      await restarted.handle("user-a", "opening-captions", {
        id: temporary.id,
      }),
    ).toEqual([{ start: 0.2, end: 2.4, text: "建面89.5平方米得房率80%" }]);
    await restarted.handle("user-a", "opening-captions-save", {
      id: first.id,
      previous: cues,
      texts: [],
    });
    expect(
      await restarted.handle("user-a", "opening-captions", {
        id: first.id,
        retry: true,
      }),
    ).toEqual(cues);
    expect(await restarted.handle("user-a", "opening-videos")).toMatchObject([
      first,
      second,
    ]);
    expect(await restarted.handle("user-b", "opening-videos")).toEqual([]);
    const url = new URL(workflow.openingVideoURL(owner, first.id));
    expect(workflow.mediaFile("user-a", url)).toBe(
      workflow.openingVideoFile(owner, first.id),
    );
    expect(() => workflow.mediaFile("user-b", url)).toThrow("无权访问");

    expect(await call("create", input)).toMatchObject({
      issues: [{ error: "请选择本机开场视频" }],
    });
    expect(
      await call("create", { ...input, openingVideo: "1".repeat(64) }),
    ).toMatchObject({
      issues: [{ error: "请选择本机开场视频" }],
    });
    const fastOpening = [
      { start: 0, end: 2, text: "今天带大家实地看一套朝南的大三居室" },
    ];
    expect(
      await call("create", {
        ...input,
        openingVideo: first.id,
        openingFit: "contain",
        openingCaptions: fastOpening,
        pairs: [{ ...pairs[0], renderOverrides: { rate: 0.95 } }],
      }),
    ).toEqual({
      batchId: input.requestId,
      issues: [],
    });
    expect(
      await call("create", {
        ...input,
        requestId: "temporary-batch",
        openingVideo: temporary.id,
        openingFit: "cover",
        openingCaptions: fastOpening,
      }),
    ).toEqual({
      batchId: "temporary-batch",
      issues: [],
    });
    expect(
      workflow
        .store(owner)
        .production.items.map((item: any) => [
          item.config.rate,
          item.renderOverrides.rate,
        ]),
    ).toEqual([
      [1.05, 1.05],
      [0.95, 0.95],
    ]);
    await workflow.handle("user-a", "opening-video-rename", {
      id: first.id,
      name: "昆明三房",
    });
    const renamed = new PanoramaWorkflow(workflow.root, "", {});
    expect((await renamed.handle("user-a", "opening-videos"))[0].name).toBe(
      "昆明三房",
    );
    await workflow.handle("user-a", "opening-video-remove", { id: first.id });
    expect(await workflow.handle("user-a", "opening-videos")).toMatchObject([
      second,
    ]);
    expect(
      workflow
        .store(owner)
        .production.items.map((item: any) => [
          item.config.openingVideo,
          item.config.openingFit,
        ]),
    ).toEqual([
      [temporary.id, "cover"],
      [first.id, "contain"],
    ]);
    expect(
      fs.readFileSync(workflow.openingVideoFile(owner, first.id), "utf8"),
    ).toBe("first clip".repeat(10));
    workflow.dialogs.openIntro.mockResolvedValue(undefined);
    expect(
      await workflow.handle("user-a", "opening-clip-import", {
        saveToLibrary: true,
      }),
    ).toBeNull();
    expect(await workflow.handle("user-a", "opening-videos")).toMatchObject([
      second,
    ]);
  });

  it("keeps music private and preserves the selected track when it is removed from the library", async () => {
    const { workflow, owner, call, pairs, templates, releaseScripts } =
      batchFixture();
    Object.assign(templates[0].production.config, { voiceVolume: 160 });
    await call("pause");
    const builtIns = await workflow.handle("user-a", "music-tracks");
    expect(builtIns.map((track: { name: string }) => track.name)).toEqual([
      "暖意",
      "晴日",
      "静庭",
    ]);
    for (const track of builtIns)
      expect(
        fs.statSync(workflow.mediaFile("user-a", new URL(track.url))).size,
      ).toBeGreaterThan(0);

    const source = path.join(workflow.root, "我的曲目.wav");
    const contents = "test audio".repeat(10);
    fs.writeFileSync(source, contents);
    workflow.dialogs.openMusic = vi.fn().mockResolvedValue(source);
    const probe = vi
      .spyOn(media, "probe")
      .mockResolvedValueOnce({
        format: { duration: "12" },
        streams: [{ codec_type: "video" }],
      })
      .mockResolvedValue({
        format: { duration: "12" },
        streams: [{ codec_type: "audio", codec_name: "pcm_s16le" }],
      });
    await expect(workflow.handle("user-a", "music-import")).rejects.toThrow(
      "无法读取音频",
    );
    const local = await workflow.handle("user-a", "music-import");
    expect(probe).toHaveBeenCalledTimes(2);
    await workflow.handle("user-a", "music-rename", {
      id: local.id,
      name: "房源配乐",
    });
    expect(await workflow.handle("user-a", "music-import")).toMatchObject({
      name: "房源配乐",
    });

    await workflow.handle("user-a", "music-category-change", {
      action: "create",
      name: "温馨",
    });
    await workflow.handle("user-a", "music-rename", {
      id: local.id,
      name: "房源配乐",
      category: "温馨",
    });
    await workflow.handle("user-a", "music-category-change", {
      action: "rename",
      previous: "温馨",
      name: "舒适",
    });
    expect(
      (await workflow.handle("user-a", "music-tracks")).at(-1).category,
    ).toBe("舒适");
    await workflow.handle("user-a", "music-category-change", {
      action: "remove",
      previous: "舒适",
    });
    expect(
      (await workflow.handle("user-a", "music-tracks")).at(-1).category,
    ).toBeUndefined();
    const ten = Array.from({ length: 10 }, (_, i) => {
      const file = path.join(workflow.root, "track-" + i + ".wav");
      fs.writeFileSync(file, contents + i);
      return file;
    });
    workflow.dialogs.openMusic.mockResolvedValue([
      ...ten,
      source,
      source + ".txt",
    ]);
    const summary = await workflow.handle("user-a", "music-import");
    expect(summary.imported).toHaveLength(10);
    expect(summary).toMatchObject({
      skipped: 1,
      failed: [{ file: "我的曲目.wav.txt" }],
    });
    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    const saved = (await restarted.handle("user-a", "music-tracks")).find(
      (t: { id: string }) => t.id === local.id,
    );
    expect(saved).toMatchObject({ id: local.id, name: "房源配乐" });
    expect(await restarted.handle("user-b", "music-tracks")).toHaveLength(3);
    const localURL = new URL(saved.url);
    expect(() => restarted.mediaFile("user-b", localURL)).toThrow("无权访问");
    expect(() =>
      restarted.mediaFile("user-a", new URL("invalid", localURL)),
    ).toThrow("引用无效");

    await call("create", { requestId: "silent", pairs: [pairs[0]] });
    const backgroundMusic = { id: local.id, volume: 180 };
    const input = { requestId: "music", pairs: [pairs[0]], backgroundMusic };
    await call("create", input);
    await expect(
      call("create", {
        ...input,
        requestId: "invalid-volume",
        backgroundMusic: { ...backgroundMusic, volume: 201 },
      }),
    ).rejects.toThrow("音量无效");
    await expect(
      call("create", {
        ...input,
        backgroundMusic: { ...backgroundMusic, volume: 20 },
      }),
    ).rejects.toThrow("提交标识");
    releaseScripts();
    await call("resume");
    const state = workflow.store(owner);
    const item = state.production.items.find(
      (row: any) => row.batchId === "music",
    );
    await vi.waitFor(() => expect(item.phase).toBe("review"));
    await call("pause");
    const draft = state.drafts.find((row: any) => row.id === item.draftId);
    const save = (config: typeof draft.config) =>
      workflow.handle("user-a", "save", {
        id: draft.id,
        revision: draft.revision,
        config,
        segments: draft.segments,
      });
    expect(draft.config.voiceVolume).toBe(160);
    const key = domain.audioKey(draft.segments[0], draft.config);
    await expect(save({ ...draft.config, voiceVolume: 301 })).rejects.toThrow(
      "配音音量无效",
    );
    const louder = await save({ ...draft.config, voiceVolume: 260 });
    expect(louder.config.voiceVolume).toBe(260);
    expect(item.config.voiceVolume).toBe(260);
    expect(domain.audioKey(draft.segments[0], louder.config)).toBe(key);
    const reset = { ...louder.config };
    delete reset.voiceVolume;
    expect((await save(reset)).config).not.toHaveProperty("voiceVolume");
    expect(item.config).not.toHaveProperty("voiceVolume");
    await workflow.handle("user-a", "music-remove", { id: local.id });
    expect(await workflow.handle("user-a", "music-tracks")).toHaveLength(13);
    expect(await call("create", input)).toMatchObject({ batchId: "music" });
    await expect(
      call("create", { ...input, requestId: "removed" }),
    ).rejects.toThrow("已移除");

    const items = workflow.store(owner).production.items;
    expect(
      items.find((item: any) => item.batchId === "silent").config
        .backgroundMusic,
    ).toBeUndefined();
    expect(
      items.find((item: any) => item.batchId === "music").config
        .backgroundMusic,
    ).toEqual(backgroundMusic);
    const retained = await workflow.resolveMusic(owner, local.id);
    expect(fs.readFileSync(retained, "utf8")).toBe(contents);
    fs.unlinkSync(retained);
    await expect(workflow.resolveMusic(owner, local.id)).rejects.toThrow(
      "已丢失",
    );
  });

  it.each([undefined, { style: "owner", prompt: "只写两句，不用邀约" }])(
    "produces one unchanged agent voice track after the real opening (%j)",
    async (options) => {
      vi.spyOn(media, "playableIntro").mockImplementation(
        async (file: unknown) => file,
      );
      const { workflow, owner, call, act, pairs, scenes, templates } =
        batchFixture();
      const recipe = templates[0].production;
      Object.assign(recipe.config, {
        videoMode: "avatar",
        design: "short-tour",
      });
      for (const scene of scenes) Object.assign(scene, { direction: 1 });
      Object.assign(recipe, {
        opening: { prompt: "旧版开场提示词", location: { source: "fixed" } },
      });
      const id = domain.hash("opening");
      const file = workflow.openingVideoFile(owner, id);
      fs.mkdirSync(path.dirname(file));
      fs.writeFileSync(file, Buffer.alloc(100));
      const expected = [
        {
          id: "narration",
          kind: "narration",
          sceneId: (
            await require("../production/station-views.cjs").selectViews(
              workflow,
              owner,
              scenes,
              sixViews(scenes),
              () => {},
            )
          )[0].id,
          text: "整篇口播原稿。".repeat(14),
        },
      ];
      workflow.remote = vi.fn(async (method, input) => {
        if (method === "reserve-video-hold")
          return { estimatedCredits: 180, estimateVersion: "v1" };
        if (method === "voice-list")
          return { publicVoices: [{ id: "voice-1", language: "zh-CN" }] };
        if (method === "script-narration") {
          expect(input.omitOpening).toBe(true);
          expect(input.shotCount).toBe(6);
          expect(input).not.toHaveProperty("images");
          expect(
            require("../production/factory.cjs").scriptImages,
          ).not.toHaveBeenCalled();
          expect(JSON.stringify(input)).not.toContain(id);
          expect(JSON.stringify(input)).not.toContain("旧版开场提示词");
          return expected;
        }
        throw new Error("unexpected provider " + method);
      });
      const opening = vi
        .spyOn(media, "openingAudio")
        .mockResolvedValue({ duration: 4, audio: "opening.wav" });
      const speak = vi
        .spyOn(media, "synthesize")
        .mockImplementation(async (segment: any) => ({
          ...segment,
          duration: 1,
          audio: "tour.wav",
        }));
      const render = vi
        .spyOn(media, "render")
        .mockResolvedValue({ duration: 7, timeline: [] });

      await call("create", {
        requestId: "local-only",
        pairs: [pairs[0]],
        openingVideo: id,
        agentNarration: options,
      });
      const item = workflow.store(owner).production.items[0];
      await vi.waitFor(() => expect(item.phase).toBe("review"));
      const { draft, openingVideoUrl } = await call("detail", { id: item.id });
      expect(openingVideoUrl).toBe(workflow.openingVideoURL(owner, id));
      expect(draft.segments).toEqual(expected);
      expect(
        await act("confirm", { id: item.id, revision: draft.revision }),
      ).toMatchObject([{ ok: true }]);
      await vi.waitFor(() => expect(render).toHaveBeenCalled());
      expect(opening).toHaveBeenCalledWith(
        file,
        id,
        expect.any(String),
        expect.any(AbortSignal),
      );
      expect(speak.mock.calls.map(([segment]: any[]) => segment.id)).toEqual(
        expected.map((segment: { id: string }) => segment.id),
      );
      expect(render.mock.calls[0][1]).toMatchObject([
        { kind: "opening", audio: "opening.wav", duration: 4, captions: [] },
        ...expected,
      ]);
      await vi.waitFor(() => expect(item.phase).toBe("archiving"));
    },
  );

  it("persists a 20 × 3 batch exactly once and pages large history as summaries", async () => {
    const { workflow, owner, call, pairs } = batchFixture();
    await call("pause");
    const input = { requestId: "batch-1", pairs };
    const attempts = await Promise.all([
      call("create", input),
      call("create", input),
    ]);
    expect(attempts).toEqual([
      { batchId: "batch-1", issues: [] },
      { batchId: "batch-1", issues: [] },
    ]);
    const page = await call("list", { page: 2, batchId: "batch-1" });
    expect(page.total).toBe(60);
    expect(page.rows).toHaveLength(10);
    expect(page.counts.preparing).toBe(60);
    expect(page.rows[0]).not.toHaveProperty("config");
    await expect(
      call("create", { ...input, pairs: pairs.slice(0, 5) }),
    ).rejects.toThrow("另一批");
    await expect(
      call("create", {
        requestId: "oversize",
        pairs: Array.from({ length: 201 }, () => pairs[0]),
      }),
    ).rejects.toThrow("200");
    expect(
      await call("create", {
        requestId: "invalid",
        pairs: [{ ...pairs[0], version: "old" }],
      }),
    ).toMatchObject({ issues: [{ error: "模板已更新或下架，请重新选择" }] });
    const data = workflow.store(owner).production;
    for (let i = 0; i < 10_000; i++)
      data.items.push({
        ...data.items[0],
        id: "history-" + i,
        batchId: undefined,
        phase: "done",
      });
    const history = await call("list", { page: 200, status: "done" });
    expect(history.total).toBe(10_000);
    expect(history.rows[49].id).toBe("history-9999");
    expect((await workflow.handle("user-b", "factory-list")).total).toBe(0);
  });

  it("backs up legacy history and restores a persisted queue without claiming work", async () => {
    const { workflow, owner, scenes, config } = fixture({
      storageEngine: "json",
    });
    const state = workflow.store(owner);
    const legacyVoice = {
      ...config,
      ttsProvider: "volcengine",
      voice: "builtin-public-zh-vv-v2",
    };
    const draft = {
      id: "legacy-draft",
      property,
      config: legacyVoice,
      scenes,
      confirmation: "whole",
      revision: 1,
      segments: domain.segments(property, scenes, config),
      createdAt: "2026-01-01",
    };
    state.drafts.push(draft, {
      ...draft,
      id: "first-bailian-draft",
      config: {
        ...config,
        ttsProvider: "bailian",
        voice: "builtin-public-zh-qwen-plus",
      },
    });
    state.jobs.push({
      ...draft,
      id: "legacy-job",
      draftId: "older-draft",
      draftRevision: 1,
      status: "succeeded",
    });
    workflow.persist(owner);
    const file = path.join(workflow.directory(owner), "workspace.json");
    const before = fs.readFileSync(file, "utf8");
    const migrated = new PanoramaWorkflow(workflow.root, "", {});
    const list = await migrated.handle("user-a", "factory-list");
    expect(list.counts).toEqual({ all: 3, done: 1, review: 2 });
    expect(fs.readFileSync(file + ".pre-batch", "utf8")).toBe(before);
    expect(
      fs.existsSync(path.join(workflow.directory(owner), "workspace.sqlite")),
    ).toBe(true);
    const migratedState = migrated.store(owner);
    const production = migratedState.production;
    for (const migratedDraft of migratedState.drafts)
      expect(migratedDraft.config).toMatchObject({
        ttsProvider: "bailian",
        voice: "builtin-public-zh-qwen-lingxin",
      });
    expect(migratedState.jobs[0].config).toEqual(legacyVoice);
    production.items.push({
      ...production.items.find((row: any) => row.id === draft.id),
      id: "interrupted",
      phase: "running",
      order: 1,
      approvedRevision: 1,
    });
    migrated.persist(owner);
    await migrated.close();
    const reopened = new PanoramaWorkflow(workflow.root, "", {});
    expect(await reopened.handle("user-a", "factory-list")).toMatchObject({
      paused: false,
      interrupted: 0,
      counts: { all: 4, queued: 1, review: 2, done: 1 },
    });
    expect(reopened.active.size).toBe(0);
    await reopened.close();
  });

  it("retries a disconnected preparation after backoff without requiring resume", async () => {
    const { workflow, owner, pairs, call, releaseScripts } = batchFixture();
    const provider = workflow.remote.getMockImplementation();
    let attempts = 0;
    workflow.remote.mockImplementation((method: string, input: any) => {
      if (method === "script-vision" && ++attempts === 1)
        throw Object.assign(new Error("fetch failed"), {
          cause: { code: "ECONNREFUSED" },
        });
      return provider(method, input);
    });
    vi.useFakeTimers();
    try {
      releaseScripts();
      await call("create", {
        pairs: [pairs[0]],
        requestId: "offline-preparation",
      });
      const item = workflow.store(owner).production.items[0];
      await vi.waitFor(() => expect(item.networkRetry?.count).toBe(1));
      expect(item.phase).toBe("pending");
      await vi.advanceTimersByTimeAsync(5000);
      await vi.waitFor(() => expect(item.phase).toBe("review"));
      expect(item.error).toBeUndefined();
      expect(attempts).toBe(2);
    } finally {
      workflow.stop();
      vi.useRealTimers();
    }
  });

  it.each([undefined, "3"])(
    "limits preparation per machine (%s) and per property",
    async (setting) => {
      vi.stubEnv("KEAGENT_PREPARE_CONCURRENCY", setting);
      const { workflow, owner, pairs, call, scriptCalls, releaseScripts } =
        batchFixture();
      const createDraft = workflow.createDraft.bind(workflow);
      const active = new Set<string>();
      const overlaps: string[] = [];
      let peak = 0;
      vi.spyOn(workflow, "createDraft").mockImplementation(
        async (...args: any[]) => {
          const id = args[1].propertyId;
          if (active.has(id)) overlaps.push(id);
          active.add(id);
          peak = Math.max(peak, active.size);
          try {
            return await createDraft(...args);
          } finally {
            active.delete(id);
          }
        },
      );
      try {
        const distinct = pairs.filter((_, i) => i % 3 === 0).slice(0, 8);
        const result = await call("create", {
          requestId: "prepare-limit",
          pairs: [distinct[0], pairs[1], pairs[2], ...distinct.slice(1)],
        });
        expect(result.issues).toEqual([]);
        const limit = Number(setting ?? 6);
        await vi.waitFor(() => expect(scriptCalls()).toBe(limit));
        expect(active.size).toBe(limit);
        releaseScripts();
        await vi.waitFor(() =>
          expect(
            workflow
              .store(owner)
              .production.items.filter((i: any) => i.phase === "review"),
          ).toHaveLength(10),
        );
        expect(peak).toBe(limit);
        expect(overlaps).toEqual([]);
        expect(scriptCalls()).toBe(10);
      } finally {
        releaseScripts();
        workflow.stop();
        await Promise.allSettled(workflow.queue.steps);
      }
    },
  );

  // Submit in the opposite order to storage. Hold the media boundary so the
  // tests can release a particular slot without relying on filesystem timing.
  async function renderBatch(providers: string[]) {
    const { workflow, owner, scenes, config } = fixture();
    const data = workflow.queue.data(owner);
    const items = providers.map((ttsProvider, i) => {
      const draft = {
        id: "draft-" + i,
        revision: 1,
        scenes,
        property,
        createdAt: new Date().toISOString(),
        config: { ...config, ttsProvider },
        segments: [
          {
            id: "opening",
            kind: "opening",
            sceneId: scenes[0].id,
            text: "房源介绍" + i + "。",
          },
        ],
      };
      workflow.store(owner).drafts.push(draft);
      const item = {
        id: "task-" + i,
        draftId: draft.id,
        phase: "review",
        config: draft.config,
        property,
        batchId: "batch",
        createdAt: draft.createdAt,
      };
      data.items.unshift(item);
      return item;
    });
    const pcm = Buffer.alloc(24000).toString("base64");
    const tts = vi.fn(async (_input: any, _signal: AbortSignal) => ({ pcm }));
    const remote = vi.fn(
      async (method: string, input: any, signal: AbortSignal) => {
        if (method === "tts") return tts(input, signal);
        if (method === "voice-list")
          return {
            publicVoices: [{ id: "test", language: "zh-CN" }],
            cloneEnabled: true,
            voices: [{ id: "test", language: "zh-CN", status: "ready" }],
          };
        if (method === "reserve-video-hold" || method === "release-video-hold")
          return {};
        throw Error(method);
      },
    );
    workflow.remote = remote;
    workflow.capabilities.mockResolvedValue({
      ffmpeg: true,
      ffprobe: true,
      bailianTts: true,
      voices: [{ name: "test", language: "zh-CN" }],
    });
    const renders = new Map<string, { finish: () => void; mode: string }>();
    vi.spyOn(media, "render").mockImplementation((...args: any[]) => {
      const [job, , , , signal, , , , options] = args;
      return new Promise<void>((resolve, reject) => {
        signal.throwIfAborted();
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        renders.set(job.draftId, {
          mode: options.encoderMode,
          finish() {
            signal.removeEventListener("abort", abort);
            resolve();
          },
        });
      });
    });
    const call = (method: string, input?: any) =>
      workflow.handle("user-a", "factory-" + method, input);
    const act = (action: string, ...rows: typeof items) =>
      call("act", {
        action,
        rows: rows.map(({ id }) => ({ id, revision: 1 })),
      });
    await call("pause");
    expect(await act("confirm", ...items)).toEqual(
      items.map(({ id }) => ({ id, ok: true })),
    );
    const stop = async () => {
      workflow.stop();
      await Promise.allSettled(workflow.queue.steps);
    };
    return {
      workflow,
      owner,
      items,
      renders,
      call,
      act,
      stop,
      remote,
      tts,
      pcm,
    };
  }

  it.each(["prefer-software", "prefer-hardware"])(
    "assigns HW and %s per video in FIFO order and gives spatial the whole machine",
    async (secondMode) => {
      let finishProbe!: (plan: string[]) => void;
      const batchPlan = vi
        .spyOn(require("./gpu-renderer.cjs"), "batchPlan")
        .mockImplementation(
          () =>
            new Promise<string[]>((resolve) => {
              finishProbe = resolve;
            }),
        );
      const { workflow, items, renders, call, stop } = await renderBatch(
        Array(5).fill("system"),
      );
      vi.spyOn(media, "synthesize").mockImplementation(
        async (segment) => segment,
      );
      // Spatial media and its viewer have separate integration tests.
      items[3].config.cameraMode = "spatial";
      const preflight = workflow.preflight.bind(workflow);
      vi.spyOn(workflow, "preflight").mockImplementation(
        (target: any, ...args) =>
          target.config.cameraMode === "spatial"
            ? Promise.resolve()
            : preflight(target, ...args),
      );
      vi.spyOn(media, "spatialRuns").mockReturnValue([]);
      vi.spyOn(
        require("../production/spatial-render.cjs"),
        "renderRuns",
      ).mockResolvedValue([]);
      try {
        await call("resume");
        workflow.queue.pump();
        expect(batchPlan).toHaveBeenCalledTimes(1);
        expect(items.every((item) => item.phase === "queued")).toBe(true);
        finishProbe(["prefer-hardware", secondMode]);
        await vi.waitFor(() => expect(renders.size).toBe(2));
        expect(renders.get("draft-0")?.mode).toBe("prefer-hardware");
        expect(renders.get("draft-1")?.mode).toBe(secondMode);
        expect(workflow.active.size).toBe(2);
        renders.get("draft-1")!.finish();
        await vi.waitFor(() =>
          expect(renders.get("draft-2")?.mode).toBe(secondMode),
        );
        renders.get("draft-0")!.finish();
        await vi.waitFor(() =>
          expect(workflow.queue.renderingJobs.size).toBe(1),
        );
        expect(items.map((i) => i.phase)).toEqual([
          "archiving",
          "archiving",
          "running",
          "queued",
          "queued",
        ]);
        renders.get("draft-2")!.finish();
        await vi.waitFor(() =>
          expect(renders.get("draft-3")?.mode).toBe("prefer-hardware"),
        );
        expect([...workflow.queue.renderingJobs.values()]).toEqual([
          { slot: 0, encoderMode: "prefer-hardware", spatial: true },
        ]);
        expect(items[4].phase).toBe("queued");
        renders.get("draft-3")!.finish();
        await vi.waitFor(() => expect(renders.has("draft-4")).toBe(true));
        renders.get("draft-4")!.finish();
        await vi.waitFor(() => expect(workflow.queue.rendering).toBe(false));
        expect(batchPlan).toHaveBeenCalledTimes(1);
      } finally {
        await stop();
      }
    },
  );

  it("drains both occupied slots after GPU process loss and continues in one FFmpeg slot", async () => {
    const { workflow, items, renders, call, stop } = await renderBatch(
      Array(3).fill("system"),
    );
    workflow.renderSlots = ["prefer-hardware", "prefer-hardware"];
    vi.spyOn(media, "synthesize").mockImplementation(async (s) => s);
    const app = new EventEmitter();
    try {
      await call("resume");
      await vi.waitFor(() => expect(renders.size).toBe(2));
      workflow.queue.watchGpu(app);
      app.emit("child-process-gone", {}, { type: "GPU" });
      renders.get("draft-0")!.finish();
      await vi.waitFor(() => expect(workflow.queue.renderingJobs.size).toBe(1));
      expect(items[2].phase).toBe("queued");
      renders.get("draft-1")!.finish();
      await vi.waitFor(() =>
        expect(renders.get("draft-2")?.mode).toBe("ffmpeg"),
      );
      renders.get("draft-2")!.finish();
      await vi.waitFor(() => expect(workflow.queue.rendering).toBe(false));
    } finally {
      await stop();
    }
    expect(app.listenerCount("child-process-gone")).toBe(0);
  });

  it("recovers both render slots after stop, preserves pause and cancels one job without reserving again", async () => {
    vi.stubEnv("KEAGENT_RENDER_CONCURRENCY", "2");
    const { workflow, owner, items, renders, call, act, stop, remote } =
      await renderBatch(Array(3).fill("system"));
    workflow.renderSlots = ["ffmpeg"];
    vi.spyOn(media, "synthesize").mockImplementation(async (s) => s);
    try {
      await call("resume");
      await vi.waitFor(() => expect(renders.size).toBe(2));
      await call("pause");
      await stop();
      const jobIds = workflow.store(owner).jobs.map((j: any) => j.id);
      expect(jobIds).toHaveLength(2);
      expect(items.map((i) => i.phase)).toEqual(["queued", "queued", "queued"]);
      expect(workflow.queue.data(owner).paused).toBe(true);
      renders.clear();
      await call("resume");
      await vi.waitFor(() => expect(renders.size).toBe(2));
      expect(workflow.store(owner).jobs.map((j: any) => j.id)).toEqual(jobIds);
      await act("cancel", items[0]);
      await vi.waitFor(() => expect(renders.has("draft-2")).toBe(true));
      renders.get("draft-1")!.finish();
      renders.get("draft-2")!.finish();
      await vi.waitFor(() => expect(workflow.queue.rendering).toBe(false));
      expect(items.map((i) => i.phase)).toEqual([
        "canceled",
        "archiving",
        "archiving",
      ]);
      expect(
        remote.mock.calls
          .filter(([method]) => method === "reserve-video-hold")
          .map(([, bill]) => bill.taskId),
      ).toEqual(items.map((i) => i.id));
    } finally {
      await stop();
    }
  });

  it("leaves a system-voice successor queued without prefetching the cloud task behind it", async () => {
    const { workflow, items, renders, call, stop } = await renderBatch([
      "system",
      "system",
      "bailian",
    ]);
    workflow.renderSlots = ["ffmpeg"];
    const synth = vi
      .spyOn(media, "synthesize")
      .mockImplementation(async (s) => s);
    try {
      await call("resume");
      await vi.waitFor(() => expect(renders.has("draft-0")).toBe(true));
      workflow.queue.pump();
      expect(synth).toHaveBeenCalledTimes(1);
      expect(items.map((item) => item.phase)).toEqual([
        "running",
        "queued",
        "queued",
      ]);
      expect(workflow.queue.prefetching.size).toBe(0);
      renders.get("draft-0")!.finish();
      await vi.waitFor(() =>
        expect(workflow.queue.prefetched.has(items[2].id)).toBe(true),
      );
    } finally {
      await stop();
    }
  });

  it("prefetches only the FIFO successor and shares its in-flight and completed audio with execution", async () => {
    const { workflow, owner, items, renders, call, stop, tts, pcm } =
      await renderBatch(["bailian", "personal", "bailian"]);
    workflow.renderSlots = ["ffmpeg"];
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    tts.mockImplementation(async ({ billingContext }) => {
      if (billingContext.taskId === items[1].id) await blocked;
      return { pcm };
    });
    try {
      await call("resume");
      await vi.waitFor(() => {
        expect(renders.has("draft-0")).toBe(true);
        expect(
          tts.mock.calls.some(
            ([input]) => input.billingContext.taskId === "task-1",
          ),
        ).toBe(true);
      });
      expect(items[1].phase).toBe("queued");
      expect(tts).toHaveBeenCalledTimes(2);
      const flight = workflow.queue.prefetching.get(items[1].id);
      renders.get("draft-0")!.finish();
      await vi.waitFor(() =>
        expect(workflow.store(owner).jobs[0]).toMatchObject({
          draftId: "draft-1",
          status: "running",
        }),
      );
      expect(tts).toHaveBeenCalledTimes(2);
      expect(flight.controller.signal.aborted).toBe(false);
      release();
      await vi.waitFor(() => expect(renders.has("draft-1")).toBe(true));
      await vi.waitFor(() =>
        expect(workflow.queue.prefetched.has(items[2].id)).toBe(true),
      );
      workflow.queue.pump();
      renders.get("draft-1")!.finish();
      await vi.waitFor(() => expect(renders.has("draft-2")).toBe(true));
      renders.get("draft-2")!.finish();
      await vi.waitFor(() => expect(workflow.queue.rendering).toBe(false));
      expect(
        tts.mock.calls
          .map(([input]) => [
            input.billingContext.taskId,
            input.billingContext.batchId,
            input.kind,
          ])
          .sort(),
      ).toEqual([
        ["task-0", "batch", "builtin"],
        ["task-1", "batch", "personal"],
        ["task-2", "batch", "builtin"],
      ]);
    } finally {
      release();
      await stop();
    }
  });

  it.each([
    "withdraw",
    "cancel",
    "pause",
    "stop",
    "switch account",
    "cancel after promotion",
  ])("aborts the successor's cloud TTS request on %s", async (action) => {
    const { workflow, owner, items, call, act, stop, renders, tts, pcm } =
      await renderBatch(["bailian", "bailian"]);
    workflow.renderSlots = ["ffmpeg"];
    let signal: AbortSignal | undefined;
    let finishRequest: (() => void) | undefined;
    tts.mockImplementation(async (input, active) => {
      if (input.billingContext.taskId === items[1].id) {
        signal = active;
        if (action === "cancel after promotion")
          await new Promise<void>((resolve) => {
            finishRequest = resolve;
          });
        else
          await new Promise((_, reject) =>
            active.addEventListener("abort", () => reject(active.reason), {
              once: true,
            }),
          );
      }
      return { pcm };
    });
    try {
      await call("resume");
      await vi.waitFor(() => expect(signal).toBeDefined());
      if (action === "cancel after promotion") {
        await vi.waitFor(() => expect(renders.has("draft-0")).toBe(true));
        renders.get("draft-0")!.finish();
        await vi.waitFor(() =>
          expect(workflow.store(owner).jobs[0].draftId).toBe("draft-1"),
        );
        await act("cancel", items[1]);
        await vi.waitFor(() => expect(workflow.queue.rendering).toBe(false));
        expect(items[1].phase).toBe("canceled");
      } else if (action === "stop") workflow.stop();
      else if (action === "switch account")
        workflow.queue.kick({
          owner: workflow.owner("user-b"),
          userId: "user-b",
          assertCurrent() {},
        });
      else if (action === "pause") await call("pause");
      else expect(await act(action, items[1])).toMatchObject([{ ok: true }]);
      expect(signal!.aborted).toBe(true);
      expect(items[1].phase).toBe(
        action === "withdraw"
          ? "review"
          : action.startsWith("cancel")
            ? "canceled"
            : "queued",
      );
    } finally {
      finishRequest?.();
      await stop();
    }
  });

  it("falls back to one slot on probe failure and retries missing audio only on promotion", async () => {
    const batchPlan = vi
      .spyOn(require("./gpu-renderer.cjs"), "batchPlan")
      .mockRejectedValue(Error("GPU reset"));
    const { workflow, items, renders, call, stop, tts, pcm } =
      await renderBatch(["bailian", "bailian"]);
    let attempts = 0;
    tts.mockImplementation(async ({ billingContext }) => {
      if (billingContext.taskId === items[1].id && ++attempts === 1)
        throw Error("temporary network error");
      return { pcm };
    });
    try {
      await call("resume");
      await vi.waitFor(() =>
        expect(
          renders.has("draft-0") &&
            !workflow.queue.prefetching.size &&
            attempts === 1,
        ).toBe(true),
      );
      workflow.queue.pump();
      expect(items[1].phase).toBe("queued");
      expect(workflow.queue.prefetched.has(items[1].id)).toBe(false);
      renders.get("draft-0")!.finish();
      await vi.waitFor(() =>
        expect(renders.get("draft-1")?.mode).toBe("ffmpeg"),
      );
      renders.get("draft-1")!.finish();
      await vi.waitFor(() => expect(items[1].phase).toBe("archiving"));
      expect(attempts).toBe(2);
      expect(batchPlan).toHaveBeenCalledTimes(1);
    } finally {
      await stop();
    }
  });

  it("keeps the render cache busy until speculative audio has settled", () => {
    const { workflow } = fixture();
    const { cacheBusy } = require("./render-cache.cjs");
    expect(cacheBusy(workflow)).toBe(false);
    workflow.queue.prefetching.set("next", {});
    expect(cacheBusy(workflow)).toBe(true);
    workflow.queue.prefetching.clear();
    expect(cacheBusy(workflow)).toBe(false);
  });

  it("gates execution on approval, preserves FIFO, resumes after stop and retries only the failed archive", async () => {
    vi.stubEnv("KEAGENT_PREPARE_CONCURRENCY", "2");
    const { workflow, owner, call, act, pairs, releaseScripts, scriptCalls } =
      batchFixture();
    const active: { job: any; finish: () => void }[] = [];
    vi.spyOn(workflow, "execute").mockImplementation(
      (jobOwner: any, job: any) => {
        expect(jobOwner).toBe(owner);
        expect(workflow.active.size).toBe(0);
        const controller = new AbortController();
        const promise = new Promise<void>((resolve) => {
          function finish() {
            job.status = controller.signal.aborted ? "failed" : "succeeded";
            workflow.active.delete(job.id);
            workflow.persist(owner);
            resolve();
          }
          active.push({ job, finish });
          controller.signal.addEventListener("abort", finish, { once: true });
        });
        workflow.active.set(job.id, { controller, promise });
        return promise;
      },
    );
    workflow.archiveOutput = vi
      .fn()
      .mockRejectedValueOnce(new Error("登记暂时不可用"))
      .mockResolvedValue({ id: "artifact-1" });
    await call("create", {
      requestId: "batch-2",
      pairs: [pairs[0], pairs[3], pairs[6], pairs[9]],
    });
    await vi.waitFor(() => expect(scriptCalls()).toBe(2));
    await call("pause");
    releaseScripts();
    await vi.waitFor(async () =>
      expect((await call("list")).counts.review).toBe(2),
    );
    const review = (await call("list", { status: "review" })).rows;
    expect(active).toHaveLength(0);
    expect(
      await act("confirm", { id: review[0].id, revision: 99 }),
    ).toMatchObject([{ ok: false }]);
    expect(await act("confirm", ...review)).toMatchObject([
      { ok: true },
      { ok: true },
    ]);
    expect(await act("withdraw", review[1])).toMatchObject([{ ok: true }]);
    expect(await act("confirm", review[1])).toMatchObject([{ ok: false }]);
    const updated = await call("detail", { id: review[1].id });
    expect(await act("confirm", updated)).toMatchObject([{ ok: true }]);
    expect(active).toHaveLength(0);
    await call("resume");
    await vi.waitFor(() => expect(active).toHaveLength(1));
    expect((await call("detail", { id: review[0].id })).job.id).toBe(
      active[0].job.id,
    );
    await vi.waitFor(async () =>
      expect((await call("list")).counts.review).toBe(2),
    );
    workflow.stop();
    expect(await call("list")).toMatchObject({ paused: false, interrupted: 0 });
    workflow.queue.wake({ userId: "user-a", owner, assertCurrent: () => {} });
    await vi.waitFor(() => expect(active).toHaveLength(2));
    expect(active[1].job.id).toBe(active[0].job.id);
    active[1].finish();
    await vi.waitFor(async () => {
      expect(active).toHaveLength(3);
      expect((await call("detail", { id: review[0].id })).phase).toBe(
        "archiveFailed",
      );
    });
    expect(await act("retry", review[0])).toMatchObject([{ ok: true }]);
    await vi.waitFor(async () =>
      expect((await call("detail", { id: review[0].id })).artifactId).toBe(
        "artifact-1",
      ),
    );
    expect(active).toHaveLength(3);
    expect(await act("cancel", review[1])).toMatchObject([{ ok: true }]);
    await vi.waitFor(async () =>
      expect((await call("detail", { id: review[1].id })).phase).toBe(
        "canceled",
      ),
    );
  });
});
