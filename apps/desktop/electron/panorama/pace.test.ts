import { expect, it, vi } from "vitest";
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
