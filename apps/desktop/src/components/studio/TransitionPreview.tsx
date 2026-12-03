import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { request } from "../panoramaClient";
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
  useEffect(() => {
    const el = audio.current;
    return () => releaseAudio(el);
  }, [result]);
  async function listen() {
    setError("");
    setLoading(true);
    try {
      if (result && audio.current) {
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
          ? result
            ? "再听一次"
            : "试听衔接"
          : "试听开场衔接"}
      </Button>
      {result && (
        <>
          <audio
            ref={audio}
            aria-label="开场与配音衔接试听"
            controls
            autoPlay
            src={result.url}
            onPlay={(e) => playExclusiveAudio(e.currentTarget)}
          />
          <small>本次合成倍率 {result.rate.toFixed(2)}×</small>
        </>
      )}
      {error && <small role="alert">{error}</small>}
    </div>
  );
}
