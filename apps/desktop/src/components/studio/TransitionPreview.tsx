import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { request } from "../panoramaClient";
import { usePreviewPlayback } from "../MediaPreview";
import {
  playExclusiveAudio,
  releaseAudio,
  reserveAudioPlayback,
} from "../MusicLibrary";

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

export type TransitionPreviewProps = PreviewInput & {
  disabled: boolean;
  hasOpening?: boolean;
  voiceVolume?: number;
  musicTrackId?: string;
  musicVolume?: number;
  musicDucking?: boolean;
};

type Preview = { url: string; rate: number };

export function TransitionPreview(props: TransitionPreviewProps) {
  // Discard any pending playback when the draft, text, voice or mix changes.
  return (
    <TransitionPlayer
      key={JSON.stringify({ ...props, disabled: undefined })}
      {...props}
    />
  );
}

function TransitionPlayer({
  disabled,
  hasOpening = true,
  voiceVolume = 100,
  musicTrackId,
  musicVolume = 0,
  musicDucking = true,
  ...input
}: TransitionPreviewProps) {
  const [result, setResult] = useState<Preview>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const active = useRef(false);
  const shouldPlay = useRef<() => boolean>(() => false);
  const preview = usePreviewPlayback("audio", result?.url);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useEffect(() => {
    const el = audio.current;
    return () => releaseAudio(el);
  }, [preview.url]);

  async function play(el: HTMLAudioElement) {
    try {
      await el.play();
    } catch (e) {
      if (active.current && (e as Error).name !== "AbortError") {
        setError("试听已准备好，请点击播放器的播放按钮。");
      }
    }
  }

  async function listen() {
    setError("");
    shouldPlay.current = reserveAudioPlayback();
    if (result && audio.current) {
      if (preview.message || audio.current.error) preview.retry();
      else {
        audio.current.currentTime = 0;
        await play(audio.current);
      }
      return;
    }
    setLoading(true);
    try {
      const mix = musicTrackId
        ? { id: musicTrackId, volume: musicVolume, ducking: musicDucking }
        : null;
      const rendered = await request<Preview>("preview-opening-transition", {
        ...input,
        voiceVolume,
        backgroundMusic: mix,
      });
      if (active.current) setResult(rendered);
    } catch (e) {
      if (active.current)
        setError(e instanceof Error ? e.message : "试听失败，请重试。");
    } finally {
      if (active.current) setLoading(false);
    }
  }

  return (
    <div className="transition-preview-box">
      <div className="transition-preview-controls">
        <Button
          loading={loading}
          disabled={disabled}
          onClick={() => void listen()}
        >
          {preview.message
            ? "重试试听"
            : result
              ? "再听一次"
              : !("draftId" in input)
                ? "试听开场衔接"
                : hasOpening
                  ? "试听衔接"
                  : "试听配音与配乐"}
        </Button>
        <small className="muted">
          {musicTrackId && musicVolume > 0
            ? `人声 ${voiceVolume}% + 背景乐 ${musicVolume}%`
            : `AI 配音 ${voiceVolume}%`}
        </small>
      </div>
      {result && (
        <div className="transition-preview-player">
          <audio
            key={preview.attempt}
            preload="auto"
            controls
            ref={audio}
            src={preview.url}
            aria-label={hasOpening ? "开场与配音衔接试听" : "口播与配乐试听"}
            onLoadedData={(e) => {
              if (shouldPlay.current()) {
                shouldPlay.current = () => false;
                void play(e.currentTarget);
              }
            }}
            onPlay={(e) => {
              setError("");
              playExclusiveAudio(e.currentTarget);
            }}
            onError={(e) => void preview.failed(e.currentTarget.error?.code)}
          />
          {hasOpening && (
            <small className="muted">
              本次合成倍率 {result.rate.toFixed(2)}×
            </small>
          )}
        </div>
      )}
      {(preview.message || error) && (
        <small role="alert">{preview.message || error}</small>
      )}
    </div>
  );
}
