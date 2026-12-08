import { afterAll, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
const require = createRequire(import.meta.url);
const media = require("./media.cjs"),
  { PanoramaWorkflow } = require("./workflow.cjs"),
  { audioKey } = require("./domain.cjs");
const config = {
  voice: "voice-1",
  rate: 1.3,
  ttsProvider: "personal",
  language: "zh-CN",
  pace: { baseCps: 3, targetCps: 5, speaker: "v1" },
};
it("keys the calibrated pipeline by speaker and target", () => {
  const seg = { text: "测试" };
  expect(audioKey(seg, config)).not.toBe(
    audioKey(seg, { ...config, pace: undefined }),
  );
  expect(audioKey(seg, config)).not.toBe(
    audioKey(seg, { ...config, pace: { ...config.pace, speaker: "v2" } }),
  );
});
it("persists voice calibration per resource, shares concurrent measurements and retries failed ones", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "voice-cal-"));
  const timing = vi
    .spyOn(media, "speechTiming")
    .mockResolvedValue({ voicedSeconds: 5 });
  const remote = vi.fn().mockResolvedValue({ audio: "YQ==" });
  try {
    const wf = new PanoramaWorkflow(dir, "", {}, remote);
    const v = { id: "p", paceIdentity: "a" },
      signal = new AbortController().signal;
    const read = (w: any, voice = v) =>
      w.voiceCalibration("owner", voice, true, signal);
    const [first, second] = await Promise.all([read(wf), read(wf)]);
    expect(first).toEqual(second);
    expect(first.baseCps).toBe(20 / 5);
    expect(await read(new PanoramaWorkflow(dir, "", {}, remote))).toEqual(
      first,
    );
    expect(remote).toHaveBeenCalledTimes(1);
    remote.mockRejectedValueOnce(Error("offline"));
    expect((await read(wf, { ...v, paceIdentity: "b" })).fallback).toBe(true);
    expect((await read(wf, { ...v, paceIdentity: "b" })).baseCps).toBe(
      first.baseCps,
    );
  } finally {
    timing.mockRestore();
    await require("./local-store.cjs").closeAllSync();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
it.skipIf(!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH)(
  "preserves soft syllable tails and times captions against the final PCM",
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pace-wave-")),
      sig = new AbortController().signal;
    try {
      const sr = 24000,
        pcm = Buffer.alloc(2 * sr * 3);
      for (let i = 0; i < sr * 3; i++) {
        const t = i / sr;
        const level =
          (t >= 0.3 && t < 0.9) || (t >= 1.8 && t < 2.5)
            ? 8000
            : t >= 0.9 && t < 1.06
              ? 310
              : 0;
        pcm.writeInt16LE(
          Math.round(level * Math.sin(2 * Math.PI * 440 * t)),
          i * 2,
        );
      }
      const remote = vi.fn().mockResolvedValue({ pcm: pcm.toString("base64") });
      const seg = { text: "这个房间。阳光很好。", kind: "narration" };
      const result = await media.synthesize(seg, config, dir, sig, remote);
      expect(result.paceMetrics.trimmedSeconds).toBeLessThan(
        result.paceMetrics.nativeSeconds - 1,
      );
      expect(result.paceMetrics.tempo).toBe(1.18);
      expect(result.captions).toHaveLength(2);
      expect(result.captions[1].start).toBe(result.captions[0].end);
      expect(result.captions[1].end).toBeCloseTo(
        await media.duration(result.audio, dir, sig),
        5,
      );
      await fs.writeFile(path.join(dir, "test.pcm"), pcm);
      await media.run(
        process.env.FFMPEG_PATH,
        [
          "-v",
          "error",
          "-f",
          "s16le",
          "-ar",
          "24000",
          "-ac",
          "1",
          "-i",
          "test.pcm",
          "raw.wav",
        ],
        dir,
        sig,
      );
      await media.trimBreaths("raw.wav", "cut.wav", dir, sig);
      const bytes = await media.run(
        process.env.FFMPEG_PATH,
        ["-v", "error", "-i", "cut.wav", "-f", "s16le", "pipe:1"],
        dir,
        sig,
        undefined,
        "buffer",
      );
      // First tone starts after the retained 30ms; the following quiet 160ms vowel is intact.
      let peak = 0;
      for (let i = 0.69 * sr; i < 0.74 * sr; i++)
        peak = Math.max(peak, Math.abs(bytes.readInt16LE(Math.floor(i) * 2)));
      expect(peak).toBeGreaterThan(290);
      expect(peak).toBeLessThan(330);
      await media.synthesize(seg, config, dir, sig, remote);
      expect(remote).toHaveBeenCalledTimes(2);
    } finally {
      await require("./local-store.cjs").closeAllSync();
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
  30000,
);

const sampleRate = 24000;
const ms = (seconds: number) => (seconds * 1000).toFixed(6);
function samples(seconds: number, amplitude: (i: number) => number) {
  const count = Math.round(seconds * sampleRate);
  const pcm = Buffer.alloc(count * 2);
  for (let i = 0; i < count; i++)
    pcm.writeInt16LE(Math.round(amplitude(i)), i * 2);
  return pcm;
}
const flat = (seconds: number, level = 0) => samples(seconds, () => level);
it.skipIf(!process.env.FFMPEG_PATH).each([
  [-32, 823],
  [-46, 164],
])(
  "matches FFmpeg's strict signed-sample threshold at %i dB",
  async (db, limit) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pcm-threshold-"));
    try {
      const loud = flat(0.1, 8000);
      const pcm = Buffer.concat([
        loud,
        flat(1199 / sampleRate, limit - 1),
        loud,
        flat(1200 / sampleRate, 1 - limit),
        flat(0.1, limit),
        flat(0.1, -limit),
        flat(1201 / sampleRate, limit - 1),
        loud,
        flat(0.001),
      ]);
      await media.writePcmWav(path.join(dir, "source.wav"), pcm);
      for (const minSec of [0.0500209, 0.050021]) {
        for (const padSec of [0, 0.35]) {
          const js = media.detectPcmSilences(pcm, sampleRate, db, minSec, {
            padSec,
          });
          const stdout: string = await media.run(
            process.env.FFMPEG_PATH,
            [
              "-v",
              "error",
              "-i",
              "source.wav",
              "-af",
              `apad=pad_dur=${padSec},silencedetect=n=${db}dB:d=${minSec},ametadata=mode=print:file=-`,
              "-f",
              "null",
              "-",
            ],
            dir,
          );
          const marks = (type: string) =>
            Array.from(
              stdout.matchAll(
                new RegExp("lavfi\\.silence_" + type + "=([\\d.]+)", "g"),
              ),
              (m) => Number(m[1]),
            );
          const starts = marks("start"),
            ends = marks("end");
          // The two duration strings quantize to 1200 and 1201 samples respectively.
          expect(ends).toHaveLength(minSec < 0.050021 ? 2 : 1);
          expect(starts).toHaveLength(ends.length + Number(padSec > 0));
          expect(js).toHaveLength(starts.length);
          for (const [i, start] of starts.entries()) {
            expect(js[i].start).toBeCloseTo(start, 6);
            expect(js[i].end).toBeCloseTo(
              ends[i] ?? pcm.length / (2 * sampleRate) + padSec,
              6,
            );
          }
        }
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
);

function tone(
  seconds: number,
  hz: number,
  db = -12,
  endDb = db,
  modulation = 0,
) {
  return samples(seconds, (i) => {
    const t = i / sampleRate;
    const envelope = 10 ** ((db + ((endDb - db) * t) / seconds) / 20);
    return (
      32767 *
      envelope *
      (1 - modulation * Math.sin(12 * Math.PI * t) ** 2) *
      Math.cos(2 * Math.PI * hz * t)
    );
  });
}

describe.skipIf(!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH)(
  "24 kHz silence calibration against FFmpeg",
  () => {
    const vowel = tone(0.4, 230);
    const soft = tone(0.16, 1430, -38);
    const onset = tone(0.19, 331, -42, -33);
    const decay = tone(0.31, 613, -14, -44);
    const breath = tone(0.21, 1973, -41, -38, 0.25);
    const cases: {
      name: string;
      parts: Buffer[];
      protectedPcm?: Buffer;
      seamAt?: number;
    }[] = [
      {
        name: "soft consonant before trailing silence",
        parts: [vowel, soft, flat(0.52)],
        protectedPcm: soft,
      },
      {
        name: "soft onset after leading silence",
        parts: [flat(0.37), onset, vowel],
        protectedPcm: onset,
      },
      { name: "80 ms articulation gap", parts: [vowel, flat(0.08), vowel] },
      { name: "300 ms pause", parts: [vowel, flat(0.3), vowel] },
      { name: "800 ms pause", parts: [vowel, flat(0.8), vowel] },
      {
        name: "opposite noise floors at splice",
        parts: [vowel, flat(0.22, 150), flat(0.22, -150), vowel],
        seamAt: 0.47,
      },
      {
        name: "alternating short and long pauses",
        parts: [vowel, flat(0.08), soft, flat(0.54), vowel, flat(0.32), vowel],
        protectedPcm: soft,
      },
      {
        name: "breathy offset before next phrase",
        parts: [vowel, breath, flat(0.43), vowel],
        protectedPcm: breath,
      },
      {
        name: "decaying voiced tail",
        parts: [vowel, decay, flat(0.34)],
        protectedPcm: decay,
      },
      {
        name: "modulated low-pitch onset",
        parts: [flat(0.4), tone(0.63, 107, -13, -24, 0.8), flat(0.61), vowel],
      },
      { name: "entirely silent", parts: [flat(0.65)] },
      { name: "continuous loud tone", parts: [tone(0.71, 352, -5)] },
      {
        name: "tail shorter than detection window",
        parts: [vowel, flat(0.012)],
      },
      {
        name: "head one sample below detection window",
        parts: [flat(1199 / sampleRate), vowel],
      },
      { name: "head exactly at detection window", parts: [flat(0.05), vowel] },
      {
        name: "positive and negative quiet threshold",
        parts: [vowel, flat(0.3, 164), flat(0.3, -163), vowel],
      },
      {
        name: "positive and negative coarse threshold",
        parts: [flat(0.28, -822), flat(0.28, 823), vowel],
      },
      {
        name: "quiet floor interrupted by a single voiced sample",
        parts: [
          vowel,
          flat(0.18),
          flat(1 / sampleRate, 4000),
          flat(0.18),
          vowel,
        ],
      },
      {
        name: "subsample-aligned pause boundaries",
        parts: [tone(0.32317, 739), flat(0.61023), tone(0.4997, 383)],
      },
      {
        name: "whisper between two vowels",
        parts: [vowel, tone(0.28, 2641, -41), vowel, flat(0.33)],
      },
    ];
    let maxBoundary = 0,
      maxVoiced = 0,
      maxTrim = 0;
    let jsMs = 0,
      ffmpegMs = 0;
    it.each(cases.map((wave, i) => ({ ...wave, benchmark: i < 10 })))(
      "$name",
      async ({ parts, protectedPcm, seamAt, benchmark }) => {
        const dir = await fs.mkdtemp(
          path.join(os.tmpdir(), "pcm-calibration-"),
        );
        try {
          await media.writePcmWav(
            path.join(dir, "source.wav"),
            Buffer.concat(parts),
          );
          const measure = async (enabled: boolean) => {
            vi.stubEnv("KEAGENT_PURE_JS_AUDIO", enabled ? "1" : "0");
            const output = enabled ? "js.wav" : "ffmpeg.wav";
            const timings = [];
            for (const [threshold, gap] of [
              [-30, 0.25],
              [-32, 0.24],
              [-46, 0.05],
            ]) {
              timings.push(
                await media.speechTiming(
                  "source.wav",
                  dir,
                  undefined,
                  threshold,
                  gap,
                ),
              );
            }
            const start = performance.now();
            const duration = await media.trimBreaths("source.wav", output, dir);
            const elapsed = performance.now() - start;
            const info = await media.parseWavInfo(path.join(dir, output));
            expect(info.duration).toBe(duration);
            const pcm = (await fs.readFile(path.join(dir, output))).subarray(
              info.dataOffset,
              info.dataOffset + info.dataSize,
            );
            if (protectedPcm) expect(pcm.includes(protectedPcm)).toBe(true);
            if (seamAt) {
              // The unfiltered splice would jump directly from +150 to -150.
              const seam = Math.round(seamAt * sampleRate);
              const at = (i: number) => pcm.readInt16LE(2 * (seam + i));
              expect(at(-72)).toBe(150);
              expect(at(0)).toBe(0);
              expect(at(72)).toBe(-150);
              for (let i = -71; i <= 72; i++)
                expect(Math.abs(at(i) - at(i - 1))).toBeLessThanOrEqual(3);
            }
            return { timings, duration, elapsed };
          };
          const js = await measure(true);
          const ref = await measure(false);
          if (benchmark) {
            jsMs += js.elapsed;
            ffmpegMs += ref.elapsed;
          }
          for (const [index, timing] of js.timings.entries()) {
            const reference = ref.timings[index];
            expect(timing.silences).toHaveLength(reference.silences.length);
            for (const [i, gap] of timing.silences.entries()) {
              for (const key of ["start", "end"] as const) {
                const delta = Math.abs(gap[key] - reference.silences[i][key]);
                maxBoundary = Math.max(maxBoundary, delta);
                expect(delta).toBeLessThanOrEqual(0.005);
              }
            }
            const voicedError = Math.abs(
              timing.voicedSeconds - reference.voicedSeconds,
            );
            maxVoiced = Math.max(maxVoiced, voicedError);
            expect(voicedError).toBeLessThanOrEqual(0.01);
          }
          const trimError = Math.abs(js.duration - ref.duration);
          maxTrim = Math.max(maxTrim, trimError);
          expect(trimError).toBeLessThanOrEqual(0.015);
        } finally {
          vi.unstubAllEnvs();
          await fs.rm(dir, { recursive: true, force: true });
        }
      },
    );
    afterAll(() => {
      console.info(
        `20 waves: max boundary ${ms(maxBoundary)} ms, voiced ${ms(maxVoiced)} ms, trimmed ${ms(maxTrim)} ms. 10 trims: JS ${jsMs.toFixed(1)} ms, FFmpeg ${ffmpegMs.toFixed(1)} ms, ${(ffmpegMs / jsMs).toFixed(2)}x.`,
      );
    });
  },
);
