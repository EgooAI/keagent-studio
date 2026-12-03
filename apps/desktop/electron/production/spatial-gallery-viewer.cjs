const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { sourceURL } = require("./spatial-download.cjs");

// Read only the image URLs exposed by the running public viewer.
function viewerGallery() {
  const instances = Object.values(window.__FIVE_DEBUG__?.instances || {});
  const works = [
    ...new Set(
      instances
        .map((instance) => instance.work)
        .filter((work) => work?.observers?.length),
    ),
  ];
  if (works.length !== 1) return null;
  const work = works[0];
  const list = work.observers.slice(0, 200).map((observer, index) => {
    const row = { index: observer.panoIndex ?? index };
    for (const face of ["right", "left", "up", "down", "front", "back"]) {
      const image = observer.images?.[face];
      if (!image) continue;
      try {
        const url = work.getURL(image);
        if (typeof url === "string" && url.length <= 4096) row[face] = url;
      } catch {}
    }
    return row;
  });
  return list.some((p) => Object.keys(p).length > 1)
    ? { panorama: { list } }
    : null;
}

async function readViewerGallery(source, signal) {
  signal.throwIfAborted();
  const { BrowserWindow, session } = require("electron");
  const isolated = session.fromPartition("vr-gallery-" + randomUUID(), {
    cache: false,
  });
  isolated.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.on("will-download", (event) => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, cb) => {
    let allowed = false;
    try {
      const u = new URL(details.url);
      if (details.resourceType === "mainFrame")
        allowed = sourceURL(u.href).href === source;
      else
        allowed =
          u.protocol === "https:" &&
          !u.port &&
          !u.username &&
          !u.password &&
          (u.hostname === new URL(source).hostname ||
            [
              "vr-static.realsee-cdn.cn",
              "vr-public.realsee-cdn.cn",
              "vr-image-1.realsee-cdn.cn",
              "vr-image-2.realsee-cdn.cn",
              "vr-image-3.realsee-cdn.cn",
            ].includes(u.hostname));
    } catch {}
    cb({ cancel: !allowed });
  });
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      session: isolated,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  const stop = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  const attempt = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
  attempt.addEventListener("abort", stop, { once: true });
  let best,
    bestCount = 0;
  try {
    await win.loadURL(source);
    while (!attempt.aborted) {
      const result = await win.webContents.executeJavaScript(
        `(${viewerGallery.toString()})()`,
      );
      if (result) {
        const count = result.panorama.list.reduce(
          (n, row) => n + Object.keys(row).length - 1,
          0,
        );
        if (count === result.panorama.list.length * 6) return result;
        if (count > bestCount) {
          best = result;
          bestCount = count;
        }
      }
      await delay(400, undefined, { signal: attempt });
    }
  } catch {
    signal.throwIfAborted();
  } finally {
    attempt.removeEventListener("abort", stop);
    stop();
  }
  signal.throwIfAborted();
  if (best) return best;
  throw new Error(
    "已尝试读取页面和公开查看器，仍未取得可下载的全景原图，请确认房源仍可公开看房",
  );
}

module.exports = { readViewerGallery, viewerGallery };
