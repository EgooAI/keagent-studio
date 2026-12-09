const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_SENTRY_DSN =
  "https://5cd296393067ac35775bb53ed5188a9e@sentry-relay.actify.cc/4512569230295040";
const DEFAULT_PRODUCTION_TRACES_SAMPLE_RATE = 0.08;
const DEFAULT_DEV_TRACES_SAMPLE_RATE = 1.0;
const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
const RATE_LIMIT_MAX_PER_KEY = 3;
const RATE_LIMIT_MAX_KEYS = 200;
const RATE_LIMIT_MAX_GLOBAL = 30;

const EXPECTED_ERROR_CODES = new Set([
  "CREDITS_INSUFFICIENT",
  "ACCOUNT_EXPIRED",
  "DEVICE_REPLACED",
  "ACCOUNT_DISABLED",
  "ACCOUNT_ARCHIVED",
  "PASSWORD_CHANGED",
  "LOGIN_REQUIRED",
  "LOGIN_CLOSED",
  "ACCOUNT_MISMATCH",
  "ACCOUNT_CHANGED",
  "ACCOUNT_NOT_SAVED",
  "ACCOUNT_UNAVAILABLE",
  "VERIFICATION_REQUIRED",
  "PROFILE_BUSY",
  "ACCOUNT_BUSY",
  "DEVICE_BUSY",
  "VR_IMPORT_IN_PROGRESS",
  "CHECK_SUPERSEDED",
  "NOT_APPROVED",
  "REVISION_CONFLICT",
  "ARTIFACT_ALREADY_SUBMITTED",
  "INVALID_INPUT",
  "INVALID_SCHEDULE",
  "ENOSPC",
]);

const EXPECTED_MESSAGE_PATTERNS = [
  /任务已取消|已取消|操作已取消/,
  /请重新登录|登录状态已变更|登录资格|会话已失效/,
  /表单校验未通过|请核对贝壳城市和房源号|拖入文件无效/,
  /磁盘空间不足/,
  /ERR_INTERNET_DISCONNECTED|ERR_NETWORK_CHANGED|ERR_NAME_NOT_RESOLVED/i,
  /ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/i,
];

const SENSITIVE_KEY_PATTERN =
  /(?:pass(?:word)?|token|secret|cookie|authorization|auth|apikey|api_key|session|phone|mobile|credential)/i;

const BREADCRUMB_SAFE_FIELDS = [
  "kind",
  "stage",
  "action",
  "code",
  "detail",
  "exitCode",
  "durationMs",
  "videoCodec",
  "audioCodec",
  "count",
];

let sdk = null;
let initialized = false;
let currentEnvironment = "development";
const rateBuckets = new Map();
const globalRateTimestamps = [];

function sanitizeString(value) {
  if (typeof value !== "string" || !value) return value;
  let text = value;
  // Redact Windows user paths and arbitrary drive file paths (supporting spaces in filenames).
  text = text.replace(
    /([A-Za-z]:\\Users\\)([^\s\\/:*?"<>|\r\n]+)(?:\\[^\\/:*?"<>|\r\n]+?)+(\.[A-Za-z0-9]{1,8})(?=[\s"'`<>|*?,;)\]]|$)/g,
    "$1<user>\\<file>$3",
  );
  text = text.replace(
    /([A-Za-z]:\\Users\\)([^\s\\/:*?"<>|\r\n]+)((?:\\[^\s\\/:*?"<>|\r\n]+)*)/g,
    (_m, prefix, _user, rest) => `${prefix}<user>${rest ? "\\<path>" : ""}`,
  );
  text = text.replace(
    /\b([A-Za-z]:\\)(?!Users\\<user>)(?:[^\\/:*?"<>|\r\n]+?\\)+[^\\/:*?"<>|\r\n]+?(\.[A-Za-z0-9]{1,8})(?=[\s"'`<>|*?,;)\]]|$)/g,
    (match, drive, ext) =>
      /^app:\\/i.test(match) ? match : `${drive}<path>\\<file>${ext}`,
  );
  text = text.replace(
    /\b([A-Za-z]:\\)(?!Users\\<user>)(?:[^\s\\/:*?"<>|\r\n]+\\)+[^\s\\/:*?"<>|\r\n]+/g,
    (match, drive) => (/^app:\\/i.test(match) ? match : `${drive}<path>`),
  );
  // Redact macOS/Linux user home and mounted volume paths.
  text = text.replace(
    /(\/(?:Users|home)\/)([^/\s:"']+)(?:\/[^/\r\n"'`<>|*?,;]+?)+(\.[A-Za-z0-9]{1,8})(?=[\s"'`<>|*?,;)\]]|$)/g,
    "$1<user>/<file>$3",
  );
  text = text.replace(
    /(\/(?:Users|home)\/)([^/\s:"']+)((?:\/[^\s/"'`<>|*?,;]+)*)/g,
    (_m, prefix, _user, rest) => `${prefix}<user>${rest ? "/<path>" : ""}`,
  );
  text = text.replace(
    /(\/Volumes\/)([^/\r\n"'`<>|*?,;]+?)(?:\/[^/\r\n"'`<>|*?,;]+?)+(\.[A-Za-z0-9]{1,8})(?=[\s"'`<>|*?,;)\]]|$)/g,
    "$1<volume>/<file>$3",
  );
  text = text.replace(
    /(\/Volumes\/)([^\s/"'`<>|*?,;]+)((?:\/[^\s/"'`<>|*?,;]+)*)/g,
    (_m, prefix, _vol, rest) => `${prefix}<volume>${rest ? "/<path>" : ""}`,
  );
  // Redact Bearer tokens, key=value secrets, and URL query strings.
  text = text.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[Filtered]");
  text = text.replace(
    /\b(access_token|refresh_token|token|password|passwd|secret|cookie|authorization|api_key|apikey|sentry_key)([=:]\s*)([^\s&;,)"']+)/gi,
    "$1$2[Filtered]",
  );
  text = text.replace(/(https?:\/\/[^\s?#]+)\?[^\s#)"']+/gi, "$1?[Filtered]");
  // Redact 11-digit Chinese mainland mobile numbers.
  text = text.replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[FilteredPhone]");
  return text;
}

function sanitizeValue(value, depth = 0, seen = new WeakSet()) {
  if (value == null) return value;
  if (typeof value === "string") return sanitizeString(value);
  if (typeof value !== "object") return value;
  if (depth >= 5) return "[Truncated]";
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) {
    return value
      .slice(0, 50)
      .map((item) => sanitizeValue(item, depth + 1, seen));
  }
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = "[Filtered]";
      continue;
    }
    out[key] = sanitizeValue(entry, depth + 1, seen);
  }
  return out;
}

function extractEventCodes(event, hint) {
  const codes = [];
  const original = hint?.originalException;
  if (original && typeof original === "object") {
    if (typeof original.code === "string") codes.push(original.code);
    if (typeof original.cause?.code === "string")
      codes.push(original.cause.code);
    if (typeof original.diagnosticDetail === "string")
      codes.push(original.diagnosticDetail);
  }
  const tagCode = event?.tags?.error_code || event?.tags?.code;
  if (typeof tagCode === "string") codes.push(tagCode);
  return codes;
}

function extractEventMessages(event, hint) {
  const messages = [];
  const original = hint?.originalException;
  if (typeof original === "string") messages.push(original);
  else if (original && typeof original === "object") {
    if (typeof original.name === "string") messages.push(original.name);
    if (typeof original.message === "string") messages.push(original.message);
  }
  if (typeof event?.message === "string") messages.push(event.message);
  for (const value of event?.exception?.values || []) {
    if (typeof value?.type === "string") messages.push(value.type);
    if (typeof value?.value === "string") messages.push(value.value);
  }
  return messages;
}

function shouldIgnoreEvent(event, hint) {
  const original = hint?.originalException;
  if (original && typeof original === "object") {
    if (original.name === "AbortError") return true;
    const status = Number(original.status);
    if (status === 401 || status === 402 || status === 403) return true;
  }
  for (const code of extractEventCodes(event, hint)) {
    if (EXPECTED_ERROR_CODES.has(code)) return true;
  }
  const combined = extractEventMessages(event, hint).join(" ");
  if (combined) {
    for (const pattern of EXPECTED_MESSAGE_PATTERNS) {
      if (pattern.test(combined)) return true;
    }
  }
  return false;
}

function eventFingerprintKey(event) {
  const first = event?.exception?.values?.[0];
  const type = first?.type || event?.level || "event";
  const value = sanitizeString(first?.value || event?.message || "").slice(
    0,
    120,
  );
  const frames = first?.stacktrace?.frames;
  const topFrame =
    Array.isArray(frames) && frames.length ? frames.at(-1) : null;
  const loc = topFrame
    ? `${topFrame.function || ""}@${topFrame.filename || ""}:${topFrame.lineno || ""}`
    : "";
  return `${type}|${value}|${loc}`;
}

function allowByRateLimit(
  key,
  now = Date.now(),
  buckets = rateBuckets,
  globalLog = globalRateTimestamps,
) {
  const cutoff = now - RATE_LIMIT_WINDOW_MS;
  while (globalLog.length > 0 && globalLog[0] < cutoff) {
    globalLog.shift();
  }
  if (globalLog.length >= RATE_LIMIT_MAX_GLOBAL) {
    return false;
  }
  let list = buckets.get(key);
  if (list) {
    list = list.filter((ts) => ts >= cutoff);
  } else {
    list = [];
  }
  if (list.length >= RATE_LIMIT_MAX_PER_KEY) {
    buckets.set(key, list);
    return false;
  }
  list.push(now);
  // Delete and re-insert to keep LRU insertion order for deterministic eviction.
  buckets.delete(key);
  buckets.set(key, list);
  globalLog.push(now);
  if (buckets.size > RATE_LIMIT_MAX_KEYS) {
    for (const [bucketKey, timestamps] of buckets) {
      const fresh = timestamps.filter((ts) => ts >= cutoff);
      if (fresh.length === 0) buckets.delete(bucketKey);
      else buckets.set(bucketKey, fresh);
      if (buckets.size <= RATE_LIMIT_MAX_KEYS) break;
    }
    while (buckets.size > RATE_LIMIT_MAX_KEYS) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }
  return true;
}

function isNativeMinidumpEvent(event, hint) {
  if (event?.platform === "native") return true;
  if (
    Array.isArray(hint?.attachments) &&
    hint.attachments.some(
      (att) =>
        att?.attachmentType === "event.minidump" ||
        (typeof att?.filename === "string" && att.filename.endsWith(".dmp")),
    )
  ) {
    return true;
  }
  return Boolean(
    event?.exception?.values?.some(
      (value) => value?.mechanism?.type === "minidump",
    ),
  );
}

function sanitizeEvent(event, hint, options = {}) {
  if (!event || typeof event !== "object") return null;
  // Only true native minidumps bypass JS heuristics & per-fingerprint rate limiting.
  const isNativeCrash = isNativeMinidumpEvent(event, hint);

  if (!isNativeCrash && shouldIgnoreEvent(event, hint)) return null;

  if (!isNativeCrash && options.rateLimit !== false) {
    const key = eventFingerprintKey(event);
    if (!allowByRateLimit(key, options.now, options.buckets, options.globalLog))
      return null;
  }

  if (typeof event.message === "string") {
    event.message = sanitizeString(event.message);
  }
  if (event.logentry && typeof event.logentry.message === "string") {
    event.logentry.message = sanitizeString(event.logentry.message);
  }
  if (Array.isArray(event.exception?.values)) {
    for (const item of event.exception.values) {
      if (typeof item?.value === "string") {
        item.value = sanitizeString(item.value);
      }
      if (Array.isArray(item?.stacktrace?.frames)) {
        for (const frame of item.stacktrace.frames) {
          if (typeof frame?.filename === "string") {
            frame.filename = sanitizeString(frame.filename);
          }
          if (typeof frame?.abs_path === "string") {
            frame.abs_path = sanitizeString(frame.abs_path);
          }
        }
      }
    }
  }
  if (event.user && typeof event.user === "object") {
    const id = event.user.id != null ? String(event.user.id) : undefined;
    event.user = id ? { id } : undefined;
  }
  if (event.request && typeof event.request === "object") {
    event.request = {
      method: event.request.method,
      url:
        typeof event.request.url === "string"
          ? sanitizeString(event.request.url)
          : undefined,
    };
  }
  if (event.extra && typeof event.extra === "object") {
    event.extra = sanitizeValue(event.extra);
  }
  if (event.contexts && typeof event.contexts === "object") {
    for (const [name, ctx] of Object.entries(event.contexts)) {
      if (
        name === "device" ||
        name === "os" ||
        name === "runtime" ||
        name === "app" ||
        name === "trace"
      ) {
        continue;
      }
      event.contexts[name] = sanitizeValue(ctx);
    }
  }
  if (Array.isArray(event.breadcrumbs)) {
    event.breadcrumbs = event.breadcrumbs
      .map((crumb) => sanitizeBreadcrumb(crumb))
      .filter(Boolean);
  }
  return event;
}

function sanitizeBreadcrumb(crumb) {
  if (!crumb || typeof crumb !== "object") return null;
  if (crumb.category === "ui.input") return null;
  if (
    crumb.category === "electron.net" &&
    typeof crumb.data?.url === "string" &&
    crumb.data.url.startsWith("file://")
  ) {
    return null;
  }
  const next = { ...crumb };
  if (typeof next.message === "string") {
    next.message = sanitizeString(next.message);
  }
  if (next.data && typeof next.data === "object") {
    next.data = sanitizeValue(next.data);
  }
  return next;
}

function parseSampleRate(raw, fallback) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1) return fallback;
  return parsed;
}

function resolveSentryConfig({
  isPackaged = false,
  version = "0.0.0",
  releaseConfig = null,
  env = process.env,
  argv = process.argv,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const isSmokeOrTest =
    Boolean(env.VITEST) ||
    env.NODE_ENV === "test" ||
    (Array.isArray(argv) && argv.includes("--smoke-test"));
  const explicitlyDisabled =
    env.KEAGENT_SENTRY_DISABLED === "1" ||
    env.KEAGENT_SENTRY_DISABLED === "true" ||
    env.KEAGENT_SENTRY_DSN === "off" ||
    env.KEAGENT_SENTRY_DSN === "disabled";

  if (isSmokeOrTest || explicitlyDisabled) {
    return { enabled: false };
  }

  const devOptIn =
    env.KEAGENT_SENTRY_ENABLE_DEV === "1" ||
    env.KEAGENT_SENTRY_ENABLE_DEV === "true" ||
    Boolean(env.KEAGENT_SENTRY_DSN);

  if (!isPackaged && !devOptIn) {
    return { enabled: false };
  }

  const dsn =
    (typeof env.KEAGENT_SENTRY_DSN === "string" &&
      env.KEAGENT_SENTRY_DSN.trim()) ||
    (typeof releaseConfig?.sentryDsn === "string" &&
      releaseConfig.sentryDsn.trim()) ||
    DEFAULT_SENTRY_DSN;

  try {
    const parsed = new URL(dsn);
    if (parsed.protocol !== "https:") return { enabled: false };
  } catch {
    return { enabled: false };
  }

  const environment =
    (typeof env.KEAGENT_SENTRY_ENVIRONMENT === "string" &&
      env.KEAGENT_SENTRY_ENVIRONMENT.trim()) ||
    (typeof releaseConfig?.sentryEnvironment === "string" &&
      releaseConfig.sentryEnvironment.trim()) ||
    (isPackaged ? "production" : "development");

  const defaultTracesRate = isPackaged
    ? DEFAULT_PRODUCTION_TRACES_SAMPLE_RATE
    : DEFAULT_DEV_TRACES_SAMPLE_RATE;

  return {
    enabled: true,
    dsn,
    environment,
    release: `com.keagent.studio@${version}`,
    dist: `${platform}-${arch}`,
    tracesSampleRate: parseSampleRate(
      env.KEAGENT_SENTRY_TRACES_SAMPLE_RATE,
      defaultTracesRate,
    ),
    debug: env.KEAGENT_SENTRY_DEBUG === "1",
  };
}

function loadSentryRuntime() {
  const bundled = path.join(__dirname, "sentry-runtime.cjs");
  if (fs.existsSync(bundled)) {
    return require(bundled);
  }
  return require("@sentry/electron/main");
}

function initMainSentry(options = {}) {
  if (initialized) return { enabled: true };
  const config = resolveSentryConfig(options);
  if (!config.enabled) return { enabled: false };

  try {
    sdk = options.sdk || loadSentryRuntime();
    currentEnvironment = config.environment;
    sdk.init({
      dsn: config.dsn,
      environment: config.environment,
      release: config.release,
      dist: config.dist,
      debug: config.debug,
      ipcMode: sdk.IPCMode.Classic,
      autoSessionTracking: true,
      tracesSampleRate: config.tracesSampleRate,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
      integrations(defaultIntegrations) {
        const filtered = Array.isArray(defaultIntegrations)
          ? defaultIntegrations.filter(
              (integration) =>
                !["Screenshots", "PreloadInjection", "ChildProcess"].includes(
                  integration?.name,
                ),
            )
          : [];
        if (typeof sdk.startupTracingIntegration === "function") {
          filtered.push(sdk.startupTracingIntegration());
        }
        return filtered;
      },
      transportOptions: {
        maxAgeDays: 14,
        maxQueueSize: 30,
        flushAtStartup: true,
      },
      beforeSend(event, hint) {
        return sanitizeEvent(event, hint);
      },
      beforeBreadcrumb(crumb) {
        return sanitizeBreadcrumb(crumb);
      },
    });
    sdk.setTag("app.platform", process.platform);
    sdk.setTag("app.arch", process.arch);
    sdk.setTag("app.packaged", String(Boolean(options.isPackaged)));
    initialized = true;
    globalThis.__keagentSentry = {
      captureDesktopException,
      traceDesktopOperation,
    };
    return { enabled: true, config };
  } catch (error) {
    console.warn("Sentry 初始化失败，已降级跳过:", error?.message || error);
    sdk = null;
    initialized = false;
    return { enabled: false };
  }
}

function setUser(userId, deviceId) {
  if (!initialized || !sdk) return;
  try {
    if (userId) {
      sdk.setUser({ id: String(userId) });
    } else {
      sdk.setUser(null);
    }
    if (deviceId) {
      sdk.setTag("device.id", String(deviceId).slice(0, 64));
    }
  } catch {}
}

function clearUser() {
  if (!initialized || !sdk) return;
  try {
    sdk.setUser(null);
  } catch {}
}

function addDiagnosticBreadcrumb(entry) {
  if (!initialized || !sdk || !entry || typeof entry !== "object") return;
  try {
    if (entry.action === "poll_summary") return;
    if (
      entry.kind === "request" &&
      entry.code === "ok" &&
      !entry.operationId &&
      !entry.taskId
    ) {
      return;
    }
    const data = {};
    for (const key of BREADCRUMB_SAFE_FIELDS) {
      if (entry[key] !== undefined && entry[key] !== "") {
        data[key] = entry[key];
      }
    }
    if (entry.operationId) data.operationId = String(entry.operationId);
    if (entry.taskId) data.taskId = String(entry.taskId);
    sdk.addBreadcrumb({
      category: `desktop.${entry.stage || entry.kind || "event"}`,
      message: String(entry.action || entry.code || "event"),
      level:
        entry.code &&
        ![
          "ok",
          "running",
          "observed",
          "queued",
          "review",
          "succeeded",
        ].includes(entry.code)
          ? "warning"
          : "info",
      data,
    });
  } catch {}
}

function captureDesktopException(error, context = {}) {
  if (!initialized || !sdk || !error) return;
  if (typeof error === "object" && error.__sentryCaptured) return;
  try {
    const normalized =
      error instanceof Error ? error : new Error(String(error));
    if (shouldIgnoreEvent({}, { originalException: normalized })) return;
    if (typeof error === "object") error.__sentryCaptured = true;
    sdk.withScope((scope) => {
      if (context.level) scope.setLevel(context.level);
      if (context.component)
        scope.setTag("component", String(context.component));
      if (context.stage) scope.setTag("stage", String(context.stage));
      if (context.action) scope.setTag("action", String(context.action));
      if (context.operationId)
        scope.setTag("operation.id", String(context.operationId));
      if (context.taskId) scope.setTag("task.id", String(context.taskId));
      if (context.code || normalized.code) {
        scope.setTag("error_code", String(context.code || normalized.code));
      }
      if (context.exitCode !== undefined) {
        scope.setTag("exit_code", String(context.exitCode));
      }
      if (context.extra && typeof context.extra === "object") {
        scope.setContext("desktop_detail", sanitizeValue(context.extra));
      }
      sdk.captureException(normalized);
    });
  } catch {}
}

function captureRendererGone(reason, details = {}) {
  if (!initialized || !sdk || reason === "clean-exit") return;
  try {
    sdk.withScope((scope) => {
      scope.setLevel("fatal");
      scope.setTag("component", "renderer");
      scope.setTag("gone_reason", String(reason || "unknown"));
      scope.setContext("renderer_gone", sanitizeValue(details));
      sdk.captureMessage(
        `Renderer process gone: ${reason || "unknown"}`,
        "fatal",
      );
    });
  } catch {}
}

function captureChildProcessGone(details = {}) {
  if (!initialized || !sdk) return;
  if (details.reason === "clean-exit") return;
  try {
    sdk.withScope((scope) => {
      scope.setLevel("error");
      scope.setTag("component", "child-process");
      scope.setTag("process_type", String(details.type || "unknown"));
      scope.setTag("gone_reason", String(details.reason || "unknown"));
      if (details.exitCode !== undefined) {
        scope.setTag("exit_code", String(details.exitCode));
      }
      scope.setContext("child_process_gone", sanitizeValue(details));
      sdk.captureMessage(
        `Child process gone (${details.type || "unknown"}): ${details.reason || "unknown"}`,
        "error",
      );
    });
  } catch {}
}

function traceDesktopOperation(name, op, attributes, fn) {
  if (!initialized || !sdk || typeof sdk.startSpan !== "function") {
    return fn();
  }
  const safeAttrs = {};
  if (attributes && typeof attributes === "object") {
    for (const [k, v] of Object.entries(attributes)) {
      if (v !== undefined && v !== null && !SENSITIVE_KEY_PATTERN.test(k)) {
        safeAttrs[k] = typeof v === "string" ? sanitizeString(v) : v;
      }
    }
  }
  return sdk.startSpan(
    {
      name,
      op,
      attributes: safeAttrs,
    },
    () => fn(),
  );
}

async function flushSentry(timeoutMs = 2000) {
  if (!initialized || !sdk || typeof sdk.flush !== "function") return true;
  try {
    return await sdk.flush(timeoutMs);
  } catch {
    return false;
  }
}

function isSentryEnabled() {
  return initialized;
}

function getSentryEnvironment() {
  return currentEnvironment;
}

module.exports = {
  DEFAULT_SENTRY_DSN,
  initMainSentry,
  resolveSentryConfig,
  sanitizeString,
  sanitizeValue,
  sanitizeEvent,
  sanitizeBreadcrumb,
  shouldIgnoreEvent,
  allowByRateLimit,
  setUser,
  clearUser,
  addDiagnosticBreadcrumb,
  captureDesktopException,
  captureRendererGone,
  captureChildProcessGone,
  traceDesktopOperation,
  flushSentry,
  isSentryEnabled,
  getSentryEnvironment,
};
