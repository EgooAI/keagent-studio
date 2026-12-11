import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import {
  mkdtemp,
  readFile,
  rm,
  copyFile,
  mkdir,
  readdir,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
const require = createRequire(import.meta.url);
const media = require("./media.cjs"),
  music = require("./music.cjs"),
  { PanoramaWorkflow } = require("./workflow.cjs");
let root: string;
beforeAll(async () => {
  const tools = fileURLToPath(
    new URL("../../../../output/desktop-media-tools/", import.meta.url),
  );
  for (const name of ["ffmpeg", "ffprobe"]) {
    const key = name.toUpperCase() + "_PATH";
    const bundled = path.join(
      tools,
      name + (process.platform === "win32" ? ".exe" : ""),
    );
    if (!process.env[key] && existsSync(bundled)) vi.stubEnv(key, bundled);
  }
  root = await mkdtemp(path.join(tmpdir(), "keagent-media-test-"));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await require("./local-store.cjs").closeAllSync();
  if (root) await rm(root, { recursive: true, force: true });
});
it("repairs a corrupt cube strip and frame for the first of six selected shots on local preview", async () => {
  const w = new PanoramaWorkflow(root, "", {});
  const user = "local-preview";
  const owner = w.owner(user);
  const bytes = await readFile(
    new URL("../../public/media/interior-1.jpg", import.meta.url),
  );
  const asset = createHash("sha256").update(bytes).digest("hex") + ".jpg";
  const dir = w.directory(owner);
  const cache = path.join(dir, "cache");
  await mkdir(path.join(dir, "assets"), { recursive: true });
  await writeFile(path.join(dir, "assets", asset), bytes);
  const property = { id: "selected-home", panoramas: [] };
  const stations = ["first", "second"].map((id) => ({
    id,
    room: id,
    kind: "panorama",
    asset,
    cubeFaces: Object.fromEntries(
      ["front", "back", "left", "right", "up", "down"].map((face) => [
        face,
        asset,
      ]),
    ),
  }));
  w.store(owner).imports[property.id] = { property, scenes: stations };
  w.factoryProperties = vi.fn(() => {
    throw Error("local only");
  });
  const selected = [
    "first:custom:0.0:0.0",
    "first:right",
    "first:back",
    "first:left",
    "second:right",
    "second:left",
  ];
  const preview = () =>
    w.handle(user, "factory-shot-preview", {
      propertyId: property.id,
      shotId: selected[0],
    });
  const expected = await preview();
  const frame = w.mediaFile(user, new URL(expected.url));
  const original = await readFile(frame);
  const strip = (await readdir(cache)).find((f) => f.startsWith("cubestrip-"))!;
  await writeFile(path.join(cache, strip), Buffer.alloc(200, 85));
  await writeFile(frame, Buffer.alloc(300, 85));
  expect(await Promise.all([preview(), preview()])).toEqual([
    expected,
    expected,
  ]);
  expect(await readFile(frame)).toEqual(original);
  expect(await readFile(path.join(dir, "assets", asset))).toEqual(bytes);
  stations[0].cubeFaces.up = "b".repeat(64) + ".png";
  const remainingFace = await preview();
  const fallback = await w.previewFile(user, new URL(remainingFace.url));
  expect((await media.probe(fallback, dir)).streams[0]).toMatchObject({
    width: 480,
    height: 300,
  });
  expect(remainingFace.url).not.toBe(expected.url);
  await expect(
    w.handle(user, "factory-shot-preview", {
      propertyId: property.id,
      shotId: "first:custom:27.0:0.0",
    }),
  ).rejects.toThrow();
  expect(w.factoryProperties).not.toHaveBeenCalled();
}, 30000);

it("fully decodes uploads, rejects broken PNGs before storing them and rebuilds historical thumbnails", async () => {
  const w = new PanoramaWorkflow(root, "", {});
  const user = "image-preview",
    owner = w.owner(user);
  const file = path.join(root, "image-preview.png");
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=black@0:size=512x512,format=rgba",
      "-frames:v",
      "1",
      file,
    ],
    root,
  );
  const bytes = await readFile(file);
  const image = await w.importBytes(owner, bytes, "全透明参考图", "reference");
  const broken = Buffer.from(bytes);
  broken.fill(0, broken.indexOf("IDAT") + 4, broken.indexOf("IDAT") + 6);
  const dir = path.join(w.directory(owner), "assets");
  for (const data of [
    broken,
    bytes.subarray(0, Math.floor(bytes.length / 3)),
  ]) {
    await expect(
      w.importBytes(owner, data, "损坏图片", "reference"),
    ).rejects.toThrow();
    expect(await readdir(dir)).toEqual([image.asset]);
  }
  const url = new URL(image.url.replace("/assets/", "/thumbnail/"));
  const thumb = await w.previewFile(user, url);
  const healthy = await readFile(thumb);
  await writeFile(thumb, Buffer.alloc(80));
  expect(await readFile(await w.previewFile(user, url))).toEqual(healthy);
  await expect(w.previewFile("other", url)).rejects.toThrow("无权访问");
  await writeFile(path.join(dir, image.asset), broken);
  await expect(w.previewFile(user, url)).rejects.toMatchObject({ status: 422 });
}, 30000);
it("exports the reviewed left and right pans in opposite directions around the framing center", async () => {
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg",
    signal = AbortSignal.timeout(60000);
  const dir = path.join(root, "pan-check"),
    cache = path.join(dir, "cache"),
    jobDir = path.join(dir, "job");
  for (const folder of [cache, jobDir, path.join(dir, "assets")])
    await mkdir(folder, { recursive: true });
  const asset = "a".repeat(64) + ".png";
  await media.run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "nullsrc=s=720x360,geq=lum='clip(128+3*(X-W/2),16,235)':cb=128:cr=128",
      "-frames:v",
      "1",
      path.join(dir, "assets", asset),
    ],
    dir,
    signal,
  );
  await media.run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=24000:cl=mono",
      "-t",
      "8",
      "voice.wav",
    ],
    cache,
    signal,
  );
  const scenes = [-1, 1].map((direction, index) => ({
    id: "scene" + index,
    asset,
    yaw: 0,
    pitch: 7,
    direction,
    room: "客厅",
    kind: "panorama",
  }));
  const job = {
    property: { title: "本机分镜验收" },
    scenes,
    config: {
      ...require("./domain.cjs").defaultConfig,
      aspectRatio: "9:16",
      speed: 25,
      subtitles: false,
      resolution: "720p",
    },
  };
  await media.render(
    job,
    [
      {
        id: "speech",
        kind: "narration",
        sceneId: scenes[0].id,
        duration: 8,
        audio: "voice.wav",
        text: "",
        captions: [],
      },
    ],
    dir,
    jobDir,
    signal,
    () => {},
  );
  async function center(time: number) {
    const bytes: Buffer = await media.run(
      ffmpeg,
      [
        "-v",
        "error",
        "-ss",
        String(time),
        "-i",
        "final.mp4",
        "-frames:v",
        "1",
        "-vf",
        "crop=8:8:(iw-8)/2:(ih-8)/2,scale=1:1,format=gray",
        "-f",
        "rawvideo",
        "pipe:1",
      ],
      jobDir,
      signal,
      undefined,
      "buffer",
    );
    return bytes[0];
  }
  const [leftStart, leftEnd, rightStart, rightEnd] = await Promise.all(
    [0.2, 3.8, 4.2, 7.8].map(center),
  );
  expect(leftStart - leftEnd).toBeGreaterThan(100);
  expect(rightEnd - rightStart).toBeGreaterThan(100);
}, 60000);

it("mixes the complete opening with two complete edited sentences and saves the same reviewed pace for rendering", async () => {
  const signal = AbortSignal.timeout(30000);
  const source = path.join(root, "review-opening.mp4");
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=size=96x144:rate=12",
      "-f",
      "lavfi",
      "-i",
      "sine=f=520",
      "-t",
      "5",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      source,
    ],
    root,
    signal,
  );
  const pcm = Buffer.alloc(24000 * 2 * 5);
  for (let i = 0; i < pcm.length / 2; i++)
    pcm.writeInt16LE(Math.round(8000 * Math.sin(i / 12)), i * 2);
  const tts = vi.fn(async () => ({ pcm: pcm.toString("base64") }));
  const workflow = new PanoramaWorkflow(root, "", {}, tts);
  const owner = workflow.owner("pace-review"),
    state = workflow.store(owner);
  const clip = await workflow.importOpeningClip(
    owner,
    state,
    () => {},
    false,
    undefined,
    source,
  );
  const domain = require("./domain.cjs");
  const config = domain.config({
    ...domain.defaultConfig,
    videoMode: "avatar",
    openingVideo: clip.id,
    ttsProvider: "bailian",
    voice: "local-voice",
    rate: 1.43,
    pace: { baseCps: 3.08, targetCps: 4.4, speaker: "local" },
  });
  const draft = {
    id: "pace-draft",
    revision: 1,
    scenes: [],
    config,
    property: { id: "fixture", title: "本机房源" },
    segments: [
      {
        id: "scene",
        sceneId: "scene",
        kind: "scene",
        text: "客厅开窗就能看见中庭花园。",
      },
    ],
  };
  state.drafts.push(draft);
  const first = "从朝南的阳台往外看，就能看见小区的花园。";
  const second = "接着看卧室。";
  const excerpt = first + "\n" + second;
  const preview = (text: string, reviewRate: number) =>
    workflow.handle("pace-review", "preview-opening-transition", {
      draftId: draft.id,
      revision: draft.revision,
      text,
      reviewRate,
    });
  const [a, b] = await Promise.all([
    preview(first + second + "第三句不参与试听。", 1.8),
    preview(excerpt + "换个第三句。", 1.8),
  ]);
  expect(a).toEqual(b);
  expect(a.openingDuration).toBeCloseTo(5, 1);
  expect(tts).toHaveBeenCalledTimes(2);
  expect(tts).toHaveBeenNthCalledWith(
    2,
    "preview-tts",
    expect.objectContaining({ text: second, rate: 1.8 }),
    expect.anything(),
  );
  expect(tts).toHaveBeenCalledWith(
    "preview-tts",
    expect.objectContaining({ text: first, rate: 1.8, voice: "local-voice" }),
    expect.anything(),
  );
  const cache = path.join(workflow.directory(owner), "cache");
  const configAtPreview = {
    ...config,
    rate: 1.8,
    pace: { ...config.pace, targetCps: 3.08 * 1.8 },
  };
  const key = domain.audioKey(
    { kind: "scene", text: excerpt },
    configAtPreview,
  );
  const narration = JSON.parse(
    await readFile(path.join(cache, `segment-${key}.json`), "utf8"),
  );
  expect(narration.duration).toBeGreaterThan(7);
  const joined = await media.probe(
    workflow.mediaFile("pace-review", new URL(a.url)),
    root,
    signal,
  );
  expect(Number(joined.format.duration)).toBeCloseTo(
    a.openingDuration + narration.duration,
    1,
  );
  expect(await preview(excerpt + "第三句。", 1.8)).toEqual(a);
  expect(tts).toHaveBeenCalledTimes(2);
  const withMusic = await workflow.handle(
    "pace-review",
    "preview-opening-transition",
    {
      draftId: draft.id,
      revision: draft.revision,
      text: excerpt,
      reviewRate: 1.8,
      backgroundMusic: { id: "warm-v1", volume: 40, ducking: true },
      voiceVolume: 70,
    },
  );
  expect(withMusic.url).not.toBe(a.url);
  expect(tts).toHaveBeenCalledTimes(2);
  expect(
    await media.probe(
      workflow.mediaFile("pace-review", new URL(withMusic.url)),
      root,
      signal,
    ),
  ).toMatchObject({
    streams: [expect.objectContaining({ codec_type: "audio" })],
  });
  const stems = (volume: number, voiceVolume: number) =>
    workflow.handle("pace-review", "preview-opening-transition", {
      draftId: draft.id,
      revision: draft.revision,
      text: excerpt,
      reviewRate: 1.8,
      liveMix: true,
      backgroundMusic: { id: "warm-v1", volume, ducking: true },
      voiceVolume,
    });
  const live = await stems(0, 55);
  expect(await stems(160, 180)).toEqual(live);
  expect(live.liveMix).toBe(true);
  expect(tts).toHaveBeenCalledTimes(2);
  const stemsFile = workflow.mediaFile("pace-review", new URL(live.url));
  expect((await media.probe(stemsFile, root, signal)).streams[0].channels).toBe(
    6,
  );
  const peak = async (start: number, channel: number) => {
    const bytes = await media.run(
      process.env.FFMPEG_PATH || "ffmpeg",
      [
        "-v",
        "error",
        "-ss",
        String(start),
        "-i",
        stemsFile,
        "-t",
        "0.2",
        "-af",
        `pan=mono|c0=c${channel}`,
        "-f",
        "s16le",
        "pipe:1",
      ],
      root,
      signal,
      undefined,
      "buffer",
    );
    let value = 0;
    for (let i = 0; i < bytes.length; i += 2)
      value = Math.max(value, Math.abs(bytes.readInt16LE(i)));
    return value;
  };
  expect(await peak(1, 0)).toBeGreaterThan(100);
  expect(await peak(1, 2)).toBe(0);
  expect(await peak(6, 0)).toBe(0);
  expect(await peak(6, 2)).toBeGreaterThan(100);
  expect(await peak(6, 4)).toBeGreaterThan(0);
  const single = await preview(first, 1.8);
  expect(single.url).not.toBe(a.url);
  const singleInfo = await media.probe(
    workflow.mediaFile("pace-review", new URL(single.url)),
    root,
    signal,
  );
  expect(Number(singleInfo.format.duration)).toBeLessThan(
    Number(joined.format.duration) - 3.5,
  );
  const save = (reviewRate: number | "auto") =>
    workflow.handle("pace-review", "save", {
      id: draft.id,
      revision: draft.revision,
      config: draft.config,
      segments: draft.segments,
      reviewRate,
    });
  const saved = await save(1.8);
  expect(saved.config).toMatchObject(configAtPreview);
  expect(saved.automaticNarration).toEqual({ matched: false, rate: 1.43 });
  const restarted = new PanoramaWorkflow(root, "", {});
  vi.spyOn(restarted, "preflight").mockResolvedValue(undefined);
  vi.spyOn(restarted, "execute").mockImplementation(() => {});
  const job = await restarted.handle("pace-review", "start", {
    id: draft.id,
    revision: saved.revision,
    confirmed: true,
  });
  expect(job.config).toEqual(saved.config);
  const reset = await save("auto");
  expect(reset.config).toEqual(config);
  expect(reset.automaticNarration.matched).toBe(true);
  await expect(save(3)).rejects.toThrow("超出范围");
  workflow.remote = vi.fn(async (method: string) => {
    if (method === "voice-list")
      return { publicVoices: [{ id: config.voice, language: "zh-CN" }] };
    expect(method).toBe("preview-tts");
    return { pcm: pcm.toString("base64") };
  });
  vi.spyOn(workflow, "openingPace").mockResolvedValue({
    rate: config.rate,
    pace: config.pace,
  });
  const director = await workflow.handle(
    "pace-review",
    "preview-opening-transition",
    {
      id: clip.id,
      voiceId: config.voice,
      preset: "match",
    },
  );
  const sampleCalls = workflow.remote.mock.calls.filter(
    ([method]: [string]) => method === "preview-tts",
  );
  expect(
    sampleCalls.map(([, input]: [string, { text: string }]) => input.text),
  ).toEqual([
    "我们先来看看这套房子的客厅。",
    "再往前走两步，就是和客厅相连的阳台。",
  ]);
  const directorInfo = await media.probe(
    workflow.mediaFile("pace-review", new URL(director.url)),
    root,
    signal,
  );
  expect(Number(directorInfo.format.duration)).toBeGreaterThan(10);

  // 纯实景口播草稿（无开场视频）同样支持审阅页前两句配音试听与直接更换/调整背景配乐音量
  const voiceOnlyConfig = domain.config({
    ...domain.defaultConfig,
    videoMode: "voiceover",
    ttsProvider: "bailian",
    voice: "local-voice",
    rate: 1.0,
    backgroundMusic: { id: "warm-v1", volume: 15, ducking: true },
  });
  const voiceOnlyDraft = {
    id: "voiceover-bgm-draft",
    revision: 1,
    scenes: [],
    config: voiceOnlyConfig,
    property: { id: "fixture", title: "本机纯口播房源" },
    segments: [
      {
        id: "seg-1",
        sceneId: "scene",
        kind: "scene",
        text: "推门进来先看阳光客厅。右手边就是主卧套间。第三句不参与试听。",
      },
    ],
  };
  state.drafts.push(voiceOnlyDraft);
  const voiceOnlyPreview = await workflow.handle(
    "pace-review",
    "preview-opening-transition",
    {
      draftId: voiceOnlyDraft.id,
      revision: voiceOnlyDraft.revision,
      text: voiceOnlyDraft.segments[0].text,
    },
  );
  const voiceOnlyInfo = await media.probe(
    workflow.mediaFile("pace-review", new URL(voiceOnlyPreview.url)),
    root,
    signal,
  );
  expect(voiceOnlyPreview.openingDuration).toBe(0);
  expect(Number(voiceOnlyInfo.format.duration)).toBeGreaterThan(4);
  const speechAlone = await workflow.handle("pace-review", "preview-opening-transition", {
    draftId: voiceOnlyDraft.id, revision: voiceOnlyDraft.revision,
    text: voiceOnlyDraft.segments[0].text, liveMix: true, backgroundMusic: null,
  });
  const plain = await media.probe(workflow.mediaFile("pace-review", new URL(speechAlone.url)), root, signal);
  expect(plain.streams[0]).toMatchObject({ channels: 6 });
  expect(Number(plain.format.duration)).toBeCloseTo(Number(voiceOnlyInfo.format.duration), 2);

  const updatedBgmDraft = await workflow.handle("pace-review", "save", {
    id: voiceOnlyDraft.id,
    revision: voiceOnlyDraft.revision,
    config: {
      ...voiceOnlyDraft.config,
      backgroundMusic: { id: "bright-v1", volume: 28, ducking: true },
    },
    segments: voiceOnlyDraft.segments,
  });
  expect(updatedBgmDraft.config.backgroundMusic).toEqual({
    id: "bright-v1",
    volume: 28,
    ducking: true,
  });

  const clearedConfig = { ...updatedBgmDraft.config };
  delete clearedConfig.backgroundMusic;
  const clearedBgmDraft = await workflow.handle("pace-review", "save", {
    id: voiceOnlyDraft.id,
    revision: updatedBgmDraft.revision,
    config: clearedConfig,
    segments: voiceOnlyDraft.segments,
  });
  expect(clearedBgmDraft.config.backgroundMusic).toBeUndefined();
}, 30000);

it("converts 10-bit HLG and PQ openings into tagged 8-bit BT.709 previews", async () => {
  for (const transfer of ["arib-std-b67", "smpte2084"]) {
    const dir = await mkdtemp(path.join(root, "hdr-"));
    const file = path.join(dir, "hdr.mp4"),
      signal = AbortSignal.timeout(30000);
    await media.run(
      process.env.FFMPEG_PATH || "ffmpeg",
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=64x64:r=10:d=2.5",
        "-vf",
        "format=yuv420p10le",
        "-c:v",
        "libx265",
        "-threads",
        "1",
        "-x265-params",
        `pools=1:frame-threads=1:log-level=error:colorprim=bt2020:transfer=${transfer}:colormatrix=bt2020nc`,
        "-color_primaries",
        "bt2020",
        "-colorspace",
        "bt2020nc",
        "-color_trc",
        transfer,
        file,
      ],
      dir,
      signal,
    );
    const prepared = await media.prepareOpening(file, dir, signal);
    const info = await media.probe(prepared.file, dir, signal);
    expect(info.streams[0]).toMatchObject({
      pix_fmt: "yuv420p",
      color_space: "bt709",
      color_transfer: "bt709",
    });
  }
});
it("keeps tightly spaced AAC timestamps at their native rate when checking a complete opening", async () => {
  const signal = AbortSignal.timeout(15000);
  const source = path.join(root, "audio-clock-source.mp4");
  const file = path.join(root, "audio-clock.mp4");
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  await media.run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=s=64x96:r=26",
      "-f",
      "lavfi",
      "-i",
      "sine=f=550:r=48000",
      "-t",
      "3",
      "-c:v",
      "libx264",
      "-threads",
      "1",
      "-c:a",
      "aac",
      source,
    ],
    root,
    signal,
  );
  // The last AAC packets advance one 48 kHz sample at a time.
  const pts = "if(gte(N,135),137216+N-135,PTS)";
  await media.run(
    ffmpeg,
    [
      "-v",
      "error",
      "-i",
      source,
      "-map",
      "0",
      "-c",
      "copy",
      "-bsf:a",
      `setts=pts='${pts}':dts='${pts}'`,
      file,
    ],
    root,
    signal,
  );
  const result = await media.prepareOpening(file, root, signal);
  expect(result.file).toBe(file);
  expect(result.issue).toBeUndefined();
  expect(result.duration).toBeCloseTo(3, 2);
}, 20000);

it("previews and decodes the same HEVC phone video imported whole, trimmed, and restored from an older library", async () => {
  const file = path.join(root, "手机开场.mp4");
  const signal = AbortSignal.timeout(30000);
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=96x144:rate=12",
      "-f",
      "lavfi",
      "-i",
      "sine=f=520",
      "-t",
      "3",
      "-c:v",
      "libx265",
      "-threads",
      "1",
      "-x265-params",
      "pools=1:log-level=error",
      "-tag:v",
      "hvc1",
      "-c:a",
      "aac",
      file,
    ],
    root,
    signal,
  );
  const workflow = new PanoramaWorkflow(root, "", {
      openIntro: async () => file,
    }),
    user = "opening-hevc",
    owner = workflow.owner(user);
  const { openingContext } = require("../observability.cjs");
  const record = vi.fn();
  const importClip = (seconds?: number) =>
    openingContext.run({ record }, () =>
      workflow.handle(user, "opening-clip-import", {
        seconds,
        saveToLibrary: true,
      }),
    );
  const cacheDir = path.join(workflow.directory(owner), "cache");
  const previewCache = path.join(cacheDir, "opening-video-v2");
  await mkdir(cacheDir, { recursive: true });
  await writeFile(previewCache, "file blocking the preview directory");
  await expect(importClip()).rejects.toMatchObject({ code: "EEXIST" });
  const completed = record.mock.calls
    .map(([event]) => event)
    .filter((event) => event.code !== "running");
  expect(completed.map((event) => [event.action, event.code])).toEqual([
    ["opening_probe", "ok"],
    ["opening_transcode", "ok"],
    ["opening_probe", "ok"],
    ["opening_validate", "ok"],
    ["opening_pack", "ok"],
    ["opening_store_media", "ok"],
    ["opening_store_preview", "failed"],
    ["opening_cleanup", "ok"],
  ]);
  expect(completed.find((event) => event.code === "failed")?.detail).toBe(
    "EEXIST",
  );
  expect(JSON.stringify(record.mock.calls)).not.toContain(root);
  expect(workflow.store(owner).openingVideos ?? []).toHaveLength(0);
  await rm(previewCache);
  for (const seconds of [undefined, 2]) {
    record.mockClear();
    const clip = await importClip(seconds);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "opening_store_index",
        code: "ok",
      }),
    );
    const target = await workflow.readyOpeningFile(owner, clip.id),
      info = await media.probe(target, root, signal);
    expect(info.streams[0]).toMatchObject({
      codec_name: "h264",
      pix_fmt: "yuv420p",
      width: 96,
      height: 144,
    });
    expect(info.streams[1].codec_name).toBe("aac");
    expect(clip.duration).toBeCloseTo(seconds ?? 3, 1);
    await media.verifyIntroFrame(target, root, signal);
  }
  const bytes = await readFile(file),
    id = createHash("sha256").update(bytes).digest("hex"),
    original = workflow.openingVideoFile(owner, id);
  await copyFile(file, original);
  const [first, second] = await Promise.all([
    workflow.readyOpeningFile(owner, id),
    workflow.readyOpeningFile(owner, id),
  ]);
  expect(first).toBe(second);
  expect(first).not.toBe(original);
  expect(await readFile(original)).toEqual(bytes);
  expect(media.compatibleIntro(await media.probe(first, root, signal))).toBe(
    true,
  );
}, 40000);
it("keeps the saved clip or the original import error when cleaning temporary files fails", async () => {
  const io: typeof import("node:fs/promises") = require("node:fs/promises");
  const { openingContext } = require("../observability.cjs");
  const file = path.join(root, "cleanup.mp4");
  await writeFile(file, "isolated fixture for temporary directory cleanup");
  const workflow = new PanoramaWorkflow(root, "", {
    openIntro: async () => file,
  });
  const user = "opening-cleanup";
  const record = vi.fn();
  const importClip = () =>
    openingContext.run({ record }, () =>
      workflow.handle(user, "opening-clip-import", { saveToLibrary: true }),
    );
  const prepare = vi
    .spyOn(media, "prepareOpening")
    .mockImplementation(async (snapshot) => ({ file: snapshot, duration: 3 }));
  const remove = io.rm.bind(io);
  const cleanup = vi
    .spyOn(io, "rm")
    .mockImplementation(async (target, options) => {
      await remove(target, options);
      if (path.basename(String(target)).startsWith("keagent-intro-"))
        throw Object.assign(Error("simulated locked directory"), {
          code: "EBUSY",
        });
    });
  try {
    const clip = await importClip();
    expect(workflow.store(workflow.owner(user)).openingVideos).toHaveLength(1);
    expect(clip.name).toBe("cleanup.mp4");
    const original = Error("invalid source duration");
    prepare.mockRejectedValueOnce(original);
    await expect(importClip()).rejects.toBe(original);
    expect(
      record.mock.calls.filter(
        ([event]) =>
          event.action === "opening_cleanup" && event.detail === "EBUSY",
      ),
    ).toHaveLength(2);
  } finally {
    cleanup.mockRestore();
    prepare.mockRestore();
  }
});

it("previews both endpoints for a four-second picture with ten seconds of narration and stores only the chosen opening", async () => {
  const source = path.join(root, "long-voice.mp4");
  const signal = AbortSignal.timeout(60000);
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=160x90:rate=25:duration=4",
      "-f",
      "lavfi",
      "-i",
      "sine=sample_rate=48000:duration=10",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
      source,
    ],
    root,
    signal,
  );
  const user = "opening-tail",
    workflow = new PanoramaWorkflow(root, "", {
      openIntro: async () => source,
    });
  const owner = workflow.owner(user);
  const start = () =>
    workflow.handle(user, "opening-clip-import", { saveToLibrary: true });
  const finish = (token: string, choice: string) =>
    workflow.handle(user, "opening-review-finish", { token, choice });
  const { review } = await start();
  expect(review).toMatchObject({
    kind: "tail",
    video: 4,
    audio: 10,
    canKeep: true,
  });
  await expect(
    workflow.handle(user, "opening-clip-import", { seconds: 12 }),
  ).rejects.toThrow("截取时长超过原视频长度");
  expect(await workflow.handle(user, "opening-videos")).toEqual([]);
  expect(() =>
    workflow.mediaFile("different-user", new URL(review.url)),
  ).toThrow();
  await expect(
    workflow.handle("different-user", "opening-review-finish", {
      token: review.token,
      choice: "keep",
    }),
  ).rejects.toThrow();
  for (const [url, duration] of [
    [review.url, 10],
    [review.trimUrl, 4],
  ] as const) {
    const check = await media.readOpening(
      workflow.mediaFile(user, new URL(url)),
      signal,
    );
    expect(check.issue).toBeUndefined();
    for (const end of [check.video, check.audio, check.container])
      expect(end).toBeCloseTo(duration, 1);
  }
  await finish(review.token, "cancel");
  expect(() => workflow.mediaFile(user, new URL(review.url))).toThrow();
  expect(await workflow.handle(user, "opening-videos")).toEqual([]);
  for (const [choice, duration] of [
    ["trim", 4],
    ["keep", 10],
  ] as const) {
    const { review } = await start();
    const clip = await finish(review.token, choice);
    expect(clip.duration).toBeCloseTo(duration, 1);
    const file = await workflow.readyOpeningFile(owner, clip.id);
    const { audio } = await media.openingAudio(file, clip.id, root, signal);
    expect(
      Number(
        (await media.probe(path.join(root, audio), root, signal)).format
          .duration,
      ),
    ).toBeCloseTo(duration, 1);
    expect(
      await workflow.handle(user, "opening-clip-health", { id: clip.id }),
    ).toBeNull();
  }
  const data = await readFile(source),
    id = createHash("sha256").update(data).digest("hex");
  const legacy = workflow.openingVideoFile(owner, id);
  await copyFile(source, legacy);
  workflow
    .store(owner)
    .openingVideos.push({ id, name: "以前的开场", duration: 4 });
  const derivative = await workflow.readyOpeningFile(owner, id);
  expect(derivative).not.toBe(legacy);
  expect((await media.readOpening(derivative, signal)).container).toBeCloseTo(
    4,
    1,
  );
  await writeFile(derivative, "damaged cached conversion");
  expect(await workflow.readyOpeningFile(owner, id)).toBe(derivative);
  expect((await media.readOpening(derivative, signal)).issue).toBeUndefined();
  const previous = await workflow.handle(user, "opening-clip-repair", { id });
  const variant = await finish(previous.review.token, "keep");
  expect(variant.duration).toBe(10);
  expect(await readFile(legacy)).toEqual(data);
  expect(await workflow.handle(user, "opening-videos")).toEqual(
    expect.arrayContaining([expect.objectContaining({ id, duration: 4 })]),
  );
}, 60000);

it("finds a truncated opening beyond its first keyframe, recovers a verified prefix, and restores a damaged local copy when available", async () => {
  const source = path.join(root, "full-opening.mp4");
  const signal = AbortSignal.timeout(60000);
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=320x180:rate=25:duration=10",
      "-f",
      "lavfi",
      "-i",
      "sine=sample_rate=48000:duration=10",
      "-c:v",
      "libx264",
      "-preset",
      "ultrafast",
      "-g",
      "25",
      "-c:a",
      "aac",
      "-movflags",
      "+faststart",
      source,
    ],
    root,
    signal,
  );
  const bytes = await readFile(source),
    cut = path.join(root, "broken-opening.mp4");
  await writeFile(cut, bytes.subarray(0, Math.round(bytes.length * 0.55)));
  const user = "opening-damaged",
    workflow = new PanoramaWorkflow(root, "", {});
  const owner = workflow.owner(user),
    state = workflow.store(owner);
  const load = (file: string, seconds?: number) =>
    workflow.handle(
      user,
      "opening-clip-import",
      { saveToLibrary: true, seconds },
      undefined,
      undefined,
      undefined,
      [file],
    );
  const { review } = await load(cut);
  expect(review.kind).toBe("damaged");
  expect(review.usable).toBeGreaterThan(4);
  expect(review.usable).toBeLessThan(6);
  expect(await workflow.handle(user, "opening-videos")).toEqual([]);
  const clip = await workflow.handle(user, "opening-review-finish", {
    token: review.token,
    choice: "recover",
  });
  const playable = await workflow.readyOpeningFile(owner, clip.id);
  expect(clip.duration).toBeCloseTo(review.usable, 1);
  expect((await media.readOpening(playable, signal)).issue).toBeUndefined();
  expect((await load(cut, 3)).duration).toBeCloseTo(3, 1);
  await writeFile(cut, bytes.subarray(0, Math.round(bytes.length * 0.1)));
  await expect(load(cut)).rejects.toThrow(/至少需要 2 秒/);
  const good = await load(source);
  const target = await workflow.readyOpeningFile(owner, good.id);
  state.openingAssets[good.id].captions = [
    { start: 0, end: 2, text: "本地字幕" },
  ];
  const broken = bytes.subarray(0, Math.round(bytes.length * 0.55));
  await writeFile(target, broken);
  expect(
    (await workflow.handle(user, "opening-clip-health", { id: good.id })).kind,
  ).toBe("damaged");
  await expect(workflow.readyOpeningFile(owner, good.id)).rejects.toThrow(
    "中断",
  );
  state.cloudLibrary = { ["opening:" + good.id]: { revision: 1 } };
  const { CloudLibrary } = require("./cloud-library.cjs");
  const storage = new CloudLibrary(
    workflow,
    async () => ({
      manifest: {
        data: { clip: { id: good.id, name: "同步时的旧名字", duration: 10 } },
        files: [
          {
            path: "opening/" + good.id + ".mp4",
            hash: good.id,
            bytes: bytes.length,
          },
        ],
      },
      urls: {
        [good.id]:
          "data:application/octet-stream;base64," + bytes.toString("base64"),
      },
      revision: 1,
    }),
    () => user,
  );
  workflow.restoreOpeningCopy = vi.fn(() =>
    storage.restoreOpening(user, good.id),
  );
  await Promise.all([
    workflow.readyOpeningFile(owner, good.id),
    workflow.handle(user, "opening-clip-health", { id: good.id }),
  ]);
  expect(workflow.restoreOpeningCopy).toHaveBeenCalledTimes(1);
  expect(await readFile(target)).toEqual(bytes);
  expect(state.openingAssets[good.id].captions[0].text).toBe("本地字幕");
  expect(
    await workflow.handle(user, "opening-clip-health", { id: good.id }),
  ).toBeNull();
  await rm(target);
  expect(
    (await workflow.handle(user, "opening-clip-get", { id: good.id })).id,
  ).toBe(good.id);
  expect(await workflow.readyOpeningFile(owner, good.id)).toBe(target);
  expect(await readFile(target)).toEqual(bytes);
  const damagedId = createHash("sha256").update(broken).digest("hex");
  await writeFile(workflow.openingVideoFile(owner, damagedId), broken);
  state.cloudLibrary["opening:" + damagedId] = { revision: 1 };
  state.openingAssets[damagedId] = {
    id: damagedId,
    name: "旧开场",
    duration: 10,
  };
  const legacy = await workflow.handle(user, "opening-clip-repair", {
    id: damagedId,
  });
  expect(legacy.review.kind).toBe("damaged");
  await workflow.handle(user, "opening-review-finish", {
    token: legacy.review.token,
    choice: "cancel",
  });
  expect(workflow.restoreOpeningCopy).toHaveBeenCalledTimes(2);
}, 60000);

it("keeps a thirty-second extraction at 30 seconds for fractional-rate phone footage and offers only valid endpoints", async () => {
  const signal = AbortSignal.timeout(60000);
  const source = path.join(root, "ntsc-phone.mp4"),
    tail = path.join(root, "overlong-tail.mp4");
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=size=96x64:rate=30000/1001:duration=32",
      "-f",
      "lavfi",
      "-i",
      "sine=duration=32",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      source,
    ],
    root,
    signal,
  );
  const wf = new PanoramaWorkflow(root, "", {});
  const load = (file: string, seconds?: number) =>
    wf.handle(
      "boundary",
      "opening-clip-import",
      { seconds },
      undefined,
      undefined,
      undefined,
      [file],
    );
  const full = await load(source, 30);
  expect(full.duration).toBe(30);
  expect((await load(source, 2)).duration).toBe(2);
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    [
      "-v",
      "error",
      "-t",
      "4",
      "-i",
      source,
      "-i",
      source,
      "-map",
      "0:V:0",
      "-map",
      "1:a:0",
      "-c",
      "copy",
      tail,
    ],
    root,
    signal,
  );
  const { review } = await load(tail);
  expect(review).toMatchObject({ kind: "tail", canKeep: false, audio: 32 });
  await expect(
    wf.handle("boundary", "opening-review-finish", {
      token: review.token,
      choice: "keep",
    }),
  ).rejects.toThrow();
  const accepted = await wf.handle("boundary", "opening-review-finish", {
    token: review.token,
    choice: "trim",
  });
  expect(accepted.duration).toBeCloseTo(review.video, 1);
}, 60000);

it("preserves every compatible opening frame at the cut to the next shot and encodes only edited openings at CRF 17", async () => {
  const workflow = new PanoramaWorkflow(root, "", {});
  const user = "opening-quality",
    owner = workflow.owner(user),
    dir = workflow.directory(owner);
  const cache = path.join(dir, "cache"),
    jobDir = path.join(dir, "test-export");
  for (const folder of [cache, jobDir, path.join(dir, "assets")])
    await mkdir(folder, { recursive: true });
  const signal = AbortSignal.timeout(85000);
  const ff = (args: string[]) =>
    media.run(
      process.env.FFMPEG_PATH,
      ["-v", "error", "-y", ...args],
      dir,
      signal,
    );
  const frames = async (file: string, count: number) => {
    const report: string = await ff([
      "-i",
      file,
      "-map",
      "0:V:0",
      "-frames:v",
      String(count),
      "-f",
      "framemd5",
      "-",
    ]);
    return report
      .split(/\r?\n/)
      .filter((line) => /^0,/.test(line))
      .map((line) => line.split(",").at(-1)?.trim());
  };
  const importClip = (file: string, seconds?: number) =>
    workflow.importOpeningClip(
      owner,
      workflow.store(owner),
      () => {},
      true,
      seconds,
      file,
    );
  const portrait = path.join(dir, "portrait.mp4");
  await ff([
    "-f",
    "lavfi",
    "-i",
    "testsrc2=s=720x1280:r=30:d=2",
    "-c:v",
    "libx264",
    "-bf",
    "0",
    "-crf",
    "26",
    "-video_track_timescale",
    "90000",
    portrait,
  ]);
  const room = await readFile(
    new URL("../../public/media/panoramas/hotel_room.jpg", import.meta.url),
  );
  const asset = createHash("sha256").update(room).digest("hex") + ".jpg";
  await writeFile(path.join(dir, "assets", asset), room);
  const job = {
    property: { title: "开场画质" },
    scenes: [{ id: "r", room: "客厅", yaw: 0, kind: "panorama", asset }],
    templateSnapshot: { cover: { imageSource: "frame" } },
    config: {
      ...require("./domain.cjs").defaultConfig,
      design: "short-tour",
      subtitles: false,
    },
  };
  async function render(
    id: string,
    {
      fit,
      overlay,
      resolution = "720p",
    }: {
      fit?: "contain" | "cover";
      overlay?: "title" | "captions";
      resolution?: "720p" | "1080p";
    } = {},
  ) {
    const opening = await media.openingAudio(
      await workflow.readyOpeningFile(owner, id),
      id,
      cache,
      signal,
    );
    const captions =
      overlay === "captions"
        ? [{ start: 0.1, end: 1.8, text: "开场字幕" }]
        : [];
    const segments = [
      { ...opening, captions, id: "opening", kind: "opening", sceneId: "r" },
      {
        ...opening,
        duration: 1,
        captions: [],
        id: "closing",
        kind: "closing",
        sceneId: "r",
      },
    ];
    await media.render(
      {
        ...job,
        templateSnapshot: {
          cover: { imageSource: overlay === "title" ? "first" : "frame" },
        },
        config: {
          ...job.config,
          resolution,
          subtitles: !!captions.length,
          openingVideo: id,
          openingFit: fit,
        },
      },
      segments,
      dir,
      jobDir,
      signal,
      () => {},
    );
    const list = await readFile(path.join(jobDir, "clips.ffconcat"), "utf8");
    return list.split(/\r?\n/).map((line) => line.slice(6, -1));
  }
  const clip = await importClip(portrait);
  const original = await frames(portrait, 60);
  let [opening, body] = await render(clip.id);
  const final = path.join(jobDir, "final.mp4");
  const joined = await frames(final, 90);
  expect(joined).toEqual([...original, ...(await frames(body, 30))]);
  expect((await readFile(opening)).includes(Buffer.from("crf=26.0"))).toBe(
    true,
  );
  const packetTimes = JSON.parse(
    await media.run(
      process.env.FFPROBE_PATH,
      [
        "-v",
        "error",
        "-select_streams",
        "V:0",
        "-show_packets",
        "-show_entries",
        "packet=pts_time",
        "-of",
        "json",
        final,
      ],
      dir,
      signal,
    ),
  )
    .packets.map((p: { pts_time: string }) => Number(p.pts_time))
    .sort((a: number, b: number) => a - b);
  expect(packetTimes).toHaveLength(90);
  expect(
    packetTimes.every((t: number, i: number) => Math.abs(t - i / 30) < 0.001),
  ).toBe(true);
  [opening] = await render(clip.id, { resolution: "1080p" });
  expect((await media.probe(opening, dir)).streams[0]).toMatchObject({
    width: 1080,
    height: 1920,
  });
  expect((await readFile(opening)).includes(Buffer.from("crf=17.0"))).toBe(
    true,
  );
  const sameSizeCut = await importClip(portrait, 2);
  [opening] = await render(sameSizeCut.id);
  expect((await readFile(opening)).includes(Buffer.from("crf=17.0"))).toBe(
    true,
  );
  for (const overlay of ["title", "captions"] as const) {
    [opening] = await render(clip.id, { overlay });
    expect((await readFile(opening)).includes(Buffer.from("crf=17.0"))).toBe(
      true,
    );
    expect(await frames(opening, 60)).not.toEqual(original);
  }

  const wide = path.join(dir, "wide.mp4");
  await ff([
    "-f",
    "lavfi",
    "-i",
    "color=red:s=320x180:r=30:d=5,drawbox=x=0:y=0:w=70:h=ih:color=blue:t=fill[base];testsrc2=s=64x48:r=30:d=5[moving];[base][moving]overlay=220:100",
    "-c:v",
    "libx264",
    wide,
  ]);
  const cut = await importClip(wide, 2);
  const master = workflow.openingVideoFile(owner, cut.id);
  expect(await frames(master, 60)).toEqual(await frames(wide, 60));
  expect(Number((await media.probe(master, dir)).format.duration)).toBeLessThan(
    2.2,
  );
  expect(
    await workflow.handle(user, "opening-clip-layout", { id: cut.id }),
  ).toEqual({ landscape: true });
  const preview = await workflow.readyOpeningFile(owner, cut.id);
  expect(preview).not.toBe(master);
  // A fresh device has only the library master. Rebuild its preview, then use
  // a different valid preview picture to detect any accidental render from it.
  await rm(preview);
  expect(await workflow.readyOpeningFile(owner, cut.id)).toBe(preview);
  await ff([
    "-f",
    "lavfi",
    "-i",
    "color=green:s=320x180:r=30:d=2",
    "-c:v",
    "libx264",
    preview,
  ]);
  const pixel = async (
    file: string,
    x: number,
    y: number,
  ): Promise<number[]> => {
    const out: Buffer = await media.run(
      process.env.FFMPEG_PATH,
      [
        "-v",
        "error",
        "-i",
        file,
        "-map",
        "0:V:0",
        "-vf",
        `crop=2:2:${x}:${y},format=rgb24`,
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-",
      ],
      dir,
      signal,
      undefined,
      "buffer",
    );
    return [...out.subarray(0, 3)];
  };
  for (const fit of ["contain", "cover"] as const) {
    [opening] = await render(cut.id, { fit });
    expect((await readFile(opening)).includes(Buffer.from("crf=17.0"))).toBe(
      true,
    );
    const [r, g] = await pixel(final, 360, 640);
    expect(r).toBeGreaterThan(210);
    expect(g).toBeLessThan(35);
    expect((await pixel(final, 360, 40))[0] > 200).toBe(fit === "cover");
    expect((await pixel(final, 20, 640))[2] > 200).toBe(fit === "contain");
  }
}, 90000);

it("imports FLAC to a playable library track and a mono voice sample, enforcing voice duration", async () => {
  const file = path.join(root, "声音.flac"),
    dir = path.join(root, "audio-owner"),
    signal = AbortSignal.timeout(25000);
  await mkdir(dir, { recursive: true });
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-v", "error", "-f", "lavfi", "-i", "sine=f=360", "-t", "6", file],
    root,
    signal,
  );
  const track = await music.importTrack(root, dir, file, () => {});
  expect(track.id).toMatch(/\.mp3$/);
  expect(track.duration).toBeCloseTo(6, 0);
  const voice = Buffer.from(await music.prepareVoice(file), "base64");
  expect(voice.subarray(8, 12).toString()).toBe("WAVE");
  const short = path.join(root, "short.wav");
  await media.run(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-v", "error", "-i", file, "-t", "2", short],
    root,
    signal,
  );
  await expect(music.prepareVoice(short)).rejects.toThrow("5–30");
}, 30000);

it("exports an opening with subtitles and lowers music during speech, then restores it in a pause", async () => {
  const signal = AbortSignal.timeout(60000),
    ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  const workflow = new PanoramaWorkflow(root, "", {}),
    owner = workflow.owner("mix"),
    dir = workflow.directory(owner);
  const cache = path.join(dir, "cache"),
    jobDir = path.join(dir, "job");
  await mkdir(cache, { recursive: true });
  await mkdir(jobDir, { recursive: true });
  const source = path.join(dir, "voice-opening.mp4"),
    bed = path.join(dir, "music.wav");
  await media.run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=80x120:rate=12",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=350",
      "-af",
      "volume='if(between(t,0.4,2.2),1,0)':eval=frame",
      "-t",
      "5",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      source,
    ],
    dir,
    signal,
  );
  await media.run(
    ffmpeg,
    ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=1500:duration=5", bed],
    dir,
    signal,
  );
  const clip = await workflow.importOpeningClip(
    owner,
    workflow.store(owner),
    () => {},
    true,
    undefined,
    source,
  );
  const audio = await media.openingAudio(
    await workflow.readyOpeningFile(owner, clip.id),
    clip.id,
    cache,
    signal,
  );
  const captions = [{ text: "实景开场", start: 0.4, end: 2.2 }];
  const job = {
    sample: true,
    property: { title: "素材测试" },
    templateSnapshot: { cover: { imageSource: "frame" } },
    scenes: [{ id: "s", room: "开场", yaw: 0, kind: "panorama" }],
    config: {
      ...require("./domain.cjs").defaultConfig,
      design: "short-tour",
      aspectRatio: "9:16",
      resolution: "720p",
      openingVideo: clip.id,
      subtitles: true,
      backgroundMusic: { id: "warm-v1", volume: 50, ducking: true },
    },
  };
  await media.render(
    job,
    [
      {
        ...audio,
        id: "intro",
        kind: "opening",
        text: "实景开场",
        sceneId: "s",
        captions,
      },
    ],
    dir,
    jobDir,
    signal,
    () => {},
    undefined,
    bed,
  );
  const output = path.join(jobDir, "final.mp4"),
    info = await media.probe(output, jobDir, signal);
  expect(info.streams[0]).toMatchObject({
    codec_name: "h264",
    width: 720,
    height: 1280,
  });
  expect(info.streams[1].codec_name).toBe("aac");
  await media.verifyIntroFrame(output, jobDir, signal);
  async function musicPower(time: number) {
    const raw: Buffer = await media.run(
      ffmpeg,
      [
        "-v",
        "error",
        "-ss",
        String(time),
        "-i",
        output,
        "-map",
        "0:a:0",
        "-t",
        "0.2",
        "-ac",
        "1",
        "-ar",
        "12000",
        "-f",
        "f32le",
        "pipe:1",
      ],
      jobDir,
      signal,
      undefined,
      "buffer",
    );
    let sine = 0,
      cosine = 0;
    for (let i = 0; i < raw.length / 4; i++) {
      const v = raw.readFloatLE(i * 4),
        angle = (2 * Math.PI * 1500 * i) / 12000;
      sine += v * Math.sin(angle);
      cosine += v * Math.cos(angle);
    }
    return Math.hypot(sine, cosine) / (raw.length / 4);
  }
  expect(await musicPower(1.3)).toBeLessThan((await musicPower(3.7)) * 0.8);
  const timeline = JSON.parse(
    await readFile(path.join(jobDir, "timeline.json"), "utf8"),
  );
  expect(timeline.segments[0].captions[0]).toMatchObject(captions[0]);
}, 65000);

it("handles common phone audio containers, rotated MOV and MKV without changing orientation", async () => {
  const signal = AbortSignal.timeout(60000),
    ffmpeg = process.env.FFMPEG_PATH || "ffmpeg",
    dir = path.join(root, "formats");
  await mkdir(dir, { recursive: true });
  for (const [suffix, codec] of [
    ["m4a", "aac"],
    ["aac", "aac"],
    ["ogg", "libopus"],
    ["webm", "libopus"],
    ["mp3", "libmp3lame"],
    ["wav", "pcm_s16le"],
  ]) {
    const file = path.join(dir, "采样." + suffix);
    await media.run(
      ffmpeg,
      [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=500:duration=6",
        "-c:a",
        codec,
        file,
      ],
      dir,
      signal,
    );
    expect(
      (await music.importTrack(root, dir, file, () => {})).duration,
    ).toBeCloseTo(6, 0);
    expect(
      Buffer.from(await music.prepareVoice(file), "base64")
        .subarray(8, 12)
        .toString(),
    ).toBe("WAVE");
  }
  const raw = path.join(dir, "raw.mp4"),
    workflow = new PanoramaWorkflow(dir, "", {}),
    owner = workflow.owner("formats");
  await media.run(
    ffmpeg,
    [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "testsrc2=size=128x96:rate=12",
      "-t",
      "3",
      "-c:v",
      "libx264",
      raw,
    ],
    dir,
    signal,
  );
  for (const suffix of ["mov", "mkv"]) {
    const file = path.join(dir, "手机." + suffix);
    await media.run(
      ffmpeg,
      [
        "-v",
        "error",
        ...(suffix === "mov" ? ["-display_rotation", "90"] : []),
        "-i",
        raw,
        "-c",
        "copy",
        file,
      ],
      dir,
      signal,
    );
    const clip = await workflow.importOpeningClip(
      owner,
      workflow.store(owner),
      () => {},
      false,
      undefined,
      file,
    );
    const target = await workflow.readyOpeningFile(owner, clip.id),
      info = await media.probe(target, dir, signal);
    expect(info.streams[0]).toMatchObject({
      codec_name: "h264",
      width: suffix === "mov" ? 96 : 128,
      height: suffix === "mov" ? 128 : 96,
    });
    expect(
      info.streams.some(
        (s: { codec_type: string }) => s.codec_type === "audio",
      ),
    ).toBe(false);
  }
  const onlyAudio = path.join(dir, "audio-only.mp4");
  await copyFile(path.join(dir, "采样.m4a"), onlyAudio);
  await expect(
    workflow.importOpeningClip(
      owner,
      workflow.store(owner),
      () => {},
      true,
      undefined,
      onlyAudio,
    ),
  ).rejects.toThrow("画面轨");
}, 65000);
