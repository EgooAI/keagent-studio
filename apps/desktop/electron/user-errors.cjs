const IPC_PREFIX = /^Error invoking remote method '[^']+':\s*/i;
const JS_ERROR_PREFIX =
  /^(?:Error|TypeError|RangeError|SyntaxError|DOMException):\s*/i;

function stripIpcPrefix(value) {
  let text = String(value ?? "").trim();
  while (IPC_PREFIX.test(text)) {
    text = text.replace(IPC_PREFIX, "").trim();
  }
  text = text.replace(JS_ERROR_PREFIX, "").trim();
  return text;
}

function attachErrorMeta(error, meta = {}) {
  if (!error || typeof error !== "object") return error;
  if (meta.code !== undefined && error.code === undefined)
    error.code = meta.code;
  if (meta.status !== undefined && error.status === undefined)
    error.status = meta.status;
  if (meta.technicalDetail !== undefined)
    error.technicalDetail = String(meta.technicalDetail);
  if (meta.diagnosticDetail !== undefined)
    error.diagnosticDetail = String(meta.diagnosticDetail);
  if (meta.cause !== undefined && error.cause === undefined)
    error.cause = meta.cause;
  return error;
}

function mapHttpStatus(status, isAi = false) {
  const code = Number(status);
  if (code === 429) return "当前使用人数较多，请稍后重试";
  if (code === 401 || code === 403)
    return isAi
      ? "云端智能服务暂不可用，请联系管理员处理"
      : "当前服务暂无访问权限，请联系管理员处理";
  if (code === 408 || code === 504)
    return "请求处理超时，网络较慢或服务繁忙，请稍后重试";
  if (code >= 500) return "云端服务暂时繁忙，请稍后重试";
  return isAi ? "云端智能服务暂时异常，请稍后重试" : "服务请求失败，请稍后重试";
}

function hasChinese(text) {
  return /[\u4e00-\u9fff]/.test(text);
}

function formatUserError(error, fallback = "操作失败，请稍后重试") {
  if (!error) return fallback;
  const rawMessage = stripIpcPrefix(
    typeof error === "string" ? error : error.message || "",
  );
  const code = typeof error === "object" ? error.code : undefined;
  const name = typeof error === "object" ? error.name : undefined;
  const causeCode =
    typeof error === "object" && error.cause && typeof error.cause === "object"
      ? error.cause.code
      : undefined;
  const effectiveCode = code || causeCode;

  if (effectiveCode === "VR_IMPORT_IN_PROGRESS")
    return rawMessage && hasChinese(rawMessage)
      ? rawMessage
      : "该房源的 VR 全景图正在获取中，请等待获取完成后再操作";
  if (effectiveCode === "PROVIDER_TIMEOUT")
    return "云端智能服务响应超时，请稍后重试";
  if (effectiveCode === "ENOSPC") return "电脑磁盘空间不足，请清理空间后重试";
  if (effectiveCode === "EACCES" || effectiveCode === "EPERM")
    return "无法访问本地文件或目录，请检查电脑权限后重试";
  if (effectiveCode === "EBUSY")
    return "文件正在被其他程序占用，请关闭相关程序后重试";
  if (effectiveCode === "ENOENT")
    return "本地素材或视频文件已移动或缺失，请重新获取素材或重试";
  if (
    ["ETIMEDOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"].includes(
      effectiveCode,
    )
  )
    return "请求处理超时，网络较慢或服务繁忙，请稍后重试";
  if (
    [
      "ECONNREFUSED",
      "ENOTFOUND",
      "ECONNRESET",
      "EAI_AGAIN",
      "ENETUNREACH",
      "EHOSTUNREACH",
      "ERR_NETWORK",
      "UND_ERR_CONNECT_TIMEOUT",
      "UND_ERR_SOCKET",
    ].includes(effectiveCode)
  )
    return "网络连接异常，请检查网络后重试";

  if (name === "TimeoutError")
    return "请求处理超时，网络较慢或服务繁忙，请稍后重试";
  if (name === "AbortError") return "操作已取消或等待超时，请重试";

  if (!rawMessage) return fallback;

  if (/ENOSPC|No space left on device|磁盘空间不足/i.test(rawMessage))
    return "电脑磁盘空间不足，请清理空间后重试";
  if (/ENOENT\b|no such file or directory/i.test(rawMessage))
    return "本地素材或视频文件已移动或缺失，请重新获取素材或重试";
  if (/\b(?:EACCES|EPERM)\b|permission denied/i.test(rawMessage))
    return "无法访问本地文件或目录，请检查电脑权限后重试";
  if (/\bEBUSY\b|resource busy or locked/i.test(rawMessage))
    return "文件正在被其他程序占用，请关闭相关程序后重试";

  if (
    /The operation was aborted due to timeout|context deadline exceeded|timed out|\bETIMEDOUT\b/i.test(
      rawMessage,
    )
  )
    return "请求处理超时，网络较慢或服务繁忙，请稍后重试";
  if (
    /fetch failed|Failed to fetch|NetworkError|Load failed|socket hang up|\b(?:ECONNREFUSED|ENOTFOUND|ECONNRESET|EAI_AGAIN)\b/i.test(
      rawMessage,
    )
  )
    return "网络连接异常，请检查网络后重试";

  if (/Invalid email or password|Invalid password/i.test(rawMessage))
    return "账号或密码错误，请核对后重试";
  if (/Too many requests/i.test(rawMessage)) return "操作过于频繁，请稍后再试";
  if (/User not found|Account not found/i.test(rawMessage))
    return "账号不存在，请核对后重试";
  if (/Invalid string: must match pattern/i.test(rawMessage))
    return "输入格式不正确，请核对后重试";

  if (
    /BEIKE_CLI_PATH|BEIKE_MCP_API_KEY|BEIKE_ACCESS_TOKEN|VITE_API_MODE/i.test(
      rawMessage,
    )
  )
    return "贝壳找房功能暂未开通，请联系管理员处理";
  if (/Access Token/i.test(rawMessage)) return "登录状态已失效，请重新登录";
  if (/制作侧本机文件解析器/.test(rawMessage))
    return "本地视频预览与发布组件尚未就绪，请稍候或重启温度家";
  if (/ffprobe|无法验证视频/i.test(rawMessage))
    return "无法读取该视频文件，请确认文件完整未损坏";
  if (/ffmpeg|空间镜头编码失败/i.test(rawMessage))
    return "视频处理失败，请稍后重试；如多次失败请检查素材是否完整或重装温度家";

  const httpMatch = rawMessage.match(
    /(?:供应商|AI\s*服务|百炼|口播)[^0-9]*HTTP\s*(\d{3})/i,
  );
  if (httpMatch) return mapHttpStatus(httpMatch[1], true);
  if (/OSS\s*(?:上传|下载|文件)/i.test(rawMessage))
    return "云端素材同步失败，请检查网络后重试";

  if (
    /SQLSTATE|\bpgx\b|\bpq:|syntax error at or near|duplicate key value|violates (?:foreign key|unique|check) constraint/i.test(
      rawMessage,
    )
  )
    return "服务暂时出现异常，请稍后重试";

  if (
    /<html|<!doctype|<head|<body|^\s*\{[\s\S]*\}\s*$/i.test(rawMessage) ||
    rawMessage.includes("\n    at ")
  )
    return fallback;

  if (!hasChinese(rawMessage)) {
    return fallback;
  }

  return rawMessage.length > 260 ? rawMessage.slice(0, 260) + "…" : rawMessage;
}

function toUserError(error, fallback = "操作失败，请稍后重试") {
  const message = formatUserError(error, fallback);
  const next = new Error(message);
  if (error && typeof error === "object") {
    if (error.code !== undefined) next.code = error.code;
    if (error.status !== undefined) next.status = error.status;
    if (error.technicalDetail || error.message)
      next.technicalDetail = String(error.technicalDetail || error.message);
    if (error.diagnosticDetail) next.diagnosticDetail = error.diagnosticDetail;
    next.cause = error;
  }
  return next;
}

module.exports = {
  stripIpcPrefix,
  attachErrorMeta,
  formatUserError,
  toUserError,
};
