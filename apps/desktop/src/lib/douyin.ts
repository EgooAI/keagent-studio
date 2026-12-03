import { useEffect } from "react";
import {
  publishPlatformLabels,
  type SocialPlatform,
  type CommentPanelStatus,
  type DouyinQueueRow,
} from "@keagent/shared-types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  douyinApi,
  douyinDesktop,
  ServiceRequestError,
} from "@keagent/api-client";
export { douyinApi, douyinDesktop };
export const publishPlatformOptions = (["channels", "douyin"] as const).map(
  (value) => ({ value, label: publishPlatformLabels[value] }),
);
export const socialPlatformLabel = (platform: SocialPlatform = "douyin") =>
  publishPlatformLabels[platform];
export const panelLabels: Record<CommentPanelStatus, string> = {
  not_checked: "未检查",
  visible: "可见",
  explicitly_empty: "明确为空",
  not_visible: "当前视口不可见",
  loading: "加载中",
  load_failed: "加载失败",
  restricted: "访问受限",
  unknown: "无法判断",
};
export const publishVerificationCode = "VERIFICATION_REQUIRED";
export const publishVerificationLabel = (platform?: SocialPlatform) =>
  platform === "channels" ? "需要管理员微信扫码验证" : "需要输入验证码";
export function publishingFailureText(
  code: string,
  state?: DouyinQueueRow["state"],
  platform: SocialPlatform = "douyin",
): string {
  if (platform === "channels") {
    const chromeErrors: Record<string, string> = {
      CHROME_NOT_FOUND: "请更新 AI来客 以使用随包的视频号浏览器。",
      BROWSER_COMPONENT_UNAVAILABLE:
        "视频号专用浏览器文件不可用，请修复或更新 AI来客。",
      BROWSER_PROFILE_NEWER:
        "当前视频号的登录资料需要更新版本，请更新 AI来客。",
      BROWSER_START_FAILED: "视频号浏览器未能启动，请检查系统权限后重试。",
      PROFILE_BUSY: "请先关闭该账号已打开的视频号助手窗口，再重试。",
      ACCOUNT_NOT_SAVED: "请到平台账号页检查并保存视频号登录状态。",
      EXECUTION_FAILED: "视频号发布未完成，请在执行步骤中查看失败位置。",
    };
    if (chromeErrors[code]) return chromeErrors[code];
  }
  if (code === publishVerificationCode && platform === "channels")
    return state === "unknown"
      ? "实名验证未完成，请先到视频号助手核对作品状态。"
      : state === "failed"
        ? "本次实名验证未完成，请重新发起发布。"
        : "请管理员使用微信扫描当前任务的实名验证二维码。";
  if (code === publishVerificationCode)
    return state === "unknown"
      ? "人工验证未完成，尚未取得发布回执。请先到创作者中心核对发布结果，避免重复发布。"
      : state === "failed"
        ? "人工验证未完成，本次尚未提交。可返回工作台重新发布。"
        : "请在抖音账号浏览器按页面提示完成安全验证。";
  const labels: Record<string, string> = {
    EXECUTION_FAILED: "发布执行失败，请查看账号浏览器后重新操作。",
    VIDEO_UPLOAD_FAILED: "抖音网页报告视频上传失败，请查看账号浏览器中的提示。",
    VIDEO_UPLOAD_TIMEOUT:
      "等待抖音网页完成上传超时，请查看账号浏览器中的进度。",
    COVER_UPLOAD_FAILED:
      "抖音未确认封面上传，发布已停止。请检查成片封面及执行步骤。",
    COVER_PREPARE_FAILED:
      "无法生成抖音 3:4 封面，请检查成片封面或重新选择图片。",
    PUBLISH_BUTTON_BLOCKED:
      "抖音页面上的发布按钮无法点击，本次尚未提交。请检查创作者中心的弹窗或提示。",
    DESKTOP_ACK_TIMEOUT: "等待桌面端确认提交超时，本次尚未点击发布。",
    PUBLISH_CLICK_TIMEOUT: "点击抖音发布按钮超时，请到创作者中心核对作品状态。",
    INVALID_SCHEDULE: "预约时间超出可排期范围，请重新选择。",
    SCHEDULE_TIME_MISMATCH: "抖音发布方式或预约时间与任务不一致，已停止提交。",
    USER_CONFIRMED_SCHEDULE_CANCELED: "已记录抖音预约取消，可以重新安排。",
    PUBLISH_TEXT_MISMATCH: "抖音网页中的文案与任务不一致，已停止提交。",
    LOGIN_REQUIRED: "抖音登录已失效，请重新登录后再发布。",
    ASSET_UNAVAILABLE: "本机成片文件不可用，请恢复文件后重试。",
    ASSET_CHANGED: "本机文件与验收版本不一致，请重新检查成片。",
    REVISION_CONFLICT: "验收状态已变化，请重新检查成片。",
    NOT_APPROVED: "成片尚未通过验收或验收已撤回。",
    CONTENT_REJECTED: "内容预检未通过，请检查并修改发布内容。",
    PRECHECK_FAILED: "抖音未能完成内容预检，请在创作者中心检查后再试。",
    PRECHECK_TIMEOUT: "平台内容预检超时，请稍后重新操作。",
    PLATFORM_REJECTED: "抖音拒绝了本次提交，请检查内容与登录状态。",
    PUBLISH_OUTCOME_UNKNOWN: "提交结果暂时无法确认，请先到创作者中心核对。",
    USER_CONFIRMED_NOT_PUBLISHED: "你已确认该视频未发布，可以重新操作。",
    INTERRUPTED: "发布过程已中断，请检查账号和文件后重新操作。",
    SESSION_CHANGED: "应用登录状态已变化，本次操作已停止。",
    ACCOUNT_CHANGED: "浏览器内的抖音账号已改变，请先解绑原账号再换号。",
    ACCOUNT_NOT_SAVED: "请到平台账号页点击「发布登录」，确认本机发布账号。",
    ACCOUNT_UNAVAILABLE: "发布账号不可用，请检查抖音账号是否已登录并保存。",
    ARTIFACT_ALREADY_SUBMITTED: "该成片已有发布提交或正在执行，已跳过。",
    OUTCOME_UNRESOLVED: "这份成片上次的发布结果待核对，请在详情中检查。",
  };
  return (
    labels[code]?.replaceAll("抖音", socialPlatformLabel(platform)) ||
    "发布未完成，请查看执行步骤或联系管理员。"
  );
}
export function publishingMessage(
  error: unknown,
  platform?: SocialPlatform,
): string {
  if (error instanceof ServiceRequestError) {
    if (error.code === publishVerificationCode)
      return publishingFailureText(error.code, undefined, platform);
    if (platform === "channels" && error.code === "LOGIN_REQUIRED")
      return "请在平台账号页使用微信扫码登录视频号。";
    const messages: Record<string, string> = {
      RESOLVER_UNAVAILABLE:
        "制作侧本机文件解析器尚未接入。可以查看成片信息，真实预览与发布将在接入后启用。",
      WRONG_DEVICE: "请在持有成片与账号的原设备操作。",
      REVISION_CONFLICT: "验收状态已变化，请重新打开预览验收。",
      ASSET_UNAVAILABLE: "本机文件不可用，请在「更多」中恢复文件后再试。",
      IDEMPOTENCY_CONFLICT: "请求键已用于另一操作，请核对上次提交。",
      OUTCOME_UNRESOLVED: "请先核对这份成片上次发布的未知结果。",
      LOGIN_REQUIRED: "请打开账号浏览器完成登录或人工验证。",
    };
    return messages[error.code || ""] || error.message;
  }
  return error instanceof Error ? error.message : "操作失败，请重试";
}
export const desktopPublishingAvailable = () => !!window.desktop?.publishing;
export function useDouyinDesktop(subscribe = true) {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: ["douyin", "desktop"],
    queryFn: douyinApi.state,
    enabled: desktopPublishingAvailable(),
    refetchInterval: 10000,
    retry: false,
  });
  useEffect(() => {
    if (!subscribe) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = window.desktop?.publishing?.subscribe(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        void client.invalidateQueries({ queryKey: ["douyin"] });
      }, 300);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe?.();
    };
  }, [client, subscribe]);
  return query;
}
