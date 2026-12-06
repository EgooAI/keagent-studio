import { app } from "electron";
import path from "node:path";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import type { DouyinPublishInput } from "@keagent/shared-types";
import {
  ConfirmedPublishRejection,
  PublishingError,
  type PublishFiles,
} from "../../core";
import type { LoginCheckResult } from "../../runtime/login/contracts";
import { channelsSelf } from "../checkLogin/channels";

interface ChromeJob {
  platform?: "douyin" | "channels";
  interactive?: boolean;
  workUrl?: string;
  action: "login" | "check" | "publish" | "manage";
  profileDir: string;
  expectedAccountId?: string;
  input?: DouyinPublishInput;
  files?: PublishFiles;
}
interface ChromeEvents {
  step?: (step: string) => void;
  receipt?: (id: string) => void;
  opened?: (focus: () => void) => void;
  beforeSubmit?: () => Promise<void>;
  verification?: (qr: string | undefined) => void;
  verificationWait?: (expiresAt?: number) => void;
  progress?: (value: number) => void;
}
const errors: Record<string, string> = {
  LOGIN_REQUIRED: "请在视频号助手窗口中扫码登录",
  ACCOUNT_MISMATCH: "当前视频号与已绑定账号不一致",
  ACCOUNT_CHANGED: "当前视频号与已绑定账号不一致",
  INVALID_SHORT_TITLE: "请修改短标题中视频号无法原样保留的字符",
  VERIFICATION_REQUIRED: "视频号实名扫码验证未完成",
  LOGIN_PAGE_UNAVAILABLE: "视频号页面无法连接，请检查网络后重新打开",
  PAGE_TIMEOUT: "视频号页面加载超时，请重新打开",
  BROWSER_COMPONENT_UNAVAILABLE:
    "视频号专用浏览器文件不可用，请修复或更新 温度家",
  BROWSER_PROFILE_NEWER:
    "当前账号数据由更高版本的温度家生成，请先升级温度家后再操作",
  BROWSER_START_FAILED: "视频号浏览器未能启动，请检查系统权限后重试",
  PROFILE_BUSY: "该账号的浏览器窗口正在使用，请先关闭对应窗口后重试",
  LOGIN_CLOSED: "视频号窗口已关闭",
};
const douyinErrors: Record<string, string> = {
  LOGIN_REQUIRED: "请在抖音发布窗口完成登录",
  ACCOUNT_IDENTITY_UNAVAILABLE:
    "无法核对当前抖音账号，请检查创作者中心的登录状态",
  ACCOUNT_MISMATCH: "当前抖音号与已绑定账号不一致",
  VERIFICATION_REQUIRED: "请在抖音窗口完成人工验证",
  SCHEDULE_TIME_MISMATCH: "抖音页面的预约时间与任务不一致",
  VIDEO_UPLOAD_TIMEOUT: "等待抖音上传超时",
  MEDIA_UNAVAILABLE: "视频或封面文件不可用",
  VIDEO_UPLOAD_FAILED: "抖音网页报告视频上传失败",
  COVER_UPLOAD_FAILED: "抖音未确认竖版封面",
  PUBLISH_BUTTON_BLOCKED: "抖音发布按钮无法点击，本次尚未提交",
  PUBLISH_TEXT_MISMATCH: "抖音页面的标题、正文或话题与任务不一致",
  DESKTOP_ACK_TIMEOUT: "提交前状态核对超时，本次尚未发布，请稍后重试",
  PUBLISH_CLICK_TIMEOUT: "点击抖音发布按钮超时，请到创作者中心核对作品状态",
  RECEIPT_UNCONFIRMED: "暂未确认抖音发布结果，请到创作者中心核对",
  FORM_FILL_TIMEOUT: "发布页面填写标题或设置超时，请稍后重试",
  ACCOUNT_NOT_SAVED: "请前往「设置 → 平台账号」重新登录并保存抖音发布账号",
};
export class ChannelsLoginExpired extends PublishingError {
  constructor() {
    super("LOGIN_REQUIRED", errors.LOGIN_REQUIRED);
  }
}

export async function runChannelsChrome(
  job: ChromeJob,
  signal: AbortSignal,
  events: ChromeEvents = {},
  spawnProcess = spawn,
): Promise<LoginCheckResult | undefined> {
  const platform = job.platform ?? "channels";
  const label = platform === "douyin" ? "抖音" : "视频号";
  const message = (code: string) =>
    platform === "douyin"
      ? (douyinErrors[code] ?? errors[code]?.replaceAll("视频号", "抖音"))
      : errors[code];
  signal.throwIfAborted();
  await mkdir(job.profileDir, { recursive: true, mode: 0o700 });
  const diagnostics = path.join(path.dirname(job.profileDir), "debug");
  await mkdir(diagnostics, { recursive: true, mode: 0o700 });
  const debugDir = await mkdtemp(path.join(diagnostics, "chrome-job-"));
  try {
    signal.throwIfAborted();
    const root = app.isPackaged
      ? process.resourcesPath
      : path.resolve(__dirname, "../../../../../output");
    const worker = spawnProcess(
      path.join(
        root,
        "channels-runtime",
        process.platform === "win32"
          ? "channels-worker.exe"
          : "channels-worker",
      ),
      [],
      {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let stderr = Buffer.alloc(0);
    worker.stderr?.on("data", (chunk: Buffer) => {
      stderr = Buffer.concat([
        stderr,
        Buffer.from(chunk).subarray(-4096),
      ]).subarray(-4096);
    });
    const exited = once(worker, "close").catch(() => {
      throw new PublishingError(
        "EXECUTION_FAILED",
        label + "执行程序无法启动，请检查桌面安装包",
      );
    });
    void exited.catch(() => {});
    worker.stdin.on("error", () => {});
    let terminate: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (terminate) return;
      // EOF asks the worker to flush Chrome's profile and close its own browser.
      worker.stdin.end();
      terminate = setTimeout(() => worker.kill(), 8000);
      terminate.unref();
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const lines = createInterface({ input: worker.stdout });
      // Deliver human prompts even while the normal event consumer awaits desktop acknowledgement.
      if (platform === "douyin" && events.verificationWait) {
        lines.on("line", (line) => {
          let event;
          try {
            event = JSON.parse(line);
          } catch {
            return; // The ordered consumer below handles malformed worker output.
          }
          if (
            event?.event === "verificationWait" &&
            Number.isSafeInteger(event.expiresAt)
          )
            events.verificationWait?.(event.expiresAt);
          if (event?.event === "verificationCleared")
            events.verificationWait?.();
        });
      }
      worker.stdin.write(
        JSON.stringify({
          action: job.action,
          platform,
          interactive: job.interactive,
          workUrl: job.workUrl,
          profileDir: job.profileDir,
          expectedAccountId: job.expectedAccountId,
          accountProbe:
            platform === "channels" ? channelsSelf.toString() : undefined,
          debugDir,
          input: job.input,
          videoPath: job.files?.video,
          coverPath: job.files?.cover,
        }) + "\n",
      );
      let account: LoginCheckResult | undefined;
      let submitting = false;
      let accepted = false;
      for await (const line of lines) {
        signal.throwIfAborted();
        const event = JSON.parse(line);
        switch (event.event) {
          case "opened":
            events.opened?.(() => {
              if (
                !signal.aborted &&
                !worker.stdin.destroyed &&
                !worker.stdin.writableEnded
              )
                worker.stdin.write('{"focus":true}\n');
            });
            break;
          case "account":
            if (
              ![
                "logged_in",
                "logged_out",
                "expired",
                "unknown",
                "verification_required",
              ].includes(event.status)
            )
              throw new Error(label + "登录状态无效");
            if (
              event.status === "logged_in" &&
              (typeof event.id !== "string" ||
                !/^[\w.@-]{1,150}$/.test(event.id))
            )
              throw new PublishingError(
                "ACCOUNT_IDENTITY_UNAVAILABLE",
                "无法确认当前" + label + "身份",
              );
            if (
              job.expectedAccountId &&
              event.status === "logged_in" &&
              job.expectedAccountId !== event.id
            )
              throw new PublishingError(
                "ACCOUNT_CHANGED",
                message("ACCOUNT_CHANGED"),
              );
            account = {
              platform,
              status: event.status,
              accountId: event.id,
              nickname:
                typeof event.nickname === "string"
                  ? event.nickname.slice(0, 100)
                  : undefined,
              checkedAt: new Date().toISOString(),
              evidence: [],
            };
            break;
          case "verification":
            if (event.qrFile === "wechat_verification_qr.png")
              events.verification?.(path.join(debugDir, event.qrFile));
            break;
          case "verificationDone":
            events.verification?.(undefined);
            break;
          case "step":
            if (
              platform === "douyin" &&
              [
                "check_login",
                "upload_video",
                "fill_publish_form",
                "upload_cover",
                "set_scheduled_time",
                "wait_publish_ready",
                "verify_publish_form",
                "submit_page_request",
                "wait_desktop_ack",
                "click_publish_button",
                "verify_publish_receipt",
              ].includes(event.step)
            )
              events.step?.(event.step);
            break;
          case "progress":
            if (Number.isFinite(event.value)) events.progress?.(event.value);
            break;
          case "beforeSubmit":
            if (!events.beforeSubmit || submitting)
              throw new Error("视频号提交确认无效");
            try {
              await events.beforeSubmit();
            } catch (error) {
              if (
                platform === "douyin" &&
                error instanceof Error &&
                error.name === "TimeoutError"
              )
                throw new ConfirmedPublishRejection(
                  "DESKTOP_ACK_TIMEOUT",
                  douyinErrors.DESKTOP_ACK_TIMEOUT,
                );
              throw error;
            }
            signal.throwIfAborted();
            submitting = true;
            worker.stdin.write('{"ok":true}\n');
            break;
          case "accepted":
            if (platform === "douyin") {
              if (
                !submitting ||
                typeof event.externalId !== "string" ||
                !/^\d{5,30}$/.test(event.externalId)
              )
                throw new PublishingError(
                  "RECEIPT_UNCONFIRMED",
                  "抖音回执缺少作品 ID",
                );
              events.receipt?.(event.externalId);
            }
            accepted = submitting;
            break;
          case "error": {
            if (
              !submitting &&
              event.code === "LOGIN_REQUIRED" &&
              event.stage === "preflight"
            )
              throw platform === "channels"
                ? new ChannelsLoginExpired()
                : new PublishingError(
                    "LOGIN_REQUIRED",
                    douyinErrors.LOGIN_REQUIRED,
                  );
            if (
              platform === "douyin" &&
              submitting &&
              [
                "PLATFORM_REJECTED",
                "SCHEDULE_TIME_MISMATCH",
                "PUBLISH_TEXT_MISMATCH",
                "DESKTOP_ACK_TIMEOUT",
              ].includes(event.code)
            )
              throw new ConfirmedPublishRejection(
                event.code,
                message(event.code) ?? "抖音明确拒绝了本次提交",
              );
            const code =
              typeof event.code === "string" && message(event.code)
                ? event.code
                : "EXECUTION_FAILED";
            throw new PublishingError(
              code === "ACCOUNT_MISMATCH" ? "ACCOUNT_CHANGED" : code,
              message(code) ?? label + "未完成操作，请检查发布浏览器与账号状态",
            );
          }
        }
      }
      const [code] = await exited;
      signal.throwIfAborted();
      if (
        code !== 0 ||
        (job.action === "publish" && !accepted) ||
        ((job.action === "check" || job.action === "login") && !account)
      )
        throw new PublishingError(
          "EXECUTION_FAILED",
          label + "浏览器操作已中断",
        );
      return account;
    } catch (error) {
      stop();
      await exited.catch(() => {});
      if (job.action === "publish" && stderr.length) {
        const tail = stderr
          .toString("utf8")
          .replace(
            /(Bearer\s+|(?:access_token|cookie|authorization)[=:]\s*)[^\s]+/gi,
            "$1[已隐藏]",
          );
        await writeFile(
          path.join(diagnostics, `last-${platform}-publish-error.log`),
          tail,
          { mode: 0o600 },
        ).catch(() => {});
      }
      throw error;
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
      await exited.catch(() => {});
      clearTimeout(terminate);
      events.verification?.(undefined);
      events.verificationWait?.();
    }
  } finally {
    await rm(debugDir, { recursive: true, force: true, maxRetries: 5 });
  }
}
