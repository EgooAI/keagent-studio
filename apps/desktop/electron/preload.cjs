const { contextBridge, ipcRenderer, webUtils } = require("electron");
ipcRenderer.on("identity:resume", () =>
  window.dispatchEvent(new Event("keagent:check-session")),
);
ipcRenderer.on("identity:expired", (_, message) =>
  window.dispatchEvent(
    new CustomEvent("keagent:unauthorized", { detail: { message } }),
  ),
);
ipcRenderer.on("credits:problem", (_, code) => {
  if (code === "CREDITS_INSUFFICIENT")
    window.dispatchEvent(new Event("keagent:insufficient-credits"));
  if (code === "ACCOUNT_EXPIRED")
    window.dispatchEvent(new Event("keagent:account-expired"));
});
contextBridge.exposeInMainWorld(
  "desktop",
  Object.freeze({
    artifactMedia: Object.freeze({
      request: (method, input = {}) =>
        ipcRenderer.invoke("artifact-media:request", method, input),
    }),
    publishing: Object.freeze({
      request: (method, input = {}) =>
        ipcRenderer.invoke("douyin:request", method, input),
      subscribe: (listener) => {
        const handler = () => listener();
        ipcRenderer.on("douyin:changed", handler);
        return () => ipcRenderer.removeListener("douyin:changed", handler);
      },
    }),
    updates: Object.freeze({
      request: (action) => ipcRenderer.invoke("updates:request", action),
      subscribe: (listener) => {
        const handler = () => listener();
        ipcRenderer.on("updates:changed", handler);
        return () => ipcRenderer.removeListener("updates:changed", handler);
      },
    }),
    importMedia: (method, files, input = {}) => {
      const paths = files.map((file) => webUtils.getPathForFile(file));
      return ipcRenderer.invoke("identity:files", method, paths, input);
    },
    platform: process.platform,
    mode: "authenticated",
    request: (method, args) =>
      ipcRenderer.invoke("identity:request", method, args),
  }),
);
