import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

const { beikeBrowser, isBeikeHotPoolEnabled } = createRequire(import.meta.url)(
  "./browser.cjs",
);
const home = "https://m.ke.com/";
const account = home + "my/index";
const target = (number: string) => home + "bj/ershoufang/" + number + ".html";
const tour = "https://realsee.cn/test";
const passport = "https://passport.ke.com/login";
const hip = "https://hip.ke.com/captcha";

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

class MockPage extends EventEmitter {
  address = "about:blank";
  closed = false;
  prompt?: "captcha" | "form";
  loggedIn = true;
  redirect = (url: string) => url;
  url = () => this.address;
  isClosed = () => this.closed;
  bringToFront = vi.fn(async () => {});
  setDefaultNavigationTimeout = vi.fn();
  goto = vi.fn(async (url: string, _options: { referer?: string }) => {
    this.address = this.redirect(url);
  });
  evaluate = vi.fn(async (_reader: unknown, input: { target: string }) => {
    expect(this.address).toBe(input.target);
    expect(this.prompt).toBeUndefined();
    return {
      id: /([0-9]+)\.html$/.exec(this.address)![1],
      cityShort: "bj",
      vrCandidates: [tour],
    };
  });
  locator(selector: string) {
    return {
      count: async () => 0,
      isVisible: async () =>
        selector === "a.logout" && this.address === account && this.loggedIn,
      first: () => ({ innerText: async () => "欢迎您，13800000001" }),
    };
  }
  getByText() {
    return {
      filter: () => ({ count: async () => Number(this.prompt === "captcha") }),
    };
  }
  getByPlaceholder() {
    return { isVisible: async () => this.prompt === "form" };
  }
  getByRole(_role: string, { name }: { name: string | RegExp }) {
    return {
      first: () => ({ isVisible: async () => this.address === home }),
      isVisible: async () => name === "登录" && !this.loggedIn,
      click: async () => {
        this.address = passport;
      },
    };
  }
  close() {
    this.closed = true;
    this.emit("close");
  }
}

class MockContext extends EventEmitter {
  windowState = "normal";
  windowStates: string[] = [];
  newCDPSession = vi.fn(async () => ({
    send: async (
      method: string,
      params?: { bounds: { windowState: string } },
    ) => {
      if (method === "Browser.getWindowForTarget")
        return { windowId: 1, bounds: { windowState: this.windowState } };
      if (method !== "Browser.setWindowBounds") throw new Error(method);
      this.windowState = params!.bounds.windowState;
      this.windowStates.push(this.windowState);
    },
    detach: async () => {},
  }));
  page = new MockPage();
  tabs = [this.page];
  pages = () => this.tabs.filter((p) => !p.closed);
  beforeClose = async () => {};
  close = vi.fn(async () => {
    await this.beforeClose();
    this.pages().forEach((p) => p.close());
    this.emit("close");
  });
  newPage = async () => {
    const page = new MockPage();
    this.tabs.push(page);
    this.emit("page", page);
    return page;
  };
}

function fixture(options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "beike-browser-"));
  const contexts: MockContext[] = [];
  const launch = vi.fn(
    async (_resources: string, _profile: string, _headless: boolean) => {
      const context = new MockContext();
      contexts.push(context);
      return context;
    },
  );
  const browser = beikeBrowser("", root, launch, options);
  onTestFinished(async () => {
    try {
      await browser.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  const run = (
    action: string,
    number = "1",
    owner = "owner-a",
    record = vi.fn(),
  ) => browser.run(action, { city: "北京", number }, owner, record);
  const seed = (record: unknown) => {
    const dir = path.join(
      root,
      "beike",
      createHash("sha256").update("owner-a").digest("hex"),
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "account-check.json"), JSON.stringify(record));
  };
  return { run, browser, launch, contexts, seed };
}

beforeEach(() => {
  vi.stubEnv("KEAGENT_BEIKE_HOT_POOL", undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("imports three listings serially with a fresh login check in one context", async () => {
  const { run, browser, launch, contexts } = fixture();
  expect(await run("record")).toBeNull();
  const first = run("detail");
  expect(browser.busy).toBe(true);
  expect(await first).toMatchObject({ houses: [{ id: "1" }] });
  expect(await run("record")).toMatchObject({
    loggedIn: true,
    accountName: "138****0001",
  });
  expect(browser.busy).toBe(false);
  const { page } = contexts[0];
  expect(page.goto.mock.calls.map(([url]) => url)).toEqual([
    account,
    target("1"),
  ]);
  expect(await run("detail", "2")).toMatchObject({ houses: [{ id: "2" }] });
  expect(await run("vr", "3")).toBe(tour);
  expect(
    page.goto.mock.calls.map(([url, options]) => [url, options.referer]),
  ).toEqual([
    [account, home],
    [target("1"), account],
    [account, target("1")],
    [target("2"), account],
    [account, target("2")],
    [target("3"), account],
  ]);
  expect(page.bringToFront).toHaveBeenCalledTimes(3);
  expect(
    contexts[0].windowStates.filter((state) => state !== "normal"),
  ).toEqual([
    "maximized",
    "minimized",
    "maximized",
    "minimized",
    "maximized",
    "minimized",
  ]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(contexts[0].close).not.toHaveBeenCalled();
  await browser.stop();
  expect(contexts[0].close).toHaveBeenCalledTimes(1);
  expect(browser.busy).toBe(false);
});

it.each([
  ["fresh", true, 29],
  ["expired", true, 30],
  ["future", true, -1],
  ["logged out", false, 1],
  ["unverified", null, 1],
  ["invalid", "true", 1],
] as const)(
  "uses a %s persisted account record appropriately",
  async (_, loggedIn, minutes) => {
    const { run, contexts, seed } = fixture();
    seed({
      loggedIn,
      checkedAt: new Date(Date.now() - minutes * 60000).toISOString(),
    });
    await run("detail");
    expect(contexts[0].page.goto.mock.calls.map(([url]) => url)).toEqual([
      account,
      target("1"),
    ]);
  },
);

it.each([
  ["passport", "beike_signin", "listing"],
  ["form", "beike_signin", "account"],
  ["hip", "beike_challenge", "home"],
  ["captcha", "beike_challenge", "listing"],
])(
  "waits for the user at %s, then reads the requested listing",
  async (gate, stage, landing) => {
    const { run, contexts, browser } = fixture();
    await run("login");
    const { page } = contexts[0];
    page.goto.mockClear();
    page.redirect = (url) => {
      if (url === account) return account;
      page.redirect = (next) => next;
      if (gate === "passport") return passport;
      if (gate === "hip") return hip;
      page.prompt = gate === "form" ? "form" : "captcha";
      return url;
    };
    const pending = latch();
    const record = vi.fn((name, code) => {
      if (name === stage && code === "pending") pending.release();
    });
    const result = run("detail", "2", "owner-a", record);
    await pending.promise;
    expect(browser.busy).toBe(true);
    expect(contexts[0].windowState).toBe("maximized");
    expect(page.evaluate).not.toHaveBeenCalled();
    expect(page.goto.mock.calls.map(([url]) => url)).toEqual([
      account,
      target("2"),
    ]);
    expect(await run("record")).toMatchObject({
      loggedIn: stage === "beike_signin" ? false : null,
    });
    page.prompt = undefined;
    page.address =
      landing === "listing"
        ? target("2")
        : landing === "account"
          ? account
          : home;
    expect(await result).toMatchObject({ houses: [{ id: "2" }] });
    expect(contexts[0].windowState).toBe("minimized");
    expect(
      record.mock.calls.filter(
        ([name]) => name === stage || name === "beike_wait_finished",
      ),
    ).toEqual([
      [stage, "pending"],
      ["beike_wait_finished", "observed"],
    ]);
    expect(page.goto.mock.calls.map(([url]) => url)).toEqual(
      landing === "listing"
        ? [account, target("2")]
        : [account, target("2"), target("2")],
    );
    expect(await run("record")).toMatchObject({
      loggedIn: true,
      accountName: stage === "beike_signin" ? null : "138****0001",
    });
  },
);

it.each([
  [passport, { loggedIn: false }, "beike_unauthenticated", "ok"],
  [
    hip,
    { loggedIn: null, verificationRequired: true },
    "beike_challenge",
    "pending",
  ],
] as const)(
  "reports a headless account check redirected to %s",
  async (redirect, result, stage, code) => {
    const { run, launch, contexts } = fixture();
    launch.mockImplementationOnce(async () => {
      const context = new MockContext();
      context.page.redirect = () => redirect;
      contexts.push(context);
      return context;
    });
    const record = vi.fn();
    const checked = await run("check", "1", "owner-a", record);
    expect(contexts[0].newCDPSession).not.toHaveBeenCalled();
    expect(checked).toEqual({ ...result, checkedAt: expect.any(String) });
    expect(await run("record")).toEqual(checked);
    expect(record).toHaveBeenCalledWith(stage, code);
    expect(contexts[0].page.goto.mock.calls.map(([url]) => url)).toEqual([
      account,
    ]);
    contexts[0].page.redirect = (url) => url;
    expect(await run("check")).toMatchObject({ loggedIn: true });
    expect(launch).toHaveBeenCalledOnce();
  },
);

it.each([
  ["check", "owner-a", true],
  ["detail", "owner-b", false],
] as const)(
  "awaits complete profile release after %s before launching for %s",
  async (first, owner, headless) => {
    const { run, browser, contexts, launch } = fixture();
    await run(first);
    const closing = latch(),
      finish = latch();
    let released = false;
    contexts[0].beforeClose = async () => {
      closing.release();
      await finish.promise;
      released = true;
    };
    launch.mockImplementationOnce(async () => {
      expect(released).toBe(true);
      const context = new MockContext();
      contexts.push(context);
      return context;
    });
    const next = run("detail", "2", owner);
    await closing.promise;
    try {
      expect(browser.busy).toBe(true);
      expect(launch).toHaveBeenCalledTimes(1);
    } finally {
      finish.release();
    }
    await next;
    expect(contexts[0].close).toHaveBeenCalledTimes(1);
    expect(launch.mock.calls.map(([, , h]) => h)).toEqual([headless, false]);
    const profiles = launch.mock.calls.map(([, profile]) => profile);
    expect(profiles[0] === profiles[1]).toBe(owner === "owner-a");
    expect(contexts[1].page.goto.mock.calls.map(([url]) => url)).toEqual([
      account,
      target("2"),
    ]);
  },
);

it("renews the idle timer on reuse and waits for expiry cleanup before relaunch", async () => {
  vi.useFakeTimers();
  const { run, contexts, browser, launch } = fixture({ idleTtlMs: 100 });
  await run("login");
  await vi.advanceTimersByTimeAsync(90);
  await run("detail");
  await vi.advanceTimersByTimeAsync(90);
  expect(contexts[0].close).not.toHaveBeenCalled();
  const finish = latch();
  contexts[0].beforeClose = () => finish.promise;
  await vi.advanceTimersByTimeAsync(10);
  expect(browser.busy).toBe(false);
  expect(contexts[0].close).toHaveBeenCalledTimes(1);
  const next = run("vr", "2");
  expect(launch).toHaveBeenCalledTimes(1);
  finish.release();
  expect(await next).toBe(tour);
  expect(launch).toHaveBeenCalledTimes(2);
});

it.each(["context", "last page"])(
  "rebuilds after the user closes the %s",
  async (kind) => {
    const { run, contexts, launch } = fixture();
    await run("detail");
    if (kind === "context") contexts[0].emit("close");
    else contexts[0].page.close();
    await run("detail", "2");
    expect(launch).toHaveBeenCalledTimes(2);
    expect(contexts[1].page.goto.mock.calls.map(([url]) => url)).toEqual([
      account,
      target("2"),
    ]);
  },
);

it("reuses another live tab when the original tab closes", async () => {
  const { run, contexts, launch } = fixture();
  await run("detail");
  const tab = await contexts[0].newPage();
  contexts[0].page.close();
  await run("vr", "2");
  expect(launch).toHaveBeenCalledTimes(1);
  expect(tab.bringToFront).toHaveBeenCalledOnce();
  expect(tab.goto.mock.calls.map(([url]) => url)).toEqual([
    account,
    target("2"),
  ]);
});

it("closes each operation when the hot pool is disabled", async () => {
  expect(isBeikeHotPoolEnabled({})).toBe(true);
  for (const flag of ["0", "False", "OFF", " no "])
    expect(isBeikeHotPoolEnabled({ KEAGENT_BEIKE_HOT_POOL: flag })).toBe(false);
  vi.stubEnv("KEAGENT_BEIKE_HOT_POOL", "0");
  const { run, launch, contexts } = fixture();
  await run("detail");
  expect(contexts[0].close).toHaveBeenCalledOnce();
  await run("vr", "2");
  expect(launch).toHaveBeenCalledTimes(2);
  expect(contexts[1].close).toHaveBeenCalledOnce();
});

it("reports an unavailable page separately from a missing listing", async () => {
  const { run, contexts, launch } = fixture();
  await run("login");
  contexts[0].page.evaluate.mockRejectedValueOnce(new Error("read failed"));
  expect(await run("detail")).toMatchObject({
    houses: [],
    browserLookup: "unavailable",
  });
  expect(await run("detail")).toMatchObject({ houses: [{ id: "1" }] });
  expect(launch).toHaveBeenCalledTimes(1);
});

it("queues a different listing and shares duplicate requests during manual login", async () => {
  const { run, contexts, launch } = fixture();
  await run("login");
  const { page } = contexts[0];
  // The user opened a login page in the idle visible window.
  page.address = passport;
  const pending = latch();
  const first = run(
    "detail",
    "1",
    "owner-a",
    vi.fn((stage) => {
      if (stage === "beike_signin") pending.release();
    }),
  );
  await pending.promise;
  const duplicate = run("detail", "1");
  const next = run("vr", "2");
  expect(page.goto.mock.calls.map(([url]) => url)).toEqual([account]);
  expect(page.evaluate).not.toHaveBeenCalled();
  page.address = account;
  const [detail, repeated, vr] = await Promise.all([first, duplicate, next]);
  expect(detail).toBe(repeated);
  expect(vr).toBe(tour);
  expect(page.goto.mock.calls.map(([url]) => url)).toEqual([
    account,
    target("1"),
    account,
    target("2"),
  ]);
  expect(launch).toHaveBeenCalledOnce();
});

it("cancels the active import and the queued import while waiting for the user", async () => {
  const { run, contexts, browser, launch } = fixture();
  await run("login");
  contexts[0].page.redirect = () => hip;
  const pending = latch();
  const first = run(
    "detail",
    "1",
    "owner-a",
    vi.fn((stage) => {
      if (stage === "beike_challenge") pending.release();
    }),
  );
  await pending.promise;
  const second = run("vr", "2");
  const canceled = Promise.all(
    [first, second].map((p) =>
      expect(p).rejects.toMatchObject({ name: "AbortError" }),
    ),
  );
  await browser.stop();
  await canceled;
  expect(contexts[0].close).toHaveBeenCalledOnce();
  expect(contexts[0].page.evaluate).not.toHaveBeenCalled();
  expect(launch).toHaveBeenCalledTimes(1);
  expect(browser.busy).toBe(false);
  await run("detail", "2");
  expect(launch).toHaveBeenCalledTimes(2);
  expect(contexts[1].page.goto.mock.calls.map(([url]) => url)).toEqual([
    account,
    target("2"),
  ]);
});
