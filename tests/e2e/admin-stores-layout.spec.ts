import { expect, test } from "@playwright/test";

const adminBase = process.env.KEAGENT_ADMIN_TEST_URL || "http://127.0.0.1:5174";

test("管理后台门店与企业用户表格在常见桌面分辨率下一屏完整展示且不横向溢出", async ({
  page,
}) => {
  const stores = [
    {
      id: "store-1",
      name: "成都杨总门店",
      cityName: "",
      cityCode: "",
      status: "active",
      ownerUserId: "u-owner-1",
      agentId: "",
      bdId: "",
      seatsUsed: 1,
      seatLimit: 11,
      monthTopupFen: "0",
      producedThisMonth: 1,
      produced7: 1,
      produced30: 1,
      expiresAt: "2028-12-02T00:00:00Z",
    },
    {
      id: "store-2",
      name: "昆明白沙商圈",
      cityName: "昆明",
      cityCode: "km",
      status: "active",
      ownerUserId: "u-owner-2",
      agentId: "agent-1",
      bdId: "bd-1",
      seatsUsed: 4,
      seatLimit: 11,
      monthTopupFen: "29900",
      producedThisMonth: 2,
      produced7: 0,
      produced30: 2,
      expiresAt: "2028-12-02T00:00:00Z",
    },
    {
      id: "store-3",
      name: "昆明润悦湾商圈",
      cityName: "",
      cityCode: "",
      status: "active",
      ownerUserId: "u-owner-3",
      agentId: "",
      bdId: "",
      seatsUsed: 7,
      seatLimit: 11,
      monthTopupFen: "0",
      producedThisMonth: 9,
      produced7: 4,
      produced30: 9,
      expiresAt: "2028-12-02T00:00:00Z",
    },
  ];
  const accounts = [
    {
      userId: "u-owner-1",
      name: "杨岸枫",
      email: "326207680@qq.com",
      planType: "enterprise",
      storeId: "store-1",
      purchased: 1200,
      granted: 300,
      openGrantDone: true,
      banned: false,
      expiresAt: "2028-12-02T00:00:00Z",
    },
    {
      userId: "u-owner-2",
      name: "周永林",
      email: "1123095672@qq.com",
      planType: "enterprise",
      storeId: "store-2",
      purchased: 2400,
      granted: 600,
      openGrantDone: true,
      banned: false,
      expiresAt: "2028-12-02T00:00:00Z",
    },
    {
      userId: "u-owner-3",
      name: "邓满星",
      email: "1531485023@qq.com",
      planType: "enterprise",
      storeId: "store-3",
      purchased: 500,
      granted: 0,
      openGrantDone: true,
      banned: false,
      expiresAt: "2028-12-02T00:00:00Z",
    },
  ];

  await page.route("**/api/auth/**", (route) =>
    route.fulfill({ json: { token: "fixture-admin-token" } }),
  );
  await page.route("**/v1/**", (route) => {
    const url = new URL(route.request().url());
    const headers = {
      "access-control-allow-origin": adminBase,
      "access-control-allow-headers": "authorization,content-type",
      "access-control-allow-methods": "GET,POST,PUT,OPTIONS",
    };
    const json = (body: unknown) =>
      route.fulfill({ status: 200, headers, json: body });
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    if (url.pathname === "/v1/session")
      return json({
        userId: "admin-1",
        email: "admin@keagent.test",
        name: "管理员",
        role: "admin",
      });
    if (url.pathname === "/v1/portal/me")
      return json({
        isAdmin: true,
        roles: [],
        agent: null,
        bd: null,
        ownedStores: [],
      });
    if (url.pathname === "/v1/admin/stores") return json(stores);
    if (url.pathname === "/v1/admin/accounts") return json(accounts);
    if (url.pathname === "/v1/admin/partners")
      return json([
        { id: "agent-1", role: "agent", name: "西南区域代理" },
        { id: "bd-1", role: "bd", name: "李招商" },
      ]);
    if (url.pathname === "/v1/admin/regions") return json([]);
    if (url.pathname === "/v1/admin/users")
      return json({ users: [], total: 0 });
    return json([]);
  });

  await page.goto(adminBase + "/#/admin/users");
  await expect(
    page.getByRole("heading", { name: "门店与企业用户（按店东聚合）" }),
  ).toBeVisible();

  for (const [width, height] of [
    [1440, 900],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    const table = page.locator(".admin-stores-table");
    const firstRow = table.locator("tbody tr.ant-table-row").first();
    await expect(
      firstRow.getByRole("button", { name: "编辑门店" }),
    ).toBeVisible();
    await expect(
      firstRow.getByRole("button", { name: "+ 开号" }),
    ).toBeVisible();

    const overflow = await table.evaluate((el) => {
      const scrollEl =
        el.querySelector(".ant-table-content") ??
        el.querySelector(".ant-table-body");
      if (!scrollEl) return { scrollWidth: 0, clientWidth: 0 };
      return {
        scrollWidth: scrollEl.scrollWidth,
        clientWidth: scrollEl.clientWidth,
      };
    });
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 2);

    const actionBox = await firstRow
      .getByRole("button", { name: "+ 开号" })
      .boundingBox();
    expect(actionBox).toBeTruthy();
    expect(actionBox!.x + actionBox!.width).toBeLessThanOrEqual(width);

    await page.screenshot({
      path: `output/feedback-visual/admin-stores-${width}x${height}.png`,
    });
  }

  // 展开首行门店成员子表
  await page
    .locator(".admin-stores-table .ant-table-row-expand-icon")
    .first()
    .click();
  await expect(page.getByText("在本店新增账号")).toBeVisible();
  await expect(
    page
      .locator(".ant-table-expanded-row")
      .getByText("326207680@qq.com", { exact: true }),
  ).toBeVisible();
});
