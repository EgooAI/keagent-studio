import { expect, test, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import manifest from "../../package.json" with { type: "json" };
const { version } = manifest;

test("检查更新前可读本版归档，检查后显示目标版本和更新内容", async ({
  page,
}) => {
  await page.addInitScript((version) => {
    let ready = false;
    Object.assign(window, {
      desktop: {
        request: async () => undefined,
        updates: {
          request: async (action: string) => {
            if (action === "check") ready = true;
            return {
              version,
              phase: ready ? "ready" : "idle",
              nextVersion: ready ? "9.0.0" : undefined,
              releaseNotes: ready ? "测试新版的更新内容" : undefined,
            };
          },
          subscribe: () => () => {},
        },
      },
    });
  }, version);
  await page.goto("/#/settings/about");
  const notes = page.getByRole("region", { name: "版本更新内容" });
  await expect(notes).toContainText(`v${version} 更新内容`);
  await expect(notes.locator("p")).toHaveText(
    readFileSync(`docs/desktop-releases/${version}.md`, "utf8").trim(),
  );
  await page.getByRole("button", { name: "检查更新" }).click();
  await expect(notes).toContainText("v9.0.0 更新内容");
  await expect(notes.locator("p")).toHaveText("测试新版的更新内容");
  await expect(page.getByRole("button", { name: "重启并更新" })).toBeVisible();
});

async function startup(page: Page, phase = "downloading", busy = false) {
  await page.addInitScript(
    ({ phase, busy }) => {
      let state = {
        phase,
        version: "1.0.0",
        nextVersion: "9.1.0",
        percent: 42,
        busy,
        releaseNotes:
          "优化房源带看模板，配音结束时画面同步结束。\n支持在工作台直接查看更新内容。",
      };
      let installs = 0;
      const listeners = new Set<() => void>();
      Object.assign(window, {
        desktop: {
          request: async () => undefined,
          updates: {
            request: async (action: string) => {
              if (action === "install") {
                installs++;
                if (!state.busy) state = { ...state, phase: "closing" };
              }
              if (action === "check")
                state = { ...state, phase: "downloading" };
              return { ...state };
            },
            subscribe: (listener: () => void) => {
              listeners.add(listener);
              return () => listeners.delete(listener);
            },
          },
        },
        updateFixture: {
          publish(change: Partial<typeof state>, notify = true) {
            state = { ...state, ...change };
            if (notify) listeners.forEach((fn) => fn());
          },
          installs: () => installs,
        },
      });
    },
    { phase, busy },
  );
  await page.goto("/#/dashboard");
  await expect(page.getByRole("link", { name: /偏好与账号/ })).toBeVisible();
  const dialog = page.getByRole("dialog", { name: /发现新版本/ });
  return {
    dialog,
    update: dialog.getByRole("button", { name: "立即更新" }),
    later: dialog.getByRole("button", { name: "稍后更新" }),
    installs: () =>
      page.evaluate(() => (window as any).updateFixture.installs()),
    publish: (change: Record<string, unknown>, notify = true) =>
      page.evaluate(
        ({ change, notify }) =>
          (window as any).updateFixture.publish(change, notify),
        { change, notify },
      ),
  };
}

test("启动即显示居中更新弹窗，下载中点击一次，准备好自动重启且只请求一次", async ({
  page,
}) => {
  const { dialog, update, publish, installs } = await startup(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("发现新版本 v9.1.0");
  await expect(dialog).toContainText("当前版本 v1.0.0");
  await expect(dialog).toContainText("优化房源带看模板");
  await expect(dialog.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "42",
  );
  const box = await dialog.boundingBox();
  expect(box!.width).toBeGreaterThan(540);
  expect(box!.x + box!.width / 2).toBeCloseTo(
    page.viewportSize()!.width / 2,
    -1,
  );
  await update.click();
  await expect(dialog).toContainText("下载后自动重启");
  await publish({ percent: 91 });
  await expect(dialog.getByRole("progressbar")).toHaveAttribute(
    "aria-valuenow",
    "91",
  );
  expect(await installs()).toBe(0);
  await publish({ phase: "ready" });
  await expect.poll(installs).toBe(1);
  await expect(dialog).toHaveCount(0);
});

test("稍后更新可取消自动重启，同版本不再提示，下一版本可直接更新", async ({
  page,
}) => {
  const { dialog, update, later, publish, installs } = await startup(page);
  await update.click();
  await later.click();
  await publish({ phase: "ready" });
  await expect(dialog).toHaveCount(0);
  expect(await installs()).toBe(0);
  await page.reload();
  await publish({ phase: "ready" });
  const badge = page.getByRole("link", { name: "偏好与账号，可更新" });
  await expect(badge).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await badge.click();
  await expect(page.getByRole("button", { name: "重启并更新" })).toBeEnabled();
  await page.getByRole("link", { name: "工作台", exact: true }).click();
  await publish({ phase: "ready", nextVersion: "9.2.0" });
  await expect(dialog).toContainText("发现新版本 v9.2.0");
  expect(await installs()).toBe(0);
  await update.click();
  await expect.poll(installs).toBe(1);
  await expect(dialog).toHaveCount(0);
});

test("任务忙时仅显示角标，空闲后提示，任务打断下载时取消自动重启", async ({
  page,
}) => {
  const { dialog, update, publish, installs } = await startup(
    page,
    "downloading",
    true,
  );
  await expect(
    page.getByRole("link", { name: "偏好与账号，下载中" }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await publish({ busy: false }, false);
  await update.click();
  await publish({ phase: "ready", busy: true });
  await expect(
    page.getByRole("link", { name: "偏好与账号，可更新" }),
  ).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await publish({ busy: false }, false);
  await expect(update).toBeEnabled();
  expect(await installs()).toBe(0);
});

test("下载失败可在弹窗重试，重试成功后不沿用旧的重启选择", async ({ page }) => {
  const { dialog, update, publish, installs } = await startup(page);
  await update.click();
  await publish({ phase: "error", failureReason: "磁盘空间不足" });
  await expect(dialog).toContainText("磁盘空间不足");
  await dialog.getByRole("button", { name: "重新检查" }).click();
  await expect(update).toBeEnabled();
  await publish({ phase: "ready" });
  await expect(dialog).toContainText("更新已下载");
  expect(await installs()).toBe(0);
});
