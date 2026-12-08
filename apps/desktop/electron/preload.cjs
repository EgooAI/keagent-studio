const { contextBridge, ipcRenderer, webUtils } = require("electron");
ipcRenderer.on("identity:resume", () =>
  window.dispatchEvent(new Event("keagent:check-session")),
);
ipcRenderer.on("identity:expired", (_, message) =>
  window.dispatchEvent(
    new CustomEvent("keagent:unauthorized", { detail: { message } }),
  ),
);
ipcRenderer.on("desktop:sse-event", (_, { type }) =>
  window.dispatchEvent(
    new CustomEvent("keagent:sse-event", { detail: { type } }),
  ),
);
ipcRenderer.on("desktop:sse-state", (_, { healthy, state }) =>
  window.dispatchEvent(
    new CustomEvent("keagent:sse-state", { detail: { healthy, state } }),
  ),
);
ipcRenderer.on("credits:problem", (_, code) => {
  if (code === "CREDITS_INSUFFICIENT")
    window.dispatchEvent(new Event("keagent:insufficient-credits"));
  if (code === "ACCOUNT_EXPIRED")
    window.dispatchEvent(new Event("keagent:account-expired"));
});
// The scoped ID follows only work started by this click. Timers and concurrent
// operations never inherit an earlier click merely because it happened recently.
let activeClick;
window.addEventListener(
  "click",
  (event) => {
    const action = event.target?.closest?.("[data-diag]")?.dataset.diag;
    if (!event.isTrusted || !action || action.length > 120) return;
    const id = crypto.randomUUID();
    activeClick = { event, id };
    void ipcRenderer
      .invoke("identity:request", "diagnostics.ui", [
        { action, operationId: id },
      ])
      .catch(() => {});
    setTimeout(() => {
      if (activeClick?.id === id) activeClick = undefined;
    }, 0);
  },
  true,
);
window.addEventListener(
  "change",
  (event) => {
    const action =
      event.target?.closest?.("[data-diag-change]")?.dataset.diagChange;
    if (!event.isTrusted || !action || action.length > 120) return;
    void ipcRenderer
      .invoke("identity:request", "diagnostics.ui", [{ action }])
      .catch(() => {});
  },
  true,
);
function clickId() {
  return activeClick?.event.eventPhase ? activeClick.id : undefined;
}

function cleanIpcError(error) {
  if (!(error instanceof Error)) return error;
  let text = String(error.message || "").trim();
  const ipcPrefix = /^Error invoking remote method '[^']+':\s*/i;
  while (ipcPrefix.test(text)) text = text.replace(ipcPrefix, "").trim();
  text = text
    .replace(/^(?:Error|TypeError|RangeError|SyntaxError):\s*/i, "")
    .trim();
  const next = new Error(text || "操作失败，请稍后重试");
  if (error.name) next.name = error.name;
  if (error.code !== undefined) next.code = error.code;
  if (error.status !== undefined) next.status = error.status;
  return next;
}
function invoke(channel, ...args) {
  return ipcRenderer.invoke(channel, ...args).catch((error) => {
    throw cleanIpcError(error);
  });
}

contextBridge.exposeInMainWorld(
  "desktop",
  Object.freeze({
    events: Object.freeze({
      subscribe: (listener) => {
        const handler = (_, payload) => listener(payload);
        ipcRenderer.on("desktop:events", handler);
        // Replay current health after mounting or reloading an already connected window.
        void invoke("identity:request", "events.state", []).catch(() => {});
        return () => ipcRenderer.removeListener("desktop:events", handler);
      },
    }),
    artifactMedia: Object.freeze({
      request: (method, input = {}) =>
        invoke("artifact-media:request", method, input),
    }),
    publishing: Object.freeze({
      request: (method, input = {}) =>
        invoke("douyin:request", method, input, clickId()),
      subscribe: (listener) => {
        const handler = () => listener();
        ipcRenderer.on("douyin:changed", handler);
        return () => ipcRenderer.removeListener("douyin:changed", handler);
      },
    }),
    setTheme: (mode) => invoke("window:theme", mode),
    openExternal: (url) => invoke("window:open-external", url),
    updates: Object.freeze({
      request: (action) => invoke("updates:request", action),
      subscribe: (listener) => {
        const handler = () => listener();
        ipcRenderer.on("updates:changed", handler);
        return () => ipcRenderer.removeListener("updates:changed", handler);
      },
    }),
    importMedia: (method, files, input = {}) => {
      const paths = files.map((file) => webUtils.getPathForFile(file));
      return invoke("identity:files", method, paths, input, clickId());
    },
    platform: process.platform,
    mode: "authenticated",
    request: (method, args) =>
      invoke("identity:request", method, args, clickId()),
  }),
);
