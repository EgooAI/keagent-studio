import {
  BrowserExecutionCoordinator,
  type BrowserTurn,
} from "./browser-execution-coordinator";
import { renderDouyinCover } from "./douyin-cover";
import {
  confirmContactAccount,
  publicCommenterProfile,
} from "../comment-observation/comment-contact";
import { samePublisher } from "./queue";
import type { OpenCliPage } from "./runtime/browser/opencli-page";
import type { BrowserWindow, Session } from "electron";
import path from "node:path";
import { createHash } from "node:crypto";
import type {
  DouyinAccount,
  SocialPlatform,
  DouyinBrowserTab,
  DouyinPublishInput,
  DouyinPublishRecord,
} from "@keagent/shared-types";
import {
  ChannelsLoginExpired,
  runChannelsChrome,
} from "./plugins/publish/channels";
import { readFile, stat } from "node:fs/promises";
import type { LoginCheckResult } from "./runtime/login/contracts";
import { BrowserView } from "./runtime/browser/browser-view";
import { ProfileManager } from "./runtime/profiles/profile-manager";
import { LoginDetectionService } from "./runtime/login/login-detection";
import {
  DOUYIN_LOGIN_CONFIG,
  createDouyinLoginDetector,
} from "./plugins/checkLogin/douyin";
import {
  PublishingError,
  type PublishFiles,
  type PublishingIdentity,
} from "./core";
import type { ProfileKey } from "./runtime/browser/contracts";
import type { ExecutionStepReporter } from "./runtime/task-executor/execution-log";

type AccountCheckReason =
  "background" | "manual" | "configure" | "save" | "publish" | "queue";
const PUBLISH_LOGIN_TTL_MS = 3 * 60_000;

export class DouyinBrowser {
  private profiles: ProfileManager;
  private views = new Map<
    string,
    {
      view: BrowserView;
      session: Session;
      profile: ProfileKey;
      platform: SocialPlatform;
    }
  >();
  private detection: LoginDetectionService;
  active?: string;
  private chromeWindows = new Map<
    string,
    {
      action: "login" | "manage";
      platform: SocialPlatform;
      workUrl?: string;
      controller: AbortController;
      ready: Promise<void>;
      focus(): Promise<void>;
      done: Promise<DouyinAccount>;
    }
  >();
  private pendingLogins = new Map<string, Promise<void>>();
  private recentPublishLogins = new Map<
    string,
    {
      identity: PublishingIdentity;
      platform: SocialPlatform;
      platformUserId: string;
      checkedAt: number;
    }
  >();
  private qr?: {
    expiresAt: number;
    accountId: string;
    file: string;
    identity: PublishingIdentity;
    requestKey: string;
  };
  private loginError?: { accountId: string; message: string };
  private confirmedLogin?: { at: number; name: string };
  private verificationWaits = new Map<
    string,
    { identity: PublishingIdentity; expiresAt: number; requestKey?: string }
  >();
  verificationUntil(identity: PublishingIdentity, requestKey: string) {
    if (
      this.qr?.requestKey === requestKey &&
      samePublisher(identity, this.qr.identity)
    )
      return this.qr.expiresAt;
    return this.verificationState(identity).find(
      (wait) => wait.requestKey === requestKey,
    )?.expiresAt;
  }
  verificationState(identity: PublishingIdentity) {
    return [...this.verificationWaits].flatMap(([accountId, wait]) =>
      samePublisher(wait.identity, identity)
        ? [
            {
              accountId,
              expiresAt: wait.expiresAt,
              requestKey: wait.requestKey,
            },
          ]
        : [],
    );
  }
  private verificationListener(
    accountId: string,
    identity: PublishingIdentity,
    signal: AbortSignal,
    requestKey?: string,
  ) {
    let notifiedAt: number | undefined;
    return (expiresAt?: number) => {
      if (expiresAt) {
        if (signal.aborted) return;
        this.recentPublishLogins.delete(accountId);
        notifiedAt = expiresAt;
        this.verificationWaits.set(accountId, {
          expiresAt,
          identity,
          requestKey,
        });
      } else {
        if (
          !notifiedAt ||
          this.verificationWaits.get(accountId)?.expiresAt !== notifiedAt
        )
          return;
        this.verificationWaits.delete(accountId);
        notifiedAt = undefined;
      }
      this.changed();
    };
  }
  get channelsState() {
    return {
      channelsLoginAccountIds: [...this.chromeWindows]
        .filter(
          ([, job]) => job.action === "login" && job.platform === "channels",
        )
        .map(([id]) => id),
      douyinLoginAccountIds: [...this.chromeWindows]
        .filter(
          ([, job]) => job.action === "login" && job.platform === "douyin",
        )
        .map(([id]) => id),
      channelsLoginError: this.loginError,
      confirmedPublishingLogin: this.confirmedLogin,
      channelsVerificationAccountId: this.qr?.accountId,
    };
  }
  private coordinator = new BrowserExecutionCoordinator();
  private lifetime = new AbortController();
  private timer: ReturnType<typeof setInterval>;
  private navigationChecks = new Map<string, ReturnType<typeof setTimeout>>();
  constructor(
    private window: BrowserWindow,
    private root: string,
    private identity: () => Promise<PublishingIdentity>,
    private cloud: <T>(operation: string, input?: unknown) => Promise<T>,
    private changed: () => void,
    private configureSession?: (session: Session) => Promise<void>,
    private readonly chrome = runChannelsChrome,
  ) {
    this.profiles = new ProfileManager(root);
    this.detection = new LoginDetectionService(
      (profile) =>
        this.douyinDetector(profile, this.require(profile.accountId).view),
      () => this.changed(),
      () => {},
    );
    this.timer = setInterval(
      () => {
        for (const id of this.views.keys()) {
          if (!this.coordinator.occupied(id))
            void this.check(id).catch(() => {});
        }
      },
      20 * 60 * 1000,
    );
    this.timer.unref();
  }
  private douyinDetector(profile: ProfileKey, view: BrowserView) {
    return createDouyinLoginDetector({
      profile,
      ensureProfile: async () => this.profiles.exists(profile),
      getCookies: (urls) => view.getCookies(urls),
      openOrReusePage: (url) => view.openOrReusePage(url),
      inspectDom: (input) => view.inspectDom(input),
      requestAccountApi: (request, timeout) =>
        view.requestAccountApi(request, timeout),
    });
  }
  tabs(): DouyinBrowserTab[] {
    return [...this.views].map(([accountId, { view, platform }]) => {
      const { profile: _profile, ...state } = view.getState();
      return { accountId, platform, ...state };
    });
  }
  private require(accountId: string) {
    const value = this.views.get(accountId);
    if (!value)
      throw new PublishingError("PROFILE_UNAVAILABLE", "请先打开账号浏览器");
    return value;
  }
  private async owned(accountId: string): Promise<DouyinAccount> {
    if (!/^[a-f0-9]{32}$/.test(accountId))
      throw new PublishingError("INVALID_INPUT", "账号引用无效", 422);
    const identity = await this.identity();
    const { items } = await this.cloud<{ items: DouyinAccount[] }>(
      "accounts/list",
    );
    const account = items.find(
      (value) =>
        value.id === accountId &&
        ["douyin", "channels"].includes(value.platform ?? "douyin") &&
        value.deviceId === identity.deviceId &&
        !value.unboundAt,
    );
    if (!account)
      throw new PublishingError(
        "ACCOUNT_UNAVAILABLE",
        "账号不属于当前用户或设备",
      );
    return account;
  }
  private profileFor(
    identity: PublishingIdentity,
    accountId: string,
  ): ProfileKey {
    const workspaceId = createHash("sha256")
      .update(`${identity.userId}:${identity.deviceId}`)
      .digest("hex");
    return { workspaceId, accountId };
  }
  async socialAccounts(identity: PublishingIdentity) {
    const { items } = await this.cloud<{ items: DouyinAccount[] }>(
      "accounts/list",
    );
    if (!samePublisher(identity, await this.identity()))
      throw new PublishingError("SESSION_CHANGED", "登录已变更");
    return items
      .filter(
        (a) =>
          a.deviceId === identity.deviceId &&
          (a.platform ?? "douyin") === "douyin" &&
          !a.unboundAt &&
          (a.socialLoginStatus ?? a.loginStatus) === "logged_in" &&
          a.platformUserId &&
          this.profiles.isSaved(this.profileFor(identity, a.id)),
      )
      .map((a) => ({ ...a, platform: a.platform ?? "douyin" }));
  }
  private async ensure(accountId: string) {
    const account = await this.owned(accountId);
    if (account.platform === "channels")
      throw new PublishingError("INVALID_INPUT", "请在视频号专用窗口中操作");
    const existing = this.views.get(accountId);
    if (existing) return existing;
    const current = await this.identity();
    const profile = this.profileFor(current, accountId);
    const opened = await this.profiles.open(profile, { proxyMode: "system" });
    await this.configureSession?.(opened.session);
    const after = await this.identity();
    if (
      after.generation !== current.generation ||
      after.userId !== current.userId ||
      after.deviceId !== current.deviceId
    )
      throw new PublishingError("SESSION_CHANGED", "登录已变更");
    const view = new BrowserView(
      this.window,
      profile,
      opened.session,
      false,
      opened.saved,
      path.join(this.root, profile.workspaceId, accountId, "debug"),
      () => {},
      () => this.changed(),
      (url) => this.navigationChanged(accountId, url),
    );
    view.setViewport({ x: 0, y: 0, width: 0, height: 0 });
    const platform = account.platform ?? "douyin";
    if (platform === "douyin")
      view.observeAccountApi(DOUYIN_LOGIN_CONFIG.accountApi);
    const value = { view, session: opened.session, profile, platform };
    this.views.set(accountId, value);
    return value;
  }
  private navigationChanged(accountId: string, url: string): void {
    if (
      this.views.get(accountId)?.platform !== "douyin" ||
      this.coordinator.occupied(accountId) ||
      ![
        ...DOUYIN_LOGIN_CONFIG.loggedOutUrls,
        ...DOUYIN_LOGIN_CONFIG.verificationUrls,
        ...DOUYIN_LOGIN_CONFIG.riskUrls,
      ].some((pattern) => pattern.test(url))
    )
      return;
    clearTimeout(this.navigationChecks.get(accountId));
    this.navigationChecks.set(
      accountId,
      setTimeout(() => {
        this.navigationChecks.delete(accountId);
        void this.check(accountId).catch(() => {});
      }, 500),
    );
  }
  private run<T>(
    id: string,
    foreground: boolean,
    work: () => Promise<T>,
    signal?: AbortSignal,
    turn?: BrowserTurn,
  ) {
    return this.coordinator.run(
      id,
      foreground,
      work,
      signal
        ? AbortSignal.any([signal, this.lifetime.signal])
        : this.lifetime.signal,
      undefined,
      turn,
    );
  }
  async open(
    accountId: string,
    social = false,
    onWindowFailure?: (code: string) => void,
  ) {
    const signal = this.lifetime.signal;
    const account = await this.owned(accountId);
    signal.throwIfAborted();
    if (!social || account.platform === "channels") {
      this.recentPublishLogins.delete(accountId);
      const identity = await this.identity();
      signal.throwIfAborted();
      const existing = this.chromeWindows.get(accountId);
      if (existing) return existing.focus();
      const pending = this.pendingLogins.get(accountId);
      if (pending) return pending;
      const opening = this.run(
        accountId,
        true,
        () =>
          this.chromeWindow(
            "login",
            account,
            identity,
            signal,
            undefined,
            onWindowFailure,
          ).ready,
        signal,
        { login: true },
      );
      this.pendingLogins.set(accountId, opening);
      try {
        return await opening;
      } finally {
        if (this.pendingLogins.get(accountId) === opening)
          this.pendingLogins.delete(accountId);
      }
    }
    return this.run(accountId, true, async () => {
      const { view } = await this.ensure(accountId);
      this.selectManual(accountId);
      this.changed();
      await view.openOrReusePage(DOUYIN_LOGIN_CONFIG.homeUrl);
      this.changed();
    });
  }
  async waitForLogin(accountId: string) {
    const window = this.chromeWindows.get(accountId);
    if (window?.action === "login") await window.done;
  }
  private chromeWindow(
    action: "login" | "manage",
    account: DouyinAccount,
    identity: PublishingIdentity,
    signal = this.lifetime.signal,
    workUrl?: string,
    onWindowFailure?: (code: string) => void,
  ) {
    const existing = this.chromeWindows.get(account.id);
    if (existing) {
      if (existing.action === action && existing.workUrl === workUrl)
        return existing;
      throw new PublishingError("ACCOUNT_BUSY", "请先关闭当前账号的发布窗口");
    }
    const controller = new AbortController();
    const lifetime = AbortSignal.any([
      controller.signal,
      signal,
      this.lifetime.signal,
    ]);
    const profile = this.profileFor(identity, account.id);
    let requestFocus: (() => void) | undefined;
    let opened!: () => void, failed!: (error: unknown) => void;
    const ready = new Promise<void>((resolve, reject) => {
      opened = resolve;
      failed = reject;
    });
    void ready.catch(() => {});
    this.loginError = undefined;
    const done = this.chrome(
      {
        action,
        workUrl,
        platform: account.platform ?? "douyin",
        profileDir: this.profiles.chromePath(profile),
        expectedAccountId: account.platformUserId,
      },
      lifetime,
      {
        opened: (focus) => {
          requestFocus = focus;
          opened();
        },
        verificationWait: this.verificationListener(
          account.id,
          identity,
          lifetime,
        ),
      },
    )
      .then(async (result) => {
        lifetime.throwIfAborted();
        if (action === "manage") return account;
        if (!result || result.status !== "logged_in")
          throw new PublishingError("LOGIN_REQUIRED", "发布账号尚未完成登录");
        const saved = await this.registerAccount(
          account,
          profile,
          result,
          true,
          identity,
        );
        lifetime.throwIfAborted();
        this.confirmedLogin = { at: Date.now(), name: saved.name };
        if (!this.window.isDestroyed()) this.window.show();
        return saved;
      })
      .then((value) => {
        opened();
        return value;
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) opened();
        else failed(error);
        if (!lifetime.aborted) {
          if (requestFocus)
            onWindowFailure?.(
              error instanceof PublishingError
                ? error.code
                : "EXECUTION_FAILED",
            );
          this.loginError = {
            accountId: account.id,
            message:
              error instanceof PublishingError
                ? error.message
                : "请检查发布登录窗口后重试",
          };
        }
        throw error;
      })
      .finally(() => {
        if (this.chromeWindows.get(account.id)?.controller === controller)
          this.chromeWindows.delete(account.id);
        this.changed();
      });
    void done.catch(() => {});
    const entry = {
      action,
      workUrl,
      ready,
      focus: async () => {
        await ready;
        if (!lifetime.aborted) requestFocus?.();
      },
      done,
      controller,
      platform: account.platform ?? "douyin",
    };
    this.chromeWindows.set(account.id, entry);
    this.changed();
    return entry;
  }
  async verification(accountId: string, requestKey: string) {
    const identity = await this.identity();
    const qr = this.qr;
    if (
      !qr ||
      qr.accountId !== accountId ||
      qr.requestKey !== requestKey ||
      !samePublisher(identity, qr.identity)
    )
      throw new PublishingError(
        "VERIFICATION_REQUIRED",
        "当前账号没有待处理的实名验证",
      );
    const file = await stat(qr.file);
    if (!file.isFile() || file.size < 8 || file.size > 4 * 1024 * 1024)
      throw new PublishingError("INVALID_INPUT", "实名二维码不可用");
    const image = await readFile(qr.file);
    if (
      this.qr !== qr ||
      !samePublisher(identity, await this.identity()) ||
      !image.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
    )
      throw new PublishingError("VERIFICATION_REQUIRED", "实名验证已结束");
    return { image: "data:image/png;base64," + image.toString("base64") };
  }
  openCommenter(
    identity: PublishingIdentity,
    accountId: string,
    resolveProfile: () => Promise<unknown>,
  ) {
    return this.run(accountId, true, async () => {
      const account = await this.owned(accountId);
      const platform = account.platform ?? "douyin";
      if (platform === "channels")
        throw new PublishingError(
          "INVALID_INPUT",
          "视频号账号仅支持视频发布",
          422,
        );
      const profile = this.profileFor(identity, accountId);
      if (
        !account.platformUserId ||
        (account.socialLoginStatus ?? account.loginStatus) !== "logged_in" ||
        !this.profiles.isSaved(profile)
      )
        throw new PublishingError(
          "LOGIN_REQUIRED",
          "请先在当前设备登录并保存读取评论的账号",
        );
      const { view } = await this.ensure(accountId);
      if (!samePublisher(identity, await this.identity()))
        throw new PublishingError("SESSION_CHANGED", "登录已变更");
      await view.navigate(DOUYIN_LOGIN_CONFIG.homeUrl);
      await confirmContactAccount(
        view.createOpenCliPage(),
        account.platformUserId,
      );
      const destination = publicCommenterProfile(
        await resolveProfile(),
        platform,
      );
      if (!samePublisher(identity, await this.identity()))
        throw new PublishingError("SESSION_CHANGED", "登录已变更");
      const result = await view.navigate(destination);
      if (result.url.replace(/\/$/, "") !== destination)
        throw new PublishingError(
          "CONTACT_REDIRECTED",
          "平台未打开对应的评论者主页，请检查账号或访问限制",
        );
      if (!samePublisher(identity, await this.identity()))
        throw new PublishingError("SESSION_CHANGED", "登录已变更");
      this.selectManual(accountId);
      this.changed();
    });
  }
  private selectManual(id?: string) {
    for (const [key, { view }] of this.views)
      if (key !== id) view.setVisible(false);
    this.active = id;
    this.coordinator.setManual(id);
  }
  hide(): void {
    this.selectManual();
    this.changed();
  }
  viewport(
    accountId: string,
    input: Electron.Rectangle,
    visible: boolean,
  ): void {
    if (accountId !== this.active) return;
    if (!visible) {
      for (const entry of this.views.values()) entry.view.setVisible(false);
      return;
    }
    const { view } = this.require(accountId);
    const [width, height] = this.window.getContentSize();
    const values = [input.x, input.y, input.width, input.height];
    if (!values.every((v) => Number.isFinite(v) && v >= 0 && v <= 20000))
      throw new PublishingError("INVALID_INPUT", "浏览器尺寸无效", 422);
    const x = Math.min(width, Math.round(input.x)),
      y = Math.min(height, Math.round(input.y));
    view.setViewport({
      x,
      y,
      width: Math.max(0, Math.min(width - x, Math.round(input.width))),
      height: Math.max(0, Math.min(height - y, Math.round(input.height))),
    });
    for (const [id, entry] of this.views)
      entry.view.setVisible(visible && id === accountId);
  }
  async check(
    accountId: string,
    reason: AccountCheckReason = "background",
    signal?: AbortSignal,
  ): Promise<DouyinAccount> {
    if (
      (reason === "configure" || reason === "queue") &&
      this.recentPublishLogins.has(accountId)
    ) {
      const account = await this.owned(accountId);
      const identity = await this.identity();
      signal?.throwIfAborted();
      const recent = this.recentPublishLogins.get(accountId);
      if (
        recent &&
        !this.chromeWindows.has(accountId) &&
        samePublisher(recent.identity, identity) &&
        recent.platform === (account.platform ?? "douyin") &&
        recent.platformUserId === account.platformUserId &&
        account.loginStatus === "logged_in"
      ) {
        const age = Date.now() - recent.checkedAt;
        if (age >= 0 && age < PUBLISH_LOGIN_TTL_MS) return account;
      }
    }
    const manual =
      reason === "manual" || reason === "save" || reason === "configure";
    const publishing = reason === "publish" || reason === "queue";
    const controller = new AbortController();
    const checkSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    return this.run(
      accountId,
      manual,
      () => this.checkAccount(accountId, reason, checkSignal),
      checkSignal,
      publishing
        ? { publishing: true }
        : {
            cancelCheck: () =>
              controller.abort(
                new PublishingError("CHECK_SUPERSEDED", "已转到账号登录窗口"),
              ),
          },
    );
  }
  private async checkAccount(
    accountId: string,
    reason: AccountCheckReason,
    signal?: AbortSignal,
  ): Promise<DouyinAccount> {
    const account = await this.owned(accountId);
    const identity = await this.identity();
    if (
      account.platform === "channels" ||
      reason === "configure" ||
      reason === "manual" ||
      reason === "queue" ||
      reason === "publish"
    ) {
      const existing = this.chromeWindows.get(accountId);
      if (existing) {
        if (reason === "publish" && existing.action === "login")
          return existing.done;
        throw new PublishingError(
          "ACCOUNT_BUSY",
          "请先完成当前发布窗口中的操作",
        );
      }
      const profile = this.profileFor(identity, accountId);
      this.recentPublishLogins.delete(accountId);
      const result = await this.chrome(
        {
          action: "check",
          platform: account.platform ?? "douyin",
          profileDir: this.profiles.chromePath(profile),
          expectedAccountId: account.platformUserId,
        },
        signal
          ? AbortSignal.any([signal, this.lifetime.signal])
          : this.lifetime.signal,
      );
      signal?.throwIfAborted();
      if (!result)
        throw new PublishingError("LOGIN_REQUIRED", "未获取发布账号登录状态");
      if (
        reason === "publish" &&
        (result.status === "expired" ||
          result.status === "logged_out" ||
          (account.platform !== "channels" &&
            result.status === "verification_required"))
      )
        return this.chromeWindow("login", account, identity).done;
      return this.registerAccount(
        account,
        profile,
        result,
        reason === "save" || result.status === "logged_in",
        identity,
      );
    }
    const { profile } = await this.ensure(accountId);
    const result = await this.detection.check(
      profile,
      "douyin",
      reason === "save" ? "profile_save" : "manual",
    );
    return this.registerAccount(
      account,
      profile,
      result,
      reason === "save",
      identity,
      true,
    );
  }
  private async registerAccount(
    account: DouyinAccount,
    profile: ProfileKey,
    result: LoginCheckResult,
    save: boolean,
    expected: PublishingIdentity,
    social = false,
  ) {
    if (!samePublisher(expected, await this.identity()))
      throw new PublishingError("SESSION_CHANGED", "登录已变更");
    const accountId = account.id,
      platform = account.platform ?? "douyin";
    if (save && result.status !== "logged_in")
      throw new PublishingError(
        "LOGIN_REQUIRED",
        result.errorMessage || "请先在浏览器完成登录或验证",
      );
    const apiIdentity = social ? result.checks?.account_api : result;
    const platformUserId =
      apiIdentity?.status === "logged_in" ? apiIdentity.accountId : undefined;
    if (save && (!platformUserId || platformUserId === accountId))
      throw new PublishingError(
        "ACCOUNT_IDENTITY_UNAVAILABLE",
        "无法确认平台账号身份，请刷新账号首页后重试",
      );
    if (
      account.platformUserId &&
      platformUserId &&
      account.platformUserId !== platformUserId
    )
      throw new PublishingError(
        "ACCOUNT_CHANGED",
        "当前平台账号与已绑定账号不一致",
      );
    if (save && !this.profiles.isSaved(profile)) {
      const identity = await this.identity();
      const { items } = await this.cloud<{ items: DouyinAccount[] }>(
        "accounts/list",
      );
      if (
        items.some(
          (a) =>
            a.id !== accountId &&
            a.deviceId === identity.deviceId &&
            !a.unboundAt &&
            (a.platform ?? "douyin") === platform &&
            a.platformUserId === platformUserId &&
            this.profiles.isSaved(this.profileFor(identity, a.id)),
        )
      )
        throw new PublishingError(
          "ACCOUNT_ALREADY_BOUND",
          "本机已保存这个平台账号，请直接使用已有账号",
        );
    }
    const saved = await this.cloud<DouyinAccount>("accounts/update", {
      id: accountId,
      name: result.nickname || account.name,
      loginStatus: result.status,
      ...(platform === "douyin"
        ? { sessionPurpose: social ? "social" : "publish" }
        : {}),
      ...(save ? { savedProfile: true } : {}),
      ...(platformUserId && platformUserId !== accountId
        ? { platformUserId }
        : {}),
    });
    if (save) {
      if (!samePublisher(expected, await this.identity()))
        throw new PublishingError("SESSION_CHANGED", "登录已变更");
      if (social) {
        await this.require(accountId).view.flushSession();
        this.require(accountId).view.markSaved();
      } else this.loginError = undefined;
      if (social || platform === "channels") this.profiles.save(profile);
      if (
        !social &&
        saved.loginStatus === "logged_in" &&
        saved.platformUserId
      ) {
        this.recentPublishLogins.set(accountId, {
          identity: expected,
          platform,
          platformUserId: saved.platformUserId,
          checkedAt: Date.now(),
        });
      }
    }
    this.changed();
    return saved;
  }
  async action(
    accountId: string,
    action: string,
    recordId?: string,
  ): Promise<void> {
    const account = await this.owned(accountId);
    if (
      action === "closeLogin" ||
      (account.platform === "channels" && action === "close")
    ) {
      const current = this.chromeWindows.get(accountId);
      current?.controller.abort();
      await current?.done.catch(() => {});
      return;
    }
    if (
      action === "manage" ||
      (action === "post" && account.platform !== "channels")
    ) {
      let workUrl: string | undefined;
      if (action === "post") {
        if (!recordId || !/^[a-f0-9]{32}$/.test(recordId))
          throw new PublishingError("INVALID_INPUT", "发布记录无效", 422);
        const record = await this.cloud<DouyinPublishRecord>("records/get", {
          id: recordId,
        });
        if (
          record.accountId !== accountId ||
          !/^https:\/\/www\.douyin\.com\/video\/[0-9]{5,30}$/.test(
            record.url ?? "",
          )
        )
          throw new PublishingError("INVALID_INPUT", "作品引用无效", 422);
        workUrl = record.url;
      }
      return this.run(accountId, true, async () => {
        await this.chromeWindow(
          "manage",
          account,
          await this.identity(),
          this.lifetime.signal,
          workUrl,
        ).ready;
      });
    }
    if (account.platform === "channels")
      throw new PublishingError("INVALID_INPUT", "请在视频号助手中查看详情");
    return this.run(accountId, true, async () => {
      await this.owned(accountId);
      const { view } = this.require(accountId);
      if (action === "back") view.goBack();
      else if (action === "forward") view.goForward();
      else if (action === "reload") await view.reload();
      else if (action === "close") {
        view.destroy();
        this.views.delete(accountId);
        if (this.active === accountId) this.selectManual();
      } else throw new PublishingError("INVALID_INPUT", "浏览器操作无效", 422);
      this.changed();
    });
  }
  async unbind(accountId: string): Promise<void> {
    this.recentPublishLogins.delete(accountId);
    return this.run(accountId, true, async () => {
      const identity = await this.identity();
      const account = await this.owned(accountId);
      const current = this.chromeWindows.get(accountId);
      current?.controller.abort();
      await current?.done.catch(() => {});
      if (!samePublisher(identity, await this.identity()))
        throw new PublishingError("SESSION_CHANGED", "登录已变更");
      await this.cloud("accounts/unbind", {
        id: accountId,
        name: account.name,
        loginStatus: account.loginStatus,
      });
      this.views.get(accountId)?.view.destroy();
      this.views.delete(accountId);
      if (this.active === accountId) this.selectManual();
      await this.profiles.delete(this.profileFor(identity, accountId));
      if (this.loginError?.accountId === accountId) this.loginError = undefined;
      this.changed();
    });
  }
  async publish(
    accountId: string,
    input: DouyinPublishInput,
    files: PublishFiles,
    signal: AbortSignal,
    steps: ExecutionStepReporter,
    beforeSubmit: () => Promise<void>,
    onProgress: (value: number) => void,
  ): Promise<{ externalId?: string; url?: string }> {
    signal = AbortSignal.any([signal, this.lifetime.signal]);
    return this.run(
      accountId,
      false,
      async () => {
        const account = await this.owned(accountId);
        const platform = account.platform ?? "douyin";
        if (platform !== (input.platform ?? "douyin"))
          throw new PublishingError(
            "INVALID_INPUT",
            "所选账号与发布平台不一致",
            422,
          );
        const identity = await this.identity();
        const profile = this.profileFor(identity, accountId);
        if (
          !account.platformUserId ||
          (platform === "channels" && !this.profiles.isSaved(profile))
        )
          throw new PublishingError(
            "ACCOUNT_NOT_SAVED",
            "请先登录并保存发布账号",
          );
        const active = this.chromeWindows.get(accountId);
        if (active && active.action !== "login")
          throw new PublishingError("ACCOUNT_BUSY", "请先关闭账号管理窗口");
        if (active) await active.done;
        let cover = files.cover;
        if (platform === "douyin") {
          cover = path.join(path.dirname(files.cover), "douyin-portrait.jpg");
          await steps.run(
            "prepare_portrait_cover",
            "生成抖音 3:4 封面",
            async () => {
              try {
                await renderDouyinCover(files.cover, cover, signal);
              } catch {
                signal.throwIfAborted();
                throw new PublishingError(
                  "COVER_PREPARE_FAILED",
                  "无法生成抖音 3:4 封面",
                );
              }
            },
          );
        }
        const job = {
          platform,
          action: "publish" as const,
          interactive: platform === "douyin",
          profileDir: this.profiles.chromePath(profile),
          expectedAccountId: account.platformUserId,
          input,
          files: { ...files, cover },
        };
        let externalId: string | undefined;
        let submitted = false;
        const publish = async () => {
          let currentStep: string | undefined;
          try {
            await this.chrome(job, signal, {
              beforeSubmit: async () => {
                if (submitted)
                  throw new PublishingError(
                    "ALREADY_SUBMITTED",
                    "该任务已提交",
                  );
                submitted = true;
                await beforeSubmit();
              },
              progress: onProgress,
              verificationWait: this.verificationListener(
                accountId,
                identity,
                signal,
                input.requestKey,
              ),
              step: (step) => {
                if (currentStep)
                  steps.record("completed", currentStep, currentStep);
                steps.record("started", step, step);
                currentStep = step;
              },
              receipt: (id) => {
                externalId = id;
              },
              verification: (file) => {
                if (file || this.qr)
                  steps.record(
                    "completed",
                    file ? "verify_shown" : "verify_closed",
                    "更新实名验证提示",
                  );
                this.qr = file
                  ? {
                      accountId,
                      file,
                      identity,
                      requestKey: input.requestKey,
                      expiresAt: Date.now() + 3600000,
                    }
                  : undefined;
                this.changed();
              },
            });
            if (currentStep)
              steps.record("completed", currentStep, currentStep);
          } catch (error) {
            if (
              error instanceof PublishingError &&
              [
                "LOGIN_REQUIRED",
                "VERIFICATION_REQUIRED",
                "ACCOUNT_CHANGED",
                "ACCOUNT_MISMATCH",
              ].includes(error.code)
            )
              this.recentPublishLogins.delete(accountId);
            if (currentStep)
              steps.record("failed", currentStep, currentStep, {
                error,
                errorCode:
                  error instanceof PublishingError
                    ? error.code
                    : "EXECUTION_FAILED",
              });
            throw error;
          }
        };
        await steps.run(
          "platform_publish",
          platform === "channels"
            ? "通过视频号助手发布视频"
            : "通过独立浏览器发布抖音视频",
          async () => {
            try {
              await publish();
            } catch (error) {
              if (submitted) throw error;
              if (
                !(error instanceof ChannelsLoginExpired) &&
                !(
                  platform === "douyin" &&
                  error instanceof PublishingError &&
                  error.code === "LOGIN_REQUIRED"
                )
              )
                throw error;
              await this.chromeWindow("login", account, identity, signal).done;
              signal.throwIfAborted();
              await publish();
            }
          },
        );
        if (platform === "channels") return {};
        if (!externalId)
          throw new PublishingError(
            "RECEIPT_UNCONFIRMED",
            "未获取抖音作品回执",
          );
        return {
          externalId,
          url: "https://www.douyin.com/video/" + externalId,
        };
      },
      signal,
      { publishing: true },
    );
  }
  observe<T>(
    accountId: string,
    signal: AbortSignal,
    work: (page: OpenCliPage, hasViewerSession: boolean) => Promise<T>,
  ) {
    return this.withSavedPage(accountId, "douyin", signal, work);
  }
  observeSocial<T>(
    identity: PublishingIdentity,
    accountId: string,
    platform: SocialPlatform,
    signal: AbortSignal,
    work: (page: OpenCliPage) => Promise<T>,
  ) {
    return this.withSavedPage(accountId, platform, signal, work, identity);
  }
  private withSavedPage<T>(
    accountId: string,
    platform: SocialPlatform,
    signal: AbortSignal,
    work: (page: OpenCliPage, hasViewerSession: boolean) => Promise<T>,
    expectedIdentity?: PublishingIdentity,
  ) {
    if (platform !== "douyin")
      throw new PublishingError(
        "INVALID_INPUT",
        "视频号账号仅支持视频发布",
        422,
      );
    signal = AbortSignal.any([signal, this.lifetime.signal]);
    return this.run(
      accountId,
      false,
      async () => {
        const account = await this.owned(accountId);
        if ((account.platform ?? "douyin") !== platform)
          throw new PublishingError(
            "ACCOUNT_UNAVAILABLE",
            "此账号不属于所选平台",
          );
        if (
          (account.socialLoginStatus ?? account.loginStatus) ===
          "verification_required"
        )
          throw new PublishingError(
            "VERIFICATION_REQUIRED",
            "该账号需要人工完成安全验证",
          );
        if (
          (account.socialLoginStatus ?? account.loginStatus) ===
          "risk_controlled"
        )
          throw new PublishingError(
            "ACCESS_RESTRICTED",
            "当前账号处于平台访问限制状态",
          );
        if ((account.socialLoginStatus ?? account.loginStatus) !== "logged_in")
          throw new PublishingError(
            "LOGIN_REQUIRED",
            "请先在账号浏览器确认登录并保存账号",
          );
        const identity = await this.identity();
        if (expectedIdentity && !samePublisher(expectedIdentity, identity))
          throw new PublishingError("SESSION_CHANGED", "登录已变更");
        const profile = this.profileFor(identity, accountId);
        if (!this.profiles.isSaved(profile))
          throw new PublishingError(
            "ACCOUNT_NOT_SAVED",
            "请先在此设备保存该账号",
          );
        const existing = this.views.get(accountId);
        if (existing && existing.profile.workspaceId !== profile.workspaceId)
          throw new PublishingError("SESSION_CHANGED", "账号工作区已变更");
        const session =
          existing?.session ??
          (await this.profiles.open(profile, { proxyMode: "system" })).session;
        if (!existing) await this.configureSession?.(session);
        signal.throwIfAborted();
        const view = new BrowserView(
          this.window,
          profile,
          session,
          false,
          true,
          this.root,
          () => {},
          () => {},
          () => {},
          true,
        );
        const close = () => view.destroy();
        signal.addEventListener("abort", close, { once: true });
        try {
          const page = view.createOpenCliPage();
          const metadata = await view.getCookies(["https://www.douyin.com/"]);
          const hasViewerSession = metadata.some(
            (cookie) =>
              DOUYIN_LOGIN_CONFIG.cookieNames.includes(cookie.name) &&
              (cookie.expirationDate === undefined ||
                cookie.expirationDate > Date.now() / 1000),
          );
          signal.throwIfAborted();
          if (expectedIdentity) {
            if (!hasViewerSession || !account.platformUserId)
              throw new PublishingError(
                "LOGIN_REQUIRED",
                "请在本机账号浏览器登录并保存该平台账号",
              );
            const result = await this.douyinDetector(
              profile,
              view,
            ).checkAccountApi();
            const currentId = result.accountId;
            if (
              result.status !== "logged_in" ||
              !currentId ||
              currentId === accountId
            )
              throw new PublishingError(
                "LOGIN_REQUIRED",
                "抖音登录已失效或无法核对账号，请在账号浏览器确认",
              );
            if (currentId !== account.platformUserId)
              throw new PublishingError(
                "ACCOUNT_CHANGED",
                "当前抖音账号与已保存账号不一致",
              );
            signal.throwIfAborted();
            if (!samePublisher(expectedIdentity, await this.identity()))
              throw new PublishingError("SESSION_CHANGED", "登录已变更");
          }
          return await work(page, hasViewerSession);
        } finally {
          signal.removeEventListener("abort", close);
          if (!signal.aborted) close();
        }
      },
      signal,
    );
  }
  shutdown() {
    const jobs = [...this.chromeWindows.values()].map((job) => job.done);
    this.qr = undefined;
    this.loginError = undefined;
    this.confirmedLogin = undefined;
    for (const job of this.chromeWindows.values()) job.controller.abort();
    this.chromeWindows.clear();
    this.pendingLogins.clear();
    this.recentPublishLogins.clear();
    this.verificationWaits.clear();
    this.lifetime.abort(new PublishingError("INTERRUPTED", "浏览器执行已中断"));
    this.lifetime = new AbortController();
    this.coordinator.reset();
    for (const timer of this.navigationChecks.values()) clearTimeout(timer);
    this.navigationChecks.clear();
    for (const { view } of this.views.values()) view.destroy();
    this.views.clear();
    this.active = undefined;
    this.changed();
    return Promise.allSettled(jobs);
  }
  dispose(): void {
    clearInterval(this.timer);
    this.shutdown();
  }
}
