import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { EventEmitter, once } from "node:events";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const gpu = require("./gpu-renderer.cjs");
const station = require("../production/station-projection.cjs");
const media = require("./media.cjs");
const images = require("./preview-images.cjs");
const hotel = fileURLToPath(
  new URL("../../public/media/panoramas/hotel_room.jpg", import.meta.url),
);
const ffmpeg = process.env.FFMPEG_PATH;
const withFFmpeg = it.skipIf(!ffmpeg || !existsSync(ffmpeg));
const exec = promisify(execFile);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

async function workspace() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keagent-gpu-"));
  onTestFinished(() =>
    fs.rm(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 100,
    }),
  );
  await fs.mkdir(path.join(dir, "assets"));
  const asset = "a".repeat(64) + ".jpg";
  const file = path.join(dir, "assets", asset);
  await fs.copyFile(hotel, file);
  return { dir, file, scene: { asset, yaw: 35, pitch: 15 } };
}

it("checks feature switches independently of runtime availability", async () => {
  expect(gpu.isGpuRenderEnabled({})).toBe(false); // ordinary Node host
  for (const setting of ["0", "false", " OFF ", "nO"])
    expect(gpu.isGpuRenderEnabled({ KEAGENT_GPU_RENDER: setting })).toBe(false);
  for (const setting of ["1", "true"])
    expect(gpu.isGpuRenderEnabled({ KEAGENT_GPU_RENDER: setting })).toBe(true);
  vi.stubEnv("KEAGENT_GPU_RENDER", "1");
  await expect(gpu.probe()).rejects.toMatchObject({ reason: "no-electron" });
  vi.stubEnv("KEAGENT_GPU_RENDER", "0");
  await expect(gpu.probe()).rejects.toMatchObject({ reason: "disabled" });
});

it.each([
  ["NVIDIA GeForce RTX 4060", 100, "discrete"],
  ["AMD Radeon RX 7600", 120, "discrete"],
  ["Apple M4", 150, "discrete"],
  ["NVIDIA GTX", 99, "integrated"],
  ["Intel UHD Graphics", 25, "integrated"],
  ["AMD Radeon Graphics", 24, "software-only"],
  ["SwiftShader", 200, "software-only"],
  ["Microsoft Basic Render Driver", 200, "software-only"],
  ["llvmpipe", 200, "software-only"],
  ["Software Adapter", 200, "software-only"],
  ["", 0, "unavailable"],
])("classifies %s at %i fps as %s", (renderer, hwFps, tier) => {
  expect(gpu.classifyHardwareTier({ renderer, hwFps, hwSupported: true })).toBe(
    tier,
  );
});
it("handles missing WebGL, encoder and explicitly reported software", () => {
  const fast = { renderer: "NVIDIA", hwSupported: true, hwFps: 200 };
  expect(gpu.classifyHardwareTier({ ...fast, webgl2: false })).toBe(
    "unavailable",
  );
  expect(gpu.classifyHardwareTier({ ...fast, hwSupported: false })).toBe(
    "software-only",
  );
  expect(gpu.classifyHardwareTier({ ...fast, isSoftwareRenderer: true })).toBe(
    "software-only",
  );
});

it.each([
  "render-process-gone",
  "child-process-gone",
  "unresponsive",
  "timeout",
])("rejects pending requests and disposes on %s", async (event) => {
  if (event === "timeout") vi.useFakeTimers();
  const app = new EventEmitter();
  const port = Object.assign(new EventEmitter(), {
    start() {},
    close: vi.fn(),
    postMessage() {
      port.emit("sent");
    },
  });
  const sent = once(port, "sent");
  const contents = Object.assign(new EventEmitter(), {
    postMessage() {},
    setWindowOpenHandler() {},
  });
  const destroy = vi.fn();
  class Window extends EventEmitter {
    static getFocusedWindow() {}
    static getAllWindows() {
      return [];
    }
    webContents = contents;
    isDestroyed() {
      return false;
    }
    destroy = destroy;
    async loadFile() {}
  }
  let win: Window;
  const runtime = {
    app,
    BrowserWindow: class extends Window {
      constructor() {
        super();
        win = this;
      }
    },
    session: {
      fromPartition: () => ({
        setPermissionCheckHandler() {},
        setPermissionRequestHandler() {},
        webRequest: { onBeforeRequest() {} },
      }),
    },
    MessageChannelMain: class {
      port1 = port;
      port2 = {};
    },
  };
  const renderer = gpu.createGpuRenderer(() => runtime);
  const controller = new AbortController();
  const canceled = renderer.probe(controller.signal);
  const first = renderer.probe(),
    second = renderer.probe();
  const reason = event === "timeout" ? "timeout" : "crashed";
  const pending = Promise.all(
    [first, second].map((p) =>
      expect(p).rejects.toMatchObject({ name: "GpuFallbackError", reason }),
    ),
  );
  await sent;
  controller.abort();
  await expect(canceled).rejects.toMatchObject({ name: "AbortError" });
  expect(destroy).not.toHaveBeenCalled();
  if (event === "timeout") {
    await vi.advanceTimersByTimeAsync(29999);
    expect(destroy).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
  } else if (event === "child-process-gone")
    app.emit(event, {}, { type: "GPU" });
  else if (event === "unresponsive") win!.emit(event);
  else contents.emit(event);
  await pending;
  expect(port.close).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
  expect(app.listenerCount("child-process-gone")).toBe(0);
  await expect(renderer.probe()).rejects.toMatchObject({ reason: "crashed" });
  renderer.dispose();
});

withFFmpeg.each(["disabled", "crashed"])(
  "delivers decoded JPEGs through all three FFmpeg fallbacks on %s",
  async (reason) => {
    const { dir, file, scene } = await workspace();
    const render = vi
      .spyOn(gpu, "renderFrame")
      .mockRejectedValue(new gpu.GpuFallbackError(reason));
    const shot = await station.renderShotFrame(dir, scene, "thumb");
    const cover = await media.previewCoverImage(dir, scene, true, false);
    const script = await media.scriptImage(file, dir, undefined, scene);
    expect(cover).toMatch(/^data:image\/jpeg;base64,/);
    for (const [bytes, width, height] of [
      [await fs.readFile(shot), 480, 300],
      [Buffer.from(cover.split(",")[1], "base64"), 360, 640],
      [Buffer.from(script, "base64"), 576, 1024],
    ] as const) {
      expect(images.jpegDimensions(bytes, true)).toEqual({ width, height });
      const output = path.join(dir, width + ".jpg");
      await fs.writeFile(output, bytes);
      await images.verifyImage(output);
    }
    expect(render).toHaveBeenCalledTimes(3);
  },
  30000,
);

it("propagates real source corruption and caller cancellation from every entry point", async () => {
  const { dir, file, scene } = await workspace();
  await fs.writeFile(file, Buffer.from([255, 216, 255]));
  for (const call of [
    (s?: AbortSignal) => station.renderShotFrame(dir, scene, "thumb", s),
    (s?: AbortSignal) => media.previewCoverImage(dir, scene, true, false, s),
    (s?: AbortSignal) => media.scriptImage(file, dir, s, scene),
  ]) {
    await expect(call()).rejects.toMatchObject({ code: "IMAGE_DECODE_FAILED" });
    await expect(call(AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
  }
});

withFFmpeg("retries an oversized GPU script image with FFmpeg", async () => {
  const { dir, file, scene } = await workspace();
  vi.spyOn(gpu, "renderFrame").mockResolvedValue(Buffer.alloc(512 * 1024 + 1));
  const bytes = Buffer.from(
    await media.scriptImage(file, dir, undefined, scene),
    "base64",
  );
  expect(bytes.length).toBeLessThanOrEqual(512 * 1024);
  expect(images.jpegDimensions(bytes, true)).toEqual({
    width: 576,
    height: 1024,
  });
});

const angles = [
  [0, 0],
  [35, 15],
  [-120, -15],
  [180, 0],
  [0, 80],
  [0, -80],
];
withFFmpeg(
  "calibrates native Electron WebGL2 against FFmpeg and benchmarks repeated preview covers",
  async () => {
    const { dir, file, scene } = await workspace();
    const ff = (args: string[]) =>
      exec(ffmpeg!, ["-hide_banner", "-nostdin", "-y", ...args], {
        cwd: dir,
        windowsHide: true,
      });
    const cubeFaces: Record<string, string> = {};
    // Lossless intermediate: the six uploads and the FFmpeg reference contain identical pixels.
    await ff([
      "-i",
      file,
      "-vf",
      "v360=input=e:output=c6x1:out_forder=rludfb:w=6144:h=1024",
      "-frames:v",
      "1",
      "strip.png",
    ]);
    for (const [i, face] of station.faces.entries()) {
      cubeFaces[face] = i.toString().padStart(64, "0") + ".png";
      await ff([
        "-i",
        "strip.png",
        "-vf",
        `crop=1024:1024:${i * 1024}:0`,
        "-frames:v",
        "1",
        path.join("assets", cubeFaces[face]),
      ]);
    }
    const fixture = path.join(dir, "gpu-e2e.cjs");
    await fs.writeFile(
      fixture,
      `
    const { app, BrowserWindow } = require("electron");
    process.on("uncaughtException", error => { console.error(error); app.exit(1); });
    const fs = require("node:fs/promises");
    const path = require("node:path");
    const assert = require("node:assert/strict");
    const gpu = require(${JSON.stringify(require.resolve("./gpu-renderer.cjs"))});
    const station = require(${JSON.stringify(require.resolve("../production/station-projection.cjs"))});
    const media = require(${JSON.stringify(require.resolve("./media.cjs"))});
    const { jpegDimensions } = require(${JSON.stringify(require.resolve("./preview-images.cjs"))});
    const scene = ${JSON.stringify(scene)};
    const cubeScene = { ...scene, cubeFaces: ${JSON.stringify(cubeFaces)} };
    const dir = __dirname;
    app.on("window-all-closed", () => {});
    app.whenReady().then(async () => {
      try {
        assert.equal(gpu.isGpuRenderEnabled({}),true);
        const info = await gpu.probe();
        console.log("GPU probe", JSON.stringify(info));
        assert.ok(info.webgl2 && !info.isSoftwareRenderer, "Real hardware WebGL2 required: " + JSON.stringify(info));
        assert.equal(await gpu.probe(), info);
        const contents = BrowserWindow.getAllWindows()[0].webContents;
        const prefs = contents.getLastWebPreferences();
        assert.ok(prefs.contextIsolation && prefs.sandbox && !prefs.nodeIntegration);
        await contents.executeJavaScript(\`
          window.decodes = 0;
          const decode = window.createImageBitmap.bind(window);
          window.createImageBitmap = (...args) => { window.decodes++; return decode(...args); };
          void 0;
        \`);
        for (const [kind,s] of [["equirect",scene],["cubemap",cubeScene]]) {
          const source = await station.frameSource(dir,s);
          for (const [yaw,pitch] of ${JSON.stringify(angles)}) {
            for (const format of ["png", "jpeg"]) {
              const bytes = await gpu.renderFrame({ source, width:640, height:360, hFov:96, yaw, pitch, format });
              await fs.writeFile(path.join(dir,kind+"-"+yaw+"-"+pitch+"."+format),bytes);
            }
          }
        }
        const shot = await station.renderShotFrame(dir,cubeScene,"thumb");
        assert.equal(await contents.executeJavaScript("window.decodes"), 7);
        gpu.clearCache();
        assert.deepEqual(jpegDimensions(await fs.readFile(shot),true),{width:480,height:300});
        assert.ok(!(await fs.readdir(path.join(dir,"cache"))).some(name => name.startsWith("cubestrip-")));
        async function cover() {
          const url = await media.previewCoverImage(dir,scene,true,false);
          assert.ok(url.startsWith("data:image/jpeg;base64,"));
          assert.deepEqual(jpegDimensions(Buffer.from(url.split(",")[1],"base64"),true),{width:360,height:640});
        }
        async function times() {
          const ms = [];
          for (let i=0;i<5;i++) {
            const start = performance.now();
            await cover();
            ms.push(performance.now()-start);
          }
          return ms;
        }
        await cover();
        assert.equal(await contents.executeJavaScript("window.decodes"), 8);
        const gpuMs = await times();
        process.env.KEAGENT_GPU_RENDER="off";
        await cover();
        const ffmpegMs = await times();
        delete process.env.KEAGENT_GPU_RENDER;
        gpu.clearCache();
        const tiny = require("electron").nativeImage.createFromBitmap(Buffer.alloc(4*4*4,255),{width:4,height:4}).toPNG();
        async function renderTiny(i, write=false) {
          const file = path.join(dir, "lru-" + i + ".png");
          if (write) await fs.writeFile(file,tiny);
          return gpu.renderFrame({source:{kind:"equirect",files:[file]},width:16,height:16,hFov:90});
        }
        for (let i=0;i<16;i++) await renderTiny(i,true);
        await renderTiny(0);
        await renderTiny(16,true);
        await renderTiny(0);
        assert.equal(await contents.executeJavaScript("window.decodes"),25);
        await renderTiny(1);
        assert.equal(await contents.executeJavaScript("window.decodes"),26);
        await renderTiny(1,true);
        assert.equal(await contents.executeJavaScript("window.decodes"),27);
        const [win] = BrowserWindow.getAllWindows();
        const gone = require("node:events").once(win,"closed");
        win.webContents.forcefullyCrashRenderer();
        await gone;
        await cover();
        await assert.rejects(gpu.probe(), {reason:"crashed"});
        gpu.dispose();
        assert.equal(BrowserWindow.getAllWindows().length,0);
        await fs.writeFile(path.join(dir,"result.json"),JSON.stringify({info,gpuMs,ffmpegMs,electron:process.versions.electron}));
      } finally {
        gpu.dispose();
      }
    }).then(() => app.exit(0), error => { console.error(error, error.cause); app.exit(1); });
  `,
    );
    const env = { ...process.env, KEAGENT_GPU_RENDER: "1" };
    delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
    const child = exec(
      require("electron"),
      [fixture, "--user-data-dir=" + path.join(dir, "profile")],
      { env, cwd: dir, timeout: 90000, windowsHide: true },
    );
    child.child.stdout?.on("data", (data) => console.log(String(data).trim()));
    child.child.stderr?.on("data", (data) =>
      console.error(String(data).trim()),
    );
    await child;
    const result = JSON.parse(
      await fs.readFile(path.join(dir, "result.json"), "utf8"),
    );
    const median = (a: number[]) =>
      [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    process.stdout.write("GPU benchmark " + JSON.stringify(result) + "\n");
    const scores: Record<string, number> = {};
    const nativeScores: Record<string, number> = {};
    for (const kind of ["equirect", "cubemap"]) {
      for (const [yaw, pitch] of angles) {
        const key = [kind, yaw, pitch].join("-");
        const input = kind === "cubemap" ? "c6x1:in_forder=rludfb" : "e";
        // Project full-resolution RGB in both paths so chroma subsampling
        // does not measure FFmpeg's plane layout instead of camera geometry.
        await ff([
          "-i",
          kind === "cubemap" ? "strip.png" : file,
          "-vf",
          "format=gbrp," + station.projection(input, 640, 360, 96, yaw, pitch),
          "-frames:v",
          "1",
          "reference.png",
        ]);
        const { stderr } = await ff([
          "-i",
          key + ".png",
          "-i",
          "reference.png",
          "-lavfi",
          "[0:v]format=gbrp[a];[1:v]format=gbrp[b];[a][b]ssim",
          "-f",
          "null",
          "-",
        ]);
        scores[key] = Number(stderr.match(/All:([\d.]+)/)?.[1]);
        const native = await ff([
          "-i",
          kind === "cubemap" ? "strip.png" : file,
          "-i",
          key + ".jpeg",
          "-lavfi",
          "[0:v]" +
            station.projection(input, 640, 360, 96, yaw, pitch) +
            ",format=yuv420p[a];[1:v]format=yuv420p[b];[a][b]ssim",
          "-f",
          "null",
          "-",
        ]);
        nativeScores[key] = Number(native.stderr.match(/All:([\d.]+)/)?.[1]);
        if (yaw === 180) {
          const seam = await ff([
            "-i",
            key + ".png",
            "-i",
            "reference.png",
            "-lavfi",
            "[0:v]crop=16:ih:(iw-16)/2:0,format=gbrp[a];[1:v]crop=16:ih:(iw-16)/2:0,format=gbrp[b];[a][b]ssim",
            "-f",
            "null",
            "-",
          ]);
          scores[key + "-seam"] = Number(
            seam.stderr.match(/All:([\d.]+)/)?.[1],
          );
        }
      }
    }
    process.stdout.write(
      "RGB projection SSIM " + JSON.stringify(scores) + "\n",
    );
    process.stdout.write(
      "JPEG vs native YUV420 projection SSIM " +
        JSON.stringify(nativeScores) +
        "\n",
    );
    for (const [key, value] of [
      ...Object.entries(scores),
      ...Object.entries(nativeScores),
    ])
      expect(value, key).toBeGreaterThanOrEqual(0.99);
    expect(median(result.gpuMs)).toBeLessThan(0.8 * median(result.ffmpegMs));
  },
  150000,
);
