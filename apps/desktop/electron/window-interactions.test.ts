import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
const { watchRenderer, editMenu, drainTasks, externalHttpUrl } = createRequire(
  import.meta.url,
)("./window-interactions.cjs");
it("offers one recovery for concurrent crashes and requires another user choice for a repeat", async () => {
  const contents = Object.assign(new EventEmitter(), { reload: vi.fn() });
  const window = { webContents: contents, isDestroyed: () => false };
  let respond!: (value: { response: number }) => void;
  const dialog = {
    showMessageBox: vi.fn(
      () =>
        new Promise((resolve) => {
          respond = resolve;
        }),
    ),
  };
  watchRenderer(window, dialog, () => false, vi.fn());
  const crash = (reason: string) =>
    contents.emit("render-process-gone", {}, { reason });
  crash("clean-exit");
  expect(dialog.showMessageBox).not.toHaveBeenCalled();
  crash("crashed");
  crash("oom");
  expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
  respond({ response: 0 });
  await Promise.resolve();
  expect(contents.reload).toHaveBeenCalledOnce();
  crash("crashed");
  expect(dialog.showMessageBox).toHaveBeenLastCalledWith(
    window,
    expect.objectContaining({ defaultId: 1 }),
  );
  respond({ response: 1 });
  await Promise.resolve();
  expect(contents.reload).toHaveBeenCalledOnce();
});
it("builds editing commands from Electron flags and allows copying static selected text", () => {
  expect(
    editMenu({
      isEditable: true,
      editFlags: {
        canCut: false,
        canCopy: true,
        canPaste: true,
        canSelectAll: true,
      },
    }),
  ).toEqual([
    { role: "cut", label: "剪切", enabled: false },
    { role: "copy", label: "复制", enabled: true },
    { role: "paste", label: "粘贴", enabled: true },
    { role: "selectAll", label: "全选", enabled: true },
  ]);
  expect(editMenu({ selectionText: "用户选中的文字" })).toEqual([
    { role: "copy", label: "复制" },
  ]);
  expect(editMenu({ selectionText: "" })).toEqual([]);
});
it("drains shutdown tasks promptly, tolerates failures, and enforces a timeout cap on hung tasks", async () => {
  const ran: string[] = [];
  await drainTasks(
    [
      async () => {
        ran.push("ok");
      },
      () => {
        ran.push("sync-throw");
        throw new Error("boom");
      },
      async () => {
        ran.push("async-reject");
        throw new Error("rejected");
      },
    ],
    200,
  );
  expect(ran).toEqual(["ok", "sync-throw", "async-reject"]);

  vi.useFakeTimers();
  try {
    let settled = false;
    const draining = drainTasks([() => new Promise(() => {})], 8000).then(
      () => {
        settled = true;
      },
    );
    await vi.advanceTimersByTimeAsync(7999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await draining;
    expect(settled).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});
it("only allows valid http and https external URLs", () => {
  expect(externalHttpUrl("https://example.com/notice?id=1")).toBe(
    "https://example.com/notice?id=1",
  );
  expect(externalHttpUrl("http://example.com")).toBe("http://example.com/");
  for (const bad of [
    "",
    "javascript:alert(1)",
    "file:///C:/Windows/win.ini",
    "mailto:test@example.com",
    "not a url",
    "https://example.com/" + "a".repeat(2100),
  ])
    expect(() => externalHttpUrl(bad)).toThrow();
});
