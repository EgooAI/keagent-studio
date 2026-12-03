const path = require("node:path");
const { app, BrowserWindow, protocol } = require("electron");
const {
  previewMediaResponse,
} = require("../../apps/desktop/electron/media-protocol.cjs");

protocol.registerSchemesAsPrivileged([
  {
    scheme: "keagent",
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);
const file = path.resolve(
  __dirname,
  "../../apps/desktop/public/media/demo-property.mp4",
);
const media = {
  media: async (href) => {
    const url = new URL(href);
    if (url.pathname.endsWith("/preview.wav"))
      return path.join(app.getPath("userData"), "preview.wav");
    if (url.pathname.endsWith("/preview.mp3"))
      return path.resolve(
        __dirname,
        "../../apps/desktop/electron/panorama/music/calm-v1.mp3",
      );
    return file;
  },
};
let window;
app.whenReady().then(() => {
  protocol.handle("keagent", (request) => {
    const url = new URL(request.url);
    if (url.hostname === "app")
      return new Response(
        '<video muted controls preload="metadata"></video><audio muted controls preload="metadata"></audio>',
        {
          headers: { "Content-Type": "text/html" },
        },
      );
    return previewMediaResponse(request, url, {
      identity: media,
      publishing: media,
    });
  });
  window = new BrowserWindow({
    show: false,
    webPreferences: { backgroundThrottling: false },
  });
  void window.loadURL("keagent://app/index.html");
});
