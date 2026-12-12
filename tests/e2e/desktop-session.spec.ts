import { expect, test, type Page } from "@playwright/test";
import { createInitialWorkspace } from "../../packages/api-client/src/fixtures";

async function openDesktop(
  page: Page,
  initial = "online",
  notices: unknown = [],
  workspace = createInitialWorkspace(),
  updateReady = false,
) {
  await page.clock.install();
  await page.addInitScript(
    ({ workspace, initial, notices, updateReady }) => {
      const session = {
        userId: "user",
        sessionId: "session",
        name: "内测",
        email: "test@example.test",
        role: "user",
      };
      window.desktop = {
        mode: "authenticated",
        platform: "win32",
        updates: updateReady ? {
          request: async () => ({
            phase: "ready", version: "1.0.0", nextVersion: "9.2.0",
            releaseNotes: "更新测试", busy: false, percent: 100,
          }),
          subscribe: () => () => {},
        } : undefined,
        async setTheme(mode) {
          document.documentElement.dataset.nativeTheme = mode;
        },
        async request(method) {
          if (method === "getWorkspace") {
            if (initial === "workspace-error") throw Error("连接暂时中断");
            if (initial === "render-error")
              return { ...workspace, profile: null };
            return workspace;
          }
          if (method === "announcements.list")
            return { ok: true, data: notices };
          if (method === "announcements.popup")
            return { ok: true, data: { show: true } };
          if (method !== "session") return { ok: true, data: {} };
          const state = document.documentElement.dataset;
          state.polls = String(Number(state.polls || 0) + 1);
          const result = state.result ?? initial;
          if (result === "offline") throw new Error("fetch failed");
          if (result === "unavailable")
            return { error: { status: 503, message: "服务暂不可用" } };
          if (result === "revoked")
            return { error: { status: 403, message: "设备已解绑" } };
          if (state.result === "slow")
            await new Promise((resolve) =>
              window.addEventListener("test:release", resolve, { once: true }),
            );
          return session;
        },
      };
    },
    { workspace, initial, notices, updateReady },
  );
  await page.goto("http://127.0.0.1:5183/#/dashboard");
}

test("正式工作区错误页可以进入诊断，渲染异常提供恢复入口", async ({ page }) => {
  await openDesktop(page, "workspace-error");
  await expect(page.getByText("工作区数据暂时无法读取")).toBeVisible();
  await expect(page.getByRole("button", { name: "重置演示" })).toHaveCount(0);
  await page.getByRole("button", { name: "前往诊断与日志" }).click();
  await expect(page.locator(".diagnostics-page")).toBeVisible();
});
test("渲染异常提供三个恢复入口", async ({ page }) => {
  await openDesktop(page, "render-error");
  for (const name of ["重新加载", "返回工作台", "反馈故障"])
    await expect(page.getByRole("button", { name })).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "导出故障信息" }).click(),
  ]);
  expect(download.suggestedFilename()).toContain("界面故障");
  await page.getByRole("button", { name: "反馈故障" }).click();
  await expect(page.locator(".diagnostics-page")).toBeVisible();
});

test("声音与片头页面加载失败后仍可切换页面，恢复后可重试原页面", async ({
  page,
}) => {
  await page.route("**/pages/StyleHubPage.tsx*", (route) => route.abort());
  await openDesktop(page);
  const style = page.getByRole("link", { name: "声音与片头", exact: true });
  await style.click();
  await expect(
    page.getByRole("alert").filter({ hasText: "当前页面暂时无法显示" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "房源画册", exact: true }).click();
  await expect(page.getByRole("heading", { name: "房源画册" })).toBeVisible();
  await style.click();
  await page.unroute("**/pages/StyleHubPage.tsx*");
  await page.getByRole("button", { name: "重新加载当前页" }).click();
  await expect(page.getByRole("heading", { name: "声音与片头" })).toBeVisible();
  // The test bridge returns incomplete voice and pricing data. Their failures stay local.
  await expect(page.getByText("无法加载音色", { exact: true })).toBeVisible();
  await expect(page.getByText("暂时无法获取复刻价格")).toBeVisible();
  await expect(page.getByRole("button", { name: "刷新列表" })).toBeVisible();
});

test("工作台缺少实景时获取房源素材按钮文字清晰且可进入素材页", async ({ page }) => {
  const workspace = createInitialWorkspace();
  const property = workspace.properties[0];
  property.importStatus = "incomplete";
  property.propertyNumber = "";
  await openDesktop(page, "online", [], workspace);
  const button = page.getByRole("button", { name: "获取房源素材", exact: true });
  for (const theme of ["light", "dark"]) {
    if (theme === "dark") await page.getByRole("button", { name: /切换.*深色/ }).click();
    await expect(button.locator("span")).toHaveCSS("color", "rgb(255, 255, 255)");
    await button.hover();
    await expect(button.locator("span")).toHaveCSS("color", "rgb(255, 255, 255)");
    await page.mouse.move(0, 0);
  }
  await button.click();
  await expect(page).toHaveURL(new RegExp(`/properties/${property.id}\\?tab=materials$`));
});

test("Windows 标题栏在首次挂载和切换主题时同步更新", async ({ page }) => {
  await openDesktop(page);
  await expect(page.locator("html")).toHaveAttribute(
    "data-native-theme",
    "light",
  );
  await page.getByRole("button", { name: /切换.*深色/ }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-native-theme",
    "dark",
  );
});

test("登录前也能看到启动更新弹窗", async ({ page }) => {
  await openDesktop(page, "revoked", [], createInitialWorkspace(), true);
  await expect(page.locator("#login-title")).toBeVisible();
  const modal = page.getByRole("dialog", { name: /发现新版本 v9.2.0/ });
  await expect(modal.getByRole("button", { name: "立即更新" })).toBeEnabled();
  await modal.getByRole("button", { name: "稍后更新" }).click();
  await expect(modal).toHaveCount(0);
});

test("启动时更新与新公告依次弹出，选择稍后后仍能阅读公告", async ({ page }) => {
  await openDesktop(page, "online", [{
    id: "first", title: "工作台新公告", body: "查看本周房源动态。",
    publishedAt: "2026-12-01T08:00:00Z", read: false, muted: false,
  }], createInitialWorkspace(), true);
  const dialogs = page.getByRole("dialog");
  await expect(page.getByRole("button", { name: /公告，有 1 条未读/ })).toBeVisible();
  await expect(dialogs).toHaveCount(1);
  await expect(dialogs).toContainText("发现新版本 v9.2.0");
  await dialogs.getByRole("button", { name: "稍后更新" }).click();
  await expect(dialogs).toHaveCount(1);
  await expect(dialogs).toContainText("工作台新公告");
  await dialogs.getByRole("button", { name: "我知道了" }).click();
  await expect(dialogs).toHaveCount(0);
});

test("公告响应格式异常时保留工作台，重试后可阅读恢复的公告", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await openDesktop(page, "online", {});
  await page.getByRole("button", { name: "公告", exact: true }).click();
  await expect(page.getByText("公告暂时无法刷新")).toBeVisible();
  await page.evaluate(() => {
    const desktop = window.desktop!;
    const original = desktop.request.bind(desktop);
    let retried = false;
    window.addEventListener(
      "click",
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('[data-diag="ui.AnnouncementInbox.重试"]')
        )
          retried = true;
      },
      { capture: true },
    );
    desktop.request = async (method, args) =>
      method === "announcements.list" && retried
        ? {
            ok: true,
            data: [
              {
                id: "restored-notice",
                title: "公告服务恢复",
                body: "这条公告来自重试后的响应。",
                publishedAt: "2026-12-01T08:00:00Z",
                read: false,
                muted: false,
              },
            ],
          }
        : original(method, args);
  });
  await page.getByRole("button", { name: /^重\s*试$/ }).click();
  await expect(page.getByText("这条公告来自重试后的响应。")).toBeVisible();
  await expect(page.getByText("公告暂时无法刷新")).toBeHidden();
  expect(errors).toEqual([]);
});

test("桌面会话在短暂断网后保留工作台，失效后停在登录页", async ({ page }) => {
  await openDesktop(page);
  const sidebar = page.locator(".sidebar");
  await expect(
    sidebar.getByRole("link", { name: "温度家 工作台" }),
  ).toBeVisible();
  await expect(
    sidebar.getByText("实景 · 温暖讲房", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveTitle("温度家 · 房产创作工作台");
  // A remount would discard unsaved component state as well as this marker.
  await sidebar.evaluate((el) => el.setAttribute("data-original", "yes"));
  const tick = async (result: string) => {
    const previous = await page.evaluate((value) => {
      document.documentElement.dataset.result = value;
      return Number(document.documentElement.dataset.polls);
    }, result);
    await page.clock.fastForward(15_000);
    await expect
      .poll(() =>
        page.evaluate(() => Number(document.documentElement.dataset.polls)),
      )
      .toBe(previous + 1);
  };
  await tick("offline");
  await expect(sidebar).toHaveAttribute("data-original", "yes", {
    timeout: 2000,
  });
  await page.clock.fastForward(120_000);
  await expect(
    page.getByRole("status").filter({ hasText: "网络连接中断，正在重连…" }),
  ).toBeVisible();
  await tick("unavailable");
  await expect(sidebar).toHaveAttribute("data-original", "yes");
  await tick("online");
  await expect(sidebar).toHaveAttribute("data-original", "yes");
  await tick("slow");
  const pending = await page.locator("html").getAttribute("data-polls");
  await page.clock.fastForward(30_000);
  await expect(page.locator("html")).toHaveAttribute("data-polls", pending!);
  await page.evaluate(() => window.dispatchEvent(new Event("test:release")));
  await tick("revoked");
  const login = page.getByRole("heading", { name: "登录 温度家" });
  await expect(login).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.result = "online";
  });
  await page.clock.fastForward(30_000);
  await expect(login).toBeVisible();
  // A deliberate sign-in starts monitoring again, including transient failures.
  await page.evaluate(() => {
    document.documentElement.dataset.result = "unavailable";
  });
  await page.getByRole("textbox", { name: /邮箱/ }).fill("user@example.test");
  await page.getByLabel("密码", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: /^登\s*录$/ }).click();
  await expect(page.getByText("暂时无法连接登录服务，正在重试…")).toBeVisible();
  await tick("online");
  await expect(sidebar).toBeVisible();
});

test("启动时服务不可用会等待验证，用户退出后忽略迟到的会话响应", async ({
  page,
}) => {
  await openDesktop(page, "unavailable");
  await expect(page.getByText("暂时无法连接登录服务，正在重试…")).toBeVisible();
  await expect(page.locator(".sidebar, .login-panel")).toHaveCount(0);
  await page.evaluate(() => {
    document.documentElement.dataset.result = "online";
  });
  await page.clock.fastForward(15_000);
  await expect(page.locator(".sidebar")).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.result = "slow";
  });
  await page.clock.fastForward(15_000);
  await page.getByRole("button", { name: "个人面板" }).click();
  await page.getByRole("button", { name: "退出登录" }).click();
  const login = page.getByRole("heading", { name: "登录 温度家" });
  await expect(login).toBeVisible();
  await page.evaluate(() => {
    document.documentElement.dataset.result = "online";
    window.dispatchEvent(new Event("test:release"));
  });
  await page.clock.fastForward(30_000);
  await expect(login).toBeVisible();
});

test("回到窗口、恢复联网与唤醒时立即复核资格，保留后端的退出原因", async ({
  page,
}) => {
  await openDesktop(page);
  await expect(page.locator(".sidebar")).toBeVisible();
  for (const event of ["focus", "online", "keagent:check-session"]) {
    const previous = await page.evaluate((event) => {
      const state = document.documentElement.dataset;
      const before = Number(state.polls);
      state.result = event === "keagent:check-session" ? "revoked" : "online";
      window.dispatchEvent(new Event(event));
      return before;
    }, event);
    if (event === "keagent:check-session") await page.clock.fastForward(1500);
    await expect(page.locator("html")).toHaveAttribute(
      "data-polls",
      String(previous + 1),
    );
  }
  await expect(page.getByText("设备已解绑", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "登录 温度家" }),
  ).toBeVisible();
  await page.getByRole("button", { name: /忘记密码/ }).click();
  await expect(page.getByRole("button", { name: "手机号登录" })).toBeVisible();
});
