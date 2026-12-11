import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import browser from "../apps/desktop/electron/beike/browser.cjs";
import { launch, listingURL, probe } from "./probe-beike-listing.mjs";

test("查房和获取 VR 链接均显示浏览器并等待验证，按用户保留上次结果", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "beike-accounts-"));
  let signedIn = true;
  let listingPage = "normal";
  const modes = [];
  const create = () =>
    browser.beikeBrowser("", dir, async (_, profile, headless) => {
      modes.push(headless);
      const context = await launch(profile, true);
      await context.route("https://m.ke.com/**", (route) => {
        if (route.request().url().endsWith("/101138931180.html"))
          return route.fulfill({
            contentType: "text/html; charset=utf-8",
            status: listingPage === "gone" ? 410 : 200,
            body: "<title>404页</title><p>嗨，你要找的页面不见了..</p>",
          });
        if (
          route.request().url().endsWith("/123.html") &&
          listingPage === "interactive"
        ) {
          listingPage = "normal";
          return route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: '<p>人机验证</p><script>setTimeout(() => location.replace("/"), 1200)</script>',
          });
        }
        return route.fulfill({
          contentType: "text/html; charset=utf-8",
          body:
            new URL(route.request().url()).pathname === "/"
              ? '<a href="/bj/ershoufang/">北京二手房</a>'
              : route.request().url().endsWith("/123.html")
                ? '<script>window.__PRELOADED_STATE__ = {"ershoufangDetail":{"houseInfo":{"houseCode":"123","houseTitle":"测试房源","houseTotalPrice":" 1.2 亿 ","houseArea":" 1,059.5 平方米 ","vrInfo":{"vrUrl":"https://realsee.cn/abc"}}}}</script>'
                : signedIn
                  ? '<div class="user_comp"><span class="user_info">欢迎您，13812345678</span></div><a class="logout">退出</a>'
                  : '<a href="/login">登录</a>',
        });
      });
      return context;
    });
  const initial = create();
  try {
    assert.equal(await initial.run("record", {}, "A"), null);
    const checked = await initial.run("check", {}, "A");
    assert.equal(checked.accountName, "138****5678");
    assert.equal(checked.loggedIn, true);
    assert.ok(Number.isFinite(Date.parse(checked.checkedAt)));
    let launches = 0;
    const restarted = browser.beikeBrowser("", dir, async () => {
      launches++;
      throw new Error("offline");
    });
    assert.deepEqual(await restarted.run("record", {}, "A"), checked);
    assert.equal(await restarted.run("record", {}, "B"), null);
    assert.equal(launches, 0);
    assert.equal((await restarted.run("check", {}, "B")).loggedIn, null);
    assert.equal((await initial.run("record", {}, "B")).loggedIn, null);
    signedIn = false;
    const input = { city: "北京", number: "123" };
    assert.equal((await initial.run("check", {}, "A")).loggedIn, false);
    assert.deepEqual(modes, [true]);
    const loggedOut = await initial.run("record", {}, "A");
    assert.equal(loggedOut.loggedIn, false);
    assert.equal(loggedOut.accountName, undefined);
    assert.deepEqual(await restarted.run("record", {}, "A"), loggedOut);
    signedIn = true;
    listingPage = "interactive";
    assert.equal(await initial.run("vr", input, "A"), "https://realsee.cn/abc");
    listingPage = "interactive";
    const detail = await initial.run("detail", input, "A");
    assert.equal(detail.houses[0].id, "123");
    assert.equal(detail.houses[0].totalPriceWan, 12000);
    assert.equal(detail.houses[0].areaSqm, 1059.5);
    for (listingPage of ["normal", "gone"]) {
      const missing = await initial.run(
        "detail",
        { ...input, number: "101138931180" },
        "A",
      );
      assert.equal(missing.browserLookup, "absent");
      assert.deepEqual(missing.houses, []);
    }
    assert.deepEqual(modes, [true, false]);
    assert.equal((await initial.run("record", {}, "A")).loggedIn, true);
    await assert.rejects(restarted.run("detail", input, "A"), /浏览器启动失败/);
  } finally {
    await initial.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("重复点击找回现有窗口，退出时等到独占 Chromium 资料已关闭", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "beike-focus-"));
  let front = 0,
    launches = 0;
  let ready,
    finished = false;
  const visible = new Promise((resolve) => {
    ready = resolve;
  });
  const beike = browser.beikeBrowser("", dir, async (_, profile) => {
    launches++;
    const context = await launch(profile, true);
    const page = context.pages()[0] || (await context.newPage());
    const original = page.bringToFront.bind(page);
    page.bringToFront = () => {
      front++;
      return original();
    };
    await context.route("https://m.ke.com/**", (route) =>
      route.fulfill({
        contentType: "text/html; charset=utf-8",
        body: "<p>人机验证</p>",
      }),
    );
    const close = context.close.bind(context);
    context.close = async () => {
      await close();
      finished = true;
    };
    return context;
  });
  try {
    const one = beike.run("login", {}, "A", (stage) => {
      if (stage === "beike_challenge") ready();
    });
    const first = assert.rejects(one);
    await visible;
    const beforeRepeat = front;
    const two = assert.rejects(beike.run("login", {}, "A"));
    for (let i = 0; i < 40 && front === beforeRepeat; i++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    await beike.stop();
    await Promise.all([first, two]);
    assert.equal(front, beforeRepeat + 1);
    assert.equal(launches, 1);
    assert.equal(finished, true);
  } finally {
    await beike.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
test("每次先进入首页，等待人工验证，复用登录后仍先进入首页", async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "beike-flow-"));
  const id = "101141001564";
  const target = listingURL("北京", id);
  let context;
  try {
    for (const firstVisit of [true, false]) {
      context = await launch(profile, true);
      const visited = [];
      let vrOnly = false;
      await context.route("https://m.ke.com/**", async (route) => {
        const url = route.request().url();
        if (!route.request().isNavigationRequest()) return route.abort();
        visited.push(url);
        let body = '<a href="/bj/ershoufang/">北京二手房</a>';
        if (url === "https://m.ke.com/" && firstVisit)
          body +=
            "<p>人机验证</p><button onclick=\"document.querySelector('p').remove()\">测试放行</button>";
        if (url === target)
          body =
            "<script>window.__PRELOADED_STATE__ = " +
            JSON.stringify({
              ershoufangDetail: {
                cityShort: "km",
                houseFeature: {
                  house_feature: [
                    {
                      type: firstVisit ? "sellPoint" : "other",
                      typeName: "核心卖点",
                      desc: "小区内有泳池。",
                    },
                  ],
                },
                resblockInfo: {
                  images: [
                    {
                      image_type_cn: "实景图",
                      image_url: "https://p.ljcdn.com/community.jpg",
                    },
                  ],
                },
                chengjiaoResblock: {
                  list: [{ frame_pic_url: "https://p.ljcdn.com/other.jpg" }],
                },
                houseInfo: {
                  frame_picture: [{ url: "https://p.ljcdn.com/current.jpg" }],
                  tags: [{ title: "满五年" }, { title: "精装修" }],
                  status: 1,
                  validStatus: 1,
                  is_remove: 0,
                  frameType: "3室2厅",
                  elevator: "有电梯",
                  houseUnitPrice: "8,387元/平",
                  more_info: {
                    basic_property: {
                      list: [
                        { name: "房源户型", value: "3室2厅2卫" },
                        { name: "供暖方式", value: "暂无数据" },
                      ],
                    },
                    register_info: {
                      list: [{ name: "抵押信息", value: "无抵押" }],
                    },
                  },
                  frame_info_card: {
                    list: [
                      {
                        title: "当前格局",
                        cell_info: [
                          {
                            name: "厨房",
                            area: 5.59,
                            orientation: "北",
                            window: "落地窗",
                          },
                        ],
                      },
                    ],
                  },
                  house_picture: [
                    { url: "https://ke-image.ljcdn.com/a.jpg", type: "客厅" },
                    { url: "https://untrusted.invalid/b.jpg" },
                  ],
                  houseCode: id,
                  houseTitle: "测试房源",
                  houseArea: vrOnly ? undefined : "59.48m²",
                  houseTotalPrice: "480万",
                  isVr: !firstVisit,
                  vrInfo: {
                    houseCode: firstVisit || vrOnly ? "other" : id,
                    vrUrl: "https://open.realsee.com/ke/other",
                  },
                },
              },
            }) +
            "</script>";
        if (url === target && vrOnly) {
          body +=
            '<aside><a href="https://open.realsee.com/ke/recommended">VR 看房</a></aside>';
          if (!firstVisit)
            body += `<script>setTimeout(() => {
              window.__PRELOADED_STATE__.ershoufangDetail.houseInfo.vrInfo = {
                houseCode: "${id}", vrUrl: "https://open.realsee.com/ke/late"
              };
            }, 1600)</script>`;
        }
        await route.fulfill({ contentType: "text/html; charset=utf-8", body });
      });
      const page = context.pages()[0];
      const reading = probe(page, "北京", id);
      if (firstVisit) {
        await page.getByText("人机验证").waitFor();
        await page.waitForTimeout(750);
        assert.deepEqual(visited, ["https://m.ke.com/"]);
        await context.addCookies([
          {
            url: "https://m.ke.com",
            name: "test-session",
            value: "ok",
            expires: Math.floor(Date.now() / 1000) + 3600,
          },
        ]);
        await page.getByRole("button", { name: "测试放行" }).click();
      } else {
        assert.ok(
          (await context.cookies("https://m.ke.com")).some(
            (c) => c.name === "test-session",
          ),
        );
      }
      const result = await reading;
      assert.deepEqual(visited, ["https://m.ke.com/", target]);
      assert.equal(result.areaSqm, 59.48);
      assert.equal(result.browserVr, firstVisit ? "absent" : "available");
      assert.equal(result.totalPriceWan, 480);
      assert.equal(
        result.vrUrl,
        firstVisit ? undefined : "https://open.realsee.com/ke/other",
      );
      assert.equal(result.layout, "3室2厅2卫");
      assert.equal(result.description, firstVisit ? "小区内有泳池。" : "");
      assert.equal(result.transaction, "抵押信息：无抵押");
      assert.equal(result.status, undefined);
      assert.equal(result.listingUrl, listingURL("昆明", id));
      assert.deepEqual(result.sellingPoints, ["满五年", "精装修"]);
      assert.deepEqual(result.interiorPhotos[0], {
        url: "https://ke-image.ljcdn.com/a.jpg",
        label: "客厅",
      });
      assert.deepEqual(result.communityPhotos, [
        { url: "https://p.ljcdn.com/community.jpg", label: "小区实景图" },
      ]);
      assert.deepEqual(result.floorPlanUrls, [
        "https://p.ljcdn.com/current.jpg",
      ]);
      for (const key of [
        "images",
        "image",
        "sourceFacts",
        "sourceUnitPrice",
        "floorPlanUrl",
      ]) {
        assert.equal(Object.hasOwn(result, key), false, key);
      }
      vrOnly = true;
      visited.length = 0;
      const readVr = browser.runPage(page, "vr", { city: "北京", number: id });
      if (firstVisit) {
        await page.getByText("人机验证").waitFor();
        await page.getByRole("button", { name: "测试放行" }).click();
        await assert.rejects(readVr, /该房源暂无 VR/);
      } else {
        assert.equal(await readVr, "https://open.realsee.com/ke/late");
      }
      assert.deepEqual(visited, ["https://m.ke.com/", target]);
      await context.close();
    }
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test("慢加载不占用 VR 等待时间，页面加载完成后最多等五秒", async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), "beike-vr-"));
  const number = "101140860601";
  const input = { city: "北京", number };
  const target = listingURL(input.city, number);
  const context = await launch(profile, true);
  try {
    let showTour = true;
    await context.route("https://m.ke.com/**", async (route) => {
      if (route.request().resourceType() === "image") {
        await new Promise((resolve) => setTimeout(resolve, 6000));
        return route.fulfill({ status: 204 });
      }
      const state = {
        ershoufangDetail: {
          houseInfo: {
            houseCode: number,
            houseTitle: "测试房源",
            houseArea: "88㎡",
            houseTotalPrice: "200万",
          },
        },
      };
      const detail =
        "<script>window.__PRELOADED_STATE__ = " +
        JSON.stringify(state) +
        "</script>" +
        '<a href="https://open.realsee.com/ke/other">推荐房源 VR</a>' +
        '<div class="__vr_header1_container__"></div>' +
        (showTour
          ? '<img src="/slow-photo.jpg"><script>window.addEventListener("load",()=>setTimeout(()=>{const a=document.createElement("a");a.href="https://open.realsee.com/ke/mine";document.querySelector(".__vr_header1_container__").append(a)}, 1300))</script>'
          : "");
      await route.fulfill({
        contentType: "text/html; charset=utf-8",
        body:
          route.request().url() === target
            ? detail
            : '<a href="/bj/ershoufang/">北京二手房</a>',
      });
    });
    const page = context.pages()[0];
    const read = await browser.runPage(page, "detail", input);
    assert.equal(read.houses[0].vrUrl, "https://open.realsee.com/ke/mine");
    assert.equal(
      await browser.runPage(page, "vr", input),
      "https://open.realsee.com/ke/mine",
    );
    showTour = false;
    const withoutLink = await browser.runPage(page, "detail", input);
    assert.equal(withoutLink.houses[0].browserVr, "unresolved");
    await assert.rejects(
      browser.runPage(page, "vr", input),
      /详情页加载完成后等待 5 秒/,
    );
    const waited = await page.evaluate(
      () =>
        performance.now() -
        performance.getEntriesByType("navigation")[0].domComplete,
    );
    assert.ok(
      waited >= 4900 && waited < 6500,
      `页面加载完成后等待了 ${waited} 毫秒`,
    );
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});
