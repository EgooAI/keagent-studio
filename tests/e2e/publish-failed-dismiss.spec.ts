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
        if (method === "session")
          return {
            userId: "u1",
            sessionId: "s1",
            name: "测试用户",
            email: "test@example.com",
            role: "user",
          };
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

test("投递队列与记录点击「重新发布 / 核对结果」及待发片库点击「配置发布」直达对应弹窗且不崩溃", async ({
  page,
}) => {
  test.setTimeout(30000);
  const base = "http://127.0.0.1:5183";
  await page.setViewportSize({ width: 1280, height: 800 });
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
    if (url.pathname === "/v1/credits/pricing")
      return json({
        version: "v1",
        prices: { video_render: 50, video_publish: 10 },
      });
    return json({});
  });

  const initialWorkspace = createInitialWorkspace();
  await page.addInitScript((workspace) => {
    const deviceId = "dev-1";
    const channelsAccId = "c".repeat(32);
    const douyinAccId = "d".repeat(32);
    let channelsLoggedIn = false;
    let douyinChecks = 0;
    const artChannelsId = "1".repeat(32);
    const artDouyinId = "2".repeat(32);
    const artReadyId = "3".repeat(32);

    const makeArtifact = (id: string, title: string) => ({
      schemaVersion: 1,
      id,
      ownerId: "u1",
      source: {
        producer: "panorama",
        taskId: `task-${id.slice(0, 6)}`,
        revision: 1,
      },
      content: {
        title,
        script: "建面149平四房两厅，采光通透，楼层视野好。",
        property: { id: "p1", title },
      },
      assets: {
        video: `vid-${id.slice(0, 28)}`,
        cover: `cov-${id.slice(0, 28)}`,
      },
      review: {
        state: "approved",
        revision: 2,
        reviewedAt: "2026-12-09T08:00:00Z",
      },
      createdAt: "2026-12-09T07:50:00Z",
    });

    const artifacts = new Map([
      [
        artChannelsId,
        makeArtifact(artChannelsId, "巫家坝新上大四房，位置好，品质高，楼层好"),
      ],
      [artDouyinId, makeArtifact(artDouyinId, "梵悦108 1室1厅 127㎡ 1300万")],
      [artReadyId, makeArtifact(artReadyId, "中海寰宇天下 149平精装四房")],
    ]);

    const makeAsset = (assetId: string, kind: "video" | "cover") => ({
      schemaVersion: 1,
      id: assetId,
      ownerId: "u1",
      kind,
      mimeType: kind === "video" ? "video/mp4" : "image/jpeg",
      byteSize: 1024,
      sha256: "a".repeat(64),
      width: 720,
      height: 1280,
      ...(kind === "video" ? { durationMs: 4000 } : {}),
      location: { kind: "local", deviceId, fileToken: `tok-${assetId}` },
      availability: {
        state: "available",
        revision: 1,
        reportedAt: "2026-12-09T08:00:00Z",
      },
      createdAt: "2026-12-09T07:50:00Z",
    });

    const historyRows = [
      {
        id: "q-ch-fail",
        kind: "video",
        platform: "channels",
        artifactId: artChannelsId,
        accountId: channelsAccId,
        title: "巫家坝新上大四房，位置好，品质高，楼层好",
        state: "failed",
        errorCode: "PAGE_TIMEOUT",
        errorMessage: "视频号页面无法连接，请检查网络后重试",
        canReturnToTodo: false,
      },
      {
        id: "q-dy-fail",
        kind: "video",
        platform: "douyin",
        artifactId: artDouyinId,
        accountId: douyinAccId,
        title: "梵悦108 1室1厅 127㎡ 1300万",
        state: "failed",
        errorCode: "PUBLISH_TEXT_MISMATCH",
        errorMessage: "抖音网页中的文案与任务不一致",
        canReturnToTodo: true,
      },
      {
        id: "q-ch-unk",
        kind: "video",
        platform: "channels",
        artifactId: artChannelsId,
        accountId: channelsAccId,
        title: "巫家坝新上大四房，位置好，品质高，楼层好",
        state: "unknown",
        errorCode: "OUTCOME_UNRESOLVED",
        errorMessage: "提交结果待核对",
        reviewDeferred: true,
      },
    ];

    (window as any).desktop = {
      platform: "win32",
      mode: "authenticated",
      request: async (method: string, args: any[] = []) => {
        if (method === "session")
          return {
            userId: "u1",
            sessionId: "s1",
            name: "测试用户",
            email: "test@example.com",
            role: "user",
          };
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
        if (method === "credits.pricing")
          return {
            ok: true,
            data: {
              version: "v1",
              prices: { video_render: 50, video_publish: 10 },
            },
          };
        if (method === "artifact.get") {
          const found = artifacts.get(args[0]?.id);
          return found
            ? { ok: true, data: structuredClone(found) }
            : { ok: false, error: { status: 404, message: "成片不存在" } };
        }
        if (method === "asset.get") {
          const id = String(args[0]?.id || "");
          return {
            ok: true,
            data: makeAsset(id, id.startsWith("cov-") ? "cover" : "video"),
          };
        }
        if (method === "artifactHandoff.create") {
          const art = artifacts.get(args[0]?.artifactId);
          return {
            ok: true,
            data: {
              schemaVersion: 1,
              id: "h".repeat(32),
              ownerId: "u1",
              deviceId,
              artifact: structuredClone(art),
              assets: [
                makeAsset(art!.assets.video, "video"),
                makeAsset(art!.assets.cover, "cover"),
              ],
              createdAt: "2026-12-09T08:00:00Z",
            },
          };
        }
        if (method === "douyin.cloud") {
          const [op, input] = args;
          if (op === "accounts/list")
            return {
              ok: true,
              data: {
                items: [
                  {
                    id: channelsAccId,
                    platform: "channels",
                    name: "A敏姐好房",
                    deviceId,
                    loginStatus: "logged_in",
                    unboundAt: null,
                  },
                  {
                    id: douyinAccId,
                    platform: "douyin",
                    name: "泫然",
                    deviceId,
                    loginStatus: "logged_in",
                    unboundAt: null,
                  },
                ],
              },
            };
          if (op === "workspace") {
            const art = artifacts.get(artReadyId)!;
            const item = {
              id: art.id,
              title: art.content.title,
              propertyTitle: art.content.property.title,
              sourceRevision: 1,
              review: art.review,
              status: "unpublished",
              deviceReady: true,
              createdAt: art.createdAt,
            };
            const items =
              input?.status === "unpublished" &&
              (!input?.review || input.review === "approved")
                ? [item]
                : [];
            return {
              ok: true,
              data: {
                items,
                total: items.length,
                counts: { unpublished: 1, accepted: 0, failed: 0, unknown: 0 },
              },
            };
          }
          if (op === "records/list") {
            return {
              ok: true,
              data: {
                items: [
                  {
                    id: "rec-1",
                    requestKey: "q-ch-unk",
                    handoffId: "h".repeat(32),
                    artifactId: input?.artifactId,
                    accountId:
                      input?.platform === "douyin"
                        ? douyinAccId
                        : channelsAccId,
                    platform: input?.platform || "channels",
                    ownerId: "u1",
                    deviceId,
                    title: "巫家坝新上大四房，位置好，品质高，楼层好",
                    description: "",
                    hashtags: [],
                    state: "unknown",
                    errorCode: "PUBLISH_OUTCOME_UNKNOWN",
                    progress: 95,
                    createdAt: "2026-12-09T08:10:00Z",
                    updatedAt: "2026-12-09T08:10:00Z",
                    logs: [],
                  },
                ],
                total: 1,
              },
            };
          }
        }
        if (method === "panorama.factory-list") {
          return {
            rows: [],
            total: 0,
            page: 1,
            counts: {
              all: 0,
              failed: 0,
              canceled: 0,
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
        }
        return { ok: true, data: {} };
      },
      publishing: {
        subscribe: () => () => {},
        request: async (
          method: string,
          input?: { accountId?: string; waitForLogin?: boolean },
        ) => {
          if (method === "account.check") {
            const channels = input?.accountId === channelsAccId;
            if (!channels && ++douyinChecks === 1)
              return {
                ok: false,
                error: {
                  code: "NETWORK_ERROR",
                  message: "连接平台失败，请重试",
                },
              };
            if (channels && !channelsLoggedIn)
              await new Promise<void>((resolve) =>
                window.addEventListener("finish-login-check", () => resolve(), {
                  once: true,
                }),
              );
            return {
              ok: true,
              data: {
                id: input?.accountId,
                name: channels ? "已核验的视频号" : "已核验的抖音号",
                loginStatus:
                  channels && !channelsLoggedIn ? "expired" : "logged_in",
              },
            };
          }
          if (
            method === "account.open" &&
            input?.accountId === channelsAccId &&
            input.waitForLogin
          ) {
            channelsLoggedIn = true;
            return { ok: true, data: {} };
          }
          if (method === "state") {
            return {
              ok: true,
              data: {
                deviceId,
                resolverAvailable: true,
                tabs: [],
                queue: {
                  paused: false,
                  rows: historyRows,
                  historyCount: historyRows.length,
                },
              },
            };
          }
          if (method === "publish.history") {
            return {
              ok: true,
              data: { rows: historyRows, total: historyRows.length },
            };
          }
          if (method === "preview") {
            return {
              ok: true,
              data: {
                video: "/media/demo-property.mp4",
                cover: "/media/interior-1.jpg",
              },
            };
          }
          return { ok: true, data: {} };
        },
      },
    };
  }, initialWorkspace);

  await page.goto(base + "/#/publish?tab=queue");
  await page.getByRole("button", { name: /全部执行历史/ }).click();

  // 1. 点击视频号失败行的「重新发布」：不触发 Hook 崩溃，且直接弹出「配置发布」对话框
  const channelsRow = page
    .locator("tbody tr.ant-table-row")
    .filter({ hasText: "视频号页面无法连接" });
  await channelsRow.getByRole("button", { name: "重新发布" }).click();

  await expect(
    page.getByRole("heading", { name: "工作台界面暂时无法显示" }),
  ).toHaveCount(0);
  const configDialog = page.getByRole("dialog", { name: "配置发布" });
  await expect(configDialog).toBeVisible();
  const accountSelect = configDialog.getByRole("combobox", {
    name: "发布账号",
  });
  const submit = configDialog.getByRole("button", {
    name: "立即发布到微信视频号",
  });
  await expect(accountSelect).toBeDisabled();
  await expect(submit).toBeDisabled();
  const body = configDialog.getByLabel("补充正文");
  const originalBody = await body.inputValue();
  await body.fill("检查期间编辑的正文");
  await expect(configDialog.getByText("正在检查登录状态…")).toBeVisible();
  await expect(async () => {
    await page.evaluate(() =>
      window.dispatchEvent(new Event("finish-login-check")),
    );
    await expect(
      configDialog.getByRole("button", { name: "去微信扫码登录" }),
    ).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(accountSelect).toBeDisabled();
  const scanLogin = configDialog.getByRole("button", { name: "去微信扫码登录" });
  expect((await scanLogin.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await scanLogin.click();
  await expect(accountSelect).toBeEnabled();
  await expect(body).toHaveValue("检查期间编辑的正文");
  await expect(configDialog.getByText("已核验的视频号", { exact: true })).toBeVisible();
  await expect(submit).toBeEnabled();
  await body.fill(originalBody);
  await expect(
    configDialog.getByRole("button", { name: "立即发布到微信视频号" }),
  ).toBeEnabled();

  // 校验界面顺序为「描述首行 → 补充正文 → 话题」，且预览发布文案中补充正文排在话题之前
  const descBox = await configDialog.getByLabel("补充正文").boundingBox();
  const tagBox = await configDialog
    .getByRole("combobox", { name: "话题" })
    .boundingBox();
  expect(descBox!.y).toBeLessThan(tagBox!.y);
  await configDialog.getByRole("combobox", { name: "话题" }).fill("巫家坝");
  await configDialog.getByRole("combobox", { name: "话题" }).press("Enter");
  await configDialog.getByText("预览发布文案", { exact: true }).click();
  await expect(
    configDialog.locator(".channels-copy-preview > div"),
  ).toHaveJSProperty(
    "textContent",
    "巫家坝新上大四房，位置好，品质高，楼层好\n建面149平四房两厅，采光通透，楼层视野好。\n#巫家坝 ",
  );

  await configDialog.getByRole("button", { name: /取\s*消/ }).click();
  // 编辑过话题后取消会触发「放弃本次发布修改？」确认窗
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  await expect(configDialog).toBeHidden();
  const detailDrawer = page.getByRole("dialog", { name: "成片详情" });
  await expect(detailDrawer).toBeVisible();
  await detailDrawer.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(detailDrawer).toBeHidden();

  // 2. 默认折叠抖音开关时，点击历史抖音失败行的「重新发布」依然能打开抖音发布配置
  const douyinRow = page
    .locator("tbody tr.ant-table-row")
    .filter({ hasText: "梵悦108" });
  await douyinRow.getByRole("button", { name: "重新发布" }).click();
  await expect(configDialog).toBeVisible();
  await expect(accountSelect).toBeDisabled();
  await expect(
    configDialog.getByRole("button", { name: "去登录抖音" }),
  ).toHaveCount(0);
  await configDialog.getByRole("button", { name: "重新检查" }).click();
  await expect(async () => {
    await accountSelect.click();
    await page
      .getByText("已核验的抖音号", { exact: true })
      .last()
      .click({ timeout: 1000 });
  }).toPass();
  await expect(
    configDialog.getByRole("button", { name: "立即发布到抖音" }),
  ).toBeEnabled();
  await configDialog.getByRole("button", { name: /取\s*消/ }).click();
  await page.getByRole("button", { name: "放弃修改", exact: true }).click();
  await detailDrawer.getByRole("button", { name: "关闭", exact: true }).click();

  // 3. 点击「核对结果」直接进入成片详情的「发布记录」页签
  const unknownRow = page
    .locator("tbody tr.ant-table-row")
    .filter({ hasText: "结果待核对" });
  await unknownRow.getByRole("button", { name: "核对结果" }).click();
  await expect(detailDrawer).toBeVisible();
  await expect(
    detailDrawer.getByRole("heading", { name: "这份成片的发布记录" }),
  ).toBeVisible();
  await detailDrawer.getByRole("button", { name: "关闭", exact: true }).click();

  // 4. 切回「待发作品与片库」，点击已验收成片右侧「配置发布」直接弹出「配置发布」对话框
  await page.getByRole("button", { name: /待发作品与片库/ }).click();
  await page
    .locator("tbody tr.ant-table-row")
    .first()
    .getByRole("button", { name: "配置发布" })
    .click();
  await expect(configDialog).toBeVisible();
});
