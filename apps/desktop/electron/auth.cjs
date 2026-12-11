const { ipcMain, safeStorage, app, dialog } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { DesktopEventStream } = require("./sse-client.cjs");
const { DesktopEventBus } = require("./event-bus.cjs");
const { StartupCache } = require("./startup-cache.cjs");

const {
  DesktopObservability,
  openingContext,
  operationContext,
  openingAction,
  mediaEvidence,
  catalog,
  taskContext,
  safeID,
  requestStage,
  failureKind,
  errorDetail,
  desktopStage,
} = require("./observability.cjs");
const { formatUserError, toUserError } = require("./user-errors.cjs");
const sentry = require("./sentry.cjs");

const { SpeechQueue } = require("./panorama/speech-queue.cjs");
const speechRoutes = new Set([
  "/v1/panorama/tts",
  "/v1/panorama/preview-tts",
  "/v1/voices/preview-public",
  "/v1/voices/preview",
]);
function registerAuth(
  onTargetStopped,
  devOrigin = "http://127.0.0.1:5173",
  onReconciled,
  releaseOrigin,
  publishingBusy = () => false,
  onPublishLimitChanged,
) {
  const { PanoramaWorkflow } = require("./panorama/workflow.cjs");
  const workflow = new PanoramaWorkflow(
    path.join(app.getPath("userData"), "panorama"),
    path.join(
      __dirname,
      app.isPackaged || process.argv.includes("--built")
        ? "../dist/media/panoramas"
        : "../public/media/panoramas",
    ),
    {
      open: async () => {
        const result = await dialog.showOpenDialog({
          title: "导入制作图片",
          properties: ["openFile", "multiSelections"],
          filters: [
            { name: "JPEG / PNG 图片", extensions: ["jpg", "jpeg", "png"] },
          ],
        });
        return result.canceled ? [] : result.filePaths;
      },
      saveImage: async (defaultPath) => {
        const result = await dialog.showSaveDialog({
          defaultPath,
          filters: [{ name: "JPEG 图片", extensions: ["jpg"] }],
        });
        return result.canceled ? null : result.filePath;
      },
      openDirectory: async () => {
        const result = await dialog.showOpenDialog({
          properties: ["openDirectory", "createDirectory"],
        });
        return result.canceled ? null : result.filePaths[0];
      },
      saveOpeningAudio: async (defaultPath) => {
        const result = await dialog.showSaveDialog({
          defaultPath,
          filters: [{ name: "WAV 原声", extensions: ["wav"] }],
        });
        return result.canceled ? null : result.filePath;
      },
      openIntro: async () => {
        const result = await dialog.showOpenDialog({
          title: "导入真人开场视频",
          properties: ["openFile"],
          filters: [{ name: "开场视频", extensions: ["mp4", "mov", "mkv"] }],
        });
        return result.canceled ? undefined : result.filePaths[0];
      },
      openMusic: async () => {
        const result = await dialog.showOpenDialog({
          title: "添加背景音乐",
          properties: ["openFile", "multiSelections"],
          filters: [
            {
              name: "音乐文件",
              extensions: ["mp3", "wav", "m4a", "aac", "flac", "ogg", "webm"],
            },
          ],
        });
        return result.canceled ? [] : result.filePaths;
      },
      save: async (defaultPath) => {
        const result = await dialog.showSaveDialog({
          defaultPath,
          filters: [{ name: "MP4 视频", extensions: ["mp4"] }],
        });
        return result.canceled ? null : result.filePath;
      },
      openFrameCraftPackage: async () => {
        const result = await dialog.showOpenDialog({
          title: "导入 FrameCraft 模板包",
          properties: ["openFile"],
          filters: [
            {
              name: "FrameCraft 模板包 (.zip / .yaml)",
              extensions: ["zip", "yaml", "yml"],
            },
          ],
        });
        return result.canceled ? undefined : result.filePaths[0];
      },
      openCoverImage: async () => {
        const result = await dialog.showOpenDialog({
          title: "选择封面底图",
          properties: ["openFile"],
          filters: [
            {
              name: "封面图片 (JPG / PNG / WebP)",
              extensions: ["jpg", "jpeg", "png", "webp"],
            },
          ],
        });
        return result.canceled ? undefined : result.filePaths[0];
      },
    },
    async (operation, payload, signal) => {
      signal?.throwIfAborted();
      if (operation === "beike-floorplans") {
        return (
          await request(
            "/v1/beike-cli/call",
            {
              namespace: "buy",
              command: "material",
              args: {
                city: payload.city,
                id: payload.number,
                "entity-type": "house",
              },
            },
            true,
            signal,
          )
        ).data;
      }
      const billingTask =
        payload?.billingContext?.taskId ||
        (operation === "reserve-video-hold" && payload?.taskId);
      if (billingTask && verifiedUserId) {
        const generation = identityGeneration;
        await workflow.flushVideoRelease(
          workflow.owner(verifiedUserId),
          billingTask,
        );
        if (generation !== identityGeneration) throw Error("登录状态已变更");
      }
      const result = await request(
        operation === "release-video-hold" || operation === "reserve-video-hold"
          ? `/v1/credits/${operation}`
          : operation === "calibrate-public" ||
              operation === "calibrate-personal"
            ? `/v1/voices/${operation === "calibrate-public" ? "preview-public" : "preview"}`
            : operation === "voice-list"
              ? "/v1/voices/list"
              : `/v1/panorama/${operation}`,
        payload,
        true,
        signal,
      );
      signal?.throwIfAborted();
      return result.data;
    },
  );
  workflow.isCurrentOwner = (owner) =>
    verifiedUserId && workflow.owner(verifiedUserId) === owner;
  if (releaseOrigin)
    workflow.desktopConfig =
      require("./panorama/desktop-config.cjs").desktopConfig(
        releaseOrigin,
        app.getPath("userData"),
      );
  workflow.factoryProperties = (input) =>
    request("/v1/factory/properties", input).then((value) => value.data);
  const base = (
    process.env.CONTROL_API_URL || "http://127.0.0.1:18080"
  ).replace(/\/$/, "");
  const apiBase = (process.env.GO_API_URL || "http://127.0.0.1:18081").replace(
    /\/$/,
    "",
  );
  const origin = new URL(base);
  for (const address of [origin, new URL(apiBase)]) {
    if (
      address.username ||
      address.password ||
      (address.protocol !== "https:" &&
        !(
          address.protocol === "http:" &&
          ["127.0.0.1", "localhost", "[::1]"].includes(address.hostname)
        ))
    )
      throw new Error("服务地址必须使用 HTTPS 或本机回环 HTTP");
  }
  const file = path.join(app.getPath("userData"), "identity.enc");
  const startupCache = new StartupCache(app.getPath("userData"), safeStorage);
  let token = "";
  let deviceId = "";
  let accessToken = "";
  let accessExpires = 0;
  let tokenRequest;
  let identityGeneration = 0;
  let logoutGeneration;
  const startup = [];
  function lifecycle(action, code = "observed", detail) {
    if (!Object.hasOwn(catalog.actions, action)) return;
    const event = {
      at: new Date().toISOString(),
      kind: "desktop",
      stage: "session",
      action,
      code,
      detail,
      operationId: crypto.randomUUID(),
    };
    if (verifiedUserId) diagnostics.log(workflow.owner(verifiedUserId), event);
    else {
      startup.push(event);
      if (startup.length > 160) startup.shift();
    }
  }
  let verifiedUserId;
  const diagnostics = new DesktopObservability(
    workflow,
    () => verifiedUserId,
    async (route, payload) => (await request(route, payload)).data,
    () =>
      app.isPackaged
        ? app.getVersion()
        : require("../../../package.json").version,
  );
  workflow.observability = diagnostics;
  const identityListeners = new Set();
  const library = new (require("./panorama/cloud-library.cjs").CloudLibrary)(
    workflow,
    async (route, payload, signal) =>
      (await request(route, payload, true, signal)).data,
    () => verifiedUserId,
  );
  identityListeners.add(() => library.stop());
  const etagCache = new Map();
  let lastSessionData;
  let lastReportedPendingWork;
  let sessionFlight;
  let sessionTimer;
  let shuttingDown = false;
  function broadcast(channel, payload) {
    for (const win of require("electron").BrowserWindow.getAllWindows())
      if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
  const eventBus = new DesktopEventBus({
    send: (payload) => broadcast("desktop:events", payload),
  });
  workflow.notifyEvent = (topic) => {
    if (verifiedUserId && !shuttingDown) eventBus.emit(topic);
  };
  const eventStream = new DesktopEventStream({
    fetchFn: fetch,
    apiBase,
    getAuth: async (generation, refreshToken) => {
      if (generation !== identityGeneration || !token)
        throw new Error("请重新登录");
      if (refreshToken) accessToken = "";
      return { accessToken: await getAccessToken(), deviceId };
    },
    onUnauthorized(generation) {
      if (generation === identityGeneration) {
        accessToken = "";
        accessExpires = 0;
      }
    },
    onRevoked({ status, code, message }, generation) {
      if (generation !== identityGeneration) return;
      if (
        // A terminal session.revoked frame needs no HTTP status.
        status === undefined ||
        status === 401 ||
        (status === 403 &&
          [
            "DEVICE_REPLACED",
            "DEVICE_REVOKED",
            "ACCOUNT_DISABLED",
            "ACCOUNT_ARCHIVED",
            "PASSWORD_CHANGED",
          ].includes(code))
      ) {
        clear();
        broadcast("identity:expired", message);
      }
    },
    onEvent(type, _payload, generation) {
      if (generation !== identityGeneration || !verifiedUserId) return;
      if (type === "publishing.limit.changed")
        void onPublishLimitChanged?.(generation)?.catch(() => {});
      if (type === "library.changed") {
        eventBus.emit("library");
        library.wake(verifiedUserId, true);
      } else {
        if (type === "credits.changed") eventBus.emit("credits");
        if (type === "announcements.changed") eventBus.emit("announcements");
        if (type === "catalog.changed") {
          if (verifiedUserId) {
            try {
              const owner = workflow.owner(verifiedUserId);
              const state = workflow.store(owner);
              if (state.factoryCatalog) {
                state.factoryCatalog = undefined;
                workflow.persist(owner);
              }
              void workflow.framecraftCloud?.list(owner, true).catch(() => {});
            } catch {}
          }
          eventBus.emit("catalog");
        }
        broadcast("desktop:sse-event", { type });
      }
    },
    onStateChange({ healthy, state }) {
      broadcast("desktop:sse-state", { healthy, state });
    },
  });
  async function onlineSession() {
    // Cold-start consumers share the renderer's pending device and session check.
    if (!verifiedUserId && sessionFlight) return sessionFlight.pending;
    return (await request("/v1/session")).data;
  }
  async function verifiedSessionIdentity() {
    if (eventStream.isHealthy() && token && verifiedUserId)
      return { userId: verifiedUserId };
    return onlineSession();
  }
  const { PublicMusic } = require("./panorama/public-music.cjs");
  workflow.publicMusic = new PublicMusic(
    workflow,
    async (route, binary, signal) =>
      (await request(route, undefined, true, signal, binary)).data,
    (owner) => {
      if (!verifiedUserId || workflow.owner(verifiedUserId) !== owner)
        throw Error("请重新登录后读取音乐");
    },
  );
  identityListeners.add(() => workflow.publicMusic.stop());
  const { FrameCraftCloud } = require("./production/framecraft-cloud.cjs");
  workflow.framecraftCloud = new FrameCraftCloud(
    workflow,
    async (route, binary, signal) =>
      (await request(route, undefined, true, signal, binary)).data,
    (owner) => {
      if (!verifiedUserId || workflow.owner(verifiedUserId) !== owner)
        throw Error("请重新登录后读取云端模板包");
    },
  );
  identityListeners.add(() => workflow.framecraftCloud.stop());
  let offlineSince;
  function localWorkPending() {
    return Boolean(
      publishingBusy() ||
      workflow.active?.size ||
      workflow.sourceFlight?.size ||
      workflow.previews?.size ||
      Array.from(workflow.vrImports?.values() || []).some(
        (job) => job.pending,
      ) ||
      workflow.queue?.preparing?.size ||
      workflow.queue?.rendering ||
      workflow.queue?.archiving ||
      library.uploading,
    );
  }
  let previewSession;
  async function previewIdentity() {
    const generation = identityGeneration;
    const expired = () =>
      Object.assign(new Error("登录状态已变更，请重新登录"), { status: 401 });
    if (!token || logoutGeneration === generation) throw expired();
    if (!verifiedUserId) {
      if (previewSession?.generation !== generation) {
        const pending = onlineSession().finally(() => {
          if (previewSession?.generation === generation)
            previewSession = undefined;
        });
        previewSession = { generation, pending };
      }
      await previewSession.pending;
    }
    if (generation !== identityGeneration || !token || !verifiedUserId)
      throw expired();
    return { userId: verifiedUserId, deviceId, generation };
  }
  workflow.ensureCloudProperty = (owner, id) =>
    verifiedUserId && owner === workflow.owner(verifiedUserId)
      ? library.ensureProperty(verifiedUserId, id)
      : undefined;
  workflow.ensureCloudFile = (owner, kind, id) =>
    verifiedUserId && owner === workflow.owner(verifiedUserId)
      ? library.ensureLocal(verifiedUserId, kind, id)
      : undefined;
  workflow.restoreOpeningCopy = (owner, id) =>
    verifiedUserId && owner === workflow.owner(verifiedUserId)
      ? library.restoreOpening(verifiedUserId, id)
      : false;
  workflow.cloudProperties = () =>
    library.remoteItems
      .filter((i) => i.kind === "property" && !i.deleted)
      .map((i) => i.id);
  const beike = require("./beike/browser.cjs").beikeBrowser(
    app.isPackaged
      ? process.resourcesPath
      : path.resolve(__dirname, "../../../output"),
    app.getPath("userData"),
  );
  identityListeners.add(beike.stop);
  const installationFile = path.join(
    app.getPath("userData"),
    "installation-id",
  );
  let installation = fs.existsSync(installationFile)
    ? fs.readFileSync(installationFile, "utf8")
    : crypto.randomUUID();
  if (!fs.existsSync(installationFile))
    fs.writeFileSync(installationFile, installation, { mode: 0o600 });
  function stopSessionTimer() {
    clearInterval(sessionTimer);
    sessionTimer = undefined;
  }
  function clearAccess() {
    stopSessionTimer();
    startupCache.clear();
    eventStream.stop();
    etagCache.clear();
    lastSessionData = undefined;
    lastReportedPendingWork = undefined;
    sessionFlight = undefined;
    require("./media-protocol.cjs").clearMediaCache();
    offlineSince = undefined;
    workflow.stop();
    for (const listener of identityListeners) listener();
    identityGeneration++;
    if (verifiedUserId) startup.length = 0;
    verifiedUserId = undefined;
    sentry.clearUser();
    eventBus.stop();
    accessToken = "";
    accessExpires = 0;
    tokenRequest = undefined;
  }
  function clear() {
    clearAccess();
    token = "";
    deviceId = "";
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  function save() {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error("当前电脑无法安全保存登录状态，请检查系统锁屏或凭据设置");
    const temp = file + ".tmp";
    fs.writeFileSync(
      temp,
      safeStorage.encryptString(JSON.stringify({ token, deviceId })),
      { mode: 0o600 },
    );
    fs.renameSync(temp, file);
  }
  if (fs.existsSync(file) && safeStorage.isEncryptionAvailable()) {
    try {
      const saved = JSON.parse(
        safeStorage.decryptString(fs.readFileSync(file)),
      );
      token = saved.token;
      deviceId = saved.deviceId;
    } catch {
      clear();
    }
  }
  async function getAccessToken() {
    if (accessToken && Date.now() < accessExpires) return accessToken;
    if (tokenRequest) return tokenRequest;
    const generation = identityGeneration;
    const pending = request("/api/auth/token").then(({ data }) => {
      if (generation !== identityGeneration) throw new Error("请重新登录");
      if (typeof data.token !== "string" || !data.token)
        throw new Error("登录状态已失效，请重新登录");
      accessToken = data.token;
      // Renew 30 seconds before the SDK's five-minute token lifetime.
      accessExpires = Date.now() + 270000;
      return accessToken;
    });
    tokenRequest = pending;
    try {
      return await pending;
    } finally {
      if (tokenRequest === pending) tokenRequest = undefined;
    }
  }
  const speechQueue = new SpeechQueue();
  function request(route, body, retry = true, signal, binary = false) {
    if (speechRoutes.has(route)) {
      const generation = identityGeneration;
      return speechQueue.run(() => {
        if (generation !== identityGeneration)
          throw new Error("登录状态已变更");
        return sendRequest(route, body, retry, signal, binary);
      }, signal);
    }
    return sendRequest(route, body, retry, signal, binary);
  }
  async function sendRequest(
    route,
    body,
    retry = true,
    signal,
    binary = false,
  ) {
    const business = route.startsWith("/v1/");
    const generation = identityGeneration;
    const needsIdentity = business
      ? ![
          "/v1/session",
          "/v1/devices/register",
          "/v1/devices/release",
        ].includes(route)
      : route.startsWith("/api/auth/phone/") && body?.purpose !== "login";
    if (!verifiedUserId && needsIdentity) await previewIdentity();
    if (
      logoutGeneration === generation &&
      business &&
      route !== "/v1/devices/release"
    )
      throw Object.assign(new Error("请重新登录"), { status: 401 });
    const credential = business ? await getAccessToken() : token;
    if (generation !== identityGeneration) throw new Error("请重新登录");
    const trace = business ? crypto.randomUUID() : undefined;
    const taskId =
      safeID(taskContext.getStore()) ||
      safeID(body?.taskId) ||
      (route.startsWith("/v1/douyin/records/") ? safeID(body?.id) : undefined);
    const stage = requestStage(route),
      started = Date.now();
    const account = verifiedUserId && workflow.owner(verifiedUserId);
    const logResult = (status, code, detail) => {
      if (account && stage && generation === identityGeneration)
        diagnostics.log(account, {
          at: new Date().toISOString(),
          kind: "request",
          detail,
          stage,
          code,
          status,
          taskId,
          operationId:
            openingContext.getStore()?.operationId ||
            operationContext.getStore()?.operationId,
          requestId: trace,
          durationMs: Math.min(86400000, Math.max(0, Date.now() - started)),
        });
    };
    const longRequest =
      speechRoutes.has(route) ||
      [
        "/v1/panorama/framecraft-copy",
        "/v1/panorama/script-vision",
        "/v1/panorama/script-narration",
        "/v1/panorama/opening-asr",
        "/v1/voices/create",
        "/v1/admin/ai-config/test",
        "/v1/admin/ai-config/verify-enable",
      ].includes(route);
    const timeout = AbortSignal.timeout(
      longRequest ? 310000 : binary ? 240000 : 65000,
    );
    if (route === "/v1/library/list" && body === undefined) body = {};
    const cacheable =
      !binary &&
      ((route === "/v1/workspace" && body === undefined) ||
        (route === "/v1/library/list" &&
          Object.prototype.toString.call(body) === "[object Object]" &&
          !Object.keys(body).length));
    const cached = cacheable && etagCache.get(route);
    const response = await fetch((business ? apiBase : base) + route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "Content-Type": "application/json",
        ...(cached ? { "If-None-Match": cached.etag } : {}),
        ...(trace ? { "X-Request-Id": trace } : {}),
        ...(business && taskId ? { "X-Keagent-Task": taskId } : {}),
        ...(!business ? { Origin: origin.origin } : {}),
        ...(business && deviceId ? { "X-Keagent-Device": deviceId } : {}),
        ...(credential ? { Authorization: `Bearer ${credential}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    }).catch((error) => {
      logResult(
        0,
        error.name === "TimeoutError"
          ? "timeout"
          : error.name === "AbortError"
            ? "canceled"
            : "network",
      );
      throw toUserError(
        error,
        error.name === "TimeoutError"
          ? "请求处理超时，网络较慢或服务繁忙，请稍后重试"
          : error.name === "AbortError"
            ? "操作已取消，请重试"
            : "网络连接异常，请检查网络后重试",
      );
    });
    if (generation !== identityGeneration) {
      await response.body?.cancel();
      throw new Error("请重新登录");
    }
    if (business && response.status === 401 && retry) {
      logResult(401, "retrying");
      await response.body?.cancel();
      if (generation !== identityGeneration) throw new Error("登录状态已变更");
      if (accessToken === credential) accessToken = "";
      return sendRequest(route, body, false, signal, binary);
    }
    if (cached && response.status === 304) {
      logResult(304, "ok");
      return { data: JSON.parse(cached.json) };
    }
    if (binary && response.ok) {
      logResult(response.status, "ok");
      return { data: response };
    }
    const next = response.headers.get("set-auth-token");
    const data = await response.json().catch(() => {
      if (response.ok) {
        logResult(response.status, "unknown");
        throw new Error("服务返回无效数据");
      }
      return {};
    });
    if (generation !== identityGeneration) throw new Error("请重新登录");
    logResult(
      response.status,
      response.ok
        ? "ok"
        : data.error?.code === "PROVIDER_TIMEOUT"
          ? failureKind({ code: "PROVIDER_TIMEOUT" }, stage)
          : "http_error",
      errorDetail(data.error),
    );
    if (!response.ok) {
      if (
        ["CREDITS_INSUFFICIENT", "ACCOUNT_EXPIRED"].includes(data.error?.code)
      ) {
        for (const win of require("electron").BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed())
            win.webContents.send("credits:problem", data.error.code);
        }
      }
      const expired =
        (verifiedUserId && data.error?.code === "DEVICE_REVOKED") ||
        [
          "DEVICE_REPLACED",
          "ACCOUNT_DISABLED",
          "ACCOUNT_ARCHIVED",
          "PASSWORD_CHANGED",
        ].includes(data.error?.code);
      if (
        response.status === 401 ||
        expired ||
        (response.status === 403 &&
          (route === "/v1/session" ||
            (verifiedUserId && route === "/v1/devices/register")))
      ) {
        const notify = verifiedUserId || (expired && token);
        clear();
        if (notify)
          broadcast(
            "identity:expired",
            data.error?.message || data.message || "请重新登录",
          );
      }
      throw Object.assign(
        new Error(data.error?.message || data.message || "服务请求失败"),
        {
          status: response.status,
          code: data.error?.code,
          retryAfterSeconds: data.error?.retryAfterSeconds,
        },
      );
    }
    if (cacheable && response.status === 200) {
      const etag = response.headers.get("etag");
      if (etag) etagCache.set(route, { etag, json: JSON.stringify(data) });
      else etagCache.delete(route);
    }
    if (route === "/v1/session") {
      if (!data?.userId) throw new Error("服务返回无效会话");
      if (verifiedUserId && verifiedUserId !== data.userId) startup.length = 0;
      verifiedUserId = data.userId;
      sentry.setUser(data.userId, deviceId);
      lastSessionData = data;
      startupCache.write(deviceId, data);
      offlineSince = undefined;
      if (!shuttingDown && token && !sessionTimer) {
        sessionTimer = setInterval(backgroundSessionTick, 15000);
        sessionTimer.unref?.();
      }
      if (workflow.stores) {
        if (!shuttingDown && verifiedUserId && token)
          eventStream.start(generation);
        const userId = data.userId;
        try {
          workflow.queue.wake({
            userId,
            owner: workflow.owner(userId),
            assertCurrent: () => {
              if (
                generation !== identityGeneration ||
                verifiedUserId !== userId ||
                !token
              )
                throw new Error("请重新登录");
            },
          });
        } catch (error) {
          console.error("无法恢复本机生产队列", error);
        }
        void workflow
          .retryVideoReleases(workflow.owner(data.userId))
          .catch((error) =>
            console.warn("恢复冻结积分释放失败", error.message),
          );
        library.wake(data.userId);
        diagnostics.wake(workflow.owner(data.userId));
      }
    }
    if (!business && next && token) {
      token = next;
      save();
    }
    return { data, next };
  }
  function hasPendingWork() {
    return Boolean(
      workflow.active?.size ||
      workflow.queue?.preparing?.size ||
      workflow.queue?.rendering ||
      library.uploading,
    );
  }
  function backgroundSessionTick() {
    if (shuttingDown || !token || !verifiedUserId || sessionFlight) return;
    void session(true);
  }
  async function checkSession(background) {
    const generation = identityGeneration;
    const pendingWork = hasPendingWork();
    const verify =
      !background ||
      !eventStream.isHealthy() ||
      !verifiedUserId ||
      lastSessionData?.userId !== verifiedUserId;
    if (sessionFlight) {
      if (
        sessionFlight.pendingWork === pendingWork &&
        (!verify || sessionFlight.verify)
      )
        return sessionFlight.pending;
      // Finish an older report before sending a new state or a stronger check.
      await sessionFlight.pending;
      if (shuttingDown || generation !== identityGeneration)
        throw new Error("登录状态已变更");
      return checkSession(background);
    }
    if (!verify && pendingWork === lastReportedPendingWork) {
      offlineSince = undefined;
      return lastSessionData;
    }
    const check = async () => {
      await request("/v1/devices/register", {
        id: deviceId,
        name: require("node:os").hostname(),
        platform: process.platform,
        pendingWork,
      });
      if (shuttingDown || generation !== identityGeneration)
        throw new Error("登录状态已变更");
      lastReportedPendingWork = pendingWork;
      if (!verify && eventStream.isHealthy()) {
        offlineSince = undefined;
        return lastSessionData;
      }
      return (await request("/v1/session")).data;
    };
    const flight = { pendingWork, verify, pending: check() };
    sessionFlight = flight;
    try {
      return await flight.pending;
    } finally {
      if (sessionFlight === flight) sessionFlight = undefined;
    }
  }
  async function session(background) {
    if (!token) return { error: { status: 401, message: "请重新登录" } };
    const generation = identityGeneration;
    try {
      return await checkSession(background);
    } catch (error) {
      if (
        generation === identityGeneration &&
        verifiedUserId &&
        (!error.status || error.status >= 500 || error.status === 408)
      ) {
        offlineSince ??= Date.now();
        if (Date.now() - offlineSince >= 24 * 3600_000 && !localWorkPending()) {
          const message = "长时间未能验证身份，请联网后重新登录";
          clear();
          broadcast("identity:expired", message);
          return { error: { status: 401, message } };
        }
      }
      if (generation === identityGeneration && error.status === 403) {
        const notify = verifiedUserId;
        clear();
        if (notify) broadcast("identity:expired", error.message);
      }
      // Electron discards custom fields on exceptions crossing IPC.
      return {
        error: {
          status: error.status || 0,
          message: formatUserError(error, "暂时无法验证登录状态，请稍后重试"),
        },
      };
    }
  }
  const commands = new Set([
    "saveDraft",
    "importProperties",
    "createProperty",
    "updateProperty",
    "deleteProperty",
    "createBatch",
    "saveScript",
    "approveScript",
    "regenerateScript",
    "retryTask",
    "cancelTask",
    "createPublish",
    "reconcilePublish",
    "downloadResource",
    "createLeadAnalysis",
    "suggestReply",
    "updateLead",
    "addFollowup",
    "updateProfile",
    "updateFactoryPreferences",
    "addVoice",
    "updateVoice",
    "removeVoice",
    "connectAccount",
    "disconnectAccount",
  ]);
  async function dispatch(event, method, args = [], selectedFiles, clickId) {
    const url = new URL(event.senderFrame.url);
    const trusted =
      app.isPackaged || process.argv.includes("--built")
        ? url.protocol === "keagent:" && url.hostname === "app"
        : url.origin === devOrigin;
    if (
      !trusted ||
      event.senderFrame !== event.sender.mainFrame ||
      !Array.isArray(args) ||
      JSON.stringify(args).length >
        (method === "voice.create" ? 14 * 1024 * 1024 : 1048576)
    )
      throw new Error("非法桌面请求");
    if (method === "session-cache")
      return token && deviceId && logoutGeneration !== identityGeneration
        ? startupCache.read(deviceId)
        : null;
    if (method === "events.state") {
      const { healthy, state } = eventStream.status();
      event.sender.send("desktop:sse-state", { healthy, state });
      return;
    }
    const key =
      (method === "collection.cloud" || method === "douyin.cloud") &&
      typeof args[0] === "string"
        ? method.split(".")[0] + "." + args[0]
        : method;
    const action =
      typeof key === "string" &&
      Object.hasOwn(catalog.operations, key) &&
      catalog.operations[key];
    if (method === "diagnostics.login-export" && !verifiedUserId) {
      const chosen = await dialog.showSaveDialog({
        defaultPath: "温度家-登录诊断.jsonl",
        filters: [{ name: "诊断日志", extensions: ["jsonl"] }],
      });
      if (chosen.canceled || !chosen.filePath || verifiedUserId) return false;
      await fs.promises.writeFile(
        chosen.filePath,
        startup.map((e) => JSON.stringify(e)).join("\n") + "\n",
        { mode: 0o600 },
      );
      return true;
    }
    if (
      !verifiedUserId &&
      ["login", "phone.login", "phone.send", "session"].includes(method)
    ) {
      const authAction = "auth_" + method.replace(".", "_");
      if (method !== "session") lifecycle(authAction, "running");
      try {
        const result = await dispatchBusiness(
          event,
          method,
          args,
          selectedFiles,
        );
        if (method !== "session" || !verifiedUserId)
          lifecycle(
            authAction,
            result?.error ? "failed" : "ok",
            errorDetail(result?.error),
          );
        return result;
      } catch (error) {
        if (method !== "session" || startup.at(-1)?.code !== "failed")
          lifecycle(authAction, "failed", errorDetail(error));
        throw error;
      }
    }
    if (!action || !verifiedUserId)
      return dispatchBusiness(event, method, args, selectedFiles);
    const user = verifiedUserId;
    const generation = identityGeneration;
    const operationId =
      safeID(args[0]?.operationId) || safeID(clickId) || crypto.randomUUID();
    const stage = action.stage;
    const record = (action, code, detail, durationMs, taskId, count) => {
      if (generation !== identityGeneration || verifiedUserId !== user) return;
      diagnostics.log(workflow.owner(user), {
        at: new Date().toISOString(),
        kind: "desktop",
        stage,
        action,
        code,
        operationId,
        detail,
        durationMs,
        count,
        taskId: safeID(taskId),
        retryOf: safeID(args[0]?.retryOf),
      });
    };
    const itemAction =
      method === "panorama.factory-act" &&
      typeof args[0]?.action === "string" &&
      "factory_" + args[0].action;
    const actionName =
      itemAction && Object.hasOwn(catalog.actions, itemAction)
        ? itemAction
        : key;
    record(actionName, "running");
    const started = Date.now();
    return operationContext.run({ operationId, record }, async () => {
      try {
        const value = await dispatchBusiness(
          event,
          method,
          args,
          selectedFiles,
        );
        const items =
          method === "panorama.factory-act" && Array.isArray(value)
            ? value
            : [];
        for (const item of items)
          record(
            "factory_item",
            item.ok ? "ok" : "failed",
            undefined,
            undefined,
            item.id,
          );
        const failed = items.filter((item) => !item.ok).length;
        let musicResult;
        if (
          method === "panorama.music-import" &&
          Array.isArray(value?.imported)
        ) {
          const counts = [
            ["music_imported", value.imported.length],
            ["music_duplicates", value.skipped],
            ["music_errors", value.failed.length],
          ];
          for (const [step, count] of counts)
            if (count > 0)
              record(
                step,
                step === "music_errors" ? "failed" : "ok",
                undefined,
                undefined,
                undefined,
                Math.min(100000, count),
              );
          musicResult = value.failed.length
            ? value.imported.length
              ? "partial"
              : "failed"
            : !value.skipped && !value.imported.length
              ? "canceled"
              : "ok";
        }
        let code = "ok";
        if (musicResult) code = musicResult;
        else if (failed) code = failed === items.length ? "failed" : "partial";
        else if (value?.error) code = "failed";
        else if (value?.issues?.length) code = "blocked";
        else if (value?.requiresRegeneration || value?.verificationRequired)
          code = "pending";
        else if (value?.canceled) code = "canceled";
        else if (action.queued && value?.phase !== "succeeded") code = "queued";
        record(
          actionName,
          code,
          errorDetail(value?.error),
          Math.min(86400000, Date.now() - started),
          value?.taskId || args?.[0]?.id,
        );
        return value;
      } catch (error) {
        record(
          actionName,
          error.name === "AbortError" ? "canceled" : "failed",
          errorDetail(error),
        );
        throw error;
      }
    });
  }
  async function dispatchBusiness(event, method, args, selectedFiles) {
    if (method === "diagnostics.ui") {
      const entry = args[0];
      if (
        verifiedUserId &&
        typeof entry?.action === "string" &&
        Object.hasOwn(catalog.ui, entry.action)
      ) {
        const operationId = safeID(entry.operationId) || crypto.randomUUID();
        diagnostics.log(workflow.owner(verifiedUserId), {
          at: new Date().toISOString(),
          kind: "desktop",
          stage: catalog.ui[entry.action],
          action: entry.action,
          code:
            entry.action === "beike_feedback" ||
            entry.action.endsWith("_failed")
              ? "failed"
              : entry.action.startsWith("blocked_")
                ? "blocked"
                : "observed",
          operationId,
          count:
            Number.isInteger(entry.count) &&
            entry.count >= 0 &&
            entry.count <= 100000
              ? entry.count
              : undefined,
        });
      }
      return;
    }
    if (method === "diagnostics.preview") {
      const { kind, reason, ref } = args[0] || {};
      const stages = {
        shot: "assets",
        image: "assets",
        video: "render",
        audio: "assets",
        voice: "voice",
      };
      const reasons = {
        missing: ["asset_source", "ENOENT", 404],
        access: ["http_error", "EACCES", 403],
        session: ["http_error", undefined, 401],
        decode: ["media_format", "codec_error", 422],
        network: ["network", undefined, 503],
        unavailable: ["unknown", undefined, 0],
      };
      if (
        verifiedUserId &&
        Object.hasOwn(stages, kind) &&
        Object.hasOwn(reasons, reason) &&
        typeof ref === "string" &&
        ref.length <= 2048
      ) {
        const owner = workflow.owner(verifiedUserId);
        const [code, detail, status] = reasons[reason];
        diagnostics.log(owner, {
          at: new Date().toISOString(),
          kind: "desktop",
          stage: stages[kind],
          code,
          detail,
          status,
          requestId: previewRef(owner, ref),
        });
      }
      return;
    }
    if (method === "diagnostics.opening-preview") {
      const { ref, reason, operationId } = args[0] || {};
      const reasons = {
        started: "running",
        frame: "ok",
        no_frame: "media_format",
        decode: "media_format",
        unsupported: "media_format",
        network: "network",
        unavailable: "unknown",
      };
      const user = verifiedUserId;
      if (
        !user ||
        !safeID(operationId) ||
        !Object.hasOwn(reasons, reason) ||
        typeof ref !== "string" ||
        ref.length > 2048
      )
        return;
      const owner = workflow.owner(user);
      const assetId = previewRef(owner, ref);
      const entry = {
        at: new Date().toISOString(),
        kind: "desktop",
        stage: "opening",
        action:
          reason === "frame" || reason === "no_frame"
            ? "opening_first_frame"
            : "opening_preview",
        code: reasons[reason],
        operationId,
        assetId,
        detail: {
          no_frame: "no_video_frame",
          decode: "codec_error",
          unsupported: "unsupported_source",
        }[reason],
      };
      const clip = /\/opening\/([a-f0-9]{64})\.mp4$/.exec(ref);
      if (
        catalog.failures.includes(entry.code) &&
        clip &&
        ref === workflow.openingVideoURL(owner, clip[1])
      ) {
        const file = workflow.openingVideoFile(owner, clip[1]);
        const info = await require("./panorama/media.cjs")
          .probe(file, path.dirname(file), AbortSignal.timeout(2500))
          .catch(() => undefined);
        Object.assign(entry, mediaEvidence(info));
      }
      if (user === verifiedUserId) return diagnostics.log(owner, entry);
      return;
    }
    if (
      [
        "diagnostics.upload",
        "diagnostics.pending",
        "diagnostics.discard-pending",
        "diagnostics.incidents",
        "diagnostics.login-available",
        "diagnostics.history",
        "diagnostics.selection",
        "diagnostics.stats",
        "diagnostics.list",
        "diagnostics.detail",
        "diagnostics.uploads",
      ].includes(method)
    ) {
      const end = Date.now();
      const user = verifiedUserId || (await onlineSession()).userId;
      const owner = workflow.owner(user);
      if (method === "diagnostics.login-available") return startup.length > 0;
      const loginSteps =
        args[0]?.includeLogin === true && user === verifiedUserId
          ? [...startup]
          : [];
      if (method === "diagnostics.incidents")
        return diagnostics.incidents(owner);
      if (method === "diagnostics.pending")
        return Boolean(diagnostics.pending(owner));
      if (method === "diagnostics.discard-pending")
        return diagnostics.discardPending(owner);
      if (method === "diagnostics.stats") return diagnostics.stats(owner);
      if (method === "diagnostics.uploads")
        return diagnostics.uploadHistory(owner);
      if (method === "diagnostics.list")
        return diagnostics.listLogs(owner, args[0] || {});
      if (method === "diagnostics.detail") {
        const input = args[0] || {};
        if (input.incidentId !== undefined)
          return diagnostics.incidentDetail(owner, input.incidentId);
        return diagnostics.operationDetail(owner, input);
      }
      if (method === "diagnostics.history") {
        const rows = await diagnostics.history(owner, end - 7 * 86400000, end);
        const operations = new Map();
        for (const { kind, at, action, operationId } of rows) {
          if (
            kind !== "desktop" ||
            !operationId ||
            !Object.hasOwn(catalog.actions, action)
          )
            continue;
          const prior = operations.get(operationId);
          // Prefer the starting business action over the eventual toast or a nested execution step.
          const business =
            Object.hasOwn(catalog.operations, action) ||
            action.startsWith("platform.") ||
            action.startsWith("factory_");
          if (!prior || (business && !prior.business))
            operations.set(operationId, { at, action, operationId, business });
        }
        return [...operations.values()]
          .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
          .slice(0, 150)
          .map(({ at, action, operationId }) => ({ at, action, operationId }));
      }
      if (method === "diagnostics.selection") {
        const report = await diagnostics.selection(
          owner,
          end,
          args[0],
          loginSteps,
        );
        return {
          start: report.windowStart,
          end: report.windowEnd,
          count: report.entries.length,
          omitted: report.omitted,
        };
      }
      const id = args[0]?.incidentId;
      if (id !== undefined && !safeID(id)) throw Error("故障现场编号无效");
      return diagnostics.upload(owner, end, id, args[0]?.selection, loginSteps);
    }
    if (
      method === "phone.send" ||
      method === "phone.status" ||
      method === "phone.verify"
    ) {
      if (method === "phone.verify" && args[0]?.purpose === "login")
        throw Error("请从登录页进行手机验证");
      const route = "/api/auth/phone/" + method.slice(6);
      const result = await request(
        route,
        method === "phone.status" ? undefined : args[0],
      );
      if (method === "phone.verify" && args[0]?.purpose === "password") clear();
      return result.data;
    }
    if (method === "login" || method === "phone.login") {
      const input = args[0];
      const mobile = method === "phone.login";
      if (
        !input ||
        (!mobile &&
          (typeof input.email !== "string" ||
            typeof input.password !== "string"))
      )
        throw Error("请输入登录信息");
      clear();
      const result = mobile
        ? await request("/api/auth/phone/verify", {
            challengeId: input.challengeId,
            code: input.code,
            purpose: "login",
          })
        : await request("/api/auth/sign-in/email", {
            email: input.email,
            password: input.password,
          });
      if (!result.next) throw new Error("服务器未返回有效凭据");
      token = result.next;
      const identity = (await request("/api/session")).data;
      const deviceForInstallation = () =>
        crypto
          .createHash("sha256")
          .update(`${installation}:${identity.userId}`)
          .digest("hex");
      deviceId = deviceForInstallation();
      try {
        const registration = {
          id: deviceId,
          name: require("node:os").hostname(),
          platform: process.platform,
          pendingWork: hasPendingWork(),
        };
        const register = async (takeover = false) => {
          const send = () =>
            request("/v1/devices/register", {
              ...registration,
              id: deviceId,
              takeover,
            });
          try {
            await send();
          } catch (error) {
            if (error.code !== "DEVICE_REVOKED" || error.status !== 403)
              throw error;
            const next = crypto.randomUUID();
            fs.writeFileSync(installationFile + ".tmp", next, { mode: 0o600 });
            fs.renameSync(installationFile + ".tmp", installationFile);
            installation = next;
            deviceId = deviceForInstallation();
            await send();
          }
        };
        try {
          await register();
        } catch (error) {
          if (error.code !== "DEVICE_IN_USE") throw error;
          const choice = await dialog.showMessageBox({
            type: "question",
            title: "切换登录设备",
            message: error.message,
            buttons: ["取消", "切换到本机"],
            defaultId: 0,
            cancelId: 0,
          });
          if (choice.response !== 1) throw new Error("已取消切换");
          await register(true);
        }
        save();
        lastReportedPendingWork = registration.pendingWork;
      } catch (error) {
        try {
          await request("/api/auth/sign-out", {});
        } finally {
          clear();
        }
        throw error;
      }
      return (await request("/v1/session")).data;
    }
    if (method === "session") {
      const background = args[0]?.background === true;
      const result = await session(background);
      // A newly opened renderer may have missed the stream's ready event.
      if (
        !background &&
        result?.userId &&
        eventStream.isHealthy() &&
        !event.sender.isDestroyed()
      )
        event.sender.send("desktop:sse-state", eventStream.status());
      return result;
    }
    if (!token) throw new Error("请重新登录");
    if (method === "voice.prepare" && selectedFiles?.length === 1) {
      const generation = identityGeneration;
      await verifiedSessionIdentity();
      const audio = await require("./panorama/music.cjs").prepareVoice(
        selectedFiles[0],
      );
      if (!token || generation !== identityGeneration)
        throw Error("登录状态已变更");
      return audio;
    }
    if (method.startsWith("library.")) {
      const user = ["library.cache-estimate", "library.cache-clean"].includes(
        method,
      )
        ? (await previewIdentity()).userId
        : (await verifiedSessionIdentity()).userId;
      return library.action(user, method.slice(8), args[0]);
    }
    if (
      [
        "beikeBrowser.detail",
        "beikeBrowser.login",
        "beikeBrowser.check",
        "beikeBrowser.record",
      ].includes(method)
    ) {
      const generation = identityGeneration;
      const owner =
        method === "beikeBrowser.record" && verifiedUserId
          ? verifiedUserId
          : (await verifiedSessionIdentity()).userId;
      if (generation !== identityGeneration) throw new Error("请重新登录");
      const result = await beike.run(
        method.slice("beikeBrowser.".length),
        args[0],
        owner,
        operationContext.getStore()?.record,
      );
      if (generation !== identityGeneration) throw new Error("请重新登录");
      return result;
    }
    if (method === "beikeCli.status")
      return (await request("/v1/beike-cli/status", {})).data;
    if (method === "beikeCli.search")
      return (await request("/v1/beike-cli/search", args[0] || {})).data;
    if (method === "beikeCli.detail")
      return (await request("/v1/beike-cli/detail", args[0] || {})).data;
    if (
      [
        "voice.list",
        "voice.create",
        "voice.refresh",
        "voice.preview",
        "voice.preview-public",
        "voice.remove",
      ].includes(method)
    ) {
      return (await request(`/v1/voices/${method.slice(6)}`, args[0] || {}))
        .data;
    }
    if (method === "douyin.cloud" || method === "collection.cloud") {
      const isCollection = method === "collection.cloud";
      const operations = isCollection
        ? [
            "targets/create",
            "targets/resolve-video",
            "targets/get",
            "targets/list",
            "targets/update",
            "targets/pause",
            "targets/resume",
            "targets/archive",
            "runs/list",
            "runs/get",
            "videos/list",
            "videos/get",
            "comments/list",
            "comments/get",
            "comments/sync",
            "comments/analyze",
            "lead/consent/get",
            "lead/consent/revoke",
            "lead/settings/get",
            "lead/settings/save",
            "lead/settings/trial",
            "lead/workspace/accounts",
            "lead/workspace/overview",
            "lead/workspace/works",
            "lead/workspace/comments",
            "lead/workspace/leads",
            "lead/workspace/jobs",
            "lead/workspace/outreach",
            "lead/workspace/save-review",
            "comments/analyze-batch",
            "comments/analysis/job",
            "comments/analysis/jobs",
            "comments/analysis/list",
            "comments/analysis/cancel",
            "comments/analysis/retry",
            "comments/analysis/retry-draft",
            "outreach/list",
          ]
        : [
            "accounts/list",
            "workspace",
            "records/list",
            "records/get",
            "records/quota",
            "records/reconcile",
          ];
      if (!operations.includes(args[0]))
        throw new Error(
          isCollection ? "此目标管理接口未开放" : "此发布接口未开放",
        );
      const service = isCollection ? "collection" : "douyin";
      const generation = identityGeneration;
      try {
        const { data } = await request(
          `/v1/${service}/${args[0]}`,
          args[1] || {},
        );
        if (!isCollection && args[0] === "records/reconcile")
          try {
            await onReconciled?.(data, generation);
          } catch {
            console.warn(
              "Published result saved remotely; local queue sync deferred",
            );
          }
        if (
          isCollection &&
          (args[0] === "targets/pause" || args[0] === "targets/archive")
        ) {
          const { canceledRunId, ...target } = data;
          if (canceledRunId) await onTargetStopped?.(canceledRunId, generation);
          return { ok: true, data: target };
        }
        return { ok: true, data };
      } catch (error) {
        return {
          ok: false,
          error: {
            message: formatUserError(error, "请求失败，请稍后重试"),
            status: error.status || 0,
            code: error.code,
          },
        };
      }
    }
    const userRoutes = {
      "announcements.list": "/v1/announcements",
      "announcements.read": "/v1/announcements/read",
      "announcements.popup": "/v1/announcements/popup",
      "credits.summary": "/v1/credits",
      "credits.pricing": "/v1/credits/pricing",
      "credits.usage": "/v1/credits/usage",
      "credits.activity": "/v1/credits/activity",
      "credits.packs": "/v1/credits/packs",
      "credits.redeem": "/v1/credits/redeem",
    };
    if (Object.hasOwn(userRoutes, method)) {
      try {
        return {
          ok: true,
          data: (
            await request(
              userRoutes[method] +
                (method === "credits.usage" || method === "credits.activity"
                  ? `?${new URLSearchParams(args[0])}`
                  : ""),
              method === "credits.redeem" ||
                method === "announcements.read" ||
                method === "announcements.popup"
                ? args[0] || {}
                : undefined,
            )
          ).data,
        };
      } catch (error) {
        return {
          ok: false,
          error: {
            message: formatUserError(error, "账户信息请求失败，请稍后重试"),
            status: error.status || 0,
            code: error.code,
          },
        };
      }
    }
    const exchangeRoutes = {
      "asset.register": "/v1/media-assets/register",
      "asset.get": "/v1/media-assets/get",
      "asset.availability": "/v1/media-assets/availability",
      "artifact.create": "/v1/artifacts/create",
      "artifact.get": "/v1/artifacts/get",
      "artifact.list": "/v1/artifacts/list",
      "artifact.review": "/v1/artifacts/review",
      "artifactHandoff.create": "/v1/artifact-handoffs/create",
      "artifactHandoff.get": "/v1/artifact-handoffs/get",
    };
    if (Object.hasOwn(exchangeRoutes, method)) {
      try {
        return {
          ok: true,
          data: (await request(exchangeRoutes[method], args[0] || {})).data,
        };
      } catch (error) {
        return {
          ok: false,
          error: {
            message: formatUserError(error, "作品信息同步失败，请稍后重试"),
            status: error.status || 0,
            code: error.code,
          },
        };
      }
    }
    if (typeof method === "string" && method.startsWith("panorama.")) {
      const generation = identityGeneration;
      const cachedCatalog =
        method === "panorama.factory-catalog" && args[0]?.cachedOnly === true;
      if (cachedCatalog && (!token || !verifiedUserId)) return null;
      const identity = [
        "panorama.source-restore",
        "panorama.factory-shot-preview",
        "panorama.factory-materials",
        "panorama.factory-missing-floorplans",
        "panorama.factory-list",
        "panorama.factory-detail",
        "panorama.framecraft-status",
        "panorama.framecraft-restore-cover",
      ].includes(method)
        ? await previewIdentity()
        : cachedCatalog ||
            ([
              "panorama.property-vr-status",
              "panorama.property-image-progress",
              "panorama.factory-review-shot",
            ].includes(method) &&
              token &&
              verifiedUserId)
          ? { userId: verifiedUserId }
          : await verifiedSessionIdentity();
      if (generation !== identityGeneration) throw new Error("请重新登录");
      let property;
      if (
        [
          "panorama.generate",
          "panorama.prepare",
          "panorama.property-floorplans",
          "panorama.property-beike-images",
          "panorama.property-import",
          "panorama.property-material-update",
          "panorama.property-material-remove",
          "panorama.property-vr-import",
        ].includes(method)
      ) {
        const workspace = (await request("/v1/workspace")).data;
        property = workspace.properties.find(
          (p) => p.id === args[0]?.propertyId,
        );
      }
      if (
        ([
          "panorama.source-restore",
          "panorama.property-beike-images",
          "panorama.property-floorplans",
          "panorama.property-import",
          "panorama.property-material-update",
          "panorama.property-material-remove",
        ].includes(method) ||
          (method === "panorama.property-vr-import" && args[0]?.fromListing)) &&
        args[0]?.propertyId !== "panorama-cc0-sample"
      ) {
        const owner = workflow.owner(identity.userId);
        const restore =
          method === "panorama.source-restore"
            ? library.preparePropertyPreview(
                identity.userId,
                args[0].propertyId,
              )
            : library.ensureProperty(identity.userId, args[0].propertyId);
        await restore.catch((e) => {
          if (
            (method === "panorama.source-restore" &&
              workflow.store(owner).cloudLibrary?.[
                "property:" + args[0].propertyId
              ]?.evicted) ||
            (!workflow.store(owner).imports[args[0].propertyId] &&
              ![404, 503].includes(e.status))
          )
            throw e;
        });
      }
      if (
        ["panorama.music-remove", "panorama.opening-video-remove"].includes(
          method,
        )
      ) {
        await library.removeIfSynced(
          identity.userId,
          method === "panorama.music-remove" ? "music" : "opening",
          args[0].id,
        );
      }
      const result = await workflow.handle(
        identity.userId,
        method.slice(9),
        args[0],
        property,
        () => {
          if (generation !== identityGeneration || !token)
            throw new Error("请重新登录");
        },
        undefined,
        selectedFiles,
      );
      if (generation !== identityGeneration) throw new Error("请重新登录");
      const syncError = (error) =>
        library.errors.set(
          "sync",
          formatUserError(error, "云端素材同步失败，请稍后重试"),
        );
      if (method === "panorama.property-material-remove" && result?.empty)
        void library
          .removeIfSynced(identity.userId, "property", args[0].propertyId)
          .catch(syncError);
      else if (
        (method === "panorama.property-floorplans" &&
          (result.added > 0 || result.updated > 0)) ||
        (method === "panorama.property-beike-images" &&
          Object.values(result).some((group) => group.saved)) ||
        [
          "panorama.property-import",
          "panorama.property-material-update",
          "panorama.property-material-remove",
          "panorama.opening-video-rename",
          "panorama.music-category-change",
          "panorama.music-rename",
        ].includes(method) ||
        (method === "panorama.music-import" && result?.imported?.length)
      )
        void library.action(identity.userId, "sync").catch(syncError);
      return result;
    }
    if (method === "logout") {
      clearAccess();
      const generation = identityGeneration;
      logoutGeneration = generation;
      try {
        try {
          await request("/v1/devices/release", {});
        } finally {
          if (generation === identityGeneration)
            await request("/api/auth/sign-out", {});
        }
      } finally {
        if (generation === identityGeneration) clear();
      }
      return null;
    }
    if (method === "getWorkspace") {
      const generation = identityGeneration;
      const [{ data: workspace }, identity] = await Promise.all([
        request("/v1/workspace"),
        previewIdentity(),
      ]);
      if (generation !== identityGeneration) throw new Error("请重新登录");
      return {
        ...workspace,
        properties: workflow.withPropertyCovers(
          identity.userId,
          workspace.properties,
        ),
      };
    }
    if (!commands.has(method)) throw new Error("此桌面能力未开放");
    return (await request(`/v1/commands/${method}`, args)).data;
  }
  async function observedDispatch(event, method, args, files, clickId) {
    const action = openingAction(method, args?.[0]);
    if (action && verifiedUserId) {
      const user = verifiedUserId,
        owner = workflow.owner(user);
      const operationId = safeID(args?.[0]?.operationId) || crypto.randomUUID();
      const record = (entry) => {
        if (user === verifiedUserId)
          diagnostics.log(owner, {
            at: new Date().toISOString(),
            kind: "desktop",
            stage: "opening",
            operationId,
            ...entry,
          });
      };
      const started = Date.now();
      const context = { operationId, record, failures: new Map() };
      record({ action, code: "running" });
      try {
        const result = await sentry.traceDesktopOperation(
          `opening.${action}`,
          "desktop.opening",
          { action, operationId },
          () =>
            openingContext.run(context, () =>
              dispatch(event, method, args, files, clickId),
            ),
        );
        record({
          action,
          code: result ? "ok" : "canceled",
          durationMs: Date.now() - started,
          assetId: previewRef(owner, result?.url || result?.review?.url),
        });
        return result;
      } catch (error) {
        const step = context.failures.get(error);
        record({
          action,
          code: step?.code ?? failureKind(error, "assets"),
          detail: step?.detail ?? errorDetail(error),
          ...(Number.isInteger(error?.code) &&
            error.code >= -2147483648 &&
            error.code <= 4294967295 && { exitCode: error.code }),
          durationMs: Date.now() - started,
        });
        throw error;
      }
    }
    const stage = desktopStage(method),
      started = Date.now(),
      user = verifiedUserId;
    const tracedOperations = new Set([
      "panorama.property-vr-import",
      "panorama.start",
      "panorama.retry",
      "panorama.export",
      "panorama.factory-create",
      "voice.create",
      "library.download",
      "beikeBrowser.check",
      "beikeBrowser.detail",
    ]);
    const runDispatch = () =>
      tracedOperations.has(method)
        ? sentry.traceDesktopOperation(
            `desktop.${method}`,
            "desktop.operation",
            { method, stage: stage || "operation" },
            () => dispatch(event, method, args, files, clickId),
          )
        : dispatch(event, method, args, files, clickId);
    if (!stage || !user || Object.hasOwn(catalog.operations, method))
      return runDispatch();
    let failure;
    try {
      return await runDispatch();
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      if (user === verifiedUserId)
        diagnostics.log(workflow.owner(user), {
          at: new Date().toISOString(),
          kind: "desktop",
          stage,
          code: failure ? failureKind(failure, stage) : "ok",
          detail: errorDetail(failure),
          ...(failure &&
          [
            "panorama.factory-shot-preview",
            "voice.preview",
            "voice.preview-public",
          ].includes(method)
            ? {
                requestId: previewRef(
                  workflow.owner(user),
                  args?.[0]?.shotId || args?.[0]?.id,
                ),
              }
            : {}),
          durationMs: Math.min(86400000, Math.max(0, Date.now() - started)),
        });
    }
  }
  ipcMain.handle("identity:request", async (event, method, args, clickId) => {
    try {
      return await observedDispatch(event, method, args, undefined, clickId);
    } catch (error) {
      if (
        method !== "login" &&
        !(typeof method === "string" && method.startsWith("phone."))
      ) {
        sentry.captureDesktopException(error, {
          component: "ipc",
          stage: desktopStage(method) || "request",
          action: typeof method === "string" ? method : "unknown",
          operationId: safeID(clickId),
        });
        throw toUserError(error);
      }
      return {
        error: {
          status: error.status || 0,
          message: formatUserError(
            error,
            error instanceof TypeError
              ? "暂时无法连接账号服务，请稍后重试"
              : "操作失败，请稍后重试",
          ),
          code: error.code,
        },
      };
    }
  });
  ipcMain.handle(
    "identity:files",
    async (event, method, paths, input, clickId) => {
      if (
        ![
          "panorama.opening-clip-import",
          "panorama.music-import",
          "panorama.framecraft-import",
          "panorama.framecraft-pick-cover",
          "voice.prepare",
        ].includes(method) ||
        !Array.isArray(paths) ||
        paths.length < 1 ||
        paths.length > (method === "panorama.music-import" ? 100 : 1) ||
        paths.some((file) => typeof file !== "string" || !path.isAbsolute(file))
      )
        throw Error("拖入文件无效");
      try {
        return await observedDispatch(
          event,
          method,
          [input || {}],
          paths,
          clickId,
        );
      } catch (error) {
        sentry.captureDesktopException(error, {
          component: "ipc-files",
          stage: desktopStage(method) || "assets",
          action: typeof method === "string" ? method : "unknown",
          operationId: safeID(clickId),
        });
        throw toUserError(error, "导入文件失败，请重试");
      }
    },
  );
  return {
    shutdown() {
      shuttingDown = true;
      stopSessionTimer();
      eventBus.stop();
      eventStream.stop();
      const pending = [...workflow.active.values()].map((job) => job.promise);
      for (const job of workflow.vrImports.values())
        if (job.pending) pending.push(job.pending);
      pending.push(
        ...workflow.queue.steps,
        ...workflow.sourceFlight.values(),
        beike.stop(),
      );
      workflow.stop();
      library.stop();
      workflow.publicMusic.stop();
      workflow.framecraftCloud?.stop();
      pending.push(require("./panorama/media-command.cjs").stopMediaChildren());
      return Promise.allSettled(pending)
        .then(() => workflow.close?.())
        .finally(() => diagnostics.shutdown());
    },
    get renderBusy() {
      return Boolean(workflow.active.size || workflow.queue.rendering);
    },
    lifecycle,
    platformAction(user, method, id, code, detail, taskId) {
      const action = "platform." + method;
      if (
        user !== verifiedUserId ||
        !Object.hasOwn(catalog.actions, action) ||
        !safeID(id)
      )
        return;
      diagnostics.log(workflow.owner(user), {
        at: new Date().toISOString(),
        kind: "desktop",
        stage: "publish",
        action,
        operationId: id,
        taskId: safeID(taskId),
        code,
        detail: catalog.publishErrors.includes(detail) ? detail : undefined,
      });
    },
    publishDiagnostic(user, id, entry, operationId) {
      if (user !== verifiedUserId || !safeID(id)) return;
      const action = Object.hasOwn(catalog.actions, entry.step)
        ? entry.step
        : "platform_step";
      const detail =
        entry.errorCode &&
        (catalog.publishErrors.includes(entry.errorCode)
          ? entry.errorCode
          : "EXECUTION_FAILED");
      diagnostics.log(workflow.owner(user), {
        at: entry.timestamp,
        kind: "desktop",
        stage: "publish",
        action,
        taskId: id,
        operationId: safeID(operationId),
        code: { started: "running", completed: "ok", failed: "failed" }[
          entry.status
        ],
        detail,
        durationMs: Number.isFinite(entry.durationMs)
          ? Math.max(0, Math.min(86400000, Math.round(entry.durationMs)))
          : undefined,
      });
      if (
        entry.status === "failed" &&
        detail &&
        [
          "EXECUTION_FAILED",
          "BROWSER_START_FAILED",
          "BROWSER_COMPONENT_UNAVAILABLE",
          "BROWSER_PROFILE_NEWER",
          "VIDEO_UPLOAD_FAILED",
          "VIDEO_UPLOAD_TIMEOUT",
          "COVER_UPLOAD_FAILED",
          "COVER_PREPARE_FAILED",
          "DESKTOP_ACK_TIMEOUT",
          "PUBLISH_CLICK_TIMEOUT",
          "SUBMIT_TIMEOUT",
          "QUEUE_WRITE",
          "PUBLISH_OUTCOME_UNKNOWN",
          "OUTCOME_UNRESOLVED",
        ].includes(detail)
      ) {
        const workerError = Object.assign(
          new Error(`Publish worker failed at ${action}: ${detail}`),
          { code: detail },
        );
        sentry.captureDesktopException(workerError, {
          component: "channels-worker",
          stage: "publish",
          action,
          taskId: id,
          operationId: safeID(operationId),
          code: detail,
          extra: {
            durationMs: entry.durationMs,
          },
        });
      }
    },
    get updateBusy() {
      return (
        beike.busy ||
        workflow.sourceFlight.size > 0 ||
        workflow.active.size > 0 ||
        workflow.previews.size > 0 ||
        workflow.queue.preparing.size > 0 ||
        workflow.queue.rendering ||
        workflow.queue.archiving
      );
    },
    setCloudMediaBinder(fn) {
      library.bindMedia = fn;
    },
    setArchiveOutput(register) {
      workflow.archiveOutput = async (userId, jobId, assertCurrent) => {
        const identity = await this.publishingIdentity();
        assertCurrent();
        if (identity.userId !== userId) throw new Error("登录状态已改变");
        return register(
          workflow.completedArtifactOutput(userId, jobId),
          identity,
        );
      };
    },
    onInvalidated(listener) {
      identityListeners.add(listener);
      return () => identityListeners.delete(listener);
    },
    previewIdentity,
    async publishingIdentity() {
      const generation = identityGeneration;
      const session = await onlineSession();
      if (generation !== identityGeneration || !deviceId)
        throw new Error("请重新登录");
      return { userId: session.userId, deviceId, generation };
    },
    async completedArtifactOutput(jobId) {
      const context = await this.publishingIdentity();
      const output = workflow.completedArtifactOutput(context.userId, jobId);
      if (context.generation !== identityGeneration)
        throw new Error("登录状态已改变");
      return output;
    },
    async businessRequest(route, input) {
      return (await request(route, input)).data;
    },
    async media(requestURL) {
      const identity = await previewIdentity();
      const assertCurrent = () => {
        if (
          identity.generation !== identityGeneration ||
          identity.userId !== verifiedUserId
        )
          throw Object.assign(new Error("登录状态已变更"), { status: 401 });
      };
      const url = new URL(requestURL);
      const [, owner, kind, id, filename] = url.pathname.split("/");
      if (owner === workflow.owner(identity.userId)) {
        if (kind === "opening" && /^[a-f0-9]{64}\.mp4$/.test(id) && !filename) {
          const playable = await workflow.readyOpeningFile(
            owner,
            id.slice(0, -4),
          );
          assertCurrent();
          return playable;
        }
        if (kind === "music" && !filename)
          await workflow.resolveMusic(owner, id);
        if (kind === "jobs" && ["final.mp4", "cover.jpg"].includes(filename))
          await workflow.ensureCloudFile(owner, "film", id);
      }
      assertCurrent();
      const file = await workflow.previewFile(identity.userId, url);
      assertCurrent();
      return file;
    },
  };
}
function previewRef(owner, value) {
  if (typeof value !== "string") return undefined;
  return crypto
    .createHash("sha256")
    .update(owner + "/" + value.split("?")[0])
    .digest("hex")
    .slice(0, 32);
}
module.exports = { registerAuth };
