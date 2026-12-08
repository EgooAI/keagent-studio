const { contextBridge, ipcRenderer } = require("electron");

// MessagePorts cross isolated worlds by DOM transfer. Only the port is handed
// to the local page; the IpcRendererEvent stays in the sandboxed preload.
contextBridge.exposeInMainWorld("keagentGpu", {
  onConnect(callback) {
    contextBridge.executeInMainWorld({
      func: (onPort) => {
        window.addEventListener(
          "message",
          (event) => {
            if (
              event.source === window &&
              event.data === "panorama-gpu-connect"
            )
              onPort(event.ports[0]);
          },
          { once: true },
        );
      },
      args: [callback],
    });
    ipcRenderer.once("panorama-gpu-connect", ({ ports }) => {
      window.postMessage("panorama-gpu-connect", "*", ports);
    });
  },
});
