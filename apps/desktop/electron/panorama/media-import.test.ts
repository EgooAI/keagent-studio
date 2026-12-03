import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm, copyFile, mkdir } from "node:fs/promises";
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
  if (root) await rm(root, { recursive: true, force: true });
});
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
    owner = workflow.owner("local");
  for (const seconds of [undefined, 2]) {
    const clip = await workflow.handle("local", "opening-clip-import", {
      seconds,
      saveToLibrary: true,
    });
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
