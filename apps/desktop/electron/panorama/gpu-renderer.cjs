const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const previewImages = require("./preview-images.cjs");

class GpuFallbackError extends Error {
  constructor(reason, cause) {
    super("Panorama GPU renderer: " + reason, { cause });
    this.name = "GpuFallbackError";
    this.reason = reason;
  }
}

function electronRuntime() {
  try {
    const runtime = require("electron");
    if (runtime.BrowserWindow) return runtime;
  } catch {}
}

function featureOff(env) {
  return /^(0|false|off|no)$/i.test(env.KEAGENT_GPU_RENDER?.trim());
}
function isGpuRenderEnabled(env = process.env) {
  return (
    !featureOff(env) &&
    (!!env.KEAGENT_GPU_RENDER?.trim() || !!electronRuntime())
  );
}

function classifyHardwareTier(info) {
  if (!info || info.webgl2 === false || !info.renderer) return "unavailable";
  if (
    info.isSoftwareRenderer ||
    /swiftshader|basic render driver|llvmpipe|software adapter|softpipe|warp rasterizer/i.test(
      info.renderer,
    ) ||
    !info.hwSupported ||
    !(info.hwFps >= 25)
  )
    return "software-only";
  if (
    info.hwFps >= 100 &&
    /nvidia|rtx|gtx|geforce|radeon\s+(?:\(tm\)\s+)?rx|apple\s+(?:m\d|silicon)/i.test(
      info.renderer,
    )
  )
    return "discrete";
  return "integrated";
}

// Stop waiting even if the operation (e.g. loadFile or a shared probe) has
// other consumers. Remove the listener on either outcome.
function untilAborted(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

function createGpuRenderer(runtime = electronRuntime) {
  let current,
    cooldownUntil = 0;
  let lifetime = new AbortController();
  let cacheLifetime = new AbortController();

  function reset(reason, cooldown = false) {
    const state = current;
    current = undefined;
    cooldownUntil = cooldown ? Date.now() + 30000 : 0;
    const previous = lifetime;
    lifetime = new AbortController();
    previous.abort(new GpuFallbackError(reason));
    if (!state) return;
    state.electron.app.off("child-process-gone", state.childGone);
    state.electron.app.off("before-quit", dispose);
    if (state.watchWindow)
      state.electron.app.off("browser-window-created", state.watchWindow);
    for (const [win, closed] of state.watched) win.off("closed", closed);
    state.watched.clear();
    state.pending.clear();
    state.loadedTextures.clear();
    state.port?.close();
    if (!state.window?.isDestroyed()) state.window?.destroy();
  }

  function dispose() {
    reset("crashed");
  }

  function windowState() {
    if (featureOff(process.env)) throw new GpuFallbackError("disabled");
    if (Date.now() < cooldownUntil) throw new GpuFallbackError("crashed");
    if (current) return current;
    const electron = runtime();
    if (!electron?.BrowserWindow) throw new GpuFallbackError("no-electron");
    const state = {
      electron,
      watched: new Map(),
      pending: new Map(),
      loadedTextures: new Set(),
    };
    current = state;
    const crashed = () => {
      if (current === state) reset("crashed", true);
    };
    state.childGone = (_, details) => {
      if (details.type === "GPU") crashed();
    };
    try {
      const session = electron.session.fromPartition(
        "gpu-render-" + randomUUID(),
        { cache: false },
      );
      session.setPermissionRequestHandler((_, __, callback) => callback(false));
      session.setPermissionCheckHandler(() => false);
      session.webRequest.onBeforeRequest(({ url }, callback) =>
        callback({ cancel: !/^(file|data|blob):/.test(url) }),
      );
      const win = (state.window = new electron.BrowserWindow({
        show: false,
        skipTaskbar: true,
        webPreferences: {
          session,
          preload: path.join(__dirname, "gpu-preload.cjs"),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      }));
      state.watchWindow = (_, other) => {
        if (other === win || other.isDestroyed() || state.watched.has(other))
          return;
        const closed = () => {
          state.watched.delete(other);
          setImmediate(() => {
            if (
              current === state &&
              electron.BrowserWindow.getAllWindows().every(
                (w) => w === state.window || w.isDestroyed(),
              )
            )
              dispose();
          });
        };
        state.watched.set(other, closed);
        other.once("closed", closed);
      };
      electron.app.on("browser-window-created", state.watchWindow);
      for (const other of electron.BrowserWindow.getAllWindows())
        state.watchWindow(null, other);
      electron.app.on("before-quit", dispose);
      electron.app.on("child-process-gone", state.childGone);
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      for (const event of [
        "will-navigate",
        "will-frame-navigate",
        "will-redirect",
      ])
        win.webContents.on(event, (e) => e.preventDefault());
      win.webContents.on("render-process-gone", crashed);
      win.on("unresponsive", crashed);
      win.on("closed", crashed);
      state.ready = win
        .loadFile(path.join(__dirname, "gpu-worker.html"))
        .then(() => {
          if (current !== state) throw new GpuFallbackError("crashed");
          const { port1, port2 } = new electron.MessageChannelMain();
          state.port = port1;
          port1.on("close", crashed);
          port1.on("message", ({ data }) => {
            if (!data) return crashed();
            const request = state.pending.get(data.id);
            if (!request) return;
            if (data.bytes || data.frameIndex !== undefined) {
              try {
                request.stream(data);
              } catch (error) {
                request.reject(error);
              }
              return;
            }
            if (data.error)
              request.reject(
                new GpuFallbackError("unsupported", Error(data.error)),
              );
            else request.resolve(data.value);
          });
          port1.start();
          win.webContents.postMessage("panorama-gpu-connect", null, [port2]);
        })
        .catch((error) => {
          crashed();
          throw error;
        });
      return state;
    } catch (error) {
      crashed();
      throw error;
    }
  }

  async function request(state, message, signal, stream) {
    await untilAborted(state.ready, signal);
    signal.throwIfAborted();
    const id = randomUUID();
    const result = Promise.withResolvers();
    state.pending.set(id, { ...result, stream });
    try {
      state.port.postMessage({ ...message, id });
      return await untilAborted(result.promise, signal);
    } catch (error) {
      if (stream && current === state)
        state.port.postMessage({ type: "cancelClip", id });
      throw error;
    } finally {
      state.pending.delete(id);
    }
  }

  function capabilities(state) {
    return (state.probe ??= request(
      state,
      { type: "probe" },
      lifetime.signal,
    ).then((info) => ({
      ...info,
      tier: classifyHardwareTier(info),
    })));
  }

  async function execute(signal, timeoutMs, action, waitForCleanup = false) {
    signal?.throwIfAborted();
    const generation = lifetime;
    const deadline = new AbortController();
    const timer = setTimeout(() => {
      deadline.abort(new GpuFallbackError("timeout"));
      // A clip owns a cancellable worker. Its deadline must not evict previews or other encoders.
      if (!waitForCleanup && lifetime === generation && current)
        reset("timeout", true);
    }, timeoutMs);
    const combined = AbortSignal.any([
      generation.signal,
      deadline.signal,
      ...(signal ? [signal] : []),
    ]);
    try {
      return await (waitForCleanup
        ? action(combined)
        : untilAborted(action(combined), combined));
    } catch (error) {
      signal?.throwIfAborted();
      combined.throwIfAborted();
      if (
        error instanceof GpuFallbackError ||
        error.name === "AbortError" ||
        error.code === "IMAGE_DECODE_FAILED"
      )
        throw error;
      throw new GpuFallbackError("unsupported", error);
    } finally {
      clearTimeout(timer);
    }
  }

  function probe(signal) {
    return execute(signal, 15000, async () => capabilities(windowState()));
  }

  function renderFrame({
    source,
    signal,
    timeoutMs = 15000,
    width,
    height,
    hFov,
    vFov,
    yaw = 0,
    pitch = 0,
    overlayPlan,
    quality = 0.99,
    format = "jpeg",
  }) {
    const frameSignal = signal
      ? AbortSignal.any([signal, cacheLifetime.signal])
      : cacheLifetime.signal;
    return execute(frameSignal, timeoutMs, async (active) => {
      const files = source.files.map((file) => path.resolve(file));
      const stamps = await Promise.all(
        files.map(async (file) => {
          await previewImages.verifyImage(file, active);
          const { ino, size, mtimeNs, ctimeNs } = await fs.stat(file, {
            bigint: true,
          });
          return [file, ino, size, mtimeNs, ctimeNs].map(String);
        }),
      );
      active.throwIfAborted();
      const state = windowState();
      const info = await untilAborted(capabilities(state), active);
      if (!info.webgl2) throw new GpuFallbackError("unsupported");
      if (info.isSoftwareRenderer)
        throw new GpuFallbackError("software-renderer");
      const cacheKey = JSON.stringify([source.kind, ...stamps]);
      const message = {
        type: "renderFrame",
        width,
        height,
        hFov,
        vFov:
          vFov ??
          (360 / Math.PI) *
            Math.atan((Math.tan((hFov * Math.PI) / 360) * height) / width),
        yaw,
        pitch,
        quality,
        overlayPlan,
        format,
        source: { kind: source.kind, cacheKey },
      };
      let frame;
      if (state.loadedTextures.has(cacheKey))
        frame = await request(state, message, active);
      if (!frame || frame.miss) {
        message.source.buffers = await Promise.all(
          files.map(async (file) => {
            const bytes = await fs.readFile(file, { signal: active });
            return bytes.byteLength === bytes.buffer.byteLength
              ? bytes.buffer
              : bytes.buffer.slice(
                  bytes.byteOffset,
                  bytes.byteOffset + bytes.byteLength,
                );
          }),
        );
        frame = await request(state, message, active);
      }
      active.throwIfAborted();
      state.loadedTextures = new Set(frame.keys);
      return Buffer.from(frame.bytes);
    });
  }

  async function batchPlan(signal) {
    try {
      const { tier, swSupported } = await probe(signal);
      if (tier === "discrete") return ["prefer-hardware", "prefer-hardware"];
      if (tier === "integrated")
        return swSupported
          ? ["prefer-hardware", "prefer-software"]
          : ["prefer-hardware"];
    } catch (error) {
      if (!(error instanceof GpuFallbackError)) throw error;
    }
    return ["ffmpeg"];
  }

  function renderClip({
    source,
    output,
    signal,
    onProgress,
    timeoutMs,
    ...options
  }) {
    const { frames, fps } = options;
    return execute(
      signal,
      timeoutMs ?? Math.max(60000, frames * 500),
      async (active) => {
        const state = windowState();
        const info = await untilAborted(capabilities(state), active);
        if (!info.webgl2 || info.isSoftwareRenderer)
          throw new GpuFallbackError("unsupported");
        const buffers = await Promise.all(
          source.files.map(async (file) => {
            await previewImages.verifyImage(file, active);
            return fs.readFile(file, { signal: active });
          }),
        );
        active.throwIfAborted();
        const temp = output + "." + randomUUID() + ".part.mp4";
        const child = spawn(
          process.env.FFMPEG_PATH || "ffmpeg",
          [
            "-v",
            "error",
            "-y",
            "-f",
            "h264",
            "-r",
            String(fps),
            "-i",
            "pipe:0",
            "-an",
            "-c:v",
            "copy",
            "-frames:v",
            String(frames),
            "-video_track_timescale",
            String(fps * 512),
            "-movflags",
            "+faststart",
            temp,
          ],
          { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] },
        );
        const pipe = new AbortController();
        const writing = AbortSignal.any([active, pipe.signal]);
        let diagnostics = "";
        child.stderr.on("data", (data) => {
          diagnostics = (diagnostics + data).slice(-4096);
        });
        const failed = (error) =>
          pipe.abort(new GpuFallbackError("remux", error));
        child.stdin.on("error", failed);
        child.on("error", failed);
        const closed = new Promise((resolve) =>
          child.once("close", (code) => {
            if (code !== 0 || !child.stdin.writableEnded)
              failed(Error(diagnostics || "FFmpeg exited early"));
            resolve();
          }),
        );
        try {
          await request(
            state,
            {
              ...options,
              type: "renderClip",
              source: { kind: source.kind, buffers },
            },
            writing,
            (data) => {
              if (data.bytes)
                child.stdin.write(data.bytes, (error) => {
                  if (error || current !== state || !state.pending.has(data.id))
                    return;
                  try {
                    state.port.postMessage({
                      type: "clipDrained",
                      id: data.id,
                    });
                  } catch (error) {
                    failed(error);
                  }
                });
              else onProgress?.(data.frameIndex);
            },
          );
          child.stdin.end();
          await untilAborted(closed, writing);
          writing.throwIfAborted();
          await fs.rename(temp, output);
        } finally {
          child.stdin.destroy();
          if (child.exitCode === null) child.kill();
          await closed;
          await fs.rm(temp, { force: true });
        }
      },
      true,
    );
  }

  function clearCache() {
    // Cancel old reads before they can post textures behind the clear message.
    cacheLifetime.abort();
    cacheLifetime = new AbortController();
    if (!current) return;
    current.loadedTextures.clear();
    try {
      current.port?.postMessage({ type: "clearCache" });
    } catch {
      reset("crashed", true);
    }
  }
  return { probe, batchPlan, renderClip, renderFrame, clearCache, dispose };
}

module.exports = {
  ...createGpuRenderer(),
  createGpuRenderer,
  isGpuRenderEnabled,
  classifyHardwareTier,
  GpuFallbackError,
};
