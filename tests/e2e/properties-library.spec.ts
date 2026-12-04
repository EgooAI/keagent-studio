import { expect, test } from "@playwright/test";

test("房源中心支持搜索、多条件筛选、排序、表格联动与返回保留条件", async ({
  page,
}) => {
  await page.goto("/#/properties");
  await expect(page.getByRole("heading", { name: "房源中心" })).toBeVisible();
  await expect(page.getByText("共 8 套房源")).toBeVisible();

  // 1. 关键词搜索（小区 / 房源号 / 卖点多词）
  const search = page.getByRole("textbox", { name: "搜索房源" });
  await search.fill("浦东新区 近公园步道");
  await expect(page.getByText("共 1 套房源")).toBeVisible();
  await expect(
    page.locator(".property-card h2", { hasText: "仁恒滨江园" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /移除条件：关键词：浦东新区 近公园步道/ }),
  ).toBeVisible();

  await search.fill("107108830008");
  await expect(page.getByText("共 1 套房源")).toBeVisible();
  await expect(
    page.locator(".property-card h2", { hasText: "保利天悦" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "清空筛选" }).click();
  await expect(page.getByText("共 8 套房源")).toBeVisible();

  // 2. 展开条件筛选：素材状态、区域、户型、总价区间与非法区间校验
  const filterToggle = page.getByRole("button", { name: /^筛选/ });
  await filterToggle.click();
  const drawer = page.locator("#property-condition-drawer");
  await expect(drawer).toBeVisible();

  const pickOption = (text: string) =>
    page
      .locator(
        ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option",
        { hasText: text },
      )
      .click();

  // 筛选“待补充素材”
  await drawer.locator(".ant-select").nth(0).click();
  await pickOption("待补充素材");
  await expect(page.getByText("共 1 套房源")).toBeVisible();
  await expect(
    page.locator(".property-card h2", { hasText: "保利天悦" }),
  ).toBeVisible();
  await expect(filterToggle).toContainText("1");

  // 移除“素材”条件标签后，测试组合条件：素材已就绪 + 三居 + 总价 500–1000 万
  await page
    .getByRole("button", { name: /移除条件：素材：待补充素材/ })
    .click();
  await expect(page.getByText("共 8 套房源")).toBeVisible();

  await drawer.locator(".ant-select").nth(0).click();
  await pickOption("素材已就绪");

  await drawer.locator(".ant-select").nth(2).click();
  await pickOption("三居");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: /移除条件：户型：三居/ }),
  ).toBeVisible();

  const minPrice = drawer.getByRole("spinbutton", { name: "最低总价" });
  const maxPrice = drawer.getByRole("spinbutton", { name: "最高总价" });
  await minPrice.fill("1200");
  await maxPrice.fill("800");
  await expect(drawer.getByRole("alert")).toContainText(
    "最低总价不能高于最高总价",
  );
  await expect(page.getByText("共 0 套房源")).toBeVisible();

  await minPrice.fill("500");
  await maxPrice.fill("1000");
  await expect(drawer.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("共 2 套房源")).toBeVisible();
  await expect(filterToggle).toContainText("3");

  // 视觉验收截图（展开筛选抽屉，深/浅主题）
  for (const mode of ["dark", "light"]) {
    if ((await page.locator("html").getAttribute("data-theme")) !== mode)
      await page.locator(".theme-toggle-btn").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", mode);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({
      path: `output/feedback-visual/properties-filters-1440x900-${mode}.png`,
      animations: "disabled",
    });
  }

  // 3. 排序：总价从低到高 & 从高到低
  const sortSelect = page.locator(".library-sort-select");
  await sortSelect.click();
  await page
    .locator(".ant-select-item-option", { hasText: "总价从低到高" })
    .click();
  await expect(page.locator(".property-card h2")).toHaveText([
    "大华公园城市",
    "万科翡翠滨江",
  ]);

  await sortSelect.click();
  await page
    .locator(".ant-select-item-option", { hasText: "总价从高到低" })
    .click();
  await expect(page.locator(".property-card h2")).toHaveText([
    "万科翡翠滨江",
    "大华公园城市",
  ]);

  // 4. 点进房源详情再返回，条件与排序保持不变
  await page
    .locator(".property-card h2 a", { hasText: "万科翡翠滨江" })
    .click();
  await expect(page).toHaveURL(/#\/properties\/property-2$/);
  await page.locator("a.back-link").click();
  await expect(page).toHaveURL(/#\/properties\?/);
  await expect(page.getByText("共 2 套房源")).toBeVisible();
  await expect(page.locator(".property-card h2")).toHaveText([
    "万科翡翠滨江",
    "大华公园城市",
  ]);

  // 5. 表格视图表头排序与顶部排序下拉双向联动
  await page.getByTitle("表格视图").click();
  const tableRows = page.locator(".library-table tbody tr.ant-table-row");
  await expect(tableRows).toHaveCount(2);
  await expect(tableRows.nth(0)).toContainText("万科翡翠滨江");
  await page.locator(".library-table thead th", { hasText: "面积" }).click();
  await expect(sortSelect).toContainText("面积从大到小");
  await page.locator(".library-table thead th", { hasText: "面积" }).click();
  await expect(sortSelect).toContainText("面积从小到大");
  await expect(tableRows.nth(0)).toContainText("大华公园城市");

  // 6. 筛空提示 + 一键清空恢复
  await search.fill("不存在的小区名称xyz");
  await expect(page.getByText("没有符合条件的房源")).toBeVisible();
  await page.getByRole("button", { name: "清空筛选条件" }).click();
  await expect(page.getByText("共 8 套房源")).toBeVisible();
});
