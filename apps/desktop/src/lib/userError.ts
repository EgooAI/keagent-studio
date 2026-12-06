const IPC_PREFIX = /^Error invoking remote method '[^']+':\s*/i;
const JS_ERROR_PREFIX =
  /^(?:Error|TypeError|RangeError|SyntaxError|DOMException):\s*/i;

export function stripIpcPrefix(value: unknown): string {
  let text = String(value ?? "").trim();
  while (IPC_PREFIX.test(text)) {
    text = text.replace(IPC_PREFIX, "").trim();
  }
  text = text.replace(JS_ERROR_PREFIX, "").trim();
  return text;
}

export function formatClientError(
  error: unknown,
  fallback = "操作失败，请稍后重试",
): string {
  if (!error) return fallback;
  const err =
    typeof error === "object" && error !== null
      ? (error as {
          message?: unknown;
          name?: string;
          code?: string;
          status?: number;
        })
      : undefined;
  const raw = stripIpcPrefix(
    typeof error === "string" ? error : (err?.message ?? ""),
  );
  const name = err?.name || "";
  const code = err?.code || "";

  if (code === "VR_IMPORT_IN_PROGRESS")
    return raw || "该房源的 VR 全景图正在获取中，请等待获取完成后再操作";
  if (code === "PROVIDER_TIMEOUT" || name === "TimeoutError")
    return "请求处理超时，网络较慢或服务繁忙，请稍后重试";
  if (name === "AbortError") return "操作已取消或等待超时，请重试";
  if (name === "NotFoundError" && /device|microphone|audio/i.test(raw))
    return "未检测到麦克风，请检查设备连接或直接上传本地录音文件";
  if (name === "NotAllowedError" || name === "PermissionDeniedError")
    return "尚未授予麦克风权限，请在系统设置中允许访问后重试";
  if (name === "EncodingError" || /unable to decode audio/i.test(raw))
    return "无法识别这段录音文件，请换用常见的 MP3、WAV 或 M4A 录音重试";
  if (/source image could not be decoded/i.test(raw))
    return "全景画面加载失败（可能素材仍在下载中），请稍后重试";
  if (
    /fetch failed|Failed to fetch|NetworkError|Load failed|ECONNREFUSED|ENOTFOUND|ECONNRESET/i.test(
      raw,
    )
  )
    return "网络连接异常，请检查网络后重试";
  if (/The operation was aborted due to timeout|timed out/i.test(raw))
    return "请求处理超时，网络较慢或服务繁忙，请稍后重试";
  if (/Invalid email or password|Invalid password/i.test(raw))
    return "账号或密码错误，请核对后重试";
  if (/Too many requests/i.test(raw)) return "操作过于频繁，请稍后再试";
  if (/Invalid string: must match pattern/i.test(raw))
    return "输入格式不正确，请核对后重试";
  if (/Access Token/i.test(raw)) return "登录状态已失效，请重新登录";
  if (/ffmpeg|ffprobe/i.test(raw))
    return "视频处理失败，请稍后重试；如多次失败请检查素材是否完整或重装温度家";
  if (/ENOENT\b|no such file/i.test(raw))
    return "本地素材或视频文件已移动或缺失，请重新获取素材或重试";
  if (/ENOSPC\b|No space left/i.test(raw))
    return "电脑磁盘空间不足，请清理空间后重试";
  if (/制作侧本机文件解析器/.test(raw))
    return "本地视频预览与发布组件尚未就绪，请稍候或重启温度家";
  if (!raw || !/[\u4e00-\u9fff]/.test(raw)) return fallback;
  return raw;
}
