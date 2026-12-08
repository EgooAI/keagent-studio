export interface SessionUser {
  userId: string;
  sessionId: string;
  name: string;
  email: string;
  role: string;
}

export class ServiceRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ServiceRequestError";
  }
}
export interface DesktopUpdateState {
  phase:
    | "unavailable"
    | "idle"
    | "checking"
    | "current"
    | "downloading"
    | "ready"
    | "closing"
    | "error";
  version: string;
  nextVersion?: string;
  releaseNotes?: string;
  failureReason?: string;
  percent: number;
  busy: boolean;
}
declare global {
  interface Window {
    desktop?: {
      readonly events?: {
        readonly subscribe: (
          listener: (payload: { topics: string[] }) => void,
        ) => () => void;
      };
      setTheme?(mode: "light" | "dark"): Promise<void>;
      openExternal?(url: string): Promise<void>;
      importMedia?: (
        method: string,
        files: File[],
        input?: unknown,
      ) => Promise<unknown>;
      artifactMedia?: {
        request(method: string, input?: unknown): Promise<unknown>;
      };
      publishing?: {
        request(method: string, input?: unknown): Promise<unknown>;
        subscribe(listener: () => void): () => void;
      };
      updates?: {
        request(
          action: "state" | "check" | "install",
        ): Promise<DesktopUpdateState>;
        subscribe(listener: () => void): () => void;
      };
      platform: string;
      mode: string;
      request: (method: string, args?: unknown[]) => Promise<unknown>;
    };
  }
}
function serviceBaseURL(value: string) {
  const base = value.replace(/\/$/, "");
  if (!base || (base.startsWith("/") && !base.startsWith("//"))) return base;
  const url = new URL(base);
  if (
    url.username ||
    url.password ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Error("服务连接地址配置不安全，请联系管理员处理（需使用 HTTPS）");
  return base;
}
export const authBaseURL = serviceBaseURL(
  import.meta.env?.VITE_AUTH_API_URL || "",
);
const businessBaseURL = serviceBaseURL(
  import.meta.env?.VITE_GO_API_URL || "http://127.0.0.1:18081",
);
let accessToken = "";
let accessExpires = 0;
let tokenRequest: Promise<string> | undefined;
let identityGeneration = 0;

export function clearAccessToken() {
  identityGeneration++;
  accessToken = "";
  accessExpires = 0;
  tokenRequest = undefined;
}

async function getAccessToken(): Promise<string> {
  if (accessToken && Date.now() < accessExpires) return accessToken;
  if (tokenRequest) return tokenRequest;
  const generation = identityGeneration;
  const pending = serviceRequest<{ token: string }>("/api/auth/token").then(
    (data) => {
      if (generation !== identityGeneration)
        throw new Error("登录状态已变更，请重新登录");
      if (typeof data.token !== "string" || !data.token)
        throw new Error("登录状态已失效，请重新登录");
      accessToken = data.token;
      // Renew 30 seconds before the SDK's five-minute token lifetime.
      accessExpires = Date.now() + 270000;
      return accessToken;
    },
  );
  tokenRequest = pending;
  try {
    return await pending;
  } finally {
    if (tokenRequest === pending) tokenRequest = undefined;
  }
}

export const insufficientCreditsEvent = "keagent:insufficient-credits";

function notifyInsufficientCredits(code?: string) {
  if (code === "CREDITS_INSUFFICIENT")
    window.dispatchEvent(new Event(insufficientCreditsEvent));
}

function notifyInsufficientCreditsFromResponse(status: number, data: unknown) {
  if (status === 402)
    notifyInsufficientCredits(
      (data as { error?: { code?: string } })?.error?.code,
    );
}

export async function serviceRequest<T>(
  path: string,
  body?: unknown,
  method: "GET" | "POST" | "PUT" = body === undefined ? "GET" : "POST",
  responseType: "json" | "blob" = "json",
): Promise<T> {
  if (!path.startsWith("/v1/") && !path.startsWith("/api/"))
    throw new Error("无效的服务路径");
  const business = path.startsWith("/v1/");
  const multipart = typeof FormData !== "undefined" && body instanceof FormData;
  const generation = identityGeneration;
  const send = async (token: string) => {
    try {
      return await fetch((business ? businessBaseURL : authBaseURL) + path, {
        method,
        credentials: business ? "omit" : "include",
        headers: {
          ...(body === undefined || multipart
            ? {}
            : { "Content-Type": "application/json" }),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body:
          body === undefined
            ? undefined
            : multipart
              ? body
              : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(
          [
            "/v1/panorama/script-vision",
            "/v1/panorama/script-narration",
            "/v1/panorama/opening-asr",
            "/v1/voices/create",
            "/v1/admin/ai-config/test",
            "/v1/admin/ai-config/verify-enable",
          ].includes(path)
            ? 310000
            : multipart || responseType === "blob"
              ? 300000
              : 65000,
        ),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError")
        throw new ServiceRequestError(
          "请求处理超时，网络较慢或服务繁忙，请稍后重试",
          0,
          "NETWORK_TIMEOUT",
        );
      if (error instanceof Error && error.name === "AbortError")
        throw new ServiceRequestError(
          "操作已取消，请重试",
          0,
          "REQUEST_ABORTED",
        );
      throw new ServiceRequestError(
        "网络连接异常，请检查网络后重试",
        0,
        "NETWORK_ERROR",
      );
    }
  };
  const token = business ? await getAccessToken() : "";
  if (generation !== identityGeneration) throw new Error("请重新登录");
  let response = await send(token);
  if (
    business &&
    response.status === 401 &&
    generation === identityGeneration
  ) {
    await response.body?.cancel();
    if (accessToken === token) accessToken = "";
    const next = await getAccessToken();
    if (generation !== identityGeneration) throw new Error("请重新登录");
    response = await send(next);
  }
  if (response.ok && responseType === "blob") {
    const data = await response.blob();
    if (generation !== identityGeneration) throw new Error("登录状态已变更");
    return data as T;
  }
  const data = await response.json().catch(() => {
    if (response.ok) throw new Error("服务返回无效数据");
    return {};
  });
  if (generation !== identityGeneration) throw new Error("请重新登录");
  if (!response.ok) {
    if (response.status === 401 && generation === identityGeneration) {
      clearAccessToken();
      window.dispatchEvent(new Event("keagent:unauthorized"));
    }
    notifyInsufficientCreditsFromResponse(response.status, data);
    if (data.error?.code === "ACCOUNT_EXPIRED")
      window.dispatchEvent(new Event("keagent:account-expired"));
    throw new ServiceRequestError(
      data.error?.message || data.message || "请求失败",
      response.status,
      data.error?.code,
    );
  }

  return data as T;
}
export async function authRequest<T>(
  method: string,
  args: unknown[] = [],
): Promise<T> {
  const userRoutes: Record<string, string> = {
    "announcements.list": "/v1/announcements",
    "announcements.read": "/v1/announcements/read",
    "announcements.popup": "/v1/announcements/popup",
    "credits.summary": "/v1/credits",
    "credits.pricing": "/v1/credits/pricing",
    "credits.usage": "/v1/credits/usage",
    "credits.activity": "/v1/credits/activity",
    "credits.packs": "/v1/credits/packs",
    "credits.redeem": "/v1/credits/redeem",
  };
  const exchangeRoutes: Record<string, string> = {
    "asset.register": "/v1/media-assets/register",
    "asset.get": "/v1/media-assets/get",
    "asset.availability": "/v1/media-assets/availability",
    "artifact.create": "/v1/artifacts/create",
    "artifact.get": "/v1/artifacts/get",
    "artifact.list": "/v1/artifacts/list",
    "artifact.review": "/v1/artifacts/review",
    "artifactHandoff.create": "/v1/artifact-handoffs/create",
    "artifactHandoff.get": "/v1/artifact-handoffs/get",
  };
  if (window.desktop?.request) {
    const reply = await window.desktop.request(method, args);
    if (
      (method === "session" ||
        method === "login" ||
        method.startsWith("phone.")) &&
      reply &&
      typeof reply === "object" &&
      "error" in reply
    ) {
      const error = reply.error as {
        message: string;
        status: number;
        code?: string;
      };
      throw new ServiceRequestError(error.message, error.status, error.code);
    }
    if (Object.hasOwn(userRoutes, method)) {
      // Credits IPC uses the same envelope as the exchange routes to keep the
      // business error code alive across the IPC boundary.
      const envelope = reply as {
        ok: boolean;
        data?: T;
        error?: { message: string; status: number; code?: string };
      };
      if (!envelope.ok) {
        notifyInsufficientCredits(envelope.error?.code);
        throw new ServiceRequestError(
          envelope.error?.message || "账户服务请求失败",
          envelope.error?.status || 0,
          envelope.error?.code,
        );
      }
      return envelope.data as T;
    }
    if (Object.hasOwn(exchangeRoutes, method)) {
      // New exchange IPC preserves HTTP status/code explicitly; Electron strips
      // custom properties from exceptions crossing the IPC boundary.
      const envelope = reply as {
        ok: boolean;
        data?: T;
        error?: { message: string; status: number; code?: string };
      };
      if (!envelope.ok)
        throw new ServiceRequestError(
          envelope.error?.message || "作品信息同步失败，请稍后重试",
          envelope.error?.status || 0,
          envelope.error?.code,
        );
      return envelope.data as T;
    }
    return reply as T;
  }
  if (Object.hasOwn(userRoutes, method))
    return serviceRequest<T>(
      userRoutes[method] +
        (method === "credits.usage" || method === "credits.activity"
          ? `?${new URLSearchParams(args[0] as Record<string, string>)}`
          : ""),
      method === "credits.redeem" ||
        method === "announcements.read" ||
        method === "announcements.popup"
        ? (args[0] ?? {})
        : undefined,
    );
  if (Object.hasOwn(exchangeRoutes, method))
    return serviceRequest<T>(exchangeRoutes[method], args[0] ?? {});
  if (
    [
      "voice.list",
      "voice.create",
      "voice.refresh",
      "voice.preview",
      "voice.preview-public",
      "voice.remove",
    ].includes(method)
  )
    return serviceRequest<T>(`/v1/voices/${method.slice(6)}`, args[0] ?? {});
  if (method === "session") return serviceRequest<T>("/v1/session");
  if (["phone.status", "phone.send", "phone.verify"].includes(method)) {
    const result = await serviceRequest<T>(
      "/api/auth/phone/" + method.slice(6),
      method === "phone.status" ? undefined : args[0],
    );
    if (
      method === "phone.verify" &&
      (args[0] as { purpose?: string })?.purpose === "password"
    )
      clearAccessToken();
    return result;
  }
  if (method === "login" || method === "logout" || method === "phone.login") {
    clearAccessToken();
    try {
      return await serviceRequest<T>(
        method === "phone.login"
          ? "/api/auth/phone/verify"
          : method === "login"
            ? "/api/auth/sign-in/email"
            : "/api/auth/sign-out",
        method === "logout" ? {} : args[0],
      );
    } finally {
      clearAccessToken();
    }
  }
  throw new Error("未知身份操作");
}
