require("./stdio.cjs");
const {
  app,
  BrowserWindow,
  ipcMain,
  protocol,
  net,
  dialog,
  Menu,
  Tray,
  screen,
  shell,
} = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { previewMediaResponse } = require("./media-protocol.cjs");
const sentry = require("./sentry.cjs");
const {
  loadWorkspace,
  watchRenderer,
  editMenu,
  drainTasks,
  externalHttpUrl,
} = require("./window-interactions.cjs");
const productName = "温度家";
const devPort = Number(
  (!app.isPackaged && app.commandLine.getSwitchValue("keagent-dev-port")) ||
    5173,
);
if (!Number.isInteger(devPort) || devPort < 1024 || devPort > 65535)
  throw new Error("Invalid desktop development port");
const devOrigin = `http://127.0.0.1:${devPort}`;
if (devPort !== 5173) {
  const profile = path.join(
    app.getPath("appData"),
    `KeAgent Studio Dev ${devPort}`,
  );
  fs.mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
}
// One main process owns this userData's browser coordination and recovery journals.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}
let mainWindow;
let tray;
let closingForQuit = false;
let trayNoticeShown = false;
let updates;
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  if (mainWindow.webContents.isCrashed()) mainWindow.webContents.reload();
}
app.on("second-instance", showMainWindow);
app.on("activate", showMainWindow);
app.on("before-quit", () => {
  closingForQuit = true;
});
let releaseOrigin;
let releaseConfig = null;
const bundledMedia = [];
const desktopVersion = app.isPackaged
  ? app.getVersion()
  : require("../../../package.json").version;
if (!app.isPackaged) {
  const envFile = path.resolve(__dirname, "../../../.env.local");
  if (fs.existsSync(envFile)) {
    const values = require("node:util").parseEnv(
      fs.readFileSync(envFile, "utf8"),
    );
    for (const key of [
      "CONTROL_API_URL",
      "GO_API_URL",
      "FFMPEG_PATH",
      "FFPROBE_PATH",
      "FRAMECRAFT_ENGINE_PATH",
      "FRAMECRAFT_PYTHON_PATH",
      "FRAMECRAFT_APP_PATH",
      "FRAMECRAFT_VIDEO_ENCODER",
      "KEAGENT_SENTRY_DSN",
      "KEAGENT_SENTRY_ENABLE_DEV",
      "KEAGENT_SENTRY_ENVIRONMENT",
      "KEAGENT_SENTRY_TRACES_SAMPLE_RATE",
      "KEAGENT_SENTRY_DISABLED",
      "KEAGENT_SENTRY_DEBUG",
    ])
      if (process.env[key] === undefined && values[key] !== undefined)
        process.env[key] = values[key];
  }
} else {
  const releaseFile = path.join(app.getAppPath(), "desktop-release.json");
  if (fs.existsSync(releaseFile)) {
    try {
      releaseConfig = JSON.parse(fs.readFileSync(releaseFile, "utf8"));
    } catch {}
  }
}
const sentryInit = sentry.initMainSentry({
  isPackaged: app.isPackaged,
  version: desktopVersion,
  releaseConfig,
  argv: process.argv,
});
ipcMain.on("keagent-sentry:config", (event) => {
  event.returnValue = {
    enabled: Boolean(sentryInit.enabled),
    tracesSampleRate: sentryInit.config?.tracesSampleRate ?? 0.08,
  };
});
app.on("child-process-gone", (_event, details) => {
  sentry.captureChildProcessGone(details);
});
if (app.isPackaged) {
  const releaseFile = path.join(app.getAppPath(), "desktop-release.json");
  if (fs.existsSync(releaseFile)) {
    try {
      const { publicOrigin } =
        releaseConfig || JSON.parse(fs.readFileSync(releaseFile, "utf8"));
      const url = new URL(publicOrigin);
      if (url.protocol !== "https:" || url.href !== `${url.origin}/`)
        throw new Error("Expected a single HTTPS origin");
      releaseOrigin = url.origin;
    } catch (cause) {
      const err = new Error("安装包服务器地址配置无效", { cause });
      sentry.captureDesktopException(err, {
        component: "startup",
        stage: "bootstrap",
      });
      throw err;
    }
    process.env.CONTROL_API_URL ||= releaseOrigin;
    process.env.GO_API_URL ||= releaseOrigin;
    for (const [variable, binary] of [
      ["FFMPEG_PATH", "ffmpeg"],
      ["FFPROBE_PATH", "ffprobe"],
    ]) {
      const file = path.join(
        process.resourcesPath,
        "media-tools",
        binary + (process.platform === "win32" ? ".exe" : ""),
      );
      if (!fs.existsSync(file)) {
        const err = new Error(`安装包缺少媒体工具 ${binary}`);
        sentry.captureDesktopException(err, {
          component: "startup",
          stage: "bootstrap",
          extra: { binary },
        });
        throw err;
      }
      bundledMedia.push(file);
      process.env[variable] ||= file;
    }
    const bundledFrameCraft = path.join(
      process.resourcesPath,
      "framecraft-engine",
      process.platform === "win32"
        ? "framecraft-engine.exe"
        : "framecraft-engine",
    );
    if (fs.existsSync(bundledFrameCraft)) {
      process.env.FRAMECRAFT_ENGINE_PATH ||= bundledFrameCraft;
    } else {
      sentry.captureDesktopException(
        new Error("安装包缺少 FrameCraft 视频引擎"),
        { component: "startup", stage: "bootstrap" },
      );
    }
  }
}
protocol.registerSchemesAsPrivileged([
  {
    scheme: "keagent",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

let publishing;
let identity;
function returnWindowSetup(window) {
  const routes = {
    getAsset: "/v1/media-assets/get",
    getArtifact: "/v1/artifacts/get",
    getHandoff: "/v1/artifact-handoffs/get",
    registerAsset: "/v1/media-assets/register",
    createArtifact: "/v1/artifacts/create",
    createHandoff: "/v1/artifact-handoffs/create",
    reportAvailability: "/v1/media-assets/availability",
  };
  const exchange = Object.fromEntries(
    Object.entries(routes).map(([name, route]) => [
      name,
      (input) =>
        identity.businessRequest(
          route,
          ["getAsset", "getArtifact", "getHandoff"].includes(name)
            ? { id: input }
            : input,
        ),
    ]),
  );
  const artifactMedia =
    require("./artifact-media/dist/runtime.cjs").registerArtifactMedia(
      window,
      {
        identity: () => identity.publishingIdentity(),
        exchange,
        producer: (jobId) => identity.completedArtifactOutput(jobId),
      },
      devOrigin,
    );
  identity.setCloudMediaBinder(async (taskId, dir, files, assertCurrent) => {
    const expected = await identity.publishingIdentity();
    const assets = {};
    for (const file of files) {
      assertCurrent();
      const kind = file.path.endsWith(".mp4")
        ? "video"
        : file.path.endsWith(".jpg")
          ? "cover"
          : "subtitle";
      const key = require("node:crypto")
        .createHash("sha256")
        .update(
          JSON.stringify([
            "cloud-copy",
            expected.deviceId,
            taskId,
            kind,
            file.hash,
          ]),
        )
        .digest("hex");
      const local = await artifactMedia.registry.ingest(
        key,
        path.join(dir, file.path),
        kind,
      );
      await artifactMedia.registry.assertIdentity(expected);
      if (local.metadata.sha256 !== file.hash) throw Error("本机成片校验失败");
      const copy = await exchange.registerAsset({
        requestKey: key,
        fileToken: local.fileToken,
        ...local.metadata,
      });
      await artifactMedia.registry.bind(copy);
      assets[kind] = copy.id;
    }
    assertCurrent();
    return identity.businessRequest("/v1/library/bind", {
      kind: "film",
      id: taskId,
      manifest: { data: assets },
    });
  });
  identity.setArchiveOutput((output, expected) =>
    artifactMedia.service.register(output, expected),
  );
  publishing = require("./publishing/dist/runtime.cjs").registerPublishing(
    window,
    {
      renderBusy: () => identity.renderBusy,
      updateClosing: () => updates?.state().phase === "closing",
      identity: () => identity.publishingIdentity(),
      previewIdentity: () => identity.previewIdentity(),
      operation: (...args) => identity.platformAction(...args),
      diagnostic: (...args) => identity.publishDiagnostic(...args),
      request: (route, input) => identity.businessRequest(route, input),
      exchange,
      resolver: artifactMedia.registry,
    },
    devOrigin,
  );
  identity.onInvalidated(() => publishing.stop());
  const enabled =
    releaseOrigin &&
    ["win32-x64", "darwin-arm64"].includes(
      process.platform + "-" + process.arch,
    );
  const updater = enabled ? require("./updater-runtime.cjs") : undefined;
  let lastUpdatePhase;
  updates = require("./updates.cjs").createUpdates({
    version: app.isPackaged
      ? app.getVersion()
      : require("../../../package.json").version,
    updater,
    busy: () => publishing.updateBusy || identity.updateBusy,
    closeWindow: () => {
      closingForQuit = true;
      window.close();
    },
    changed: () => {
      const phase = updates?.state().phase;
      if (phase && phase !== lastUpdatePhase)
        identity.lifecycle(
          "update_" + phase,
          phase === "error" ? "failed" : "observed",
        );
      lastUpdatePhase = phase;
      if (!window.isDestroyed()) window.webContents.send("updates:changed");
    },
    onError: (error, detail) => {
      sentry.captureDesktopException(error, {
        component: "updater",
        stage: "update",
        extra: detail,
      });
    },
  });
  function assertWindowRequest(event) {
    const frame = event.senderFrame;
    const url = new URL(frame?.url || "about:blank");
    const trusted =
      app.isPackaged || process.argv.includes("--built")
        ? url.protocol === "keagent:" && url.host === "app"
        : url.origin === devOrigin;
    if (
      event.sender !== window.webContents ||
      frame !== window.webContents.mainFrame ||
      !trusted
    )
      throw new Error("非法窗口请求");
  }
  // DesktopChromeTheme sends the first theme after React mounts, including on
  // the login screen. A failed load or the local recovery page cannot confirm.
  let updateToken =
    app.isPackaged &&
    process.platform === "win32" &&
    process.argv.includes("--updated") &&
    app.commandLine.getSwitchValue("wendujia-update");
  ipcMain.handle("window:theme", (event, mode) => {
    assertWindowRequest(event);
    if (mode !== "light" && mode !== "dark") throw Error("未知主题");
    if (process.platform === "win32")
      window.setTitleBarOverlay({
        symbolColor: mode === "light" ? "#1e293b" : "#c8d5ee",
      });
    if (updateToken) {
      require("./updates.cjs").signalUpdateReady(updateToken);
      updateToken = "";
    }
  });
  ipcMain.handle("window:open-external", async (event, rawUrl) => {
    assertWindowRequest(event);
    await shell.openExternal(externalHttpUrl(rawUrl));
  });
  ipcMain.handle("updates:request", (event, action) => {
    assertWindowRequest(event);
    if (action === "state") return updates.state();
    if (action === "check") return updates.check();
    if (action === "install") return updates.install();
    throw new Error("未知更新操作");
  });
  if (enabled && !process.argv.includes("--smoke-test")) {
    window.webContents.once("did-finish-load", () => updates.check());
    const timer = setInterval(() => updates.check(), 4 * 60 * 60 * 1000);
    timer.unref();
    window.once("closed", () => clearInterval(timer));
  }
  window.once("closed", () => {
    ipcMain.removeHandler("updates:request");
    ipcMain.removeHandler("window:theme");
    ipcMain.removeHandler("window:open-external");
  });
}

function createWindow() {
  const integratedTitle = ["win32", "darwin"].includes(process.platform);
  const assets = path.join(__dirname, app.isPackaged ? "../dist" : "../public");
  const icon = path.join(assets, "keagent-icon.png");
  const { workArea } = screen.getPrimaryDisplay();
  const marginX = workArea.width >= 1120 ? 24 : 0;
  const marginY = workArea.height >= 700 ? 24 : 0;
  const width = Math.min(1400, Math.max(960, workArea.width - marginX));
  const height = Math.min(860, Math.max(600, workArea.height - marginY));
  const x = workArea.x + Math.max(0, Math.floor((workArea.width - width) / 2));
  const y =
    workArea.y + Math.max(0, Math.floor((workArea.height - height) / 2));
  const window = new BrowserWindow({
    show:
      !process.argv.includes("--smoke-test") &&
      !process.argv.includes("--hidden"),
    x,
    y,
    width,
    height,
    minWidth: Math.min(1080, workArea.width),
    minHeight: Math.min(640, workArea.height),
    title: productName,
    icon,
    titleBarStyle: integratedTitle ? "hidden" : "default",
    titleBarOverlay:
      process.platform === "win32"
        ? { color: "#00000000", symbolColor: "#1e293b", height: 28 }
        : process.platform === "darwin",
    backgroundColor: "#f8faff",
    webPreferences: {
      backgroundThrottling: true,
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;
  if (
    !process.argv.includes("--smoke-test") &&
    !process.argv.includes("--hidden")
  ) {
    window.show();
  }
  const trayMenu = Menu.buildFromTemplate([
    { id: "open", label: `打开 ${productName}`, click: showMainWindow },
    { type: "separator" },
    { id: "quit", label: `退出 ${productName}`, click: () => app.quit() },
  ]);
  if (integratedTitle) {
    try {
      tray = new Tray(
        process.platform === "darwin"
          ? path.join(assets, "trayTemplate.png")
          : icon,
      );
      tray.setToolTip(productName);
      tray.setContextMenu(trayMenu);
      if (process.platform === "win32") tray.on("click", showMainWindow);
    } catch (error) {
      tray?.destroy();
      tray = undefined;
      console.warn("系统托盘不可用", error.message);
    }
  }
  window.on("show", () => identity?.lifecycle("window_show"));
  watchRenderer(
    window,
    dialog,
    () => closingForQuit,
    (code) => identity?.lifecycle("renderer_gone", code),
  );
  window.webContents.on("render-process-gone", (_event, details) => {
    sentry.captureRendererGone(details?.reason, details);
  });
  window.on("close", (event) => {
    if (closingForQuit) {
      // The publish or unsaved-draft dialog can still cancel this quit.
      closingForQuit = false;
    } else if (tray) {
      event.preventDefault();
      identity?.lifecycle("window_tray");
      window.hide();
      if (!trayNoticeShown) {
        trayNoticeShown = true;
        const notice = {
          title: productName,
          content: "温度家已最小化到系统托盘继续运行。点击托盘图标可重新打开。",
        };
        if (process.platform === "win32") tray.displayBalloon(notice);
        else if (require("electron").Notification.isSupported())
          new (require("electron").Notification)({
            title: notice.title,
            body: notice.content,
          }).show();
      }
    }
  });
  const { webContents } = window;
  const paste = () => webContents.paste();
  webContents.on("context-menu", (_event, details) => {
    const items = editMenu(details);
    if (items.length) Menu.buildFromTemplate(items).popup({ window });
  });
  if (process.platform === "darwin") {
    webContents.on("before-input-event", (event, input) => {
      if (
        input.type === "keyDown" &&
        input.meta &&
        !input.control &&
        !input.alt &&
        !input.shift &&
        input.key.toLowerCase() === "v"
      ) {
        event.preventDefault();
        paste();
      }
    });
  } else {
    window.removeMenu();
  }
  returnWindowSetup(window);
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-prevent-unload", (event) => {
    showMainWindow();
    const choice = dialog.showMessageBoxSync(window, {
      type: "question",
      buttons: ["继续编辑", "放弃修改并关闭"],
      defaultId: 0,
      cancelId: 0,
      message: "还有未保存的创作修改",
      detail: "关闭会丢弃尚未保存的修改。",
    });
    if (choice === 1) event.preventDefault();
    else updates.cancelClose();
  });
  if (process.argv.includes("--smoke-test")) {
    window.webContents.once("did-finish-load", async () => {
      try {
        const heading = await window.webContents.executeJavaScript(
          `new Promise((resolve, reject) => { const deadline = Date.now() + 10000; const check = () => { const heading = document.querySelector('h1, .ant-card-head-title'); if (heading) resolve(heading.textContent); else if (Date.now() > deadline) reject(new Error('Renderer did not mount')); else setTimeout(check, 100); }; check(); })`,
        );
        if (!window.getTitle().startsWith(productName))
          throw new Error("Unexpected window title: " + window.getTitle());
        if (
          !heading.includes("创作工作台") &&
          !/(早安|午安|下午好|晚上好)/.test(heading) &&
          heading !== `登录 ${productName}`
        )
          throw new Error("Unexpected renderer content: " + heading);
        if (integratedTitle) {
          if (!tray || tray.isDestroyed())
            throw new Error("Missing system tray");
          trayMenu.getMenuItemById("open").click();
          if (!window.isVisible())
            throw new Error("Tray did not open the window");
          window.close();
          if (window.isDestroyed() || window.isVisible())
            throw new Error("Close did not hide to tray");
          await window.webContents.executeJavaScript(
            "new Promise(resolve => setTimeout(resolve, 100))",
          );
          trayMenu.getMenuItemById("open").click();
          if (!window.isVisible())
            throw new Error("Tray did not restore the window");
          window.close();
        }
        for (const file of bundledMedia)
          require("node:child_process").execFileSync(file, ["-version"], {
            timeout: 5000,
            windowsHide: true,
          });
        if (releaseOrigin) {
          const fcPath = process.env.FRAMECRAFT_ENGINE_PATH;
          if (!fcPath || !fs.existsSync(fcPath))
            throw new Error("安装包缺少 FrameCraft 视频引擎");
        }
        if (
          releaseOrigin &&
          process.env.CONTROL_API_URL === releaseOrigin &&
          process.env.GO_API_URL === releaseOrigin
        )
          console.log("Desktop release verified: " + releaseOrigin);
        console.log("Electron renderer verified: " + heading);
        trayMenu.getMenuItemById("quit").click();
      } catch (error) {
        console.error(error.message);
        app.exit(1);
      }
    });
    window.webContents.once("did-fail-load", () => app.exit(1));
    setTimeout(() => app.exit(1), 30000).unref();
  }
  const entry =
    app.isPackaged || process.argv.includes("--built")
      ? "keagent://app/index.html"
      : devOrigin;
  loadWorkspace(window, entry, (error) => {
    sentry.captureDesktopException(error, {
      component: "desktop",
      stage: "workspace-load",
    });
    dialog.showErrorBox(
      productName,
      "无法打开工作台恢复页面，请重新启动温度家。",
    );
  });
}

app.whenReady().then(() => {
  identity = require("./auth.cjs").registerAuth(
    (runId, generation) => publishing?.targetStopped(runId, generation),
    devOrigin,
    (record, generation) => publishing?.reconciled(record, generation),
    releaseOrigin,
    () => Boolean(publishing?.updateBusy),
    (generation) => publishing?.publishLimitChanged(generation),
  );
  identity.lifecycle("client_ready");
  require("electron").powerMonitor.on("resume", () => {
    if (mainWindow && !mainWindow.isDestroyed())
      mainWindow.webContents.send("identity:resume");
  });
  protocol.handle("keagent", async (request) => {
    const url = new URL(request.url);
    if (url.hostname === "media" || url.hostname === "douyin")
      return previewMediaResponse(request, url, {
        identity,
        publishing,
        devOrigin: app.isPackaged ? undefined : devOrigin,
      });
    const root = path.resolve(__dirname, "../dist");
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response("Bad path", { status: 400 });
    }
    const target = path.resolve(root, "." + pathname);
    const relative = path.relative(root, target);
    if (
      url.hostname !== "app" ||
      relative.startsWith("..") ||
      path.isAbsolute(relative)
    )
      return new Response("Forbidden", { status: 403 });
    try {
      const response = await net.fetch(pathToFileURL(target).toString());
      const headers = new Headers(response.headers);
      headers.set(
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: keagent://media keagent://douyin https://*.ljcdn.com; media-src 'self' blob: keagent://media keagent://douyin; connect-src 'self' keagent://media keagent://douyin; object-src 'none'; base-uri 'self'",
      );
      return new Response(response.body, { status: response.status, headers });
    } catch {
      return new Response("Not found", { status: 404 });
    }
  });
  createWindow();
});
let quitDrain;
let drained = false;
app.on("will-quit", (event) => {
  if (drained) return;
  event.preventDefault();
  // Defer re-calling app.quit() until after Electron unwinds the prevented will-quit event.
  void drainDesktop().then(() => setImmediate(() => app.quit()));
});
function drainDesktop() {
  return (quitDrain ??= drainTasks(
    [
      () => identity?.shutdown(),
      () => publishing?.shutdown(),
      () => sentry.flushSentry(2000),
    ],
    8000,
  ).then(() => {
    drained = true;
  }));
}
app.on("window-all-closed", async () => {
  await drainDesktop();
  if (updates?.state().phase !== "closing")
    return setImmediate(() => app.quit());
  // macOS stages the verified ZIP asynchronously after the last window closes.
  const updater = require("./updater-runtime.cjs");
  updater.once("error", () => {
    app.relaunch();
    app.quit();
  });
  updates.installAfterClose();
});
