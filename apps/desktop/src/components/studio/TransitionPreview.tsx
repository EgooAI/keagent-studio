import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { request } from "../panoramaClient";
import { usePreviewPlayback } from "../MediaPreview";
import { playExclusiveAudio, releaseAudio } from "../MusicLibrary";
type PreviewInput =
  | {
      id: string;
      voiceId: string;
      preset: string;
      manualRate?: number;
    }
  | {
      draftId: string;
      revision: number;
      text: string;
      reviewRate?: number | "auto";
    };
export function TransitionPreview({
  disabled,
  ...input
}: PreviewInput & { disabled: boolean }) {
  const [result, setResult] = useState<{ url: string; rate: number }>();
  const [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const preview = usePreviewPlayback("audio", result?.url);
  useEffect(() => {
    const el = audio.current;
    return () => releaseAudio(el);
  }, [result, preview.attempt]);
  async function listen() {
    setError("");
    setLoading(true);
    try {
      if (result && audio.current) {
        if (audio.current.error || preview.message) {
          preview.retry();
          return;
        }
        audio.current.currentTime = 0;
        await audio.current.play();
      } else setResult(await request("preview-opening-transition", input));
    } catch (e) {
      setError(e instanceof Error ? e.message : "试听失败");
    } finally {
      setLoading(false);
    }
  }
  return (
    <div>
      <Button
        loading={loading}
        disabled={disabled}
        onClick={() => void listen()}
      >
        {"draftId" in input
          ? preview.message
            ? "重试试听"
            : result
              ? "再听一次"
              : "试听衔接"
          : "试听开场衔接"}
      </Button>
      {result && (
        <>
          <audio
            key={preview.attempt}
            ref={audio}
            aria-label="开场与配音衔接试听"
            controls
            autoPlay
            src={preview.url}
            onError={(event) =>
              void preview.failed(event.currentTarget.error?.code)
            }
            onPlay={(e) => playExclusiveAudio(e.currentTarget)}
          />
          <small>本次合成倍率 {result.rate.toFixed(2)}×</small>
        </>
      )}
      {(preview.message || error) && (
        <small role="alert">{preview.message || error}</small>
      )}
    </div>
  );
}
