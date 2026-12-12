import { expect, test, type Page } from "@playwright/test";

const adminBase = process.env.KEAGENT_ADMIN_TEST_URL || "http://127.0.0.1:5174";

async function fixture(page: Page) {
  const requests: URL[] = [];
  const pricingWrites: unknown[] = [];
  const state = {
    failUsage: false,
    empty: false,
    historicalExpansion: 0,
    recipients: 3,
    failAudience: false,
    loseGrantResponse: false,
  };
  type Compensation = {
    requestKey: string;
    amount: number;
    note: string;
    validityDays: number;
    expectedRecipients: number;
  };
  const grantRequests: Compensation[] = [];
  const grants = new Map<string, Compensation>();
  let pilot = {
    instructions: "",
    typicalVideoCredits: 0,
    packs: [
      { id: "starter", enabled: false, credits: 0 },
      { id: "regular", enabled: false, credits: 0 },
    ],
  };
  const issued: object[] = [];
  await page.route("**/api/auth/**", (route) =>
    route.fulfill({ json: { token: "fixture-access-token" } }),
  );
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const headers = {
      "access-control-allow-origin": adminBase,
      "access-control-allow-headers": "authorization,content-type",
      "access-control-allow-methods": "GET,POST,OPTIONS",
    };
    const json = (body: unknown, status = 200) =>
      route.fulfill({ status, headers, json: body });
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    if (
      ["accounts", "partners", "stores", "regions"].some(
        (name) => url.pathname === "/v1/admin/" + name,
      )
    )
      return json([]);
    if (url.pathname === "/v1/portal/me")
      return json({
        isAdmin: true,
        roles: [],
        agent: null,
        bd: null,
        ownedStores: [],
      });
    if (url.pathname === "/v1/session")
      return json({ userId: "admin", name: "测试管理员", role: "admin" });
    if (url.pathname === "/v1/admin/credits/compensation") {
      if (route.request().method() === "GET")
        return state.failAudience
          ? json({ error: { message: "人数服务暂时不可用" } }, 503)
          : json({ recipientCount: state.recipients, operatorId: "admin" });
      const input: Compensation = route.request().postDataJSON();
      grantRequests.push(input);
      if (!grants.has(input.requestKey)) {
        if (input.expectedRecipients !== state.recipients)
          return json(
            {
              error: {
                code: "COMPENSATION_AUDIENCE_CHANGED",
                message: "正常账号人数已变更，请核对最新人数和总积分后重新确认",
              },
            },
            409,
          );
        grants.set(input.requestKey, input);
      }
      if (state.loseGrantResponse) {
        state.loseGrantResponse = false;
        return route.abort("failed");
      }
      const original = grants.get(input.requestKey)!;
      return json({
        recipientCount: original.expectedRecipients,
        totalAmount: original.expectedRecipients * original.amount,
      });
    }
    if (url.pathname === "/v1/admin/credits/packs") {
      if (route.request().method() === "POST")
        pilot = route.request().postDataJSON();
      return json(pilot);
    }
    if (
      url.pathname === "/v1/admin/credits/pricing" &&
      route.request().method() === "POST"
    ) {
      pricingWrites.push(route.request().postDataJSON());
      return json({});
    }
    if (url.pathname === "/v1/admin/credits/pricing")
      return json({
        version: "default",
        prices: {
          opening: 100,
          script: 5,
          voice_clone: 25,
          tts_per_kilo_char: 10,
        },
      });
    if (url.pathname === "/v1/admin/credits/pack-stats") return json([]);
    if (url.pathname === "/v1/admin/credits/quote-stats")
      return json({ sample: 0 });
    if (url.pathname === "/v1/admin/credit-codes") {
      if (route.request().method() === "POST") {
        const input = route.request().postDataJSON();
        const pack = pilot.packs.find((item) => item.id === input.packId);
        if (!pack?.enabled) return json({ message: "积分包未启用" }, 422);
        const batch = {
          batchId: "pack-batch-1",
          amount: pack.credits,
          packId: pack.id,
          total: 1,
          used: 0,
          createdAt: "2026-11-13T04:00:00Z",
        };
        issued.push(batch);
        return json({ ...batch, codes: ["PILOT-TEST-CODE"] });
      }
      return json(issued);
    }
    if (url.pathname === "/v1/admin/credits/usage") {
      if (state.failUsage) return json({ message: "统计暂时不可用" }, 503);
      return json({
        items: [
          { op: "opening", spent: 0 },
          { op: "voice_clone", spent: 0 },
          { op: "script", spent: state.empty ? 0 : 15 },
          { op: "tts", spent: state.empty ? 0 : 30 },
          ...(state.historicalExpansion > 0
            ? [{ op: "image_expand", spent: state.historicalExpansion }]
            : []),
        ],
        total: (state.empty ? 0 : 45) + state.historicalExpansion,
      });
    }
    if (url.pathname === "/v1/admin/credits/list") {
      if (url.searchParams.has("ownerId"))
        return json({
          ownerId: "u1",
          lots: [],
          ledger: [
            ...[...grants.values()].map((g) => ({
              id: g.requestKey,
              kind: "grant",
              amount: g.amount,
              metadata: { note: g.note },
              createdAt: "2026-12-04T00:00:00Z",
            })),
            {
              kind: "capture",
              amount: 0,
              op: "script",
              refId: "文案任务",
              metadata: { spent: 15 },
              createdAt: "2026-11-13T04:00:00Z",
            },
            {
              kind: "hold",
              amount: -20,
              op: "script",
              refId: "文案任务",
              createdAt: "2026-11-13T03:00:00Z",
            },
          ],
        });
      return json({
        items: [
          {
            ownerId: "u1",
            name: "测试用户",
            purchasedAvailable: 85,
            purchasedHeld: 0,
            grantedAvailable: [...grants.values()].reduce(
              (sum, g) => sum + g.amount,
              0,
            ),
            grantedHeld: 0,
          },
        ],
        total: 1,
      });
    }
    return json({});
  });
  return { requests, state, grantRequests, grants, pricingWrites };
}

test.use({ timezoneId: "America/Los_Angeles" });

test("全员补偿填写原因并核对总额，到账后可查看原因", async ({ page }) => {
  const { grantRequests } = await fixture(page);
  await page.goto(adminBase + "/#/admin/credits");
  await page.getByRole("button", { name: "全员补偿积分" }).click();
  const dialog = page.getByRole("dialog", { name: "全员补偿积分" });
  await expect(dialog.getByText("发放对象共 3 个账号")).toBeVisible();
  await dialog.getByLabel("每人赠送积分").fill("125");
  await dialog.getByLabel("有效期（天）").fill("30");
  await expect(
    dialog.getByText("每人 125 积分，共计 375 积分。"),
  ).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "确认向全员发放" });
  await confirm.click();
  await expect(dialog.getByText("请填写发放原因")).toBeVisible();
  expect(grantRequests).toHaveLength(0);
  await dialog.getByLabel("发放原因").fill("  版本更新补偿  ");
  await confirm.click();
  await expect(page.getByText("已向 3 个账号发放，共 375 积分")).toBeVisible();
  expect(grantRequests).toHaveLength(1);
  expect(grantRequests[0]).toMatchObject({
    amount: 125,
    validityDays: 30,
    note: "版本更新补偿",
    expectedRecipients: 3,
  });
  await expect(page.getByRole("row", { name: /测试用户/ })).toContainText(
    "125",
  );
  await page.getByRole("button", { name: /^明\s*细$/ }).click();
  await expect(
    page.getByRole("dialog", { name: /积分明细/ }).getByText("版本更新补偿"),
  ).toBeVisible();
});

test("全员补偿在人数变更后重新核对，丢失回执后重试同一批", async ({ page }) => {
  const { state, grantRequests, grants } = await fixture(page);
  await page.goto(adminBase + "/#/admin/credits");
  const open = page.getByRole("button", { name: "全员补偿积分" });
  const dialog = page.getByRole("dialog", { name: "全员补偿积分" });
  const confirm = dialog.getByRole("button", { name: "确认向全员发放" });
  await open.click();
  await expect(dialog.getByText("发放对象共 3 个账号")).toBeVisible();
  await dialog.getByLabel("每人赠送积分").fill("20");
  await dialog.getByLabel("发放原因").fill("周年活动");
  state.recipients = 4;
  await confirm.click();
  await expect(dialog.getByText("每人 20 积分，共计 80 积分。")).toBeVisible();
  expect(grants.size).toBe(0);
  state.loseGrantResponse = true;
  await confirm.click();
  await expect.poll(() => grants.size).toBe(1);
  await page.reload();
  await open.click();
  await dialog.getByLabel("每人赠送积分").fill("20");
  await dialog.getByLabel("发放原因").fill("周年活动");
  await confirm.click();
  await expect(page.getByText("已向 4 个账号发放，共 80 积分")).toBeVisible();
  expect(grantRequests).toHaveLength(3);
  expect(new Set(grantRequests.map((g) => g.requestKey)).size).toBe(1);
});

test("全员补偿在人数未知和没有收件人时禁止发放", async ({ page }) => {
  const { state, grantRequests } = await fixture(page);
  state.failAudience = true;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(adminBase + "/#/admin/credits");
  await page.getByRole("button", { name: "全员补偿积分" }).click();
  const dialog = page.getByRole("dialog", { name: "全员补偿积分" });
  const confirm = dialog.getByRole("button", { name: "确认向全员发放" });
  await expect(dialog.getByText("发放人数加载失败")).toBeVisible();
  await expect(confirm).toBeDisabled();
  state.failAudience = false;
  state.recipients = 0;
  await dialog.getByRole("button", { name: /重\s*试/ }).click();
  await expect(dialog.getByText("当前没有可发放的正常账号")).toBeVisible();
  await expect(confirm).toBeDisabled();
  await expect(confirm).toBeInViewport();
  expect(grantRequests).toHaveLength(0);
});

test("后台启用试点积分包并按配置面额生成兑换码", async ({ page }) => {
  await fixture(page);
  await page.goto(adminBase + "/#/admin/credits");
  await page.getByRole("menuitem", { name: "内容运营" }).click();
  await page.getByRole("menuitem", { name: "兑换码与试用" }).click();
  const tab = page.locator("#admin-main");
  await tab.getByText("试点积分包", { exact: true }).click();
  await tab.getByRole("switch", { name: "启用体验包" }).click();
  await tab.getByLabel("面额（积分）", { exact: true }).first().fill("300");
  await tab.getByLabel("普通房源视频参考用量（积分／条）").fill("150");
  await tab.getByLabel("获取方式").fill("联系运营领取兑换码");
  await tab.getByRole("button", { name: "保存积分包" }).click();
  await expect(page.getByText("试点积分包已保存")).toBeVisible();

  await tab.getByText("兑换码批次", { exact: true }).click();
  await page.getByRole("button", { name: "生成兑换码批次" }).click();
  const dialog = page.getByRole("dialog", { name: "生成兑换码批次" });
  await dialog.getByLabel("关联试点积分包").click();
  await page.getByRole("option", { name: "体验包 · 300 积分" }).click();
  await dialog.getByLabel("生成数量（1–500）").fill("1");
  await dialog.getByRole("button", { name: /^生\s*成$/ }).click();
  await expect(page.getByRole("dialog", { name: /300 积分/ })).toBeVisible();
  await expect(
    page.getByText("PILOT-TEST-CODE", { exact: true }),
  ).toBeVisible();
});

test("搜索服务积分消耗直达报表，刷新后保留分组和报表", async ({ page }) => {
  await fixture(page);
  await page.goto(adminBase + "/#/admin/credits");
  await page.getByRole("button", { name: "搜索功能、账号或门店" }).click();
  const search = page.getByRole("combobox", {
    name: "查找后台功能、账号或门店",
  });
  await search.fill("服务积分消耗");
  await search.press("Enter");
  await expect(page).toHaveURL(/credits\?tab=usage/);
  await expect(page.getByLabel("开始日期")).toBeVisible();
  await page.reload();
  await expect(page.locator(".ant-menu-item-selected")).toHaveText(
    "用量与成本",
  );
  await expect(page.getByLabel("开始日期")).toBeVisible();
});

test("价目界面移除旧开场计价，历史服务消耗仍可查看", async ({ page }) => {
  await fixture(page);
  await page.goto(adminBase + "/#/admin/credits");
  await page.getByRole("menuitem", { name: "用量与成本" }).click();
  await page.getByText("服务积分消耗", { exact: true }).click();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "MiniMax 开场（已停用）" })
      .getByRole("cell")
      .last(),
  ).toHaveText("0");
  await page.getByRole("menuitem", { name: "经营设置" }).click();
  await page.getByRole("menuitem", { name: "充值与计费" }).click();
  const pricing = page.locator("#admin-main");
  await expect(
    pricing.getByText("视频制作（每条）", { exact: true }),
  ).toBeVisible();
  await expect(pricing.getByText(/MiniMax|opening/)).toHaveCount(0);
});

test("服务消耗按北京时间默认最近30天，支持范围、空结果和失败重试", async ({
  page,
}) => {
  const { requests, state } = await fixture(page);
  await page.clock.setFixedTime(new Date("2026-11-12T16:30:00Z"));
  await page.goto(adminBase + "/#/admin/credits");
  await page.getByRole("menuitem", { name: "用量与成本" }).click();
  await page.getByText("服务积分消耗", { exact: true }).click();
  await expect(page.locator(".ant-menu-item-selected")).toHaveText(
    "用量与成本",
  );
  await expect(page.getByLabel("开始日期")).toHaveValue("2026-10-15");
  await expect(page.getByLabel("结束日期")).toHaveValue("2026-11-13");
  await expect(
    page.getByText("合计消耗 45 积分", { exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "AI 文案（历史项）" })
      .getByRole("cell")
      .last(),
  ).toHaveText("15");
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "MiniMax 开场（已停用）" })
      .getByRole("cell")
      .last(),
  ).toHaveText("0");
  await expect(page.getByText("AI 扩图", { exact: false })).toHaveCount(0);

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByLabel("开始日期")).toBeInViewport();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBeLessThanOrEqual(width);
    await page.screenshot({
      path: `.impeccable/review/credits-${width}.png`,
      fullPage: true,
      animations: "disabled",
    });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByLabel("开始日期").fill("2026-11-13");
  await expect
    .poll(() =>
      requests.some(
        (url) =>
          url.pathname.endsWith("/credits/usage") &&
          url.searchParams.get("from") === "2026-11-13" &&
          url.searchParams.get("to") === "2026-11-13",
      ),
    )
    .toBeTruthy();
  await page.getByLabel("开始日期").fill("2026-11-14");
  await expect(page.getByText("开始日期不能晚于结束日期")).toBeVisible();
  await expect(page.getByRole("button", { name: /^刷\s*新$/ })).toBeDisabled();
  await page.getByLabel("开始日期").fill("");
  await expect(page.getByText("请选择开始和结束日期")).toBeVisible();
  expect(
    requests.some((url) => url.searchParams.get("from") === "2026-11-14"),
  ).toBe(false);

  state.empty = true;
  await page.getByLabel("开始日期").fill("2026-11-01");
  await expect(
    page.getByText("该时间范围内暂无已结算消耗，合计 0 积分"),
  ).toBeVisible();
  state.failUsage = true;
  await page.getByRole("button", { name: /^刷\s*新$/ }).click();
  await expect(page.getByText("服务消耗加载失败")).toBeVisible();
  await expect(
    page.getByText("该时间范围内暂无已结算消耗，合计 0 积分"),
  ).toBeHidden();
  state.failUsage = false;
  state.empty = false;
  await page.getByRole("button", { name: /^重\s*试$/ }).click();
  await expect(
    page.getByText("合计消耗 45 积分", { exact: true }),
  ).toBeVisible();

  state.historicalExpansion = 8;
  await page.getByRole("button", { name: /^刷\s*新$/ }).click();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: "AI 扩图（已下线）" })
      .getByRole("cell")
      .last(),
  ).toHaveText("8");
});

test("积分流水分别显示真实消耗和余额变动", async ({ page }) => {
  await fixture(page);
  await page.goto(adminBase + "/#/admin/credits");
  await expect(page.locator(".ant-menu-item-selected")).toHaveText(
    "余额与调账",
  );
  await page.getByRole("button", { name: /^明\s*细$/ }).click();
  const drawer = page.getByRole("dialog", { name: /积分明细/ });
  await expect(
    drawer.getByRole("columnheader", { name: "实扣消耗" }),
  ).toBeVisible();
  const capture = drawer
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "消耗", exact: true }) });
  await expect(capture.getByRole("cell").nth(1)).toHaveText("0");
  await expect(capture.getByRole("cell").nth(2)).toHaveText("15");
  const hold = drawer
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "冻结", exact: true }) });
  await expect(hold.getByRole("cell").nth(1)).toHaveText("-20");
  await expect(hold.getByRole("cell").nth(2)).toHaveText("—");
  await page.screenshot({
    path: ".impeccable/review/credits-ledger.png",
    fullPage: true,
    animations: "disabled",
  });
});

test("修改积分换算比例与个人版倍率时需确认，保留原价目版本", async ({
  page,
}) => {
  const { pricingWrites } = await fixture(page);
  await page.goto(adminBase + "/#/admin/credits?tab=pricing");
  const rate = page.getByLabel("每元充值积分");
  await expect(rate).toHaveValue("120");
  await rate.fill("150");
  await page.getByLabel("个人版扣费倍率").fill("1.25");
  await page.getByRole("button", { name: "保存全部价目" }).click();
  expect(pricingWrites).toHaveLength(0);
  await page.getByRole("button", { name: "确认生效" }).click();
  await expect
    .poll(() => pricingWrites)
    .toEqual([
      {
        prices: {},
        creditsPerYuan: 150,
        personalMultiplier: 1.25,
        version: "default",
      },
    ]);
});
