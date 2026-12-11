const path = require("node:path");
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const cities = require("./cities.json");
const spatial = require("../production/spatial-source.cjs");
const { setTimeout: delay } = require("node:timers/promises");

const home = "https://m.ke.com/";
const account = home + "my/index";
const cityPaths = new Set(Object.values(cities));

function listingURL(city, number) {
  const slug =
    typeof city === "string" && cities[city.trim().replace(/市$/, "")];
  if (
    typeof slug !== "string" ||
    typeof number !== "string" ||
    !/^\d{1,32}$/.test(number)
  )
    throw new Error("请核对贝壳城市和房源号");
  return home + slug + "/ershoufang/" + number + ".html";
}

function launchEvidence(error) {
  if (
    ["ENOENT", "EACCES", "EPERM", "ENOSPC", "MODULE_NOT_FOUND"].includes(
      error?.code,
    )
  )
    return error.code;
  if (
    /ProcessSingleton|user data directory is already in use/i.test(
      error?.message,
    )
  )
    return "profile_busy";
  if (/<process did exit: exitCode=-?\d+/i.test(error?.message))
    return "browser_exited";
  return "cause_unknown";
}

async function launch(resources, profile, headless = false, record = () => {}) {
  record("beike_runtime", "running");
  const { chromium } = require(
    path.join(
      resources,
      "channels-runtime",
      "_internal",
      "playwright",
      "driver",
      "package",
    ),
  );
  record("beike_runtime", "ok");
  const binary =
    process.platform === "win32"
      ? "chrome.exe"
      : "Chromium.app/Contents/MacOS/Chromium";
  const executablePath = path.join(resources, "channels-browser", binary);
  record("beike_binary", "running");
  await fs.promises.access(executablePath, fs.constants.X_OK);
  record("beike_binary", "ok");
  record("beike_profile", "running");
  await fs.promises.mkdir(profile, { recursive: true });
  record("beike_profile", "ok");
  record("beike_launch", "running");
  return chromium.launchPersistentContext(profile, {
    executablePath,
    headless,
    chromiumSandbox: true,
    viewport: null,
  });
}

function readListing({ target, vrOnly }) {
  if (location.origin + location.pathname !== target) return null;
  const number = target.match(/(\d+)\.html$/)[1];
  const prefix = /^window\.__PRELOADED_STATE__\s*=\s*/;
  const liveDetail = window.__PRELOADED_STATE__?.ershoufangDetail;
  const script = Array.from(document.scripts).find((item) =>
    prefix.test(item.textContent.trim()),
  );
  const initialDetail =
    script &&
    JSON.parse(
      script.textContent.trim().replace(prefix, "").replace(/;\s*$/, ""),
    ).ershoufangDetail;
  const detail = initialDetail?.houseInfo ? initialDetail : liveDetail;
  const house = detail?.houseInfo;
  const loadedFor =
    document.readyState === "complete"
      ? performance.now() -
        performance.getEntriesByType("navigation")[0].domComplete
      : null;
  if (
    !house &&
    (/^404\s*页$/i.test(document.title.trim()) ||
      document.body?.innerText.includes("你要找的页面不见了") ||
      /^(?:该房源已下架|房源不存在|该房源不存在|未找到该房源)[！!。]?$/.test(
        (
          document.querySelector("main h1, .empty-title, .error-title, h1")
            ?.textContent || ""
        ).trim(),
      ))
  )
    return { absent: true };
  if (!house) return vrOnly ? { vrCandidates: [], loadedFor } : null;
  if (String(house.houseCode) !== number)
    throw new Error("详情页房源编号与输入不一致");
  const liveHouse = liveDetail?.houseInfo;
  const sources = [liveHouse, house].filter(
    (h) => h && String(h.houseCode) === number,
  );
  const vrCandidates = sources.flatMap((h) => {
    const info = h.vrInfo;
    return info?.vrUrl && (!info.houseCode || String(info.houseCode) === number)
      ? [info.vrUrl]
      : [];
  });
  // Only the current listing's VR header belongs here. Recommendations can link to other tours.
  for (const el of document.querySelectorAll(
    ".__vr_header1_container__ a[href], .__vr_header1_container__ iframe[src]",
  ))
    vrCandidates.push(el.href || el.src);
  const hasVr = sources.find((h) => typeof h.isVr === "boolean")?.isVr;
  const vr = {
    vrCandidates,
    hasVr,
    loadedFor,
  };
  const text = (value) =>
    typeof value === "string" &&
    !/^(?:暂无数据|未知|暂无|--|-)$/.test(value.trim())
      ? value.trim()
      : "";
  const more = house.more_info;
  const basic = more?.basic_property?.list ?? [];
  const register = more?.register_info?.list ?? [];
  const field = (name) =>
    text(basic.find((item) => item.name === name)?.value) ||
    text(register.find((item) => item.name === name)?.value);
  const explicitStatus =
    field("挂牌状态") || field("房源状态") || text(house.status);
  if (["已下架", "已成交", "已过户"].includes(explicitStatus))
    return { absent: true };
  if (vrOnly) return vr;
  const price = /^(\d+(?:,\d{3})*(?:\.\d+)?)\s*(万|亿)\s*元?$/.exec(
    String(house.houseTotalPrice ?? "").trim(),
  );
  const area = /^(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:㎡|平米|平方米|m²)$/i.exec(
    String(house.houseArea ?? "").trim(),
  );
  if (!price || !area || !house.houseTitle)
    throw new Error("房源主要字段缺失或格式已改变");
  const transaction = [
    "交易权属",
    "产权年限",
    "房屋年限",
    "产权所属",
    "抵押信息",
    "房屋用途",
    "用水类型",
    "用电类型",
    "燃气",
    "有无燃气",
    "供暖方式",
  ]
    .flatMap((label) => {
      const value = field(label);
      return value ? [label + "：" + value] : [];
    })
    .join("，");
  const description = text(
    detail.houseFeature?.house_feature?.find(
      (item) => item.type === "sellPoint",
    )?.desc,
  );
  const points = (house.tags ?? [])
    .map((tag) => text(tag.title))
    .filter(Boolean);
  const floorPlanUrls = sources
    .flatMap((source) => [
      ...(Array.isArray(source.frame_picture)
        ? source.frame_picture.map((entry) => entry?.url)
        : []),
      ...(Array.isArray(source.frame_info_card?.list)
        ? source.frame_info_card.list.map((entry) => entry?.picture)
        : []),
    ])
    .filter(
      (value) => typeof value === "string" && value.startsWith("https://"),
    );
  const albums = [detail, liveDetail].filter(
    (entry) => String(entry?.houseInfo?.houseCode) === number,
  );
  function photos(items, urlField, label) {
    const byUrl = new Map();
    for (const item of items) {
      const url = item?.[urlField];
      if (
        typeof url === "string" &&
        url.startsWith("https://") &&
        !byUrl.has(url)
      )
        byUrl.set(url, { url, label: label(item) });
    }
    return [...byUrl.values()];
  }
  return {
    id: number,
    floorPlanUrls: [...new Set(floorPlanUrls)],
    interiorPhotos: photos(
      sources.flatMap((source) => source.house_picture || []),
      "url",
      (item) => text(item.type) || "室内实拍",
    ),
    communityPhotos: photos(
      albums.flatMap((entry) => entry.resblockInfo?.images || []),
      "image_url",
      (item) => "小区" + (text(item.image_type_cn) || "实景图"),
    ),
    cityShort: detail.cityShort,
    listingUrl: target,
    title: house.houseTitle,
    community: house.resblockName,
    district: text(house.districtName),
    orientation: text(house.orientation),
    floor: text(house.floorStr) || text(house.floor),
    builtYear: text(house.buildingFinishYear),
    status: explicitStatus === "在售" ? explicitStatus : undefined,
    elevator:
      house.elevator === "有电梯"
        ? "有"
        : house.elevator === "无电梯"
          ? "无"
          : undefined,
    description,
    transaction,
    sellingPoints: [...new Set(points)],
    totalPriceWan:
      Number(price[1].replaceAll(",", "")) * (price[2] === "亿" ? 10000 : 1),
    layout: field("房源户型") || text(house.frameType),
    areaSqm: Number(area[1].replaceAll(",", "")),
    ...vr,
  };
}

async function visit(page, url, referer, record) {
  record("beike_navigation", "running");
  try {
    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      referer,
    });
    if (
      response &&
      response.status() >= 400 &&
      new URL(response.url()).hostname === "m.ke.com"
    )
      throw Object.assign(new Error("HTTP " + response.status()), {
        status: response.status(),
      });
    record("beike_navigation", "ok");
  } catch (error) {
    if (page.isClosed()) {
      record("beike_navigation", "canceled");
      throw new DOMException("贝壳浏览器窗口已关闭", "AbortError");
    }
    if (/net::ERR_ABORTED/.test(error.message)) {
      record("beike_navigation", "observed");
      return;
    }
    const code = error.status
      ? "http_error"
      : error.name === "TimeoutError"
        ? "timeout"
        : "network";
    record(
      "beike_navigation",
      code,
      code === "timeout" ? "ETIMEDOUT" : undefined,
    );
    throw Object.assign(
      new Error("贝壳页面打开失败，请检查网络、城市和房源号后重试"),
      { status: error.status },
    );
  }
}

async function pagePrompt(page, url) {
  if (
    url.hostname === "hip.ke.com" ||
    (await page
      .getByText(/^(?:人机验证|点击按钮开始验证)$/)
      .filter({ visible: true })
      .count()) ||
    (await page.locator('iframe[src*="hip.ke.com/captcha"]:visible').count())
  )
    return "beike_challenge";
  if (
    url.hostname === "passport.ke.com" ||
    (url.hostname.endsWith(".ke.com") &&
      (/\/(?:login|passport)(?:\/|$)/i.test(url.pathname) ||
        (await page
          .getByPlaceholder("请输入手机号", { exact: true })
          .isVisible())))
  )
    return "beike_signin";
}

async function runPage(
  page,
  action,
  input = {},
  record = () => {},
  options = {},
) {
  const isListing = action === "detail" || action === "vr";
  const target = isListing ? listingURL(input.city, input.number) : account;
  const direct = !isListing || options.direct;
  let firstVisit = true;
  let needsTarget = !direct;
  let waiting;
  let previous = "";
  let stableSince = Date.now();
  let recovering = false;
  let loginClicked = false;
  const deadline = Date.now() + 30000;
  while (!page.isClosed()) {
    if (action === "check" && Date.now() >= deadline)
      throw new Error("贝壳登录检查超时，请稍后重试");
    const url = new URL(page.url());
    const current = url.origin + url.pathname;
    const slug = url.pathname.split("/")[1];
    const sameListing =
      isListing &&
      url.origin + "/" === home &&
      cityPaths.has(slug) &&
      url.pathname === `/${slug}/ershoufang/${input.number}.html`;
    const atHome =
      url.origin + "/" === home &&
      (url.pathname === "/" ||
        cityPaths.has(url.pathname.replace(/^\/|\/$/g, "")));
    if (current !== previous) {
      stableSince = Date.now();
      previous = current;
    }
    // A headless check always reloads the account. Inspect a reused visible
    // page before navigating so an existing manual prompt stays on screen.
    const nextWait =
      firstVisit && (action === "check" || url.href === "about:blank")
        ? undefined
        : await pagePrompt(page, url);
    if (nextWait && nextWait !== waiting) {
      record(nextWait, "pending");
      options.onPrompt?.(nextWait);
    }
    if (waiting && !nextWait) record("beike_wait_finished", "observed");
    waiting = nextWait;
    if (nextWait) {
      firstVisit = false;
      loginClicked = false;
      if (action === "check")
        return nextWait === "beike_challenge"
          ? { loggedIn: null, verificationRequired: true }
          : { loggedIn: false };
      recovering = true;
      stableSince = Date.now();
    } else if (firstVisit) {
      firstVisit = false;
      const referer = url.origin + "/" === home ? page.url() : home;
      await visit(
        page,
        direct ? target : home,
        direct ? referer : undefined,
        record,
      );
      continue;
    } else if (
      current !== target &&
      !sameListing &&
      ((recovering && url.origin + "/" === home && !atHome) ||
        (atHome &&
          (needsTarget || recovering) &&
          (await page
            .getByRole("link", { name: /二手房/ })
            .first()
            .isVisible())))
    ) {
      needsTarget = false;
      recovering = false;
      await visit(page, target, page.url(), record);
      stableSince = Date.now();
    } else if (current === target || sameListing) {
      if (isListing) {
        const listing = await page
          .evaluate(readListing, { target: current, vrOnly: action === "vr" })
          .catch((error) => {
            if (!/Execution context was destroyed/.test(error.message))
              throw error;
          });
        if (listing?.absent) {
          if (action === "vr")
            throw new Error("该房源已下架，无法获取素材。请更换房源。");
          return {
            city: input.city,
            houses: [],
            returned: 0,
            browserLookup: "absent",
          };
        }
        if (listing) {
          const { vrCandidates, hasVr, loadedFor, cityShort, ...house } =
            listing;
          for (const candidate of vrCandidates) {
            try {
              house.vrUrl = spatial.sourceURL(candidate).href;
              break;
            } catch {
              // A later candidate may be a supported public tour.
            }
          }
          const confirmedAbsent = hasVr === false && !vrCandidates.length;
          if (!house.vrUrl && (action === "vr" || !confirmedAbsent)) {
            const sinceNavigation = Date.now() - stableSince;
            if (loadedFor === null && sinceNavigation < 30000) {
              await delay(500);
              continue;
            }
            if (loadedFor === null && action === "vr")
              throw new Error("房源详情页加载超时，请检查网络后重试。");
            // Time spent on a login or verification prompt is outside the VR wait.
            const elapsed = Math.min(
              loadedFor ?? sinceNavigation,
              sinceNavigation,
            );
            const remaining = (confirmedAbsent ? 3000 : 5000) - elapsed;
            if (remaining > 0) {
              await delay(Math.min(500, remaining));
              continue;
            }
            if (action === "vr") {
              throw new Error(
                confirmedAbsent
                  ? "贝壳详情页显示该房源暂无 VR 看房。"
                  : "详情页加载完成后等待 5 秒，仍未读到本房源可导入的 VR 链接，可稍后重试。",
              );
            }
          }
          if (action === "vr") return house.vrUrl;
          house.browserVr = house.vrUrl
            ? "available"
            : confirmedAbsent
              ? "absent"
              : "unresolved";
          const city =
            Object.keys(cities).find((name) => cities[name] === cityShort) ??
            Object.keys(cities).find((name) => cities[name] === slug);
          if (!city) throw new Error("无法从贝壳页面确认房源城市");
          house.listingUrl = listingURL(city, house.id);
          return { city, returned: 1, houses: [house] };
        }
      } else {
        if (await page.locator("a.logout").isVisible()) {
          const greeting = await page
            .locator(".user_comp .user_info:visible")
            .first()
            .innerText({ timeout: 1500 })
            .catch(() => "");
          const accountName = greeting
            .trim()
            .replace(/^欢迎[^，,：:]{0,3}[，,：:]\s*/u, "")
            .replace(/^(1\d{2})\d{4}(\d{4})$/, "$1****$2");
          return { loggedIn: true, accountName: accountName || null };
        }
        const login = page.getByRole("link", { name: "登录", exact: true });
        if (await login.isVisible()) {
          if (action === "check") return { loggedIn: false };
          if (!loginClicked) {
            loginClicked = true;
            await login.click();
          }
        }
      }
    }
    if (Date.now() - stableSince > 20000)
      throw new Error(
        isListing
          ? "未能读取目标房源，请核对城市、房源号和在售状态后重试"
          : "未能确认贝壳登录状态，请重新检查",
      );
    await delay(500);
  }
  throw new DOMException("贝壳浏览器窗口已关闭", "AbortError");
}

function isBeikeHotPoolEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(env.KEAGENT_BEIKE_HOT_POOL?.trim());
}

async function setWindowState(context, page, windowState) {
  const session = await context.newCDPSession(page);
  try {
    const { windowId, bounds } = await session.send(
      "Browser.getWindowForTarget",
    );
    if (bounds.windowState === windowState) return;
    const set = (state) =>
      session.send("Browser.setWindowBounds", {
        windowId,
        bounds: { windowState: state },
      });
    // Chromium requires restoring a minimized window before maximizing it.
    if (bounds.windowState !== "normal") await set("normal");
    await set(windowState);
  } finally {
    await session.detach().catch(() => {});
  }
}

function readAccountRecord(file) {
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      ![true, false, null].includes(record.loggedIn) ||
      !Number.isFinite(Date.parse(record.checkedAt)) ||
      (record.accountName != null && typeof record.accountName !== "string")
    )
      throw new Error("Invalid account record");
    return record;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error("无法读取贝壳账号记录，请重新检查");
  }
}

function beikeBrowser(
  resources,
  userData,
  launchBrowser = launch,
  options = {},
) {
  let active, session, visiblePage;
  let idle, retiring;
  let epoch = 0;
  const idleTtlMs = options.idleTtlMs ?? 5 * 60 * 1000;

  function closeEntry(entry) {
    if (entry.closing) return entry.closing;
    if (idle === entry) idle = undefined;
    clearTimeout(entry.timer);
    retiring = entry;
    // A timer, a window-close event and stop() can all observe the same close.
    entry.closing = Promise.resolve()
      .then(() => entry.context.close())
      .then(
        () => {
          retiring = undefined;
        },
        (error) => {
          entry.closing = undefined;
          throw error;
        },
      );
    return entry.closing;
  }
  function closeIdle() {
    const entry = idle ?? retiring;
    if (entry) return closeEntry(entry);
  }
  function releaseIfIdle(entry) {
    if (idle === entry) void closeEntry(entry).catch(() => {});
  }
  function watchContext(entry) {
    entry.context.once("close", () => {
      entry.closed = true;
      releaseIfIdle(entry);
    });
    const watchPage = (page) =>
      page.once("close", () => {
        if (!entry.context.pages().some((p) => !p.isClosed()))
          releaseIfIdle(entry);
      });
    entry.context.on("page", watchPage);
    entry.context.pages().forEach(watchPage);
  }
  async function stop() {
    epoch++;
    active?.abort();
    await Promise.all([session?.done.catch(() => {}), closeIdle()]);
  }
  async function run(action, input, owner, record = () => {}) {
    if (action === "record") return perform(action, input, owner, record);
    const key = JSON.stringify([owner, action, input?.city, input?.number]);
    const generation = epoch;
    if (session) {
      if (session.owner !== owner)
        throw Error("其他账号窗口正在关闭，请稍后重试");
      const previous = session;
      await visiblePage?.bringToFront().catch(() => {});
      if (previous.key === key) return previous.done;
      await previous.done.catch(() => {});
      if (generation !== epoch)
        throw new DOMException("贝壳操作已结束", "AbortError");
      return run(action, input, owner, record);
    }
    const done = perform(action, input, owner, record).finally(() => {
      if (session?.done === done) session = undefined;
    });
    session = { key, owner, done };
    return done;
  }
  async function perform(action, input, owner, record) {
    const key = createHash("sha256").update(owner).digest("hex");
    const profile = path.join(userData, "beike", key);
    const file = path.join(profile, "account-check.json");
    if (action === "record") return readAccountRecord(file);
    const listing = action === "detail" || action === "vr";
    if (listing) listingURL(input?.city, input?.number);
    const operation = new AbortController();
    active = operation;
    async function withBrowser(headless, visitPage) {
      const poolEnabled = isBeikeHotPoolEnabled();
      let entry;
      const close = () => void closeEntry(entry).catch(() => {});
      try {
        record(headless ? "beike_hidden" : "beike_visible", "running");
        if (
          poolEnabled &&
          idle &&
          !idle.closed &&
          idle.owner === owner &&
          idle.profile === profile &&
          idle.headless === headless
        ) {
          if (idle.page.isClosed())
            idle.page = idle.context.pages().find((p) => !p.isClosed());
          if (idle.page) {
            entry = idle;
            idle = undefined;
            clearTimeout(entry.timer);
          }
        }
        if (!entry) {
          await closeIdle();
          operation.signal.throwIfAborted();
          let stage = "beike_launch";
          const progress = (action, code) => {
            stage = action;
            record(action, code);
          };
          try {
            const context = await launchBrowser(
              resources,
              profile,
              headless,
              progress,
            );
            entry = { owner, profile, headless, context, authenticated: null };
            watchContext(entry);
          } catch (error) {
            const evidence = launchEvidence(error);
            record(stage, "failed", evidence);
            if (evidence !== "profile_busy") {
              globalThis.__keagentSentry?.captureDesktopException?.(error, {
                component: "beike-browser",
                stage,
                code: evidence,
                extra: { headless: Boolean(headless) },
              });
            }
            throw new Error(
              "贝壳专用浏览器启动失败，请关闭正在使用该资料的窗口并检查安装包",
            );
          }
          record("beike_launch", "ok");
        }
        operation.signal.addEventListener("abort", close, { once: true });
        operation.signal.throwIfAborted();
        const page =
          entry.page ??
          entry.context.pages()[0] ??
          (await entry.context.newPage());
        entry.page = page;
        if (!headless) {
          visiblePage = page;
          await setWindowState(entry.context, page, "maximized").catch(
            () => {},
          );
          await page.bringToFront().catch(() => {});
        }
        if (headless) page.setDefaultNavigationTimeout(15000);
        const result = await visitPage(page, entry);
        operation.signal.throwIfAborted();
        if (entry.closed || page.isClosed())
          throw new DOMException("贝壳浏览器窗口已关闭", "AbortError");
        visiblePage = undefined;
        let keepWindow = poolEnabled;
        if (keepWindow && listing) {
          try {
            await setWindowState(entry.context, page, "minimized");
          } catch {
            // Release the window if it cannot be parked after this lookup.
            keepWindow = false;
          }
        }
        if (
          keepWindow &&
          !operation.signal.aborted &&
          !entry.closed &&
          !page.isClosed()
        ) {
          idle = entry;
          entry.timer = setTimeout(() => releaseIfIdle(entry), idleTtlMs);
          entry.timer.unref?.();
        }
        return result;
      } catch (error) {
        if (
          operation.signal.aborted ||
          entry?.closed ||
          (entry && !entry.context.pages().length)
        )
          throw new DOMException("贝壳浏览器操作已结束", "AbortError");
        throw error;
      } finally {
        operation.signal.removeEventListener("abort", close);
        visiblePage = undefined;
        if (entry && idle !== entry) await closeEntry(entry);
      }
    }
    function save(result) {
      operation.signal.throwIfAborted();
      const saved = { ...result, checkedAt: new Date().toISOString() };
      try {
        fs.mkdirSync(profile, { recursive: true });
        fs.writeFileSync(file + ".tmp", JSON.stringify(saved), {
          mode: 0o600,
        });
        fs.renameSync(file + ".tmp", file);
      } catch (error) {
        record("beike_save", "failed", launchEvidence(error));
        throw new Error("无法保存贝壳账号检查记录，请检查本机存储后重试");
      }
      record("beike_save", "ok");
      return saved;
    }
    let readingListing = false;
    async function accountRecord(page, step, entry) {
      let result;
      try {
        result = await runPage(page, step, {}, record);
      } catch (error) {
        const closed = page.isClosed() || error.name === "AbortError";
        record(
          "beike_recognize",
          closed ? "canceled" : "failed",
          closed
            ? undefined
            : /超时/.test(error.message)
              ? "ETIMEDOUT"
              : "cause_unknown",
        );
        throw error;
      }
      record(
        result.verificationRequired
          ? "beike_challenge"
          : result.loggedIn
            ? "beike_authenticated"
            : "beike_unauthenticated",
        result.verificationRequired ? "pending" : "ok",
      );
      const saved = save(result);
      entry.authenticated = result.loggedIn ? saved : null;
      return saved;
    }
    try {
      if (!listing) {
        // The account settings page can explicitly request a visible login.
        return await withBrowser(action === "check", (page, entry) =>
          accountRecord(page, action, entry),
        );
      }
      return await withBrowser(false, async (page, entry) => {
        const verified = await accountRecord(page, "login", entry);
        if (!verified.loggedIn) throw new Error("请先登录贝壳账号");
        readingListing = true;
        let prompted = false;
        let accountName = verified.accountName ?? null;
        const result = await runPage(page, action, input, record, {
          direct: true,
          onPrompt(stage) {
            prompted = true;
            entry.authenticated = null;
            if (stage === "beike_signin") accountName = null;
            save(
              stage === "beike_signin"
                ? { loggedIn: false }
                : { loggedIn: null, verificationRequired: true },
            );
          },
        }).catch(async (error) => {
          if (action === "vr" && [404, 410].includes(error.status))
            throw new Error("该房源已下架，无法获取素材。请更换房源。");
          if (
            action !== "detail" ||
            prompted ||
            page.isClosed() ||
            operation.signal.aborted ||
            error.name === "AbortError"
          )
            throw error;
          // Distinguish a missing listing from a failed read after checking the session.
          const check = await accountRecord(page, "check", entry);
          if (!check.loggedIn) throw new Error("请先完成贝壳登录或验证后重试");
          return {
            city: input.city,
            houses: [],
            returned: 0,
            browserLookup: [404, 410].includes(error.status)
              ? "absent"
              : "unavailable",
          };
        });
        entry.authenticated = prompted
          ? save({ loggedIn: true, accountName })
          : verified;
        return result;
      });
    } catch (error) {
      if (
        readingListing ||
        operation.signal.aborted ||
        error.name === "AbortError"
      )
        throw error;
      const record = save({ loggedIn: null });
      if (listing) throw error;
      return { ...record, error: error.message };
    } finally {
      active = undefined;
    }
  }
  return {
    run,
    stop,
    get busy() {
      return !!active;
    },
  };
}
module.exports = {
  beikeBrowser,
  isBeikeHotPoolEnabled,
  launch,
  listingURL,
  runPage,
};
