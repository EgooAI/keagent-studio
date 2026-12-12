// The installer is started only after the window accepts its normal close (including draft prompts).
function createUpdates({
  updater,
  version,
  busy,
  closeWindow,
  changed,
  onError,
}) {
  let phase = updater ? "idle" : "unavailable";
  let nextVersion;
  let releaseNotes;
  let percent = 0;
  let failureReason;
  const state = () => ({
    phase,
    version,
    nextVersion,
    releaseNotes,
    percent,
    failureReason,
    busy: ["downloading", "ready"].includes(phase) && busy(),
  });
  const set = (value) => {
    phase = value;
    if (value !== "error") failureReason = undefined;
    changed();
  };
  const failed = (error) => {
    const details =
      String(error?.code || "") + " " + String(error?.message || "");
    const isNetwork =
      /network|ENOTFOUND|ECONN|timeout|offline|ERR_INTERNET|ETIMEDOUT/i.test(
        details,
      );
    failureReason = /ENOSPC|disk.*full/i.test(details)
      ? "磁盘空间不足，请释放空间后重试"
      : /signature|checksum|sha512|签名|校验/i.test(details)
        ? "更新包校验失败，请重新下载"
        : /EACCES|EPERM|permission/i.test(details)
          ? "无法写入更新文件，请检查安装目录权限"
          : isNetwork
            ? "无法连接更新服务，请检查网络后重试"
            : "更新服务或安装包暂不可用，请稍后重试";
    if (!isNetwork && typeof onError === "function") {
      onError(error, { phase, nextVersion });
    }
    set("error");
  };
  const readTarget = (info) => {
    if (nextVersion !== info.version) releaseNotes = undefined;
    nextVersion = info.version;
    const notes = Array.isArray(info.releaseNotes)
      ? info.releaseNotes.find((entry) => entry.version === nextVersion)?.note
      : info.releaseNotes;
    if (typeof notes === "string") releaseNotes = notes.trim();
  };
  if (updater) {
    updater.autoDownload = true;
    updater.autoInstallOnAppQuit = false;
    updater.disableDifferentialDownload = false;
    updater.on("update-not-available", () => {
      nextVersion = undefined;
      releaseNotes = undefined;
      set("current");
    });
    updater.on("update-available", (info) => {
      readTarget(info);
      percent = 0;
      set("downloading");
    });
    updater.on("download-progress", (progress) => {
      percent = Math.min(100, Math.max(0, Math.round(progress.percent)));
      set("downloading");
    });
    updater.on("update-downloaded", (info) => {
      readTarget(info);
      set("ready");
    });
    updater.on("error", failed);
  }
  return {
    state,
    check() {
      if (updater && ["idle", "current", "error"].includes(phase)) {
        nextVersion = undefined;
        releaseNotes = undefined;
        set("checking");
        void updater
          .checkForUpdates()
          .then((result) => result?.downloadPromise)
          .catch(failed);
      }
      return state();
    },
    install() {
      if (phase === "ready" && !busy()) {
        set("closing");
        closeWindow();
      }
      return state();
    },
    cancelClose() {
      if (phase === "closing") set("ready");
    },
    installAfterClose() {
      if (phase !== "closing") return false;
      updater.quitAndInstall(false, true);
      return true;
    },
  };
}

// NSIS waits for the new renderer to mount before committing the upgrade.
// A one-time pipe works across UAC without granting write access to Program Files.
function signalUpdateReady(token) {
  if (!/^[a-f0-9]{64}$/i.test(token)) return;
  const ready = require("node:net").createServer((socket) => socket.destroy());
  ready.once("error", (error) => {
    console.warn("无法通知安装程序更新已启动", error.code);
  });
  ready.listen("\\\\.\\pipe\\wendujia-update-" + token, () => {
    setTimeout(() => ready.close(), 15000).unref();
  });
  ready.unref();
  return ready;
}
module.exports = { createUpdates, signalUpdateReady };
