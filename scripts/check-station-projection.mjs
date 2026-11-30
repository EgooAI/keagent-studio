import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "@playwright/test";
import { build } from "vite";
import projectionModule from "../apps/desktop/electron/production/station-projection.cjs";
import { lenses } from "../apps/desktop/electron/production/shot-framing.mjs";

// Pass a local spatial/<workId>/work.json, optionally followed by a station index.
const manifest = path.resolve(process.argv[2] || "work.json");
const work = JSON.parse(await fs.readFile(manifest, "utf8"));
const point = work.panorama.list.find(
  (p) => p.index === Number(process.argv[3] ?? work.panorama.list[0].index),
);
assert.ok(point, "机位不存在");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "station-projection-"));
const { faces, projection } = projectionModule;
const ff = (...args) =>
  execFileSync(
    process.env.FFMPEG_PATH || "ffmpeg",
    ["-v", "error", "-y", ...args],
    { cwd: tmp, windowsHide: true },
  );
const rgb = (file, filter) =>
  ff(
    "-i",
    file,
    "-vf",
    filter,
    "-frames:v",
    "1",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
    "pipe:1",
  );
const mae = (a, b) => {
  assert.equal(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
};
const data = async (file) =>
  "data:image/png;base64," +
  (await fs.readFile(path.join(tmp, file))).toString("base64");
let browser;
try {
  const urls = {};
  for (const face of faces) {
    ff(
      "-i",
      path.join(path.dirname(manifest), point[face]),
      "-vf",
      "scale=512:512",
      face + ".png",
    );
    urls[face] = await data(face + ".png");
  }
  ff(
    ...faces.flatMap((f) => ["-i", f + ".png"]),
    "-filter_complex",
    "hstack=inputs=6",
    "strip.png",
  );
  ff(
    "-i",
    "strip.png",
    "-vf",
    "v360=input=c6x1:in_forder=rludfb:output=e:w=2048:h=1024",
    "panorama.png",
  );
  const built = await build({
    configFile: false,
    logLevel: "error",
    build: {
      write: false,
      lib: {
        entry: "apps/desktop/src/components/stationRenderer.ts",
        formats: ["iife"],
        name: "framing",
      },
    },
  });
  browser = await chromium.launch({
    ...(process.env.CHROME_BIN
      ? { executablePath: process.env.CHROME_BIN }
      : { channel: "chrome" }),
    args: ["--enable-unsafe-swiftshader", "--use-angle=swiftshader"],
  });
  const page = await browser.newPage();
  for (const cube of [true, false]) {
    await page.goto("about:blank");
    await page.setContent("<canvas></canvas>");
    await page.addScriptTag({ content: built[0].output[0].code });
    await page.evaluate(
      async (pano) => {
        window.draw = await window.framing.stationRenderer(
          document.querySelector("canvas"),
          pano,
          new AbortController().signal,
        );
      },
      cube
        ? { kind: "cubemap", faces: urls }
        : { kind: "equirect", url: await data("panorama.png") },
    );
    const views = [
      [0, 0, "front"],
      [90, 0, "right"],
      [-90, 0, "left"],
      [180, 0, "back"],
      [0, 90, "up"],
      [0, -90, "down"],
      [45, -10],
      [45, 10],
    ];
    for (const [yaw, pitch, face] of views) {
      const sizes = face
        ? [[128, 128, 90]]
        : Object.values(lenses).map((l) => [
            Math.round(l.width / 8),
            Math.round(l.height / 8),
            l.hFov,
          ]);
      for (const [width, height, hFov] of sizes) {
        const actual = await page.evaluate(
          ({ width, height, yaw, pitch, hFov }) => {
            const canvas = document.querySelector("canvas");
            canvas.width = width;
            canvas.height = height;
            window.draw(yaw, pitch, hFov);
            const gl = canvas.getContext("webgl2"),
              pixels = new Uint8Array(width * height * 4);
            gl.readPixels(
              0,
              0,
              width,
              height,
              gl.RGBA,
              gl.UNSIGNED_BYTE,
              pixels,
            );
            const out = [];
            for (let y = height - 1; y >= 0; y--)
              for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                out.push(pixels[i], pixels[i + 1], pixels[i + 2]);
              }
            return out;
          },
          { width, height, yaw, pitch, hFov },
        );
        const expected = rgb(
          cube ? "strip.png" : "panorama.png",
          projection(
            cube ? "c6x1:in_forder=rludfb" : "e",
            width,
            height,
            hFov,
            yaw,
            pitch,
          ),
        );
        const error = mae(actual, expected);
        assert.ok(
          error < 3,
          `WebGL/FFmpeg mismatch: ${cube}, ${yaw}/${pitch}, ${width}x${height}, MAE ${error}`,
        );
        if (face && cube)
          assert.ok(
            mae(actual, rgb(face + ".png", "scale=128:128:flags=bilinear")) < 6,
            "方向或镜像错误 " + face,
          );
      }
    }
    console.log(
      cube ? "Cubemap OK" : "Equirectangular OK",
      "station",
      point.index,
    );
  }
} finally {
  await browser?.close();
  await fs.rm(tmp, { recursive: true, force: true });
}
