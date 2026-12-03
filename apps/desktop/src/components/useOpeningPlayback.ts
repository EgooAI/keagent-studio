import { useEffect, useRef, useState, type RefObject } from "react";

export function useOpeningPlayback(
  player: RefObject<HTMLVideoElement | null>,
  url?: string,
) {
  const [failure, setFailure] = useState<{
    url: string;
    id?: string;
    noFrame: boolean;
  }>();
  const generation = useRef(0);
  useEffect(() => {
    const video = player.current;
    if (!video || !url) return;
    const attempt = ++generation.current,
      operationId = crypto.randomUUID();
    let hasFrame = false,
      failed = false,
      frame = 0,
      startTime = video.currentTime;
    setFailure(undefined);
    const record = (reason: string) =>
      window.desktop
        ?.request("diagnostics.opening-preview", [
          { ref: url.split("?")[0], reason, operationId },
        ])
        .catch(() => undefined);
    function fault(reason: string) {
      if (failed) return;
      failed = true;
      const state = { url: url!, noFrame: reason === "no_frame" };
      setFailure(state);
      void Promise.resolve(record(reason)).then((id) => {
        if (attempt === generation.current && failed && typeof id === "string")
          setFailure({ ...state, id });
      });
    }
    const firstFrame = () => {
      if (hasFrame) return;
      hasFrame = true;
      failed = false;
      setFailure(undefined);
      void record("frame");
    };
    const start = () => {
      startTime = video.currentTime;
    };
    const progress = () => {
      if (hasFrame || video.paused || video.seeking || document.hidden) return;
      if (
        !video.requestVideoFrameCallback &&
        video.getVideoPlaybackQuality?.().totalVideoFrames > 0
      )
        firstFrame();
      else if (video.currentTime - startTime >= 1) fault("no_frame");
    };
    const error = () => {
      const code = video.error?.code;
      if (code !== 1)
        fault(
          code === 2
            ? "network"
            : code === 3
              ? "decode"
              : code === 4
                ? "unsupported"
                : "unavailable",
        );
    };
    void record("started");
    if (video.requestVideoFrameCallback)
      frame = video.requestVideoFrameCallback(firstFrame);
    video.addEventListener("playing", start);
    video.addEventListener("seeked", start);
    video.addEventListener("timeupdate", progress);
    video.addEventListener("error", error);
    if (video.error) error();
    return () => {
      generation.current++;
      if (frame) video.cancelVideoFrameCallback(frame);
      video.removeEventListener("playing", start);
      video.removeEventListener("seeked", start);
      video.removeEventListener("timeupdate", progress);
      video.removeEventListener("error", error);
    };
  }, [player, url]);
  return failure?.url === url ? failure : undefined;
}
