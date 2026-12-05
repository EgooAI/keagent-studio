import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { runChannelsChrome } from "./channels";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("electron", () => ({ app: { isPackaged: false } }));
vi.mock("node:child_process", () => ({ spawn }));
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
async function setup() {
  const root = await mkdtemp(path.join(os.tmpdir(), "keagent-chrome-"));
  dirs.push(root);
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(),
  });
  child.stdin.once("finish", () => {
    child.stdout.end();
    child.emit("close", 0);
  });
  spawn.mockReturnValue(child);
  return { root, profileDir: path.join(root, "chrome-profile"), child };
}
it("提交前校验失败不确认、退出保留 Chrome profile 和清理临时文件", async () => {
  const { root, profileDir, child } = await setup();
  const running = runChannelsChrome(
    { action: "publish", profileDir, expectedAccountId: "expected" },
    new AbortController().signal,
    {
      beforeSubmit: async () => {
        throw new Error("账号与已保存账号不一致");
      },
    },
  );
  child.stdout.write('{"event":"beforeSubmit"}\n');
  await expect(running).rejects.toThrow("账号与已保存账号不一致");
  const stdin = child.stdin.read().toString();
  expect(stdin).not.toContain('{"ok":true}');
  expect(JSON.parse(stdin)).toMatchObject({
    action: "publish",
    profileDir,
    expectedAccountId: "expected",
  });
  expect((await stat(profileDir)).isDirectory()).toBe(true);
  expect(await readdir(path.join(root, "debug"))).toEqual([]);
});
it("keeps only a bounded, redacted worker error tail in local diagnostics", async () => {
  const { root, profileDir, child } = await setup();
  const running = runChannelsChrome(
    { action: "publish", profileDir, expectedAccountId: "expected" },
    new AbortController().signal,
    {},
  );
  await vi.waitFor(() => expect(child.stderr.listenerCount("data")).toBe(1));
  child.stderr.write(
    "discard-this" + "x".repeat(5000) + "\nBearer test-secret\nworker stopped",
  );
  child.stdout.write('{"event":"error","code":"EXECUTION_FAILED"}\n');
  await expect(running).rejects.toThrow();
  const tail = await readFile(
    path.join(root, "debug", "last-channels-publish-error.log"),
    "utf8",
  );
  expect(tail).toContain("worker stopped");
  expect(tail).not.toMatch(/test-secret|discard-this/);
  expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(4105);
});
it("找回登录窗口通过已有 worker 发出前台请求", async () => {
  const { profileDir, child } = await setup();
  const controller = new AbortController();
  const opened = vi.fn((focus: () => void) => focus());
  const running = runChannelsChrome(
    { action: "login", profileDir },
    controller.signal,
    { opened },
  );
  child.stdout.write('{"event":"opened"}\n');
  await vi.waitFor(() => expect(opened).toHaveBeenCalledOnce());
  const commands = child.stdin
    .read()
    .toString()
    .trim()
    .split("\n")
    .map((line: string) => JSON.parse(line));
  expect(commands).toEqual([
    expect.objectContaining({ action: "login" }),
    { focus: true },
  ]);
  controller.abort();
  await expect(running).rejects.toMatchObject({ name: "AbortError" });
});

it("实名等待只提供固定二维码路径，取消用 EOF 关闭自己的进程", async () => {
  const { profileDir, child } = await setup();
  const controller = new AbortController(),
    verification = vi.fn();
  const running = runChannelsChrome(
    { action: "publish", profileDir, expectedAccountId: "expected" },
    controller.signal,
    { verification },
  );
  child.stdout.write(
    '{"event":"verification","qrFile":"../unrelated.png"}\n{"event":"verification","qrFile":"wechat_verification_qr.png"}\n',
  );
  await vi.waitFor(() => expect(verification).toHaveBeenCalledTimes(1));
  expect(path.basename(verification.mock.calls[0][0])).toBe(
    "wechat_verification_qr.png",
  );
  controller.abort(new Error("账号工作区关闭"));
  await expect(running).rejects.toThrow("账号工作区关闭");
  expect(verification).toHaveBeenLastCalledWith(undefined);
  expect(child.kill).not.toHaveBeenCalled();
});

it("抖音仅在提交获准且收到有效作品 ID 后回传结果", async () => {
  const { profileDir, child } = await setup();
  const beforeSubmit = vi.fn(async () => {});
  const receipt = vi.fn();
  const running = runChannelsChrome(
    {
      platform: "douyin",
      action: "publish",
      profileDir,
      expectedAccountId: "test-id",
    },
    new AbortController().signal,
    { beforeSubmit, receipt },
  );
  child.stdout.write('{"event":"beforeSubmit"}\n');
  await vi.waitFor(() => expect(beforeSubmit).toHaveBeenCalledOnce());
  child.stdout.end('{"event":"accepted","externalId":"7987654321098765432"}\n');
  child.emit("close", 0);
  await running;
  expect(receipt).toHaveBeenCalledWith("7987654321098765432");
});

it("缺少作品 ID 时不把页面完成事件记为抖音发布成功", async () => {
  const { profileDir, child } = await setup();
  const receipt = vi.fn();
  const running = runChannelsChrome(
    { platform: "douyin", action: "publish", profileDir },
    new AbortController().signal,
    { beforeSubmit: async () => {}, receipt },
  );
  child.stdout.write('{"event":"beforeSubmit"}\n{"event":"accepted"}\n');
  await expect(running).rejects.toMatchObject({ code: "RECEIPT_UNCONFIRMED" });
  expect(receipt).not.toHaveBeenCalled();
});

it.each([
  ["wait_desktop_ack", "DESKTOP_ACK_TIMEOUT"],
  ["click_publish_button", "PUBLISH_CLICK_TIMEOUT"],
])("将 %s 的超时步骤和原因传给桌面执行记录", async (step, code) => {
  const { profileDir, child } = await setup();
  const onStep = vi.fn();
  const running = runChannelsChrome(
    { platform: "douyin", action: "publish", profileDir },
    new AbortController().signal,
    { beforeSubmit: async () => {}, step: onStep },
  );
  child.stdout.write(
    '{"event":"step","step":"wait_desktop_ack"}\n{"event":"beforeSubmit"}\n',
  );
  if (step === "click_publish_button")
    child.stdout.write(JSON.stringify({ event: "step", step }) + "\n");
  child.stdout.write(JSON.stringify({ event: "error", code }) + "\n");
  await expect(running).rejects.toMatchObject({ code });
  expect(onStep).toHaveBeenLastCalledWith(step);
});
