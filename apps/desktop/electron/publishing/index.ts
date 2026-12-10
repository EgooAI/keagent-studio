import { CommentObservationService } from "../comment-observation/service";
import { CollectionRunService } from "../comment-observation/collection-runs";
import { DesktopOutreach } from "../social/outreach";
import { WorkMonitor } from "../social/monitor";
import {
  sendSocialMessage,
  verifyExistingSocialMessage,
} from "../social/message";
import { publicCommenterProfile } from "../comment-observation/comment-contact";
import { ipcMain, app, dialog, type BrowserWindow } from "electron";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  DirectPublisher,
  PublishingError,
  type PublishingIdentity,
} from "./core";
import { desktopErrorMessage } from "./errors";
import { DouyinBrowser } from "./browser";
import { runChannelsChrome } from "./plugins/publish/channels";
import { PublishingFiles } from "./files";
import { PublishQueue, PublishLimitWait, samePublisher } from "./queue";
import type {
  ArtifactExchange,
  LocalMediaAssetResolver,
  DouyinPublishInput,
  DouyinPublishRecord,
  DouyinPublishLog,
  DouyinDesktopState,
  DouyinBatchInput,
  DouyinAccount,
  MediaAsset,
} from "@keagent/shared-types";

export { runChannelsChrome };

export interface PublishingDependencies {
  diagnostic?(
    userId: string,
    recordId: string,
    entry: DouyinPublishLog,
    operationId?: string,
  ): void;
  operation?(
    user: string,
    method: string,
    id: string,
    code: string,
    detail?: string,
    taskId?: string,
  ): void;
  updateClosing?(): boolean;
  renderBusy?(): boolean;
  identity(): Promise<PublishingIdentity>;
  previewIdentity?(): Promise<PublishingIdentity>;
  request(route: string, input?: unknown): Promise<unknown>;
  exchange: ArtifactExchange;
  resolver?: LocalMediaAssetResolver;
  /** Main-only dependency injection for controlled Electron integration tests. */
  configureSession?: (session: Electron.Session) => Promise<void>;
  channelsChrome?: typeof runChannelsChrome;
}
export function registerPublishing(
  window: BrowserWindow,
  dependencies: PublishingDependencies,
  devOrigin = "http://127.0.0.1:5173",
) {
  let resolver = dependencies.resolver;
  let recovering = false;
  let inFlight = 0;
  let lifetime = new AbortController();
  const previewIdentity = dependencies.previewIdentity ?? dependencies.identity;
  const files = new PublishingFiles(
    path.join(app.getPath("userData"), "douyin"),
    dependencies.identity,
    window,
  );
  const emit = () => {
    if (!window.isDestroyed()) window.webContents.send("douyin:changed");
  };
  const cloud = async <T>(
    operation: string,
    input: unknown = {},
  ): Promise<T> => {
    const value = (await dependencies.request(
      `/v1/douyin/${operation}`,
      input,
    )) as T;
    if (operation === "records/report") {
      const record = value as DouyinPublishRecord;
      if (!["running", "submitting"].includes(record.state))
        files.acknowledged(
          files.directoryFor({
            userId: record.ownerId,
            deviceId: record.deviceId,
          }),
          record.id,
        );
    }
    return value;
  };
  const browser = new DouyinBrowser(
    window,
    path.join(app.getPath("userData"), "douyin-profiles"),
    dependencies.identity,
    cloud,
    emit,
    dependencies.configureSession,
    dependencies.channelsChrome,
  );
  const observations = new CommentObservationService(
    browser,
    dependencies.identity,
    (identity) => files.directoryFor(identity),
    emit,
  );
  const collection = new CollectionRunService(
    observations,
    dependencies.identity,
    dependencies.request,
    (identity) => files.directoryFor(identity),
    emit,
  );
  const monitor = new WorkMonitor(
    browser,
    dependencies.identity,
    dependencies.request,
    (identity) => files.directoryFor(identity),
  );
  const publisher = new DirectPublisher({
    diagnostic: dependencies.diagnostic,
    identity: dependencies.identity,
    exchange: dependencies.exchange,
    resolver: () => resolver,
    cloud,
    snapshot: (key, assets, port, cover, identity) =>
      files.snapshot(key, assets, port, cover, identity),
    publish: (account, input, media, signal, steps, before, progress) =>
      browser.publish(account, input, media, signal, steps, before, progress),
    journal: (record) =>
      files.journal(
        files.directoryFor({
          userId: record.ownerId,
          deviceId: record.deviceId,
        }),
        record,
      ),
    changed: (record) => {
      if (record) queue.progress(record.requestKey);
      emit();
    },
    cleanup: (key, identity) => files.cleanup(key, identity),
  });
  const queue = new PublishQueue({
    verificationUntil: (identity, key) =>
      browser.verificationUntil(identity, key),
    stateChanged(identity, entry) {
      const message = entry.kind === "message";
      const action = message ? "message_state" : "video_state";
      const code =
        entry.state === "accepted"
          ? "ok"
          : entry.state === "submitting"
            ? "running"
            : entry.state;
      dependencies.operation?.(
        identity.userId,
        "queue." + action + "." + entry.state,
        message ? entry.id : entry.diagnosticOperationId || entry.id,
        code,
        entry.errorCode,
        entry.id,
      );
    },
    identity: dependencies.identity,
    directory: (identity) => files.directoryFor(identity),
    record: async (id) => {
      const record = await cloud<DouyinPublishRecord>("records/get", { id });
      if (
        publisher.active?.id === record.id &&
        record.resultSource === "manual"
      )
        publisher.active = record;
      return record;
    },
    changed: emit,
    verifyMessage: async (
      identity,
      { accountId, workId, commentId, submittedAt },
      matchesText,
    ) => {
      const signal = AbortSignal.any([
        lifetime.signal,
        AbortSignal.timeout(45_000),
      ]);
      const contact = (await dependencies.request(
        "/v1/collection/comments/contact",
        {
          accountId,
          workId,
          id: commentId,
        },
      )) as { profileUrl?: unknown };
      const profileUrl = publicCommenterProfile(contact?.profileUrl, "douyin");
      return browser.observeSocial(
        identity,
        accountId,
        "douyin",
        signal,
        (page) =>
          page.withMessagePopups(profileUrl, () =>
            page.withPublishViewport(() =>
              verifyExistingSocialMessage(
                page,
                {
                  profileUrl,
                  submittedAt,
                  matchesText: (text) => matchesText(profileUrl, text),
                },
                signal,
              ),
            ),
          ),
      );
    },
    sendMessage: async (input, identity, beforeSubmit, steps) => {
      const signal = AbortSignal.any([
        lifetime.signal,
        AbortSignal.timeout(120000),
      ]);
      await browser.observeSocial(
        identity,
        input.accountId,
        input.platform,
        signal,
        (page) =>
          page.withMessagePopups(input.profileUrl, () =>
            page.withPublishViewport(() => {
              steps.complete();
              return sendSocialMessage(
                page,
                input,
                signal,
                async () => {
                  if (!input.source)
                    throw new PublishingError(
                      "COMMENT_PURPOSE_DENIED",
                      "无法确认评论来源授权",
                    );
                  const result = (await dependencies.request(
                    "/v1/collection/comments/contact",
                    {
                      accountId: input.accountId,
                      workId: input.source.workId,
                      id: input.source.commentId,
                    },
                  )) as { profileUrl?: string };
                  if (result?.profileUrl !== input.profileUrl)
                    throw new PublishingError(
                      "COMMENT_CHANGED",
                      "评论来源或收件人已变化，请重新审核",
                    );
                  await beforeSubmit();
                },
                steps,
              );
            }),
          ),
      );
    },
    execute: async (entry, _identity, assertCurrent, started, signal) => {
      await publisher.idle();
      await assertCurrent();
      const quota = () =>
        cloud<{ limit: number; retryAt?: number }>("records/quota", {
          accountId: entry.accountId,
        });
      if (entry.errorCode === "PUBLISH_HOURLY_LIMIT") {
        const status = await quota();
        if (status.retryAt)
          throw new PublishLimitWait(
            Math.max(Date.now() + 1000, status.retryAt),
            status.limit,
          );
      }
      const account = await browser.check(entry.accountId, "queue", signal);
      await assertCurrent();
      if (account.loginStatus === "verification_required")
        throw new PublishingError(
          "VERIFICATION_REQUIRED",
          "发布账号需要完成安全验证",
        );
      if (account.loginStatus !== "logged_in")
        throw new PublishingError("LOGIN_REQUIRED", "批次账号需要重新登录");
      let input = entry.direct;
      if (!input) {
        const handoff = await dependencies.exchange.createHandoff({
          requestKey: entry.id,
          artifactId: entry.artifactId,
          expectedReviewRevision: entry.expectedReviewRevision,
        });
        input = {
          requestKey: entry.id,
          handoffId: handoff.id,
          accountId: entry.accountId,
          platform: entry.platform === "channels" ? "channels" : "douyin",
          title: entry.title,
          shortTitle: entry.shortTitle,
          description: entry.description,
          hashtags: entry.hashtags ?? [],
          batch: true,
        };
      }
      await assertCurrent();
      const record = await publisher
        .start(
          input,
          assertCurrent,
          signal,
          entry.diagnosticOperationId || entry.id,
        )
        .catch(async (error) => {
          if (error?.code !== "PUBLISH_HOURLY_LIMIT") throw error;
          const status = await quota();
          throw new PublishLimitWait(
            Math.max(Date.now() + 1000, status.retryAt ?? 0),
            status.limit,
          );
        });
      try {
        started(record);
      } catch {
        throw new PublishingError(
          "QUEUE_WRITE",
          "发布记录已创建，但本机队列无法保存",
        );
      } finally {
        await publisher.idle();
      }
      return publisher.active?.id === record.id ? publisher.active : record;
    },
  });
  const outreach = new DesktopOutreach(
    dependencies.request,
    queue,
    dependencies.identity,
  );
  async function recover() {
    if (
      recovering ||
      (publisher.active &&
        ["running", "submitting"].includes(publisher.active.state))
    )
      return;
    recovering = true;
    try {
      const identity = await dependencies.identity();
      void queue.recoverMessageReceipt(identity).catch((error: unknown) => {
        console.warn(
          "private message receipt check deferred",
          error instanceof PublishingError ? error.code : "CHECK_UNAVAILABLE",
        );
      });
      queue.checkReceipts(identity);
      const scope = files.directoryFor(identity);
      const journals = files.pending(scope);
      queue.advance(identity);
      for (const saved of journals) {
        if (
          publisher.active?.id === saved.id &&
          ["running", "submitting"].includes(publisher.active.state)
        )
          continue;
        if (
          saved.ownerId !== identity.userId ||
          saved.deviceId !== identity.deviceId
        )
          continue;
        if (saved.state === "submitting") {
          saved.state = "unknown";
          saved.errorCode = "PUBLISH_OUTCOME_UNKNOWN";
        } else if (saved.state === "running") {
          saved.state = "failed";
          saved.errorCode = "INTERRUPTED";
        }
        files.journal(scope, saved);
        try {
          await cloud("records/report", saved);
          await files.cleanup(saved.requestKey);
        } catch (error) {
          if ((error as { code?: string }).code === "STATE_CONFLICT")
            files.acknowledged(scope, saved.id);
        }
      }
    } finally {
      recovering = false;
    }
  }
  const recoveryTimer = setInterval(() => {
    if (dependencies.updateClosing?.()) return;
    inFlight++;
    void Promise.allSettled([
      recover(),
      collection.recover(),
      monitor.tick(),
    ]).finally(() => {
      inFlight--;
    });
  }, 30000);
  recoveryTimer.unref();
  async function state(): Promise<DouyinDesktopState> {
    const identity = await dependencies.identity();
    return {
      deviceId: identity.deviceId,
      resolverAvailable: !!resolver,
      tabs: browser.tabs(),
      activeAccountId: browser.active,
      ...browser.channelsState,
      douyinVerificationWaits: browser.verificationState(identity),
      queue: queue.view(identity),
      activeRecord:
        publisher.active?.ownerId === identity.userId &&
        publisher.active.deviceId === identity.deviceId
          ? publisher.active
          : undefined,
    };
  }
  const methods = new Set([
    "state",
    "collection.start",
    "collection.cancel",
    "collection.contact",
    "social.status",
    "social.start",
    "social.monitors",
    "social.workHistory",
    "social.remove",
    "social.scan",
    "social.reply",
    "outreach.submit",
    "outreach.refresh",
    "outreach.cancel",
    "outreach.confirm",
    "observation.start",
    "observation.list",
    "observation.cancel",
    "observation.screenshot",
    "account.add",
    "account.open",
    "account.check",
    "channels.verification",
    "account.save",
    "account.unbind",
    "browser.action",
    "browser.viewport",
    "browser.hide",
    "cover.select",
    "preview",
    "publish.start",
    "publish.batch",
    "publish.queue",
    "publish.history",
  ]);
  ipcMain.handle(
    "douyin:request",
    async (event, method: unknown, input: unknown = {}, clickId?: unknown) => {
      inFlight++;
      let report: ((code: string, detail?: string) => void) | undefined;
      try {
        if (dependencies.updateClosing?.())
          throw new PublishingError("DEVICE_BUSY", "正在重启以安装更新");
        const url = new URL(event.senderFrame?.url || "about:blank");
        const trusted =
          app.isPackaged || process.argv.includes("--built")
            ? url.protocol === "keagent:" && url.hostname === "app"
            : url.origin === devOrigin;
        if (
          event.sender !== window.webContents ||
          event.senderFrame !== event.sender.mainFrame ||
          !trusted ||
          typeof method !== "string" ||
          !methods.has(method) ||
          !input ||
          typeof input !== "object" ||
          Array.isArray(input) ||
          JSON.stringify(input).length > 32768
        )
          throw new PublishingError("FORBIDDEN", "非法桌面发布请求", 403);
        const readIdentity = [
          "preview",
          "browser.viewport",
          "browser.hide",
        ].includes(method)
          ? previewIdentity
          : dependencies.identity;
        const requestIdentity = await readIdentity();
        const operationId =
          typeof clickId === "string" && /^[a-f0-9-]{36}$/i.test(clickId)
            ? clickId
            : randomBytes(16).toString("hex");
        const inputAction = (input as Record<string, unknown>).action;
        const operation =
          method === "publish.queue" &&
          typeof inputAction === "string" &&
          [
            "pause",
            "resume",
            "repair",
            "return-to-todo",
            "confirm-success",
            "confirm-failure",
            "clear",
            "cancel",
          ].includes(inputAction)
            ? "queue." + inputAction
            : method;
        report = (code, detail) =>
          dependencies.operation?.(
            requestIdentity.userId,
            operation,
            operationId,
            code,
            detail,
          );
        report("running");
        const value = input as Record<string, unknown>;
        let data: unknown;
        const accountId =
          typeof value.accountId === "string" ? value.accountId : "";
        if (method === "collection.start") {
          data = await collection.start(requestIdentity, value);
        } else if (method === "collection.cancel") {
          data = await collection.cancel(requestIdentity, value.id);
        } else if (method === "collection.contact") {
          const { workId, id } = value;
          if (
            typeof workId !== "string" ||
            !/^[0-9]{5,30}$/.test(workId) ||
            typeof id !== "string" ||
            !/^[a-f0-9]{32}$/.test(id)
          )
            throw new PublishingError(
              "INVALID_INPUT",
              "评论或作品引用无效",
              422,
            );
          await browser.openCommenter(requestIdentity, accountId, async () => {
            const result = await dependencies.request(
              "/v1/collection/comments/contact",
              { workId, accountId, id },
            );
            return (result as { profileUrl?: unknown } | null)?.profileUrl;
          });
          data = await state();
        } else if (method === "social.status") {
          data = await monitor.status(requestIdentity);
        } else if (method === "social.start") {
          data = await monitor.start(
            requestIdentity,
            value as unknown as Parameters<typeof monitor.start>[1],
          );
        } else if (method === "social.monitors") {
          data = await monitor.list(requestIdentity);
        } else if (method === "social.workHistory") {
          data = monitor.history(requestIdentity);
        } else if (method === "social.remove") {
          data = await monitor.remove(requestIdentity, String(value.id));
        } else if (method === "social.scan") {
          data = await monitor.scan(requestIdentity, String(value.id));
        } else if (method === "social.reply") {
          data = await outreach.reply(
            requestIdentity,
            value as unknown as Parameters<typeof outreach.reply>[1],
          );
        } else if (method === "outreach.submit") {
          data = await outreach.submit(
            value as Parameters<typeof outreach.submit>[0],
          );
        } else if (method === "outreach.refresh") {
          data = await outreach.refresh(
            value as { outreachId: string; attempt: number },
          );
        } else if (method === "outreach.cancel") {
          data = await outreach.cancel(
            value as { outreachId: string; attempt: number },
          );
        } else if (method === "outreach.confirm") {
          data = await outreach.confirm(
            value as {
              outreachId: string;
              attempt: number;
              status: "sent" | "failed";
            },
          );
        } else if (method === "observation.start") {
          data = observations.start(
            requestIdentity,
            accountId,
            value.url,
            value.screenshotOnIssue === true,
          );
        } else if (method === "observation.list")
          data = observations.list(requestIdentity);
        else if (method === "observation.cancel") {
          observations.cancel(requestIdentity, String(value.id));
          data = null;
        } else if (method === "observation.screenshot")
          data = observations.screenshot(requestIdentity, String(value.id));
        else if (method === "state") {
          void recover().catch(() => {});
          data = await state();
        } else if (method === "account.add") {
          const platform = value.platform ?? "douyin";
          if (platform !== "channels" && platform !== "douyin")
            throw new PublishingError("INVALID_INPUT", "账号平台无效", 422);
          const { items } = await cloud<{ items: DouyinAccount[] }>(
            "accounts/list",
          );
          if (
            items.some(
              (account) =>
                account.deviceId === requestIdentity.deviceId &&
                !account.unboundAt &&
                (account.platform ?? "douyin") === platform,
            )
          )
            throw new PublishingError(
              "PLATFORM_ACCOUNT_LIMIT",
              "本机已绑定该平台的账号，请先解绑再换号",
              409,
            );
          const id = randomBytes(16).toString("hex");
          await cloud("accounts/bind", {
            id,
            platform,
            name: {
              channels: "新的微信视频号账号",
              douyin: "新的抖音账号",
            }[platform],
            loginStatus: "logged_out",
          });
          await browser.open(id, false, (code) => report?.("failed", code));
          if (value.waitForLogin === true) await browser.waitForLogin(id);
          data = { id };
        } else if (method === "account.open") {
          if (value.purpose === "verification")
            await browser.action(accountId, "manage");
          else
            await browser.open(accountId, value.purpose === "social", (code) =>
              report?.("failed", code),
            );
          if (value.waitForLogin === true)
            await browser.waitForLogin(accountId);
          data = await state();
        } else if (method === "channels.verification") {
          const record = publisher.active;
          if (
            !record ||
            record.accountId !== accountId ||
            record.platform !== "channels" ||
            record.state !== "running"
          )
            throw new PublishingError(
              "VERIFICATION_REQUIRED",
              "当前账号没有待处理的实名验证",
            );
          data = await browser.verification(accountId, record.requestKey);
        } else if (method === "account.check" || method === "account.save") {
          data = await browser.check(
            accountId,
            method === "account.save"
              ? "save"
              : value.purpose === "publish"
                ? "configure"
                : "manual",
          );
          if ((data as DouyinAccount).loginStatus === "logged_in")
            queue.accountReady(requestIdentity, accountId);
        } else if (method === "account.unbind") {
          await browser.unbind(accountId);
          data = null;
        } else if (method === "browser.action") {
          await browser.action(
            accountId,
            String(value.action),
            typeof value.recordId === "string" ? value.recordId : undefined,
          );
          data = await state();
        } else if (method === "browser.hide") {
          browser.hide();
          data = null;
        } else if (method === "browser.viewport") {
          browser.viewport(
            accountId,
            value.bounds as Electron.Rectangle,
            value.visible === true,
          );
          data = null;
        } else if (method === "cover.select") {
          browser.hide();
          data = await files.cover();
        } else if (method === "preview") {
          if (!resolver)
            throw new PublishingError(
              "RESOLVER_UNAVAILABLE",
              "制作侧本机文件解析器尚未接入",
            );
          if (typeof value.artifactId !== "string")
            throw new PublishingError("INVALID_INPUT", "成片引用无效", 422);
          const artifact = await dependencies.exchange.getArtifact(
            value.artifactId,
          );
          const readAsset = async (
            kind: "video" | "cover",
          ): Promise<MediaAsset> => {
            const id = artifact.assets[kind];
            const asset = id && (await dependencies.exchange.getAsset(id));
            if (
              !asset ||
              asset.id !== id ||
              asset.kind !== kind ||
              asset.ownerId !== requestIdentity.userId ||
              asset.location.deviceId !== requestIdentity.deviceId ||
              asset.availability.state !== "available"
            )
              throw new PublishingError(
                "ASSET_UNAVAILABLE",
                "成片文件未在本机就绪，请从个人云库取回或返回原设备",
              );
            return asset;
          };
          const cover =
            value.videoOnly === true
              ? undefined
              : await readAsset("cover").catch(() => undefined);
          if (value.coverOnly === true && cover) {
            const preview = await files.preview(
              [cover],
              resolver,
              requestIdentity,
            );
            if (preview.cover) data = preview;
          }
          if (!data && value.coverOnly === true && value.originalOnly === true)
            data = { video: "", cover: "" };
          if (!data) {
            const video = await readAsset("video");
            data = await files.preview(
              cover && !value.coverOnly ? [video, cover] : [video],
              resolver,
              requestIdentity,
            );
          }
        } else if (method === "publish.batch") {
          if (!resolver)
            throw new PublishingError(
              "DEVICE_BUSY",
              "请等待当前发布准备结束，并确认文件解析器可用",
            );
          data = queue.add(
            requestIdentity,
            value as unknown as DouyinBatchInput,
            operationId,
          );
        } else if (method === "publish.history") {
          data = queue.history(requestIdentity, value.view, value.page);
        } else if (method === "publish.queue") {
          data = await queue.control(requestIdentity, value.action, value.id);
        } else if (method === "publish.start") {
          const input = value as unknown as DouyinPublishInput;
          const handoff = await dependencies.exchange.getHandoff(
            input.handoffId,
          );
          if (!samePublisher(requestIdentity, await dependencies.identity()))
            throw new PublishingError("SESSION_CHANGED", "登录已变更");
          data = await queue.direct(
            requestIdentity,
            input,
            handoff.artifact.id,
            operationId,
          );
        }
        const responseIdentity = await readIdentity();
        if (
          responseIdentity.generation !== requestIdentity.generation ||
          responseIdentity.userId !== requestIdentity.userId ||
          responseIdentity.deviceId !== requestIdentity.deviceId
        )
          throw new PublishingError(
            "SESSION_CHANGED",
            "登录已变更，请重新操作",
            403,
          );
        const returned = data as
          { state?: string; status?: string; error?: unknown } | undefined;
        const reportedState = returned?.state || returned?.status || "";
        const outcomes: Record<string, string> = {
          failed: "failed",
          unknown: "unknown",
          queued: "queued",
          running: "running",
          partial: "partial",
          canceled: "canceled",
          accepted: "ok",
          succeeded: "ok",
          blocked: "blocked",
        };
        report(
          returned?.error
            ? "failed"
            : Object.hasOwn(outcomes, reportedState)
              ? outcomes[reportedState]
              : "observed",
        );
        return { ok: true, data };
      } catch (error) {
        const e = error as { code?: string; status?: number };
        report?.("failed", e.code);
        return {
          ok: false,
          error: {
            code: e.code || "DESKTOP_OPERATION_FAILED",
            status: e.status || 409,
            message: desktopErrorMessage(error),
          },
        };
      } finally {
        inFlight--;
      }
    },
  );
  window.on("close", (event) => {
    if (event.defaultPrevented) return;
    const publishing =
      queue.busy ||
      (publisher.active &&
        ["running", "submitting"].includes(publisher.active.state));
    const rendering = dependencies.renderBusy?.();
    if (publishing || rendering) {
      browser.hide();
      window.show();
      const answer = dialog.showMessageBoxSync(window, {
        type: "question",
        buttons: ["继续任务", "退出应用"],
        defaultId: 0,
        cancelId: 0,
        message:
          (publishing && rendering
            ? "视频制作和发布"
            : publishing
              ? "视频发布"
              : "视频制作") + "仍在执行",
        detail:
          "退出会中断正在运行的任务。已提交的平台发布结果可在重新打开后核对。",
      });
      if (answer === 0) event.preventDefault();
    }
  });
  let closed = false;
  let closingChildren: Promise<unknown> = Promise.resolve();
  function stop() {
    lifetime.abort();
    lifetime = new AbortController();
    monitor.stop();
    collection.stop();
    observations.stop();
    queue.stop();
    publisher.stop();
    closingChildren = Promise.allSettled([
      closingChildren,
      browser.shutdown(),
      publisher.idle(),
      queue.idle(),
    ]);
  }
  window.on("closed", () => {
    closed = true;
    clearInterval(recoveryTimer);
    stop();
    browser.dispose();
    ipcMain.removeHandler("douyin:request");
  });
  return {
    get updateBusy() {
      return (
        inFlight > 0 ||
        queue.updateBusy ||
        observations.busy ||
        collection.busy ||
        monitor.busy ||
        !!(
          publisher.active &&
          ["running", "submitting"].includes(publisher.active.state)
        )
      );
    },
    stop,
    async publishLimitChanged(generation: number) {
      const identity = await dependencies.identity();
      if (identity.generation === generation)
        queue.publishLimitChanged(identity);
    },
    shutdown() {
      if (!closed) {
        closed = true;
        clearInterval(recoveryTimer);
        stop();
      }
      return closingChildren;
    },
    async reconciled(record: DouyinPublishRecord, generation: number) {
      const identity = await dependencies.identity();
      if (
        identity.generation !== generation ||
        record.ownerId !== identity.userId ||
        record.deviceId !== identity.deviceId
      )
        return;
      queue.applyVideoResult(identity, record);
      queue.publishLimitChanged(identity);
      if (publisher.active?.id === record.id) publisher.active = record;
    },
    async targetStopped(runId: string, expectedGeneration: number) {
      const identity = await dependencies.identity();
      if (identity.generation === expectedGeneration)
        await collection.targetStopped(identity, runId);
    },
    setResolver(value: LocalMediaAssetResolver) {
      resolver = value;
      emit();
    },
    async media(url: URL) {
      const identity = await previewIdentity();
      const file = await files.media(url, identity);
      if (!samePublisher(identity, await previewIdentity()))
        throw Object.assign(new Error("登录状态已变更"), { status: 401 });
      return file;
    },
    publisher,
  };
}
