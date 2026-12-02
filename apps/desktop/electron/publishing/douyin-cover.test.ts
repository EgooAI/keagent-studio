import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { renderDouyinCover } from "./douyin-cover";

// Put distinct marks on all four edges. A center-cropped 3:4 image loses two.
it.skipIf(!process.env.FFMPEG_PATH).each([
  [90, 160],
  [160, 90],
  [90, 120],
])(
  "retains all four edges of a %i × %i Douyin cover",
  async (width, height) => {
    const ffmpeg = process.env.FFMPEG_PATH!;
    const dir = await mkdtemp(path.join(os.tmpdir(), "douyin-cover-"));
    try {
      const original = path.join(dir, "source.png");
      const output = path.join(dir, "portrait.jpg");
      execFileSync(ffmpeg, [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=black:s=${width}x${height},drawbox=0:0:iw:8:red:t=fill,drawbox=0:ih-8:iw:8:lime:t=fill,drawbox=0:0:8:ih:blue:t=fill,drawbox=iw-8:0:8:ih:white:t=fill`,
        "-frames:v",
        "1",
        original,
      ]);
      await renderDouyinCover(original, output);
      const bytes = execFileSync(ffmpeg, [
        "-v",
        "error",
        "-i",
        output,
        "-vf",
        "scale=216:288",
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "pipe:1",
      ]);
      const scale = Math.min(216 / width, 288 / height);
      const pixel = (x: number, y: number) => {
        const col = Math.floor((216 - width * scale) / 2 + x * scale);
        const row = Math.floor((288 - height * scale) / 2 + y * scale);
        return [
          ...bytes.subarray((row * 216 + col) * 3, (row * 216 + col) * 3 + 3),
        ].map((channel) => channel > 150);
      };
      expect(pixel(width / 2, 4)).toEqual([true, false, false]);
      expect(pixel(width / 2, height - 4)).toEqual([false, true, false]);
      expect(pixel(4, height / 2)).toEqual([false, false, true]);
      expect(pixel(width - 4, height / 2)).toEqual([true, true, true]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
