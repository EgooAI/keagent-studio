import { createRequire } from "node:module";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const { panoramaShots, cameraCommands, spatialRuns } = require("./media.cjs");
const { parseOutTimeUs } = require("./media-command.cjs");
const {
  writePcmWav,
  parseWavInfo,
  duration,
  concatAudio,
  isPureJsAudioEnabled,
  speechTiming,
  trimBreaths,
  joinTransition,
  shortTourCaptions,
  run,
  synthesize,
} = require("./media.cjs");

describe("PCM narration", () => {
  let dir: string;
  const local = (name: string) => path.join(dir, name);
  const config = {
    ttsProvider: "personal",
    voice: "v",
    rate: 1,
    language: "zh-CN",
  };
  const parts = ["甲。", "乙。", "甲。", "丙。", "丁。", "戊。"];
  const segment = { kind: "narration", text: parts.join("") };
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "panorama-pcm-"));
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(dir, { recursive: true, force: true });
  });
  function disableMediaTools() {
    vi.stubEnv("FFMPEG_PATH", local("missing-ffmpeg"));
    vi.stubEnv("FFPROBE_PATH", local("missing-ffprobe"));
  }
  async function withMetadata(name: string, pcm: Buffer) {
    const file = local(name);
    await writePcmWav(file, pcm);
    const wave = await fs.readFile(file);
    const metadata = Buffer.alloc(22);
    metadata.write("LIST");
    metadata.writeUInt32LE(4, 4);
    metadata.write("INFO", 8);
    metadata.write("JUNK", 12);
    metadata.writeUInt32LE(1, 16); // One payload byte plus one pad byte.
    wave.writeUInt32LE(wave.length - 8 + metadata.length, 4);
    await fs.writeFile(
      file,
      Buffer.concat([wave.subarray(0, 36), metadata, wave.subarray(36)]),
    );
  }
  it("recognizes the audio rollback flag", () => {
    expect(isPureJsAudioEnabled({})).toBe(true);
    for (const value of ["0", "false", "OFF", " No "])
      expect(isPureJsAudioEnabled({ KEAGENT_PURE_JS_AUDIO: value })).toBe(
        false,
      );
    expect(isPureJsAudioEnabled({ KEAGENT_PURE_JS_AUDIO: "1" })).toBe(true);
  });

  it("times, trims, splits captions, joins transitions and synthesizes paced audio with zero child processes", async () => {
    disableMediaTools();
    vi.stubEnv("KEAGENT_PURE_JS_AUDIO", "1");
    const spawn = vi.spyOn(
      require("node:child_process").ChildProcess.prototype,
      "spawn",
    );
    const signal = new AbortController().signal;
    const name = "开场 'take 1'.wav";
    // 400 ms voiced, 300 ms quiet, 300 ms voiced.
    const pcm = Buffer.alloc(48000);
    pcm.fill(Buffer.from([0, 32]), 0, 19200);
    pcm.fill(Buffer.from([0, 32]), 33600);
    await withMetadata(name, pcm);
    expect(await speechTiming(name, dir, signal)).toMatchObject({
      duration: 1,
      silences: [{ start: 0.4, end: 0.7 }],
      voicedSeconds: expect.closeTo(0.7, 6),
    });
    expect(await trimBreaths(name, "cut.wav", dir, signal)).toBe(0.84);
    const captions = [
      { text: "卫生间也有窗，热水器和淋浴喷头都齐。", start: 0, end: 1 },
    ];
    const short = await shortTourCaptions(
      { audio: name, captions },
      dir,
      signal,
    );
    expect(short).toHaveLength(2);
    expect(short[1].start).toBeCloseTo(0.62, 6);
    await expect(
      joinTransition(
        { audio: "../outside.wav" },
        { audio: name },
        "combined.wav",
        dir,
        signal,
      ),
    ).rejects.toThrow("音频缓存文件名无效");
    await joinTransition(
      { audio: name },
      { audio: "cut.wav" },
      local("combined.wav"),
      dir,
      signal,
    );
    expect((await fs.readFile(local("combined.wav"))).subarray(44)).toEqual(
      Buffer.concat([pcm, (await fs.readFile(local("cut.wav"))).subarray(44)]),
    );
    const result = await synthesize(
      { kind: "narration", text: "甲乙。丙丁。" },
      { ...config, pace: { targetCps: 2 / 0.84, baseCps: 2, speaker: "v" } },
      dir,
      signal,
      vi.fn().mockResolvedValue({ pcm: pcm.toString("base64") }),
    );
    expect(result.paceMetrics).toMatchObject({
      trimmedSeconds: 1.68,
      tempo: 1,
    });
    expect(await duration(result.audio, dir, signal)).toBe(1.68);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("writes trimmed mono PCM at its original sample rate", async () => {
    disableMediaTools();
    const pcm = Buffer.alloc(32000);
    pcm.fill(Buffer.from([128, 32]), 16000);
    await writePcmWav(local("16k.wav"), pcm);
    const wave = await fs.readFile(local("16k.wav"));
    wave.writeUInt32LE(16000, 24);
    wave.writeUInt32LE(32000, 28);
    await fs.writeFile(local("16k.wav"), wave);
    const seconds = await trimBreaths("16k.wav", "cut.wav", dir);
    expect(seconds).toBe(0.53);
    expect(await parseWavInfo(local("cut.wav"))).toMatchObject({
      sampleRate: 16000,
      byteRate: 32000,
      dataOffset: 44,
      duration: seconds,
    });
  });

  it("atomically copies uncut PCM including its metadata", async () => {
    disableMediaTools();
    const input = local("uncut.wav"),
      output = local("cut.wav");
    await withMetadata("uncut.wav", Buffer.alloc(12, 100));
    await writePcmWav(output, Buffer.from([42, 0]));
    const previous = await fs.readFile(output);
    vi.spyOn(fs, "copyFile").mockImplementationOnce(async (_input, temp) => {
      await fs.writeFile(temp, "partial");
      throw Error("copy failed");
    });
    await expect(trimBreaths(input, output, dir)).rejects.toThrow(
      "copy failed",
    );
    expect(await fs.readFile(output)).toEqual(previous);
    expect((await fs.readdir(dir)).sort()).toEqual(["cut.wav", "uncut.wav"]);
    expect(await trimBreaths(input, output, dir)).toBe(6 / 24000);
    expect(await fs.readFile(output)).toEqual(await fs.readFile(input));
  });

  it
    .skipIf(!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH)
    .each(["flag off", "8-bit", "stereo", "truncated", "MP3"])(
    "uses FFmpeg for all four operations with %s input",
    async (format) => {
      vi.stubEnv("KEAGENT_PURE_JS_AUDIO", format === "flag off" ? "0" : "1");
      const name = format === "MP3" ? "source.mp3" : "source.wav";
      await run(
        process.env.FFMPEG_PATH,
        [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          "sine=frequency=420:sample_rate=24000:duration=1",
          "-af",
          "volume=0:enable='between(t,0.3,0.7)'",
          "-ac",
          format === "stereo" ? "2" : "1",
          "-c:a",
          format === "MP3"
            ? "libmp3lame"
            : format === "8-bit"
              ? "pcm_u8"
              : "pcm_s16le",
          name,
        ],
        dir,
      );
      if (format === "truncated")
        await fs.truncate(local(name), (await fs.stat(local(name))).size - 48);
      const spawn = vi.spyOn(
        require("node:child_process").ChildProcess.prototype,
        "spawn",
      );
      const ffmpegCalls = () =>
        spawn.mock.calls.filter(
          ([opts]) =>
            (opts as { file: string }).file === process.env.FFMPEG_PATH,
        ).length;
      const timing = await speechTiming(name, dir);
      expect(
        timing.silences.filter(
          (g: { start: number; end: number }) => g.end - g.start > 0.25,
        ),
      ).toHaveLength(1);
      expect(ffmpegCalls()).toBe(1);
      spawn.mockClear();
      expect(await trimBreaths(name, "cut.wav", dir)).toBeLessThan(
        timing.duration,
      );
      expect(ffmpegCalls()).toBe(3);
      spawn.mockClear();
      const captions = [
        { text: "卫生间也有窗，热水器和淋浴喷头都齐。", start: 0, end: 1 },
      ];
      expect(
        await shortTourCaptions({ audio: name, captions }, dir),
      ).toHaveLength(2);
      expect(ffmpegCalls()).toBe(1);
      spawn.mockClear();
      await joinTransition({ audio: name }, { audio: name }, "joined.wav", dir);
      expect(ffmpegCalls()).toBe(1);
      expect(await duration("joined.wav", dir)).toBeCloseTo(2, 2);
    },
  );

  it("reads PCM chunks with metadata and concatenates just their samples without media tools", async () => {
    disableMediaTools();
    const first = Buffer.from([0, 128, 255, 127]);
    const second = Buffer.from([1, 0, 255, 255, 42, 0]);
    await withMetadata("first.wav", first);
    await writePcmWav(local("second.wav"), second);
    expect(await parseWavInfo(local("first.wav"))).toEqual({
      sampleRate: 24000,
      channels: 1,
      bitsPerSample: 16,
      blockAlign: 2,
      byteRate: 48000,
      dataOffset: 66,
      dataSize: 4,
      duration: 4 / 48000,
    });
    expect(await duration("first.wav", dir)).toBe(4 / 48000);
    for (const output of ["relative.wav", local("absolute.wav")]) {
      await concatAudio(["first.wav", "second.wav", "first.wav"], output, dir);
      const file = path.resolve(dir, output);
      const pcm = Buffer.concat([first, second, first]);
      expect(await duration(file, dir)).toBe(pcm.length / 48000);
      expect((await fs.readFile(file)).subarray(44)).toEqual(pcm);
    }
    await expect(concatAudio(["../first.wav"], "bad.wav", dir)).rejects.toThrow(
      "音频缓存文件名无效",
    );
  });
  it("preserves the previous output if a concat input is truncated during copying", async () => {
    disableMediaTools();
    const input = local("source.wav");
    const output = local("segment.wav");
    await writePcmWav(input, Buffer.alloc(8));
    await writePcmWav(output, Buffer.from([42, 0]));
    const previous = await fs.readFile(output);
    const write = fs.writeFile.bind(fs);
    vi.spyOn(fs, "writeFile").mockImplementationOnce(
      async (file, data, options) => {
        await fs.truncate(input, 46);
        await write(file, data, options);
      },
    );
    await expect(concatAudio(["source.wav"], output, dir)).rejects.toThrow(
      "音频缓存文件不完整",
    );
    expect(await fs.readFile(output)).toEqual(previous);
    expect((await fs.readdir(dir)).sort()).toEqual([
      "segment.wav",
      "source.wav",
    ]);
  });
  it("rejects invalid cloud samples and empty or overlong PCM durations without probing", async () => {
    disableMediaTools();
    const file = local("boundary.wav");
    for (const length of [0, 1, 3])
      await expect(writePcmWav(file, Buffer.alloc(length))).rejects.toThrow(
        "云端返回无效音频",
      );
    await writePcmWav(file, Buffer.alloc(2));
    const header = (await fs.readFile(file)).subarray(0, 44);
    for (const size of [0, 48000 * 600, 48000 * 600 + 2]) {
      header.writeUInt32LE(36 + size, 4);
      header.writeUInt32LE(size, 40);
      await fs.writeFile(file, header);
      await fs.truncate(file, 44 + size);
      if (size === 48000 * 600) expect(await duration(file, dir)).toBe(600);
      else
        await expect(duration(file, dir)).rejects.toThrow(
          "配音为空或超过10分钟",
        );
    }
  });
  it("declines malformed PCM format fields, partial sample frames and out-of-bounds chunks", async () => {
    const file = local("invalid.wav");
    await writePcmWav(file, Buffer.alloc(4));
    const original = await fs.readFile(file);
    for (const [offset, value, width] of [
      [0, 0, 4],
      [8, 0, 4],
      [16, 12, 4],
      [20, 3, 2],
      [22, 0, 2],
      [22, 9, 2],
      [24, 7999, 4],
      [24, 192001, 4],
      [34, 12, 2],
      [32, 1, 2],
      [28, 24000, 4],
      [40, 3, 4],
      [40, 8, 4],
    ]) {
      const wave = Buffer.from(original);
      wave.writeUIntLE(value, offset, width);
      await fs.writeFile(file, wave);
      expect(await parseWavInfo(file)).toBeNull();
    }
  });
  it.skipIf(!process.env.FFPROBE_PATH)(
    "uses FFprobe to recover the playable duration of a truncated WAV",
    async () => {
      const file = local("truncated.wav");
      await writePcmWav(file, Buffer.alloc(48000));
      await fs.truncate(file, 44 + 24000);
      expect(await parseWavInfo(file)).toBeNull();
      expect(await duration("truncated.wav", dir)).toBe(0.5);
    },
  );
  it.skipIf(!process.env.FFMPEG_PATH)(
    "resamples 16 kHz input through FFmpeg concat",
    async () => {
      const file = local("system.wav");
      await writePcmWav(file, Buffer.alloc(3200));
      const wave = await fs.readFile(file);
      wave.writeUInt32LE(16000, 24);
      wave.writeUInt32LE(32000, 28);
      await fs.writeFile(file, wave);
      await concatAudio(["system.wav", "system.wav"], "resampled.wav", dir);
      expect(await parseWavInfo(local("resampled.wav"))).toMatchObject({
        sampleRate: 24000,
        channels: 1,
        bitsPerSample: 16,
        duration: 0.2,
      });
    },
  );
  it("bounds six sentence requests, shares a pending sentence and assembles samples and captions in text order", async () => {
    disableMediaTools();
    const pending = new Map<string, () => void>();
    let peak = 0;
    const samples = (text: string) =>
      Buffer.alloc((parts.indexOf(text) + 1) * 2, text.charCodeAt(0) % 256);
    const remote = vi.fn(
      async (_method: string, { text }: { text: string }) => {
        await new Promise<void>((resolve) => {
          pending.set(text, resolve);
          peak = Math.max(peak, pending.size);
        });
        pending.delete(text);
        return { pcm: samples(text).toString("base64") };
      },
    );
    const result = synthesize(
      segment,
      config,
      dir,
      new AbortController().signal,
      remote,
    );
    await vi.waitFor(() => expect(pending.size).toBe(4));
    pending.get("丁。")!();
    pending.get("丙。")!();
    await vi.waitFor(() => expect(pending.has("戊。")).toBe(true));
    for (const resolve of pending.values()) resolve();
    const { audio, captions, duration: seconds } = await result;
    expect(peak).toBe(4);
    expect(remote).toHaveBeenCalledTimes(5);
    let elapsed = 0;
    expect(captions).toEqual(
      parts.map((text) => {
        const start = elapsed;
        elapsed += samples(text).length / 48000;
        return { text, start, end: elapsed, file: expect.any(String) };
      }),
    );
    expect(captions[0].file).toBe(captions[2].file);
    expect(seconds).toBe(elapsed);
    expect((await fs.readFile(local(audio))).subarray(44)).toEqual(
      Buffer.concat(parts.map(samples)),
    );
  });
  it("starts TTS in sentence order with four requests in flight when the second cache check finishes first", async () => {
    disableMediaTools();
    const stat = fs.stat.bind(fs);
    let releaseFirst!: () => void;
    const secondChecked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    vi.spyOn(fs, "stat")
      .mockImplementationOnce(async (...args) => {
        await secondChecked;
        return stat(...args);
      })
      .mockImplementationOnce((...args) => stat(...args).finally(releaseFirst));

    let active = 0;
    let peak = 0;
    const remote = vi.fn(
      async (_method: string, { text }: { text: string }) => {
        active++;
        peak = Math.max(peak, active);
        await new Promise<void>((resolve) => setImmediate(resolve));
        active--;
        return { pcm: Buffer.alloc(2, text.charCodeAt(0)).toString("base64") };
      },
    );
    await synthesize(
      segment,
      config,
      dir,
      new AbortController().signal,
      remote,
    );
    expect(remote.mock.calls.map(([, { text }]) => text)).toEqual([
      ...new Set(parts),
    ]);
    expect(peak).toBe(4);
  });
  it.each(["invalid PCM", "external abort", "write failure"])(
    "cancels siblings and drains temporary writes on %s",
    async (failure) => {
      const controller = new AbortController();
      const waiting = new Map<string, (value: { pcm: string }) => void>();
      let cancelled = 0;
      const remote = vi.fn(
        (_method: string, { text }: { text: string }, signal: AbortSignal) =>
          new Promise<{ pcm: string }>((resolve, reject) => {
            waiting.set(text, (value) => {
              signal.removeEventListener("abort", abort);
              resolve(value);
            });
            function abort() {
              cancelled++;
              reject(signal.reason);
            }
            signal.addEventListener("abort", abort, { once: true });
          }),
      );
      const result = synthesize(
        segment,
        config,
        dir,
        controller.signal,
        remote,
      );
      await vi.waitFor(() => expect(waiting.size).toBe(4));
      const error = failure === "invalid PCM" ? "云端返回无效音频" : failure;
      const rejected = expect(result).rejects.toThrow(error);
      if (failure === "external abort") controller.abort(Error(error));
      else {
        if (failure === "write failure") {
          const write = fs.writeFile.bind(fs);
          vi.spyOn(fs, "writeFile").mockImplementationOnce(async (file) => {
            await write(file, "partial");
            throw Error(error);
          });
        }
        waiting.get("甲。")!({
          pcm: Buffer.alloc(failure === "invalid PCM" ? 3 : 4).toString(
            "base64",
          ),
        });
      }
      await rejected;
      expect(remote).toHaveBeenCalledTimes(4);
      expect(cancelled).toBe(failure === "external abort" ? 4 : 3);
      expect(await fs.readdir(dir)).toEqual([]);
    },
  );
});

it("ignores N/A and negative ffmpeg progress timestamps while parsing valid microseconds", () => {
  expect(parseOutTimeUs("out_time_us=N/A")).toBeUndefined();
  expect(parseOutTimeUs("out_time_us=N/A\r")).toBeUndefined();
  expect(parseOutTimeUs("out_time_us=-577014")).toBeUndefined();
  expect(parseOutTimeUs("frame=12")).toBeUndefined();
  expect(parseOutTimeUs("out_time_us=0")).toBe(0);
  expect(parseOutTimeUs("out_time_us=2500000\r")).toBe(2.5);
});

it("renders uploaded opening captions at the original timestamps without a scene label", () => {
  const { openingSubtitles } = require("./media.cjs");
  const ass = openingSubtitles(
    { duration: 3, captions: [{ start: 0.8, end: 2.45, text: "今天看房" }] },
    1080,
    1920,
  );
  expect(ass).toContain("0:00:00.80,0:00:02.45,Caption");
  expect(ass).toContain(",70,&H00FFFFFF,&H00FFFFFF,&H00000000");
  expect(ass).toContain(",1,7.5,0,2,40,40,480,1");
  expect(ass).not.toMatch(/^Dialogue: .*?,Label,/m);
});

it("keeps the full three-bedroom sentence on screen as two lines in one timed event", () => {
  const {
    openingCaptionLines,
  } = require("../production/opening-caption-lines.mjs");
  const { openingSubtitles } = require("./media.cjs");
  const text = "今天带大家看一套朝南的三居室，";
  const lines = openingCaptionLines(text).split("\n");
  expect(lines).toHaveLength(2);
  expect(lines.join("")).toBe("今天带大家看一套朝南的三居室");
  expect(lines[1]).toContain("三居室");
  const ass = openingSubtitles(
    { duration: 6, captions: [{ start: 1.24, end: 5.12, text }] },
    1080,
    1920,
  );
  expect(ass.match(/^Dialogue:/gm)).toHaveLength(1);
  expect(ass).toContain(lines.join("\\N"));
});

const scenes = [
  { id: "living", yaw: 170, direction: 1 },
  { id: "bedroom", yaw: 40, direction: -1 },
];

describe("spatial shot planning", () => {
  const job = {
    config: { design: "short-tour" },
    scenes: scenes.map((scene, index) => ({
      ...scene,
      spatial: { panoIndex: index },
    })),
  };
  const audio = [
    { kind: "opening", sceneId: "living", duration: 2.365792 },
    { kind: "scene", sceneId: "living", duration: 2.874625 },
    { kind: "scene", sceneId: "bedroom", duration: 3.260792 },
    { kind: "closing", sceneId: "bedroom", duration: 3.253875 },
  ];
  it("keeps the final room and closing in one physical movement with exact frame trims", () => {
    const runs = spatialRuns(job, audio, true);
    expect(runs).toHaveLength(2);
    expect(runs[0].segments).toEqual([
      { index: 1, offsetFrames: 0, frames: 86 },
    ]);
    expect(runs[1].segments).toEqual([
      { index: 2, offsetFrames: 0, frames: 98 },
      { index: 3, offsetFrames: 98, frames: 98 },
    ]);
    expect(runs[1].frames).toBe(196);
    expect(runs[1].duration).toBeCloseTo(6.514667);
    expect(
      runs.reduce(
        (total: number, run: { frames: number }) => total + run.frames,
        71,
      ),
    ).toBe(
      Math.round(
        audio.reduce((total, segment) => total + segment.duration, 0) * 30,
      ),
    );
  });
  it("includes room opening but rejects any selected scene without geometry", () => {
    expect(spatialRuns(job, audio, false)[0].frames).toBe(157);
    expect(() => spatialRuns({ ...job, scenes }, audio, false)).toThrow(
      "VR 空间",
    );
  });
});

it("cycles centered sweeps independently of the narration and cuts the last shot at the audio end", () => {
  const config = { speed: 25, aspectRatio: "16:9", openingVideo: "agent" };
  const opening = { kind: "opening", duration: 2, captions: [] };
  const shots = panoramaShots(
    scenes,
    [
      opening,
      { kind: "scene", duration: 3, captions: [] },
      {
        kind: "closing",
        duration: 8,
        captions: [{ text: "跨镜头", start: 0, end: 3 }],
      },
    ],
    config,
  );
  expect(shots[0]).toBe(opening);
  expect(
    shots
      .slice(1)
      .map((s: any) => [s.sceneId, s.duration, s.camera.start, s.camera.end]),
  ).toEqual([
    ["living", 3, 154, 178],
    ["living", 1, 178, 186],
    ["bedroom", 4, 56, 24],
    ["living", 3, 154, 178],
  ]);
  expect(shots[2].captions).toEqual([{ text: "跨镜头", start: 0, end: 1 }]);
  expect(shots[3].captions).toEqual([{ text: "跨镜头", start: 0, end: 2 }]);
});

describe("FFmpeg camera commands", () => {
  const angles = (commands: string) =>
    commands
      .trim()
      .split("\n")
      .map((line) => Number(line.match(/yaw ([-\d.]+);/)![1]));

  it.each([25, 30])("applies one yaw update per frame at %i fps", (fps) => {
    const commands = cameraCommands({ start: 0, sweep: 30 }, fps, fps, 30)
      .trim()
      .split("\n");
    expect(commands).toHaveLength(fps - 1);
    for (const [index, command] of commands.entries()) {
      const triggerUs = Math.round(Number(command.split(" ")[0]) * 1_000_000);
      // The render filter truncates frame PTS to whole microseconds.
      expect(triggerUs).toBeGreaterThan(Math.floor((index * 1_000_000) / fps));
      expect(triggerUs).toBeLessThanOrEqual(
        Math.floor(((index + 1) * 1_000_000) / fps),
      );
    }
  });

  it.each([1, -1])(
    "keeps turning through the panorama boundary in direction %s",
    (direction) => {
      const output = angles(
        cameraCommands(
          { start: 530 * direction, sweep: 40 * direction, duration: 2 },
          21,
          10,
          20,
        ),
      );
      expect(output).toHaveLength(20);
      expect(output[0]).toBe(172 * direction);
      expect(output.at(-1)).toBe(-150 * direction);
      for (const [index, angle] of output.entries()) {
        expect(angle).toBeGreaterThanOrEqual(-180);
        expect(angle).toBeLessThanOrEqual(180);
        if (index) {
          let delta = angle - output[index - 1];
          if (delta > 180) delta -= 360;
          if (delta < -180) delta += 360;
          expect(delta).toBeCloseTo(2 * direction);
        }
      }
    },
  );

  it("preserves the classic camera's hold after reaching its sweep cap", () => {
    const output = angles(
      cameraCommands({ start: 175, sweep: 10, duration: 2 }, 21, 10, 20),
    );
    expect(output.slice(0, 5)).toEqual([177, 179, -179, -177, -175]);
    expect(output.slice(5)).toEqual(Array(15).fill(-175));
  });
});
