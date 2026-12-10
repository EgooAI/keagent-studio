// Exercise the real main-process and preload entry points without using a WeChat account.
const { app, BrowserWindow, ipcMain, session } = require("electron");
const assert = require("node:assert/strict");
const { mkdir, readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { registerPublishing } = require(
  path.resolve("apps/desktop/electron/publishing/dist/runtime.cjs"),
);
const root = process.env.CHANNELS_TEST_ROOT;
assert.ok(root, "Start with scripts/channels-host-integration.mjs");
app.setPath("userData", root);

async function main() {
  await app.whenReady();
  ipcMain.on("keagent-sentry:config", (event) => {
    event.returnValue = { enabled: false };
  });
  const host = "https://host.example";
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.resolve("apps/desktop/electron/preload.cjs"),
    },
  });
  session.defaultSession.protocol.handle(
    "https",
    () =>
      new Response("<title>账号测试</title>", {
        headers: { "content-type": "text/html" },
      }),
  );
  await window.loadURL(host);
  const identity = {
    userId: "test-user",
    deviceId: "test-device",
    generation: 1,
  };
  const accounts = new Map();
  const calls = [];
  let login = Promise.withResolvers();
  let heldCheck;
  let checkHoldsProfile = false;
  let focusCount = 0;
  const qrReady = Promise.withResolvers();
  const verified = Promise.withResolvers();
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  const file = path.join(root, "wechat_verification_qr.png");
  await writeFile(file, png);
  let currentId = "fixture@finder";
  const result = (platform) => ({
    platform,
    status: "logged_in",
    accountId: currentId,
    nickname: "夹具视频号",
    checkedAt: new Date().toISOString(),
    evidence: [],
  });
  const service = registerPublishing(
    window,
    {
      identity: async () => identity,
      exchange: {},
      request: async (route, input) => {
        if (route.endsWith("/accounts/list"))
          return { items: [...accounts.values()] };
        if (
          !route.endsWith("/accounts/bind") &&
          !route.endsWith("/accounts/update")
        )
          throw new Error(route);
        const account = {
          ...accounts.get(input.id),
          deviceId: identity.deviceId,
          ...input,
        };
        accounts.set(input.id, account);
        return account;
      },
      channelsChrome: async (job, signal, events = {}) => {
        signal.throwIfAborted();
        calls.push(job.action);
        const bundledProfile = path.join(
          path.dirname(job.profileDir),
          "chromium-profile",
        );
        await mkdir(bundledProfile, { recursive: true });
        await writeFile(path.join(bundledProfile, "Local State"), "{}");
        assert.equal(job.profileDir, bundledProfile);
        if (job.action === "check") {
          if (heldCheck) {
            checkHoldsProfile = true;
            heldCheck.resolve();
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve, { once: true }),
            );
            await new Promise((resolve) => setTimeout(resolve, 30));
            checkHoldsProfile = false;
            signal.throwIfAborted();
          }
          return result(job.platform);
        }
        if (job.action === "login") {
          assert.equal(checkHoldsProfile, false, "后台检查须先关闭账号资料");
          if (job.expectedAccountId)
            assert.equal(job.expectedAccountId, currentId);
          events.opened(() => {
            focusCount++;
          });
          await login.promise;
          return result(job.platform);
        }
        assert.equal(job.action, "publish");
        assert.equal(job.expectedAccountId, currentId);
        events.verification(file);
        qrReady.resolve();
        try {
          await verified.promise;
          await events.beforeSubmit();
        } finally {
          events.verification(undefined);
        }
      },
    },
    host,
  );
  const request = (method, input = {}) =>
    window.webContents.executeJavaScript(
      "window.desktop.publishing.request(" +
        JSON.stringify(method) +
        "," +
        JSON.stringify(input) +
        ")",
    );
  const ipc = async (method, input) => {
    const reply = await request(method, input);
    assert.equal(reply.ok, true, JSON.stringify(reply));
    return reply.data;
  };

  const waitForLoginToClose = async () => {
    const end = Date.now() + 5000;
    for (;;) {
      const state = await ipc("state");
      if (
        !state.channelsLoginAccountIds.length &&
        !state.douyinLoginAccountIds.length
      )
        return;
      if (Date.now() > end) throw new Error("扫码完成后未关闭窗口");
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  };

  try {
    const { id } = await ipc("account.add", { platform: "channels" });
    assert.deepEqual((await ipc("state")).channelsLoginAccountIds, [id]);
    assert.equal(window.contentView.children.length, 0);
    await ipc("account.open", { accountId: id });
    assert.equal(focusCount, 1);
    assert.deepEqual(calls, ["login"]);
    login.resolve();
    await waitForLoginToClose();
    assert.equal(accounts.get(id).platformUserId, currentId);
    assert.equal(accounts.get(id).savedProfile, true);

    // Start with an existing binding and only a legacy system Chrome session.
    const legacyId = "a".repeat(32);
    const firstPlatformId = currentId;
    currentId = "legacy@finder";
    const workspace = createHash("sha256")
      .update(identity.userId + ":" + identity.deviceId)
      .digest("hex");
    const oldProfile = path.join(
      root,
      "douyin-profiles",
      workspace,
      legacyId,
      "chrome-profile",
    );
    await mkdir(oldProfile, { recursive: true });
    await writeFile(path.join(oldProfile, "Local State"), "legacy profile");
    accounts.set(legacyId, {
      ...accounts.get(id),
      id: legacyId,
      platform: "douyin",
      platformUserId: currentId,
      name: "历史绑定",
    });
    login = Promise.withResolvers();
    await ipc("account.open", { accountId: legacyId });
    assert.deepEqual(calls, ["login", "login"]);
    login.resolve();
    await waitForLoginToClose();
    assert.equal(accounts.get(legacyId).platformUserId, currentId);
    assert.equal(
      await readFile(path.join(oldProfile, "Local State"), "utf8"),
      "legacy profile",
    );

    currentId = firstPlatformId;
    heldCheck = Promise.withResolvers();
    const checking = request("account.check", { accountId: id });
    await heldCheck.promise;
    login = Promise.withResolvers();
    await ipc("account.open", { accountId: id });
    assert.equal((await checking).error.code, "CHECK_SUPERSEDED");
    assert.deepEqual(calls, ["login", "login", "check", "login"]);
    heldCheck = undefined;
    login.resolve();
    await waitForLoginToClose();
    await ipc("account.check", { accountId: id });
    currentId = "another@finder";
    const changed = await request("account.save", { accountId: id });
    assert.equal(changed.ok, false);
    assert.equal(changed.error.code, "ACCOUNT_CHANGED");
    currentId = accounts.get(id).platformUserId;

    const realNow = Date.now;
    let now = realNow();
    Date.now = () => now;
    const checkForPublish = () =>
      ipc("account.check", { accountId: id, purpose: "publish" });
    const checkCount = () =>
      calls.filter((action) => action === "check").length;
    try {
      const before = checkCount();
      await checkForPublish();
      assert.equal(
        checkCount(),
        before + 1,
        "a failed account check must invalidate the previous success",
      );
      now += 179_999;
      await checkForPublish();
      assert.equal(
        checkCount(),
        before + 1,
        "repeat publish must reuse the verified login",
      );
      now += 1;
      await checkForPublish();
      assert.equal(
        checkCount(),
        before + 2,
        "a cache hit must not extend the three minute window",
      );
      accounts.get(id).loginStatus = "expired";
      await checkForPublish();
      assert.equal(
        checkCount(),
        before + 3,
        "a known logout must trigger a fresh check",
      );
      const douyinId = "d".repeat(32);
      accounts.set(douyinId, {
        ...accounts.get(id),
        id: douyinId,
        platform: "douyin",
      });
      await ipc("account.check", { accountId: douyinId, purpose: "publish" });
      assert.equal(
        checkCount(),
        before + 4,
        "the other platform needs its own login check",
      );
      await checkForPublish();
      assert.equal(
        checkCount(),
        before + 4,
        "both platforms keep independent results",
      );
    } finally {
      Date.now = realNow;
    }

    const requestKey = "test-request";
    let submissions = 0;
    const publish = service.publisher.ports.publish(
      id,
      {
        platform: "channels",
        accountId: id,
        requestKey,
        title: "测试样片",
        description: "",
        hashtags: [],
      },
      { video: "fixture.mp4" },
      new AbortController().signal,
      { record() {}, run: (_key, _name, work) => work() },
      async () => {
        submissions++;
      },
      () => {},
    );
    await qrReady.promise;
    const busyLogin = await request("account.open", { accountId: id });
    assert.equal(busyLogin.error.code, "ACCOUNT_BUSY");
    assert.match(busyLogin.error.message, /发布/);
    assert.equal(submissions, 0);
    const state = await ipc("state");
    assert.equal(state.channelsVerificationAccountId, id);
    assert.deepEqual(state.channelsLoginAccountIds, []);
    assert.equal(window.contentView.children.length, 0);
    assert.equal(submissions, 0);
    const record = {
      accountId: id,
      state: "running",
      platform: "channels",
      requestKey,
    };
    service.publisher.active = { ...record, requestKey: "other" };
    assert.equal(
      (await request("channels.verification", { accountId: id })).ok,
      false,
    );
    service.publisher.active = record;
    const { image } = await ipc("channels.verification", { accountId: id });
    assert.equal(image, "data:image/png;base64," + png.toString("base64"));
    verified.resolve();
    await publish;
    assert.equal(submissions, 1);
    assert.equal(calls.at(-1), "publish");
    assert.equal((await ipc("state")).channelsVerificationAccountId, undefined);
    assert.equal(
      (await request("channels.verification", { accountId: id })).ok,
      false,
    );
    console.log(
      "视频号桌面主进程通过扫码绑定、找回窗口、旧账号迁移、后台检查让位、错号拦截及当前任务实名回交检查",
    );
  } finally {
    service.publisher.active = undefined;
    service.stop();
  }
}

main()
  .then(() => app.exit(0))
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
