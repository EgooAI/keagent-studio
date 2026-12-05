import catalog from "../../../../services/cloud/diagnostic_catalog.json";

export type DiagnosticEvent = {
  id?: string;
  eventId?: string;
  count?: number;
  at: string;
  kind: string;
  stage: string;
  code: string;
  action?: string;
  detail?: string;
  taskId?: string;
  requestId?: string;
  assetId?: string;
  operationId?: string;
  retryOf?: string;
  status?: number;
  durationMs?: number;
  exitCode?: number;
  audioCodec?: string;
  videoCodec?: string;
  hasFailure?: boolean;
};

export type DiagnosticOperationRow = {
  id: string;
  operationId?: string;
  taskId?: string;
  requestId?: string;
  assetId?: string;
  startedAt: string;
  endedAt: string;
  action: string;
  failedAction?: string;
  stage: string;
  outcome: string;
  detail?: string;
  status?: number;
  exitCode?: number;
  durationMs?: number;
  eventCount: number;
  bgCount: number;
  hasFailure: boolean;
  failedEvents: number;
};

export type DiagnosticIncident = {
  id: string;
  at: string;
  stage: string;
  code?: string;
  action?: string;
  detail?: string;
  taskId?: string;
  operationId?: string;
  assetId?: string;
  requestId?: string;
  entries?: number;
  windowStart?: string;
  windowEnd?: string;
};

export type DiagnosticUploadRecord = {
  id: string;
  uploadedAt: string;
  expiresAt?: string;
  kind: "incident" | "operation" | "window";
  action?: string;
  stage?: string;
  outcome?: string;
  detail?: string;
  entries: number;
  omitted?: number;
  windowStart?: string;
  windowEnd?: string;
  operationId?: string;
  taskId?: string;
};

export type DiagnosticPendingSummary = {
  id: string;
  count: number;
  kind: "incident" | "operation" | "window";
  action?: string;
  stage?: string;
  outcome?: string;
  windowStart?: string;
  windowEnd?: string;
  omitted?: number;
  operationId?: string;
};

export type DiagnosticStats = {
  usedBytes: number;
  limitBytes: number;
  retentionDays: number;
  fileCount: number;
  incidentCount: number;
  maxIncidents: number;
  uploadCount: number;
  pending: DiagnosticPendingSummary | null;
};

export type DiagnosticListResponse<T> = {
  mode: "operations" | "events";
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  failedCount: number;
  hiddenPolls: number;
};

export type DiagnosticDetailResponse = {
  id?: string;
  kind?: "operation" | "task" | "window";
  incident?: boolean;
  version?: string;
  operationId?: string;
  taskId?: string;
  windowStart?: string;
  windowEnd?: string;
  triggerAt?: string;
  triggerEventId?: string;
  entries: DiagnosticEvent[];
};

export const STAGE_LABELS: Record<string, string> = {
  session: "账号连接",
  account: "账号管理",
  service: "服务请求",
  assets: "素材管理",
  script: "文案",
  tts: "配音",
  voice: "声音与音色",
  opening: "开场视频",
  render: "渲染合成",
  archive: "成片归档",
  credits: "积分",
  beike: "贝壳找房",
  publish: "作品发布",
  review: "核对审核",
  queue: "任务队列",
  queued: "任务排队",
  pending: "待处理",
  preparing: "制作准备",
  production: "视频工厂",
  running: "视频制作",
  finished: "制作完成",
  canceled: "已取消",
  catalog: "模板目录",
};

export const MODULE_GROUPS: {
  key: string;
  label: string;
  stages: string[];
}[] = [
  { key: "", label: "全部模块", stages: [] },
  { key: "beike", label: "贝壳找房", stages: ["beike"] },
  {
    key: "production",
    label: "视频制作",
    stages: [
      "production",
      "preparing",
      "running",
      "review",
      "queue",
      "queued",
      "pending",
      "script",
      "tts",
      "opening",
      "render",
      "archive",
      "finished",
      "canceled",
    ],
  },
  { key: "publish", label: "作品与获客", stages: ["publish"] },
  {
    key: "assets",
    label: "素材与声音",
    stages: ["assets", "voice", "catalog"],
  },
  {
    key: "account",
    label: "账号与系统",
    stages: ["session", "account", "credits", "service"],
  },
];

export const RESULT_LABELS: Record<string, string> = {
  ok: "成功",
  succeeded: "成功",
  observed: "已记录",
  running: "进行中",
  queued: "排队中",
  review: "待审核",
  pending: "待处理",
  retrying: "重试中",
  partial: "部分完成",
  blocked: "校验拦截",
  canceled: "已取消",
  failed: "失败",
  http_error: "请求失败",
  network: "网络异常",
  timeout: "超时",
  ai_timeout: "AI 超时",
  ai_service: "AI 异常",
  asset_source: "素材异常",
  media_format: "格式异常",
  transcode: "转码失败",
  interrupted: "已中断",
  archive: "归档失败",
  unknown: "结果未知",
};

export const DETAIL_LABELS: Record<string, string> = {
  ...catalog.openingDetails,
  MODULE_NOT_FOUND: "运行组件加载失败",
  cause_unknown: "未取得明确原因",
  browser_exited: "浏览器进程在启动时已退出",
  profile_busy: "浏览器资料目录被占用",
  operation_busy: "已有同类操作正在运行",
  EACCES: "系统拒绝访问",
  EPERM: "系统禁止该操作",
  no_video_frame: "播放时间已前进，仍未显示首帧",
  unsupported_source: "播放器不支持该视频源",
  codec_error: "解码失败",
  missing_video: "缺少视频轨",
  probe_failed: "媒体探测失败",
  encoder_failed: "编码失败",
  invalid_container: "视频容器无效",
  ENOENT: "文件不存在",
  ENOSPC: "磁盘空间不足",
  ECONNRESET: "网络连接被重置",
  ECONNREFUSED: "无法连接到服务",
  ETIMEDOUT: "网络连接超时",
  PROVIDER_TIMEOUT: "供应商响应超时",
  CREDITS_INSUFFICIENT: "积分不足",
  ACCOUNT_EXPIRED: "账号服务已到期",
  DEVICE_REPLACED: "设备登录已被替换",
  ACCOUNT_DISABLED: "账号已停用",
  ACCOUNT_ARCHIVED: "账号已归档",
  PASSWORD_CHANGED: "密码已变更",
  LOGIN_REQUIRED: "需要重新登录平台账号",
  VERIFICATION_REQUIRED: "需要人工完成平台验证",
  BROWSER_START_FAILED: "内置浏览器启动失败",
  BROWSER_COMPONENT_UNAVAILABLE: "内置浏览器组件不可用",
  PROFILE_BUSY: "浏览器资料目录被占用",
  ACCOUNT_BUSY: "当前账号已有任务执行中",
  PAGE_TIMEOUT: "网页加载超时",
  UPLOAD_FAILED: "上传失败",
  VIDEO_UPLOAD_FAILED: "视频上传失败",
  VIDEO_UPLOAD_TIMEOUT: "视频上传超时",
  COVER_UPLOAD_FAILED: "封面上传失败",
  SUBMIT_TIMEOUT: "提交超时",
  PUBLISH_OUTCOME_UNKNOWN: "已提交但回执未知",
  PLATFORM_REJECTED: "平台拒绝提交",
  CONTENT_REJECTED: "内容未通过平台审核",
  INTERRUPTED: "执行被中断",
  ASSET_UNAVAILABLE: "本地成片文件不可用",
  EXECUTION_FAILED: "发布执行失败",
};

export const UPLOAD_KIND_LABELS: Record<
  DiagnosticUploadRecord["kind"],
  string
> = {
  incident: "故障现场",
  operation: "单次操作",
  window: "时段日志",
};

const failureSet = new Set<string>(catalog.failures);

export function isFailureCode(code?: string): boolean {
  return !!code && failureSet.has(code);
}

export function isBackgroundEvent(event: DiagnosticEvent): boolean {
  return (
    event.kind === "request" &&
    event.code === "ok" &&
    !event.operationId &&
    !event.taskId
  );
}

export function actionLabel(action?: string, stage?: string): string {
  if (action && Object.hasOwn(catalog.actions, action)) {
    return catalog.actions[action as keyof typeof catalog.actions];
  }
  if (stage && STAGE_LABELS[stage]) return STAGE_LABELS[stage];
  return action || stage || "操作记录";
}

export function stageLabel(stage?: string): string {
  if (!stage) return "系统";
  return STAGE_LABELS[stage] || stage;
}

export function resultLabel(code?: string): string {
  if (!code) return "—";
  return RESULT_LABELS[code] || code;
}

export function resultTagColor(code?: string): string | undefined {
  if (!code) return undefined;
  if (isFailureCode(code)) return "error";
  if (code === "ok" || code === "succeeded") return "success";
  if (code === "blocked" || code === "partial") return "warning";
  if (
    code === "running" ||
    code === "queued" ||
    code === "review" ||
    code === "pending" ||
    code === "retrying"
  )
    return "processing";
  return "default";
}

export function detailLabel(detail?: string): string {
  if (!detail) return "";
  return DETAIL_LABELS[detail]
    ? `${DETAIL_LABELS[detail]} (${detail})`
    : detail;
}

export function formatEventDetails(event: {
  detail?: string;
  count?: number;
  kind?: string;
  status?: number;
  durationMs?: number;
  videoCodec?: string;
  audioCodec?: string;
  exitCode?: number;
}): string {
  return [
    event.detail ? detailLabel(event.detail) : undefined,
    event.count !== undefined && event.kind === "desktop"
      ? `数量 ${event.count}`
      : undefined,
    event.status ? `HTTP ${event.status}` : undefined,
    event.durationMs !== undefined
      ? formatDuration(event.durationMs)
      : undefined,
    event.videoCodec
      ? `视频轨 ${event.videoCodec === "none" ? "无" : event.videoCodec}`
      : undefined,
    event.audioCodec
      ? `音轨 ${event.audioCodec === "none" ? "无" : event.audioCodec}`
      : undefined,
    event.exitCode !== undefined ? `退出码 ${event.exitCode}` : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "—";
  return new Date(time).toLocaleString("zh-CN", { hour12: false });
}

export function formatShortDateTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return seconds ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function relatedEvents(a: DiagnosticEvent, b: DiagnosticEvent): boolean {
  return !!(
    (a.operationId && a.operationId === b.operationId) ||
    (a.taskId && a.taskId === b.taskId) ||
    (a.assetId && a.assetId === b.assetId) ||
    (a.requestId && a.requestId === b.requestId)
  );
}

export type TimelineRow = DiagnosticEvent & {
  rowKey: string;
  repeats: number;
  lastAt: string;
};

export function summarizeTimeline(
  entries: DiagnosticEvent[],
  options?: { incident?: boolean; triggerEventId?: string; triggerAt?: string },
): {
  firstFailure?: DiagnosticEvent;
  previousSuccess?: DiagnosticEvent;
  rows: TimelineRow[];
  backgroundCount: number;
} {
  const sorted = [...entries].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at),
  );
  const trigger = options?.incident
    ? options.triggerEventId
      ? sorted.find((e) => e.eventId === options.triggerEventId)
      : options.triggerAt
        ? sorted.find(
            (e) => isFailureCode(e.code) && e.at === options.triggerAt,
          )
        : sorted.at(-1)
    : undefined;
  const firstFailure = sorted.find(
    (e) =>
      isFailureCode(e.code) &&
      (!trigger || e === trigger || relatedEvents(e, trigger)),
  );
  const previousSuccess =
    firstFailure &&
    sorted
      .slice(0, sorted.indexOf(firstFailure))
      .reverse()
      .find(
        (e) =>
          (e.code === "ok" || e.code === "succeeded") &&
          (relatedEvents(firstFailure, e) ||
            (!firstFailure.operationId &&
              !firstFailure.taskId &&
              !firstFailure.assetId &&
              firstFailure.stage === e.stage)),
      );
  const backgroundCount = sorted
    .filter(isBackgroundEvent)
    .reduce((sum, e) => sum + (e.count || 1), 0);
  const rows: TimelineRow[] = sorted.map((e, i) => ({
    ...e,
    rowKey: e.eventId || `${e.at}-${i}`,
    repeats: e.action === "poll_summary" ? e.count || 1 : 1,
    lastAt: e.at,
  }));
  return { firstFailure, previousSuccess, rows, backgroundCount };
}
