const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { ensure, hash } = require("../panorama/domain.cjs");
const media = require("../panorama/media.cjs");
const {
  maxSpatialAssetBytes,
  maxSpatialAssets,
  maxSpatialBytes,
  sourceURL,
} = require("./spatial-source.cjs");
const {
  prepareViewer,
  captureFrame,
  assertFrameVisible,
  startWebCodecsCapture,
  encodeWebCodecsBatch,
  finishWebCodecsCapture,
  cleanupWebCodecsCapture,
} = require("./spatial-viewer.cjs");

// Capture the original public viewer; no vendor SDK or signed Work is modified or bundled.
const workIdPattern = /^[a-f0-9]{64}$/;
const filePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,159}$/;
const vector = (value) =>
  Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
const distance = (a, b) => Math.hypot(...a.map((n, index) => n - b[index]));

let assetCache = new Map();
const statStamp = (s) => [s.ino, s.size, s.mtimeNs, s.ctimeNs].join("/");

async function checkedAsset(
  file,
  { bytes, sha256 },
  needContent,
  cache,
  message = "空间原始素材已变更，请重新导入 VR 链接",
  retry = true,
) {
  const key = path.resolve(file);
  try {
    const before = await fs.stat(key, { bigint: true });
    ensure(Number(before.size) === bytes, message);
    const stamp = statStamp(before);
    const cached = cache.get(key);
    const hit =
      cached?.stamp === stamp &&
      cached.bytes === bytes &&
      (sha256 === undefined || cached.sha256 === sha256);
    if (hit && !needContent) return stamp;

    // Bind the bytes to the open file, including across path replacement.
    const handle = await fs.open(key, "r");
    let content, opened, after;
    try {
      const stat = await handle.stat({ bigint: true });
      ensure(Number(stat.size) === bytes, message);
      opened = statStamp(stat);
      content = await handle.readFile();
      after = statStamp(await handle.stat({ bigint: true }));
    } finally {
      await handle.close();
    }
    const current = statStamp(await fs.stat(key, { bigint: true }));
    const stable = opened === after && after === current;
    ensure(content.length === bytes, message);
    const digest =
      hit && stable && stamp === opened ? cached.sha256 : hash(content);
    // Only source.json has no externally pinned digest. Its asset records are
    // checked against the authenticated work below, including on cache hits.
    ensure(sha256 === undefined || digest === sha256, message);
    // A path replacement can leave a valid old handle. Authenticate the
    // current path before publishing a stamp for it.
    if (!stable && retry) {
      cache.delete(key);
      return checkedAsset(
        key,
        { bytes, sha256 },
        needContent,
        cache,
        message,
        false,
      );
    }
    ensure(stable, message);
    if (cache === assetCache) {
      cache.delete(key);
      cache.set(key, { stamp: current, bytes, sha256: digest });
      if (cache.size > 2048) cache.delete(cache.keys().next().value);
    }
    return needContent ? { content, stamp: current, sha256: digest } : current;
  } catch (error) {
    cache.delete(key);
    throw error;
  }
}

async function readSpatialAsset(file, asset, cache = assetCache) {
  return (await checkedAsset(file, asset, true, cache)).content;
}
function verifySpatialAsset(file, asset, cache = assetCache) {
  return checkedAsset(file, asset, false, cache);
}

async function verifyWorks(runs, ownerDir, signal = poolLifetime.signal) {
  const cache = assetCache;
  const works = new Map();
  const spatialRoot = path.resolve(ownerDir, "spatial");
  for (const run of runs) {
    signal.throwIfAborted();
    const scene = run.scene || run;
    const spatial = scene.spatial;
    ensure(
      spatial &&
        typeof spatial.workId === "string" &&
        workIdPattern.test(spatial.workId) &&
        [spatial.panoIndex, spatial.targetPanoIndex].every(
          (point) =>
            Number.isSafeInteger(point) && point >= 0 && point <= 1000000,
        ),
      "缺少真实空间点位，请重新导入 VR 链接",
    );
    let saved = works.get(spatial.workId);
    if (!saved) {
      const directory = path.join(spatialRoot, spatial.workId);
      let canonicalDirectory;
      try {
        canonicalDirectory = await fs.realpath(directory);
      } catch (error) {
        if (error?.code === "ENOENT")
          throw Object.assign(
            new Error(
              "该房源的 VR 全景素材不完整或仍在获取中，请稍候或重新获取 VR 素材",
            ),
            { code: "ENOENT", cause: error },
          );
        throw error;
      }
      ensure(
        canonicalDirectory.startsWith(
          (await fs.realpath(spatialRoot)) + path.sep,
        ),
        "VR 素材目录异常，请重新获取 VR 素材",
      );
      let manifest;
      try {
        const file = path.join(directory, "work.json");
        ensure(
          (await fs.realpath(file)).startsWith(canonicalDirectory + path.sep),
          "VR 素材路径异常，请重新获取 VR 素材",
        );
        const { size } = await fs.stat(file);
        ensure(size <= 8 * 1024 * 1024, "空间模型数据过大");
        manifest = await checkedAsset(
          file,
          { bytes: size, sha256: spatial.workId },
          true,
          cache,
          "空间模型校验失败，请重新导入 VR 链接",
        );
      } catch (error) {
        if (error?.code === "ENOENT")
          throw Object.assign(
            new Error(
              "该房源的 VR 全景素材不完整或仍在获取中，请稍候或重新获取 VR 素材",
            ),
            { code: "ENOENT", cause: error },
          );
        throw error;
      }
      const work = JSON.parse(manifest.content.toString("utf8"));
      const assets = work._keagent?.assets;
      ensure(
        Array.isArray(assets) &&
          assets.length >= 13 &&
          assets.length <= maxSpatialAssets,
        "该房源的 VR 全景素材不完整，请重新获取 VR 素材",
      );
      const files = new Map([["work.json", path.join(directory, "work.json")]]);
      const assetsByFile = new Map();
      let total = 0;
      for (const asset of assets) {
        signal.throwIfAborted();
        ensure(
          filePattern.test(asset.file) &&
            !files.has(asset.file) &&
            workIdPattern.test(asset.sha256) &&
            Number.isSafeInteger(asset.bytes) &&
            asset.bytes > 0 &&
            asset.bytes <= maxSpatialAssetBytes,
          "该房源的 VR 全景素材校验异常，请重新获取 VR 素材",
        );
        const file = path.join(directory, asset.file);
        ensure(
          (await fs.realpath(file)).startsWith(canonicalDirectory + path.sep),
          "VR 素材路径异常，请重新获取 VR 素材",
        );
        total += asset.bytes;
        ensure(
          total <= maxSpatialBytes,
          "VR 素材体积超过限制，请重新获取 VR 素材",
        );
        const stamp = await verifySpatialAsset(file, asset, cache);
        files.set(asset.file, file);
        assetsByFile.set(asset.file, { ...asset, stamp });
      }
      ensure(
        files.has(work.model?.file_url) &&
          work.model.material_textures?.every((file) => files.has(file)),
        "该房源的 VR 画面素材缺失，请重新获取 VR 素材",
      );
      ensure(
        Array.isArray(work.observers),
        "该房源的 VR 拍摄点数据缺失，请重新获取 VR 素材",
      );
      const provenanceFile = path.join(directory, "source.json");
      ensure(
        (await fs.realpath(provenanceFile)).startsWith(
          canonicalDirectory + path.sep,
        ),
        "空间来源记录路径无效",
      );
      const record = await checkedAsset(
        provenanceFile,
        { bytes: (await fs.stat(provenanceFile)).size },
        true,
        cache,
        "空间来源记录已变更，请重新导入 VR 链接",
      );
      const provenance = JSON.parse(record.content.toString("utf8"));
      ensure(
        provenance.schemaVersion === 1 &&
          provenance.workId === spatial.workId &&
          provenance.workCode === work.code &&
          Array.isArray(provenance.assets) &&
          provenance.assets.length === assets.length,
        "空间来源记录不匹配，请重新导入 VR 链接",
      );
      const source = sourceURL(provenance.source).href;
      const urls = new Map();
      for (const asset of assets) {
        const origin = provenance.assets.find(
          (item) => item.file === asset.file,
        );
        ensure(
          origin &&
            origin.sha256 === asset.sha256 &&
            origin.bytes === asset.bytes,
          "空间原始文件来源不匹配",
        );
        urls.set(asset.file, sourceURL(origin.source, true).href);
      }
      const faces = ["right", "left", "up", "down", "front", "back"];
      const expected = {
        code: work.code,
        observers: work.observers,
        modelURL: urls.get(work.model.file_url),
        textureURLs: work.model.material_textures.map((file) => urls.get(file)),
        panoramas: work.panorama.list.map((pano) => ({
          index: pano.index,
          ...Object.fromEntries(
            faces.map((face) => [face, urls.get(pano[face])]),
          ),
        })),
      };
      saved = {
        directory,
        work,
        files,
        assetsByFile,
        urls,
        source,
        expected,
        manifestStamp: manifest.stamp,
        provenanceStamp: record.stamp,
        provenanceHash: record.sha256,
      };
      works.set(spatial.workId, saved);
    }
    ensure(
      saved.work._keagent?.schemaVersion === 1 &&
        Array.isArray(saved.work._keagent.panoramas) &&
        saved.work._keagent.panoramas.some(
          (p) => p.index === spatial.panoIndex && p.asset === scene.asset,
        ),
      "全景图片与空间点位不匹配，请重新选择素材",
    );
    const from = saved.work.observers.find(
      (point) => point.index === spatial.panoIndex,
    );
    const to = saved.work.observers.find(
      (point) => point.index === spatial.targetPanoIndex,
    );
    ensure(
      from &&
        to &&
        vector(from.position) &&
        vector(to.position) &&
        from.accessible_nodes?.includes(to.index) &&
        distance(from.position, to.position) > 0.05,
      "所选空间点位之间没有可用的真实移动路径",
    );
    ensure(Number.isFinite(scene.yaw), "空间镜头朝向无效");
  }
  return works;
}

function shotOptions(run, config) {
  ensure(
    Number.isInteger(run.frames) &&
      run.frames >= 2 &&
      Number.isInteger(run.fps) &&
      run.fps >= 1 &&
      run.fps <= 60 &&
      run.frames / run.fps <= 60,
    "空间镜头时长或帧率无效",
  );
  const portrait = config.aspectRatio === "9:16";
  const shortSide = config.resolution === "1080p" ? 1080 : 720;
  const longSide = (shortSide / 9) * 16;
  const [width, height] = portrait
    ? [shortSide, longSide]
    : [longSide, shortSide];
  const hFov = portrait ? 84 : 100;
  return {
    workId: run.scene.spatial.workId,
    from: run.scene.spatial.panoIndex,
    to: run.scene.spatial.targetPanoIndex,
    yaw: run.scene.yaw,
    frames: run.frames,
    fps: run.fps,
    width,
    height,
    vFov:
      (2 *
        Math.atan((Math.tan((hFov * Math.PI) / 360) * height) / width) *
        180) /
      Math.PI,
  };
}

async function validClip(file, shot, signal) {
  if (!(await media.exists(file))) return false;
  const info = await media.probe(file, path.dirname(file), signal);
  return (
    info.streams.some(
      (stream) =>
        stream.codec_type === "video" &&
        stream.width === shot.width &&
        stream.height === shot.height &&
        Number(stream.nb_frames) === shot.frames,
    ) && Math.abs(Number(info.format.duration) - shot.frames / shot.fps) < 0.1
  );
}

// Reuse a verified local camera take from a previous render of this property.
async function cachedRouteClips(dir, scene, aspectRatio) {
  const cache = path.join(dir, "cache");
  const names = await fs.readdir(cache).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const clips = [];
  for (const name of names.filter((name) =>
    /^spatial-[a-f0-9]{64}\.mp4\.json$/.test(name),
  )) {
    try {
      const { shot } = JSON.parse(
        await fs.readFile(path.join(cache, name), "utf8"),
      );
      if (
        shot.workId !== scene.spatial.workId ||
        shot.from !== scene.spatial.panoIndex ||
        !scene.spatial.targets.some((t) => t.index === shot.to) ||
        shot.width < shot.height !== (aspectRatio === "9:16")
      )
        continue;
      const file =
        "spatial-" + hash(["spatial-fly-v4-model-geometry", shot]) + ".mp4";
      if (
        name === file + ".json" &&
        (await media.exists(path.join(cache, file)))
      )
        clips.push({ target: shot.to, yaw: shot.yaw, file });
    } catch {
      /* Interrupted cache writes can be regenerated during rendering. */
    }
  }
  return clips;
}

async function bounded(promise, milliseconds, message, signal) {
  let timer, abort;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        if (signal) {
          abort = () => reject(signal.reason);
          if (signal.aborted) return abort();
          signal.addEventListener("abort", abort, { once: true });
        }
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
}

function isSpatialWebCodecsEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(env.KEAGENT_SPATIAL_WEBCODECS?.trim());
}

async function withFfmpeg(args, signal, produce) {
  signal.throwIfAborted();
  const child = spawn(process.env.FFMPEG_PATH || "ffmpeg", args, {
    signal,
    windowsHide: true,
    stdio: ["pipe", "ignore", "pipe"],
  });
  let errorText = "";
  child.stderr.on("data", (data) => {
    errorText = (errorText + data.toString()).slice(-4000);
  });
  const done = new Promise((resolve, reject) => {
    let processError;
    child.once("error", (error) => {
      processError = error;
    });
    child.stdin.on("error", () => {}); // write callbacks and close report the failure.
    child.once("close", (code) => {
      if (processError) return reject(processError);
      if (code === 0) return resolve();
      const diskFull = /No space left|ENOSPC/i.test(errorText);
      reject(
        Object.assign(
          new Error(
            diskFull
              ? "电脑磁盘空间不足，请清理空间后重试"
              : "视频合成失败，请稍后重试；如多次失败请检查 VR 素材是否完整",
          ),
          {
            code,
            diagnosticDetail: diskFull ? "ENOSPC" : "encoder_failed",
            technicalDetail: `spatial ffmpeg exited (${code}): ${errorText}`,
          },
        ),
      );
    });
  });
  void done.catch(() => {});
  const write = (bytes) =>
    new Promise((resolve, reject) =>
      child.stdin.write(bytes, (error) => (error ? reject(error) : resolve())),
    );
  try {
    const result = await produce(write);
    child.stdin.end();
    await done;
    return result;
  } catch (error) {
    child.stdin.destroy();
    const brokenPipe = ["EPIPE", "EOF", "ERR_STREAM_DESTROYED"].includes(
      error.code,
    );
    if (!brokenPipe) child.kill();
    const failure = await done.catch((reason) => reason);
    signal.throwIfAborted();
    if (failure && (brokenPipe || failure.diagnosticDetail === "ENOSPC"))
      throw failure;
    throw error;
  }
}

function encode(window, file, shot, signal, onFrame) {
  return withFfmpeg(
    [
      "-v",
      "error",
      "-y",
      "-f",
      "rawvideo",
      "-pixel_format",
      "rgba",
      "-video_size",
      `${shot.width}x${shot.height}`,
      "-framerate",
      String(shot.fps),
      "-i",
      "pipe:0",
      "-an",
      "-frames:v",
      String(shot.frames),
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-crf",
      "21",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      file,
    ],
    signal,
    async (write) => {
      const positions = [];
      for (let index = 0; index < shot.frames; index++) {
        signal.throwIfAborted();
        const frame = await bounded(
          window.webContents.executeJavaScript(
            `(${captureFrame.toString()})(${index})`,
          ),
          60000,
          "空间画面渲染超时，请检查显卡或重试任务",
          signal,
        );
        const pixels = Buffer.from(frame.pixels);
        ensure(
          pixels.length === shot.width * shot.height * 4 &&
            vector(frame.position),
          "空间视频帧无效",
        );
        if (
          index === 0 ||
          index === Math.floor(shot.frames / 2) ||
          index === shot.frames - 1
        ) {
          assertFrameVisible(pixels);
          positions.push(frame.position);
        }
        await write(pixels);
        onFrame(index + 1);
      }
      return positions;
    },
  );
}

async function encodeWithWebCodecs(
  window,
  file,
  shot,
  signal,
  onFrame,
  options = {},
) {
  const page = async (fn, args = "") => {
    signal.throwIfAborted();
    try {
      // Chromium can drop DOMException names crossing executeJavaScript.
      const result = await bounded(
        window.webContents.executeJavaScript(`(${fn})(${args}).catch(error => ({
          spatialError: { name: error.name, code: error.code, message: String(error.message || error) }
        }))`),
        60000,
        "空间视频编码超时",
        signal,
      );
      if (result.spatialError)
        throw Object.assign(
          new Error(result.spatialError.message),
          result.spatialError,
        );
      return result;
    } catch (error) {
      signal.throwIfAborted();
      if (
        error.name === "AbortError" ||
        error.code === "ENOSPC" ||
        /空白画面|AbortError|ENOSPC|磁盘空间不足/i.test(error.message)
      )
        throw error;
      throw Object.assign(new Error(error.message, { cause: error }), {
        code: "SPATIAL_WEBCODECS_FAILED",
      });
    }
  };
  try {
    const mode = await page(
      startWebCodecsCapture,
      `${JSON.stringify(options)}, ${captureFrame}, ${assertFrameVisible}`,
    );
    if (!mode.supported) return null;
    return await withFfmpeg(
      [
        "-v",
        "error",
        "-y",
        "-f",
        "h264",
        "-r",
        String(shot.fps),
        "-i",
        "pipe:0",
        "-an",
        "-c:v",
        "copy",
        "-frames:v",
        String(shot.frames),
        "-video_track_timescale",
        String(shot.fps * 512),
        "-movflags",
        "+faststart",
        file,
      ],
      signal,
      async (write) => {
        let doneFrames = 0;
        while (doneFrames < shot.frames) {
          const count = Math.min(24, shot.frames - doneFrames);
          const batch = await page(encodeWebCodecsBatch, String(count));
          signal.throwIfAborted();
          ensure(batch.doneFrames === doneFrames + count, "空间视频帧顺序无效");
          if (batch.bytes.byteLength) await write(batch.bytes);
          doneFrames = batch.doneFrames;
          onFrame(doneFrames);
        }
        const last = await page(finishWebCodecsCapture);
        signal.throwIfAborted();
        if (last.bytes.byteLength) await write(last.bytes);
        return last.positions;
      },
    );
  } finally {
    if (!window.isDestroyed())
      await bounded(
        window.webContents.executeJavaScript(`(${cleanupWebCodecsCapture})()`),
        5000,
        "空间编码器清理超时",
      ).catch(() => {});
  }
}

// A failed batch may already have advanced the viewer. Revalidate and rewind
// the actual camera before allowing the legacy encoder to request frame zero.
async function captureShot(window, file, shot, signal, onFrame, prepare) {
  await prepare();
  if (isSpatialWebCodecsEnabled()) {
    try {
      const positions = await encodeWithWebCodecs(
        window,
        file,
        shot,
        signal,
        onFrame,
      );
      if (positions) return positions;
    } catch (error) {
      signal.throwIfAborted();
      if (error.code !== "SPATIAL_WEBCODECS_FAILED") throw error;
      await prepare();
    }
  }
  signal.throwIfAborted();
  return module.exports.encode(window, file, shot, signal, onFrame);
}

function freezeAssets(works) {
  const frozenAssets = new Map();
  for (const saved of works.values()) {
    for (const [file, source] of saved.urls) {
      const url = new URL(source);
      const asset = saved.assetsByFile.get(file);
      for (const hostname of [
        "vr-public.realsee-cdn.cn",
        "vr-image-1.realsee-cdn.cn",
        "vr-image-2.realsee-cdn.cn",
        "vr-image-3.realsee-cdn.cn",
      ]) {
        const key = `https://${hostname}${url.pathname}`;
        const previous = frozenAssets.get(key);
        ensure(
          !previous || previous.sha256 === asset.sha256,
          "空间源图链接存在冲突，请重新导入 VR 链接",
        );
        frozenAssets.set(key, {
          ...asset,
          filePath: saved.files.get(file),
          sourceKey: url.origin + url.pathname,
        });
      }
    }
  }
  return frozenAssets;
}

let idleViewer;
let poolLifetime = new AbortController();
const viewers = new Set();
const spatialWindows = new WeakSet();
const gpuWorkerPreload = path.resolve(__dirname, "../panorama/gpu-preload.cjs");

function destroyViewer(entry, reason) {
  if (!entry || !viewers.delete(entry)) return;
  if (entry === idleViewer) idleViewer = undefined;
  clearTimeout(entry.timer);
  entry.controller.abort(reason);
  entry.unwatch?.();
  try {
    if (entry.window && !entry.window.isDestroyed()) entry.window.destroy();
  } finally {
    if (entry.handled) entry.session.protocol.unhandle("https");
  }
}

function disposeSpatialPool() {
  const oldLifetime = poolLifetime;
  poolLifetime = new AbortController();
  assetCache.clear();
  assetCache = new Map();
  oldLifetime.abort();
  for (const entry of viewers) destroyViewer(entry);
}

function watchViewer(entry, { app, BrowserWindow }) {
  const win = entry.window;
  const destroy = () =>
    destroyViewer(entry, new Error("空间查看器已关闭或无响应，请重试"));
  const watched = new Map();
  const watch = (_, other) => {
    if (other === win || other.isDestroyed() || watched.has(other)) return;
    const closed = () => {
      watched.delete(other);
      if (spatialWindows.has(other)) return;
      if (
        BrowserWindow.getAllWindows().every(
          (w) =>
            w === other ||
            w.isDestroyed() ||
            spatialWindows.has(w) ||
            w.webContents?.getLastWebPreferences?.()?.preload ===
              gpuWorkerPreload,
        )
      )
        destroy();
    };
    watched.set(other, closed);
    other.once("closed", closed);
  };
  for (const other of BrowserWindow.getAllWindows()) watch(null, other);
  app.on("browser-window-created", watch);
  app.on("before-quit", disposeSpatialPool);
  win.webContents.once("render-process-gone", destroy);
  win.once("unresponsive", destroy);
  win.once("closed", destroy);
  entry.unwatch = () => {
    app.off("before-quit", disposeSpatialPool);
    app.off("browser-window-created", watch);
    for (const [other, closed] of watched) other.off("closed", closed);
    watched.clear();
  };
}

function createViewer(electron, ownerDir, works, frozenAssets, shot) {
  const { session, BrowserWindow } = electron;
  const cache = assetCache;
  const isolated = session.fromPartition(`spatial-${randomUUID()}`, {
    cache: false,
  });
  isolated.setPermissionRequestHandler((_webContents, _permission, callback) =>
    callback(false),
  );
  isolated.setPermissionCheckHandler(() => false);
  const allowedHosts = new Set(
    [...works.values()].map((work) => new URL(work.source).hostname),
  );
  allowedHosts.add("vr-static.realsee-cdn.cn");
  allowedHosts.add("vr-public.realsee-cdn.cn");
  for (const index of [1, 2, 3])
    allowedHosts.add(`vr-image-${index}.realsee-cdn.cn`);
  const replayedAssets = new Set();
  const saved = works.get(shot.workId);
  const entry = {
    session: isolated,
    ownerDir,
    workId: shot.workId,
    source: saved.source,
    provenanceHash: saved.provenanceHash,
    manifestStamp: saved.manifestStamp,
    provenanceStamp: saved.provenanceStamp,
    frozenAssets,
    replayedAssets,
    controller: new AbortController(),
  };
  viewers.add(entry);
  try {
    isolated.webRequest.onBeforeRequest((details, callback) => {
      const url = new URL(details.url);
      callback({
        cancel:
          url.protocol !== "blob:" &&
          !(
            url.protocol === "https:" &&
            !url.username &&
            !url.password &&
            !url.port &&
            allowedHosts.has(url.hostname)
          ),
      });
    });
    // The original viewer receives the exact verified image/model bytes at their original URLs.
    // All other permitted requests stay in this isolated session; no application files are exposed.
    isolated.protocol.handle("https", async (request) => {
      const url = new URL(request.url);
      if (
        !allowedHosts.has(url.hostname) ||
        url.username ||
        url.password ||
        url.port
      )
        return new Response(null, { status: 403 });
      const asset = frozenAssets.get(url.origin + url.pathname);
      if (asset) {
        const bytes = await readSpatialAsset(asset.filePath, asset, cache);
        replayedAssets.add(asset.sourceKey);
        const type =
          {
            ".avif": "image/avif",
            ".jpg": "image/jpeg",
            ".jpeg": "image/jpeg",
            ".png": "image/png",
            ".webp": "image/webp",
          }[path.extname(asset.file)] || "application/octet-stream";
        return new Response(bytes, {
          headers: {
            "Content-Type": type,
            "Access-Control-Allow-Origin": "*",
            "Cache-Control": "no-store",
          },
        });
      }
      if (/\/images\/cube_|\/materials\/|\.at3d$/i.test(url.pathname))
        return new Response(null, { status: 404 });
      return isolated.fetch(request, { bypassCustomProtocolHandlers: true });
    });
    entry.handled = true;
    const window = (entry.window = new BrowserWindow({
      show: false,
      width: shot.width,
      height: shot.height,
      webPreferences: {
        session: isolated,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
      },
    }));
    spatialWindows.add(window);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event, url) => {
      if (url !== entry.loadedSource) event.preventDefault();
    });
    window.webContents.on("will-redirect", (event) => event.preventDefault());
    watchViewer(entry, electron);
    return entry;
  } catch (error) {
    destroyViewer(entry);
    throw error;
  }
}

function matchesViewer(entry, ownerDir, works, frozenAssets) {
  const saved = works.get(entry.workId);
  return (
    works.size === 1 &&
    entry.ownerDir === ownerDir &&
    saved?.source === entry.source &&
    entry.provenanceHash === saved.provenanceHash &&
    entry.manifestStamp === saved.manifestStamp &&
    entry.provenanceStamp === saved.provenanceStamp &&
    !entry.window.isDestroyed() &&
    !entry.window.webContents.isCrashed() &&
    frozenAssets.size === entry.frozenAssets.size &&
    [...frozenAssets].every(([url, asset]) => {
      const old = entry.frozenAssets.get(url);
      return (
        old?.sha256 === asset.sha256 &&
        old.bytes === asset.bytes &&
        old.filePath === asset.filePath &&
        old.stamp === asset.stamp &&
        old.sourceKey === asset.sourceKey
      );
    })
  );
}

async function renderRuns(
  runs,
  ownerDir,
  config,
  signal,
  onProgress = () => {},
  options = {},
) {
  ownerDir = path.resolve(ownerDir);
  const lifetime = AbortSignal.any([
    signal,
    poolLifetime.signal,
    AbortSignal.timeout(20 * 60 * 1000),
  ]);
  signal = lifetime;
  let entry = idleViewer;
  idleViewer = undefined;
  if (entry) clearTimeout(entry.timer);
  const abort = () => destroyViewer(entry);
  lifetime.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    const works = await verifyWorks(runs, ownerDir, lifetime);
    const shots = runs.map((run) => shotOptions(run, config));
    const frozenAssets = freezeAssets(works);
    signal.throwIfAborted();
    if (entry) {
      entry.controller.signal.throwIfAborted();
      if (matchesViewer(entry, ownerDir, works, frozenAssets)) {
        signal = AbortSignal.any([lifetime, entry.controller.signal]);
      } else {
        destroyViewer(entry);
        entry = undefined;
      }
    }
    const results = [];
    const totalFrames = shots.reduce((sum, shot) => sum + shot.frames, 0);
    let completedFrames = 0;
    await fs.mkdir(path.join(ownerDir, "cache"), { recursive: true });
    for (const shot of shots) {
      signal.throwIfAborted();
      const key = hash(["spatial-fly-v4-model-geometry", shot]);
      const file = path.join(ownerDir, "cache", `spatial-${key}.mp4`);
      const saved = works.get(shot.workId);
      const work = saved.work;
      const from = work.observers.find((point) => point.index === shot.from);
      const to = work.observers.find((point) => point.index === shot.to);
      const spatial = {
        workId: shot.workId,
        from: shot.from,
        to: shot.to,
        distanceMetres: distance(from.position, to.position),
      };
      if (!(await validClip(file, shot, signal))) {
        signal.throwIfAborted();
        const temp = file + `.${randomUUID()}.part.mp4`;
        try {
          if (!entry) {
            entry = createViewer(
              options.electron || require("electron"),
              ownerDir,
              works,
              frozenAssets,
              shot,
            );
            signal = AbortSignal.any([signal, entry.controller.signal]);
          }
          const { window, replayedAssets } = entry;
          window.setContentSize(shot.width, shot.height);
          if (entry.loadedSource !== saved.source) {
            replayedAssets.clear();
            entry.loadedSource = saved.source;
            await bounded(
              window.loadURL(saved.source),
              60000,
              "原始 VR 查看器加载超时，请检查网络",
              signal,
            );
          }
          const prepare = async () => {
            const initialized = await bounded(
              window.webContents.executeJavaScript(
                `(${prepareViewer.toString()})(${JSON.stringify(shot)},${JSON.stringify(saved.expected)})`,
              ),
              90000,
              "空间模型加载超时，请检查网络或重新导入 VR 链接",
              signal,
            );
            ensure(
              Math.abs(initialized.fov - shot.vFov) < 0.05,
              "原始 VR 查看器没有应用所选视角",
            );
            const requiredFiles = [
              work.model.file_url,
              ...work.model.material_textures,
            ];
            for (const index of [shot.from, shot.to]) {
              const pano = work.panorama.list.find(
                (point) => point.index === index,
              );
              for (const face of [
                "right",
                "left",
                "up",
                "down",
                "front",
                "back",
              ])
                requiredFiles.push(pano[face]);
            }
            ensure(
              requiredFiles.every((file) => {
                const url = new URL(saved.urls.get(file));
                return replayedAssets.has(url.origin + url.pathname);
              }),
              "原始查看器未完整加载已核验的模型与全景图片",
            );
          };
          let reportedFrames = 0;
          const positions = await captureShot(
            window,
            temp,
            shot,
            signal,
            (count) => {
              if (count <= reportedFrames) return;
              reportedFrames = count;
              onProgress((completedFrames + count) / totalFrames);
            },
            prepare,
          );
          ensure(
            positions.length === (shot.frames === 2 ? 2 : 3) &&
              positions.every(vector) &&
              distance(positions[0], from.position) < 0.02 &&
              distance(positions.at(-1), to.position) < 0.02,
            "空间镜头没有完成真实位置移动",
          );
          ensure(
            await validClip(temp, shot, signal),
            "空间镜头尺寸、帧数或时长校验失败",
          );
          await fs.rename(temp, file);
          await fs.writeFile(
            file + ".json",
            JSON.stringify({ shot, spatial, positions }, null, 2),
          );
        } finally {
          await fs.rm(temp, { force: true });
        }
      }
      results.push({ file, spatial });
      completedFrames += shot.frames;
      if (totalFrames > 0)
        onProgress(Math.max(0, Math.min(1, completedFrames / totalFrames)));
    }
    signal.throwIfAborted();
    if (entry && works.size === 1) {
      destroyViewer(idleViewer);
      idleViewer = entry;
      const returned = entry;
      entry.timer = setTimeout(
        () => destroyViewer(returned),
        options.idleTtlMs ?? 3 * 60 * 1000,
      );
      entry.timer.unref?.();
      entry = undefined;
    }
    return results;
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    lifetime.removeEventListener("abort", abort);
    destroyViewer(entry);
  }
}

module.exports = {
  disposeSpatialPool,
  isSpatialWebCodecsEnabled,
  encodeWithWebCodecs,
  encode,
  validClip,
  cachedRouteClips,
  renderRuns,
  verifyWorks,
  shotOptions,
  assertFrameVisible,
};
