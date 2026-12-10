import { expect, test } from "@playwright/test";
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

test("全局更新提醒支持后台下载、任务结束提醒和按版本稍后再装", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let state = {
      phase: "idle",
      version: "1.0.0",
      nextVersion: "",
      percent: 0,
      busy: false,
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
  });
  const publish = (
    phase: string,
    nextVersion: string,
    busy = false,
    notify = true,
  ) =>
    page.evaluate(
      ({ phase, nextVersion, busy, notify }) => {
        (window as any).updateFixture.publish(
          { phase, nextVersion, busy },
          notify,
        );
      },
      { phase, nextVersion, busy, notify },
    );
  const notice = page.getByRole("complementary", { name: "版本更新提醒" });
  await page.goto("/#/dashboard");
  await expect(
    page.getByRole("link", { name: "偏好与账号", exact: true }),
  ).toBeVisible();
  await publish("downloading", "9.1.0");
  await expect(notice).toContainText("发现新版本 v9.1.0");
  await notice.getByRole("link", { name: "查看更新内容" }).click();
  await expect(page).toHaveURL(/settings\/about$/);
  await expect(
    page.getByRole("region", { name: "版本更新内容" }),
  ).toContainText("v9.1.0");
  await page.getByRole("link", { name: "工作台", exact: true }).click();
  await expect(notice).toHaveCount(0);
  await publish("ready", "9.1.0", true);
  const badge = page.getByRole("link", { name: "偏好与账号，可更新" });
  await expect(badge).toBeVisible();
  await expect(notice).toHaveCount(0);
  await publish("ready", "9.1.0", false, false);
  await expect(notice).toContainText("新版 v9.1.0 已准备好");
  await notice.getByRole("button", { name: /^稍\s*后$/ }).click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "偏好与账号", exact: true }),
  ).toBeVisible();
  await publish("ready", "9.1.0");
  await expect(badge).toBeVisible();
  await expect(notice).toHaveCount(0);
  await badge.click();
  await expect(page.getByRole("button", { name: "重启并更新" })).toBeEnabled();
  await page.getByRole("link", { name: "工作台", exact: true }).click();
  await publish("ready", "9.2.0");
  await expect(notice).toContainText("新版 v9.2.0 已准备好");
  expect(
    await page.evaluate(() => (window as any).updateFixture.installs()),
  ).toBe(0);
  await notice.getByRole("button", { name: "重启并更新" }).click();
  await expect
    .poll(() => page.evaluate(() => (window as any).updateFixture.installs()))
    .toBe(1);
  await expect(notice).toHaveCount(0);
});
