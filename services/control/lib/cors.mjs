function localizeAuthMessage(message, code) {
  if (typeof message !== "string" || !message.trim()) return message;
  const trimmed = message.trim();
  const byCode = {
    INVALID_EMAIL_OR_PASSWORD: "手机号/邮箱或密码错误，请核对后重试",
    INVALID_PASSWORD: "密码错误，请核对后重试",
    PASSWORD_TOO_SHORT: "密码长度至少需要 8 位字符",
    PASSWORD_TOO_LONG: "密码长度不能超过 128 位字符",
    USER_ALREADY_EXISTS: "该账号已存在",
    USER_NOT_FOUND: "账号不存在，请核对后重试",
    TOO_MANY_REQUESTS: "操作过于频繁，请稍后再试",
    SESSION_EXPIRED: "登录状态已失效，请重新登录",
  };
  if (code && byCode[code]) return byCode[code];
  if (/Invalid email or password/i.test(trimmed))
    return "手机号/邮箱或密码错误，请核对后重试";
  if (/Invalid password/i.test(trimmed)) return "密码错误，请核对后重试";
  if (/Too many requests/i.test(trimmed)) return "操作过于频繁，请稍后再试";
  if (/Password too short/i.test(trimmed)) return "密码长度至少需要 8 位字符";
  if (/Password too long/i.test(trimmed)) return "密码长度不能超过 128 位字符";
  if (/User already exists/i.test(trimmed)) return "该账号已存在";
  if (/User not found/i.test(trimmed)) return "账号不存在，请核对后重试";
  if (/Invalid string: must match pattern/i.test(trimmed))
    return "输入格式不正确，请核对后重试";
  if (/Too small: expected string/i.test(trimmed))
    return "输入内容长度不足，请核对后重试";
  if (/Too big: expected string/i.test(trimmed))
    return "输入内容过长，请精简后重试";
  return message;
}

async function localizeErrorResponse(response) {
  if (response.ok) return response;
  const type = response.headers.get("content-type") || "";
  if (!type.includes("application/json")) return response;
  try {
    const body = await response.clone().json();
    let changed = false;
    if (body && typeof body === "object") {
      if (typeof body.message === "string") {
        const next = localizeAuthMessage(body.message, body.code);
        if (next !== body.message) {
          body.message = next;
          changed = true;
        }
      }
      if (
        body.error &&
        typeof body.error === "object" &&
        typeof body.error.message === "string"
      ) {
        const next = localizeAuthMessage(body.error.message, body.error.code);
        if (next !== body.error.message) {
          body.error.message = next;
          changed = true;
        }
      }
    }
    if (!changed) return response;
    const headers = new Headers(response.headers);
    headers.delete("content-length");
    return new Response(JSON.stringify(body), {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return response;
  }
}

export async function authResponse(request, handle) {
  const origin = request.headers.get("origin");
  const allowed = (
    process.env.TRUSTED_ORIGINS || "http://127.0.0.1:5174,http://127.0.0.1:5173"
  )
    .split(",")
    .map((value) => value.trim());
  const ownOrigin = new URL(
    process.env.BETTER_AUTH_URL || "http://127.0.0.1:18080",
  ).origin;
  if (origin && origin !== ownOrigin && !allowed.includes(origin))
    return Response.json(
      { error: { message: "请求来源无效" } },
      { status: 403 },
    );
  if (request.method === "OPTIONS") {
    const method = request.headers.get("access-control-request-method");
    const headers = (
      request.headers.get("access-control-request-headers") || ""
    ).split(",");
    if (
      !origin ||
      !["GET", "POST"].includes(method) ||
      headers.some(
        (header) =>
          !["", "content-type", "authorization"].includes(
            header.trim().toLowerCase(),
          ),
      )
    )
      return new Response(null, { status: 403 });
  }
  const rawResponse =
    request.method === "OPTIONS"
      ? new Response(null, { status: 204 })
      : await handle(request);
  const response = await localizeErrorResponse(rawResponse);
  response.headers.append("Vary", "Origin");
  response.headers.set("Cache-Control", "no-store");
  if (origin) {
    response.headers.set("Access-Control-Allow-Origin", origin);
    response.headers.set("Access-Control-Allow-Credentials", "true");
    response.headers.set("Access-Control-Allow-Methods", "GET, POST");
    response.headers.set(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization",
    );
  }
  return response;
}
