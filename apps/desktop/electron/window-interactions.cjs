// Recovery always requires an explicit user choice. Duplicate crash notifications share one prompt.
function watchRenderer(window, dialog, isQuitting, lifecycle) {
  let pending = false,
    lastReload = 0;
  window.webContents.on("render-process-gone", async (_event, { reason }) => {
    lifecycle(reason === "clean-exit" ? "observed" : "interrupted");
    if (
      reason === "clean-exit" ||
      isQuitting() ||
      pending ||
      window.isDestroyed()
    )
      return;
    const repeated = lastReload > 0 && Date.now() - lastReload < 60000;
    pending = true;
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        message: "工作台界面意外关闭",
        detail: repeated
          ? "界面短时间内再次异常，可稍后从托盘重新打开。"
          : "重新加载即可恢复工作台。",
        buttons: ["重新加载", "稍后"],
        defaultId: repeated ? 1 : 0,
        cancelId: 1,
      });
      if (response === 0 && !window.isDestroyed()) {
        lastReload = Date.now();
        window.webContents.reload();
      }
    } finally {
      pending = false;
    }
  });
}
function editMenu({ isEditable, selectionText, editFlags }) {
  if (!isEditable)
    return selectionText ? [{ label: "复制", role: "copy" }] : [];
  return [
    { label: "剪切", role: "cut", enabled: editFlags.canCut },
    { label: "复制", role: "copy", enabled: editFlags.canCopy },
    { label: "粘贴", role: "paste", enabled: editFlags.canPaste },
    { label: "全选", role: "selectAll", enabled: editFlags.canSelectAll },
  ];
}
async function drainTasks(tasks, timeoutMs = 8000) {
  let timer;
  const work = Promise.allSettled(
    tasks.map((task) => Promise.resolve().then(() => task?.())),
  );
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
function externalHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 2048)
    throw new Error("链接地址无效");
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("链接地址无效");
  }
  if (!["http:", "https:"].includes(parsed.protocol))
    throw new Error("仅支持打开网页链接");
  return parsed.toString();
}
module.exports = { watchRenderer, editMenu, drainTasks, externalHttpUrl };
