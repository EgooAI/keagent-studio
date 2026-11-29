import { expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
const require = createRequire(import.meta.url);
const media = require("./media.cjs");
const enabled = Boolean(process.env.FFMPEG_PATH && process.env.FFPROBE_PATH);
it("shares all indoor time in selection order and carries a spoken cue across cuts", () => {
  const opening = { kind: "opening", duration: 3.5, captions: [] };
  const narration = [
    opening,
    { duration: 1, captions: [{ text: "第一句", start: 0, end: 1 }] },
    { duration: 6.5, captions: [{ text: "第二句", start: 0, end: 6.5 }] },
  ];
  const shots = media.equalSceneShots(
    [{ id: "b" }, { id: "a" }],
    narration,
    0.5,
  );
  expect(shots[0]).toBe(opening);
  expect(shots.slice(1)).toMatchObject([
    {
      sceneId: "b",
      duration: 4,
      captions: [
        { text: "第一句", start: 0, end: 1 },
        { text: "第二句", start: 1, end: 4 },
      ],
    },
    {
      sceneId: "a",
      duration: 4,
      captions: [{ text: "第二句", start: 0, end: 3.5 }],
    },
  ]);
});
it.skipIf(!enabled).each([false, true])(
  "exports frame-zero cover and padded narration (uploaded opening %s)",
  async (uploaded) => {
    const dir = await fs.mkdtemp(
      path.join(os.tmpdir(), "keagent-render-check-"),
    );
    const ff = (args: string[]) =>
      media.run(
        process.env.FFMPEG_PATH,
        ["-v", "error", "-y", ...args],
        dir,
        undefined,
        undefined,
        "buffer",
      );
    try {
      for (const folder of ["assets", "cache", "opening", "job"])
        await fs.mkdir(path.join(dir, folder));
      await ff([
        "-f",
        "lavfi",
        "-i",
        "color=blue:s=2048x1024",
        "-frames:v",
        "1",
        "assets/room.jpg",
      ]);
      await ff([
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=440:duration=2",
        "-ar",
        "24000",
        "cache/test.wav",
      ]);
      if (uploaded)
        await ff([
          "-f",
          "lavfi",
          "-i",
          "color=blue:s=180x390:r=30:d=2",
          "-i",
          "cache/test.wav",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          "opening/test.mp4",
        ]);
      const asset = path.join(dir, "assets/room.jpg");
      const signal = new AbortController().signal;
      const framed = await media.cameraFraming(asset, dir, signal);
      expect([1, -1]).toContain(framed.direction);
      const scene = {
        id: "room",
        kind: "panorama",
        asset: "room.jpg",
        room: "客厅",
        yaw: 0,
        direction: 1,
      };
      const projection = await media.scriptImage(asset, dir, signal, scene);
      await fs.writeFile(
        path.join(dir, "projected.jpg"),
        Buffer.from(projection, "base64"),
      );
      expect(
        (await media.probe("projected.jpg", dir)).streams[0],
      ).toMatchObject({ width: 576, height: 1024 });
      const job = {
        scenes: [scene],
        coverReason: "三居实景带看",
        templateSnapshot: { cover: { imageSource: "listing-frame" } },
        property: { community: "测试小区", layout: "3室", areaSqm: 100 },
        config: {
          openingVideo: uploaded ? "test" : undefined,
          aspectRatio: "9:16",
          resolution: "1080p",
          design: "short-tour",
          speed: 10,
          maxSweep: 40,
          direction: 1,
          subtitles: true,
          backgroundMusic: uploaded ? { volume: 15 } : undefined,
        },
      };
      const segments = ["opening", "closing"].map((kind, i) => ({
        id: kind,
        kind,
        sceneId: "room",
        audio: "test.wav",
        duration: i === 0 ? 2 : 1,
        captions: [],
      }));
      const result = await media.render(
        job,
        segments,
        dir,
        path.join(dir, "job"),
        signal,
        () => {},
        undefined,
        uploaded ? path.join(dir, "cache/test.wav") : undefined,
      );
      expect(result.duration).toBeCloseTo(3.5);
      const info = await media.probe("job/final.mp4", dir);
      expect(
        info.streams.find((s: any) => s.disposition?.attached_pic)?.codec_name,
      ).toBe("mjpeg");
      const embedded = await ff([
        "-i",
        "job/final.mp4",
        "-map",
        "0:v:1",
        "-c",
        "copy",
        "-f",
        "image2pipe",
        "pipe:1",
      ]);
      expect(
        embedded.equals(await fs.readFile(path.join(dir, "job/cover.jpg"))),
      ).toBe(true);
      expect(
        Number(
          info.streams.find(
            (s: { codec_type: string }) => s.codec_type === "video",
          ).duration,
        ),
      ).toBeCloseTo(3.5, 1);
      const pixels = async (file: string, at: string) =>
        ff([
          ...(at === "0" ? [] : ["-ss", at]),
          "-i",
          file,
          "-vf",
          "scale=180:320",
          "-frames:v",
          "1",
          "-pix_fmt",
          "rgb24",
          "-f",
          "rawvideo",
          "pipe:1",
        ]);
      const yellow = (rgb: Buffer) => {
        expect(rgb.length).toBe(180 * 320 * 3);
        let n = 0;
        for (let i = 0; i < 180 * 120 * 3; i += 3)
          if (rgb[i] > 140 && rgb[i + 1] > 110 && rgb[i + 2] < 95) n++;
        return n;
      };
      const first = await pixels("job/final.mp4", "0");
      expect(yellow(first)).toBeGreaterThan(30);
      expect(first[2]).toBeGreaterThan(170);
      expect(yellow(await pixels("job/cover.jpg", "0"))).toBeCloseTo(
        yellow(first),
        -2,
      );
      expect(yellow(await pixels("job/final.mp4", "2.3"))).toBe(0);
      if (uploaded) {
        await ff([
          "-i",
          "job/final.mp4",
          "-map",
          "0:V:0",
          "-map",
          "0:a:0",
          "-c",
          "copy",
          "legacy.mp4",
        ]);
        await fs.rename(
          path.join(dir, "legacy.mp4"),
          path.join(dir, "job/final.mp4"),
        );
        await media.exportVideo(
          path.join(dir, "job"),
          path.join(dir, "download.mp4"),
          true,
        );
        const restored = await ff([
          "-i",
          "download.mp4",
          "-map",
          "0:v:1",
          "-c",
          "copy",
          "-f",
          "image2pipe",
          "pipe:1",
        ]);
        expect(restored.equals(embedded)).toBe(true);
      }
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  },
  120000,
);
