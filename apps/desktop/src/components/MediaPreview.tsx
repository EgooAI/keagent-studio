import { useEffect, useRef, useState, type ImgHTMLAttributes } from "react";

type PreviewKind = "shot" | "image" | "video" | "audio" | "voice";
type Reason =
  "missing" | "access" | "session" | "decode" | "network" | "unavailable";
const localMedia = /^keagent:\/\/(media|douyin)\//;

export function thumbnailURL(src?: string) {
  return src?.replace(
    /^(keagent:\/\/media\/[a-f\d]+\/)assets\/(?=[a-f\d]{64}\.(?:png|jpg)$)/,
    "$1thumbnail/",
  );
}

export function reportPreview(kind: PreviewKind, reason: Reason, ref: string) {
  void window.desktop
    ?.request("diagnostics.preview", [{ kind, reason, ref: ref.split("?")[0] }])
    .catch(() => {});
}

function explanation(reason: Reason, kind: PreviewKind) {
  if (reason === "session") return "登录已失效，请重新登录后再预览。";
  if (reason === "access")
    return "当前账号无法读取此素材，请检查账号和文件权限。";
  if (reason === "missing") return "本机缺少这个文件，请恢复素材后重试。";
  if (reason === "network") return "素材暂时无法读取，请稍后重试。";
  if (reason === "decode")
    return kind === "image" || kind === "shot"
      ? "图片无法完整解码，请检查或替换原图。"
      : kind === "video"
        ? "视频无法解码，请检查成片文件。"
        : "音频无法解码，请检查音频文件。";
  return "预览暂时不可用，请重试。";
}

export function usePreviewPlayback(kind: PreviewKind, src?: string, ref = src) {
  const [latest, setLatest] = useState<{ src?: string; count: number }>();
  const attempt = latest?.src === src ? (latest?.count ?? 0) : 0;
  const [failure, setFailure] = useState<{ src?: string; reason: Reason }>();
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [src],
  );
  function retry() {
    sequence.current++;
    setFailure(undefined);
    setLatest({ src, count: attempt + 1 });
  }
  async function failed(code?: number) {
    if (code === 1 || !src) return;
    const current = ++sequence.current;
    let reason: Reason = code === 2 ? "network" : "decode";
    if (localMedia.test(src)) {
      try {
        const { status } = await fetch(src, {
          method: "HEAD",
          cache: "no-store",
          signal: AbortSignal.timeout(3500),
        });
        if (status === 401) reason = "session";
        else if (status === 403) reason = "access";
        else if (status === 404) reason = "missing";
        else if (status === 422) reason = "decode";
        else if (status >= 500) reason = "network";
        else if (status !== 200) reason = "unavailable";
      } catch {
        reason = "network";
      }
    } else if (/^https?:/.test(src) && !code) reason = "unavailable";
    if (current !== sequence.current) return;
    setFailure({ src, reason });
    reportPreview(kind, reason, ref || src);
  }
  const url =
    attempt && src && localMedia.test(src)
      ? src + (src.includes("?") ? "&" : "?") + "retry=" + attempt
      : src;
  return {
    url,
    attempt,
    retry,
    failed,
    message:
      failure && failure.src === src ? explanation(failure.reason, kind) : "",
  };
}

export function PreviewImage({
  src,
  alt,
  showPosterOrigin,
  onLoad,
  ...rest
}: ImgHTMLAttributes<HTMLImageElement> & { showPosterOrigin?: boolean }) {
  const preview = usePreviewPlayback("image", thumbnailURL(src));
  const [framePoster, setFramePoster] = useState<string>();
  if (preview.message)
    return (
      <span className="media-preview-feedback" role="status">
        {preview.message}{" "}
        <button type="button" onClick={preview.retry}>
          重试图片
        </button>
      </span>
    );
  return (
    <>
      <img
        {...rest}
        alt={alt}
        key={preview.attempt}
        src={preview.url}
        onLoad={(event) => {
          onLoad?.(event);
          if (showPosterOrigin && preview.url && localMedia.test(preview.url)) {
            const url = preview.url;
            void fetch(url, {
              method: "HEAD",
              signal: AbortSignal.timeout(3500),
            })
              .then((response) =>
                setFramePoster(
                  response.headers.get("X-Preview-Poster") === "video-frame"
                    ? url
                    : undefined,
                ),
              )
              .catch(() => {});
          }
        }}
        onError={() => void preview.failed()}
      />
      {showPosterOrigin && framePoster && framePoster === preview.url && (
        <small className="film-cover-caption">
          原封面暂时不可用，当前显示成片首帧。
        </small>
      )}
    </>
  );
}

export function PreviewVideo({
  src,
  poster,
  className,
  onPlaybackChange,
  onRetry,
}: {
  src?: string;
  poster?: string;
  className?: string;
  onPlaybackChange?: (playing: boolean) => void;
  onRetry?: () => void;
}) {
  const preview = usePreviewPlayback("video", src);
  if (preview.message)
    return (
      <div className="media-preview-feedback" role="status">
        <span>{preview.message}</span>
        <button type="button" onClick={onRetry ?? preview.retry}>
          重新加载预览
        </button>
      </div>
    );
  return (
    <video
      key={preview.attempt}
      className={className}
      aria-label="成片预览"
      src={preview.url}
      poster={poster || undefined}
      controls
      preload="metadata"
      onLoadedData={() => onPlaybackChange?.(true)}
      onError={(event) => {
        const code = event.currentTarget.error?.code;
        if (code !== 1) onPlaybackChange?.(false);
        void preview.failed(code);
      }}
    />
  );
}
