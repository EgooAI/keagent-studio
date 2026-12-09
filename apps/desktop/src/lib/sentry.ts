import * as Sentry from "@sentry/electron/renderer";

declare global {
  interface Window {
    __SENTRY_IPC__?: Record<string, unknown>;
    __KEAGENT_SENTRY__?: {
      enabled?: boolean;
      tracesSampleRate?: number;
    };
  }
}

const SENSITIVE_KEY_PATTERN =
  /(?:pass(?:word)?|token|secret|cookie|authorization|auth|apikey|api_key|session|phone|mobile|credential)/i;

function sanitizeText(value: string): string {
  return value
    .replace(
      /([A-Za-z]:\\Users\\)([^\s\\/:*?"<>|\r\n]+)((?:\\[^\s\\/:*?"<>|\r\n]+)*)/g,
      (_m, prefix: string, _user: string, rest: string) => {
        if (!rest) return `${prefix}<user>`;
        const ext = rest.match(/(\.[A-Za-z0-9]{1,8})$/)?.[1];
        return `${prefix}<user>${ext ? `\\<file>${ext}` : "\\<path>"}`;
      },
    )
    .replace(
      /(\/(?:Users|home)\/)([^/\s:"']+)((?:\/[^/\s:"']+)*)/g,
      (_m, prefix: string, _user: string, rest: string) => {
        if (!rest) return `${prefix}<user>`;
        const ext = rest.match(/(\.[A-Za-z0-9]{1,8})$/)?.[1];
        return `${prefix}<user>${ext ? `/<file>${ext}` : "/<path>"}`;
      },
    )
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[Filtered]")
    .replace(/(https?:\/\/[^\s?#]+)\?[^\s#)"']+/gi, "$1?[Filtered]")
    .replace(/(?<!\d)1[3-9]\d{9}(?!\d)/g, "[FilteredPhone]");
}

let rendererSentryReady = false;

export function initRendererSentry(): boolean {
  if (rendererSentryReady) return true;
  if (typeof window === "undefined") return false;
  const bridge = window.__SENTRY_IPC__;
  const runtime = window.__KEAGENT_SENTRY__;
  if (!bridge || runtime?.enabled !== true) return false;

  const tracesSampleRate =
    typeof runtime.tracesSampleRate === "number" &&
    Number.isFinite(runtime.tracesSampleRate) &&
    runtime.tracesSampleRate >= 0 &&
    runtime.tracesSampleRate <= 1
      ? runtime.tracesSampleRate
      : 0.08;

  try {
    Sentry.init({
      integrations: [Sentry.browserTracingIntegration()],
      tracesSampleRate,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
      },
      beforeBreadcrumb(crumb) {
        if (!crumb || crumb.category === "ui.input") return null;
        if (typeof crumb.message === "string") {
          crumb.message = sanitizeText(crumb.message);
        }
        if (crumb.data && typeof crumb.data === "object") {
          const clean: Record<string, unknown> = {};
          for (const [key, val] of Object.entries(crumb.data)) {
            if (SENSITIVE_KEY_PATTERN.test(key)) {
              clean[key] = "[Filtered]";
            } else if (typeof val === "string") {
              clean[key] = sanitizeText(val);
            } else {
              clean[key] = val;
            }
          }
          crumb.data = clean;
        }
        return crumb;
      },
    });
    rendererSentryReady = true;
    return true;
  } catch {
    return false;
  }
}

const reportedErrors = new WeakSet<object>();

function sanitizeRouteTag(hash: string): string {
  const pathOnly = (hash || "/").replace(/^#/, "").split("?")[0] || "/";
  return pathOnly
    .replace(
      /\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi,
      "/:uuid",
    )
    .replace(/\/[0-9a-f]{24,}/gi, "/:id")
    .replace(/\/\d{4,}/g, "/:id");
}

export function captureReactBoundaryError(
  error: unknown,
  componentStack?: string | null,
  source: "react-boundary" | "router-error" = "react-boundary",
): void {
  if (!rendererSentryReady || !error) return;
  if (typeof error === "object" && reportedErrors.has(error)) return;
  const normalized = error instanceof Error ? error : new Error(String(error));
  if (typeof error === "object") reportedErrors.add(error);
  reportedErrors.add(normalized);
  try {
    Sentry.withScope((scope) => {
      scope.setLevel("error");
      scope.setTag("component", source);
      scope.setTag("route", sanitizeRouteTag(window.location.hash));
      if (componentStack) {
        scope.setContext("react", {
          componentStack: sanitizeText(componentStack).slice(0, 4000),
        });
      }
      Sentry.captureException(normalized);
    });
  } catch {
    // Never break the recovery boundary UI.
  }
}
