import { expect, test } from "@playwright/test";
import { createInitialWorkspace } from "../../packages/api-client/src/fixtures";

test("作品与发布支持单条/批量放弃生产失败任务以及一键跳过发布待核对提醒", async ({
  page,
}) => {
  const base = "http://127.0.0.1:5183";
  await page.route("**/api/auth/**", (route) =>
    route.fulfill({ json: { token: "fixture-token" } }),
  );
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    const headers = {
      "access-control-allow-origin": base,
      "access-control-allow-headers": "authorization,content-type",
      "access-control-allow-methods": "GET,POST,OPTIONS",
    };
    const json = (body: unknown) =>
      route.fulfill({ headers, json: body, status: 200 });
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    if (url.pathname === "/v1/session")
      return json({ userId: "u1", name: "测试用户", role: "user" });
    if (url.pathname === "/v1/workspace") return json(createInitialWorkspace());
    if (url.pathname === "/v1/announcements") return json([]);
    if (url.pathname === "/v1/credits")
      return json({
        purchased: { available: 1000, held: 0 },
        granted: { available: 0, held: 0 },
        ledger: [],
      });
    if (url.pathname === "/v1/douyin/accounts")
      return json({
        items: [
          {
            id: "acc-1",
            platform: "channels",
            name: "测试视频号",
            deviceId: "dev-1",
            unboundAt: null,
          },
        ],
      });
    if (url.pathname === "/v1/douyin/workspace")
      return json({
        items: [],
        total: 0,
        counts: { unpublished: 0, accepted: 0, failed: 0, unknown: 0 },
      });
    return json({});
  });

  const initialWorkspace = createInitialWorkspace();
  await page.addInitScript((workspace) => {
    const tasks = [
      {
        id: "t-fail-1",
        propertyId: "p1",
        propertyTitle: "融科橄榄城 · 三居",
        propertyNumber: "1011001",
        templateName: "极速带看",
        phase: "failed",
        createdAt: "2026-12-04T08:00:00Z",
        progress: 0,
        error: "配音合成超时",
      },
      {
        id: "t-fail-2",
        propertyId: "p2",
        propertyTitle: "万科城市花园 · 两居",
        propertyNumber: "1011002",
        templateName: "极速带看",
        phase: "archiveFailed",
        createdAt: "2026-12-04T07:50:00Z",
        progress: 100,
        error: "成片归档上传失败",
      },
    ];
    const queueRows = [
      {
        id: "q-unk-1",
        kind: "video",
        platform: "channels",
        artifactId: "art-1",
        accountId: "acc-1",
        title: "珠江帝景 · 精装四居",
        state: "unknown",
        errorCode: "OUTCOME_UNRESOLVED",
        errorMessage: "未获取回执，请到平台核对",
        reviewDeferred: false,
      },
      {
        id: "q-unk-2",
        kind: "video",
        platform: "channels",
        artifactId: "art-2",
        accountId: "acc-1",
        title: "保利天悦 · 两居",
        state: "interrupted",
        errorCode: "INTERRUPTED",
        errorMessage: "上次执行中断",
        reviewDeferred: false,
      },
    ];
    const buildFactoryList = (status?: string) => {
      const failedCount = tasks.filter(
        (t) => t.phase === "failed" || t.phase === "archiveFailed",
      ).length;
      const canceledCount = tasks.filter((t) => t.phase === "canceled").length;
      const rows = !status
        ? tasks
        : status === "failed" || status === "actionable"
          ? tasks.filter(
              (t) => t.phase === "failed" || t.phase === "archiveFailed",
            )
          : tasks.filter((t) => t.phase === status);
      return {
        rows,
        total: rows.length,
        page: 1,
        counts: {
          all: tasks.length,
          failed: failedCount,
          canceled: canceledCount,
          review: 0,
          running: 0,
          preparing: 0,
          queued: 0,
          done: 0,
        },
        batches: [],
        paused: false,
        interrupted: 0,
      };
    };
    const queueView = () => ({
      paused: false,
      rows: queueRows.map((r) => ({ ...r })),
      historyCount: queueRows.length,
    });
    (window as any).desktop = {
      request: async (method: string, args: any[] = []) => {
        if (method === "getWorkspace") return structuredClone(workspace);
        if (method === "announcements.list") return { ok: true, data: [] };
        if (method === "credits.summary")
          return {
            ok: true,
            data: {
              purchased: { available: 1000, held: 0 },
              granted: { available: 0, held: 0 },
              ledger: [],
            },
          };
        if (method === "douyin.accounts")
          return {
            ok: true,
            data: {
              items: [
                {
                  id: "acc-1",
                  platform: "channels",
                  name: "测试视频号",
                  deviceId: "dev-1",
                  unboundAt: null,
                },
              ],
            },
          };
        if (method === "douyin.workspace")
          return {
            ok: true,
            data: {
              items: [],
              total: 0,
              counts: { unpublished: 0, accepted: 0, failed: 0, unknown: 0 },
            },
          };
        if (method === "panorama.factory-list") {
          return buildFactoryList(args[0]?.status);
        }
        if (method === "panorama.factory-act") {
          const { action, rows } = args[0] || {};
          if (action === "cancel") {
            return (rows || []).map((ref: { id: string }) => {
              const target = tasks.find((t) => t.id === ref.id);
              if (target) target.phase = "canceled";
              return { id: ref.id, ok: true };
            });
          }
          return [];
        }
        return {};
      },
      publishing: {
        subscribe: () => () => {},
        request: async (method: string, input: any = {}) => {
          if (method === "state") {
            return {
              ok: true,
              data: {
                deviceId: "dev-1",
                resolverAvailable: true,
                tabs: [],
                queue: queueView(),
              },
            };
          }
          if (method === "publish.queue") {
            if (input.action === "defer-all-review") {
              for (const row of queueRows) row.reviewDeferred = true;
            } else if (input.action === "defer-review") {
              const found = queueRows.find((r) => r.id === input.id);
              if (found) found.reviewDeferred = true;
            }
            return { ok: true, data: queueView() };
          }
          if (method === "publish.history") {
            return {
              ok: true,
              data: { rows: queueRows, total: queueRows.length },
            };
          }
          return { ok: true, data: {} };
        },
      },
    };
  }, initialWorkspace);

  await page.goto(base + "/#/publish?tab=production");

  // 1. 顶部提醒与失败角标可见
  await expect(page.getByText("2 条生产失败需重试")).toBeVisible();
  await expect(page.getByText("2 条发布结果待核对 · 查看")).toBeVisible();

  // 2. 行内单条放弃第一条失败任务
  const firstRow = page
    .locator(".production-queue-embedded tbody tr.ant-table-row")
    .first();
  await firstRow.getByRole("button", { name: "放弃" }).click();
  const dialog1 = page.getByRole("dialog");
  await expect(dialog1).toContainText("放弃这条失败任务？");
  await dialog1.getByRole("button", { name: "确认放弃" }).click();
  await expect(page.getByText("1 条生产失败需重试")).toBeVisible();

  // 3. 工具栏一键放弃剩余失败任务（包含 archiveFailed 额外提示）
  await page.getByRole("button", { name: "放弃全部失败 (1)" }).click();
  const dialog2 = page.getByRole("dialog");
  await expect(dialog2).toContainText("本地已出片但归档失败");
  await dialog2.getByRole("button", { name: "确认放弃" }).click();
  await expect(page.getByText(/条生产失败需重试/)).toHaveCount(0);

  // 已取消历史里保留原报错说明
  await page.getByRole("button", { name: /已取消/ }).click();
  await expect(page.getByText("配音合成超时")).toBeVisible();
  await expect(page.getByText("成片归档上传失败")).toBeVisible();

  // 4. 切换到 03 · 发布执行队列，一键跳过全部待核对提醒
  await page.getByText("2 条发布结果待核对 · 查看").click();
  await page.getByRole("button", { name: "全部跳过待核对 (2)" }).click();
  const dialog3 = page.getByRole("dialog");
  await expect(dialog3).toContainText("暂时跳过这 2 条待核对提醒？");
  await dialog3.getByRole("button", { name: "全部跳过" }).click();
  await expect(page.getByText(/条发布结果待核对/)).toHaveCount(0);
  await expect(
    page.getByText("此刻没有需要立即处理的待办事项，全部作品运转顺畅。"),
  ).toBeVisible();
});
