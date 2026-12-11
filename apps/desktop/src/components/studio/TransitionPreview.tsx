import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

type Preview = { url: string; rate: number; liveMix?: boolean };

function connectPreviewMixer(context: AudioContext, element: HTMLAudioElement) {
  const source = context.createMediaElementSource(element);
  const splitter = context.createChannelSplitter(6);
  source.connect(splitter);
  const pairs = [0, 2, 4].map((first) => {
    const stereo = context.createChannelMerger(2);
    splitter.connect(stereo, first, 0);
    splitter.connect(stereo, first + 1, 1);
    const gain = context.createGain();
    stereo.connect(gain);
    gain.connect(context.destination);
    return { stereo, gain };
  });
  return {
    element,
    setLevels(voice: number, music: number, immediate: boolean) {
      for (const [index, level] of [
        [1, voice / 100],
        [2, music / 15],
      ]) {
        const gain = pairs[index].gain.gain;
        gain.cancelScheduledValues(context.currentTime);
        if (immediate) gain.setValueAtTime(level, context.currentTime);
        else gain.setTargetAtTime(level, context.currentTime, 0.012);
      }
    },
    disconnect() {
      source.disconnect();
      splitter.disconnect();
      for (const { stereo, gain } of pairs) {
        stereo.disconnect();
        gain.disconnect();
      }
    },
  };
}

export function TransitionPreview(props: TransitionPreviewProps) {
  // Only a change of source needs a new playback timeline.
  return (
    <TransitionPlayer
      key={JSON.stringify({
        ...props,
        disabled: undefined,
        voiceVolume: undefined,
        musicVolume: undefined,
      })}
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
  const context = useRef<AudioContext | null>(null);
  const mixer = useRef<ReturnType<typeof connectPreviewMixer> | null>(null);
  const shouldPlay = useRef<() => boolean>(() => false);
  const preview = usePreviewPlayback("audio", result?.url);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      mixer.current?.disconnect();
      mixer.current = null;
      if (context.current) void context.current.close();
      context.current = null;
    };
  }, []);
  useEffect(() => {
    const el = audio.current;
    return () => releaseAudio(el);
  }, [preview.url]);
  useLayoutEffect(() => {
    const el = audio.current;
    if (!el || !result?.liveMix || !context.current) return;
    const bedLevel = musicTrackId ? musicVolume : 15;
    try {
      if (!mixer.current || mixer.current.element !== el) {
        mixer.current?.disconnect();
        mixer.current = connectPreviewMixer(context.current, el);
        mixer.current.setLevels(voiceVolume, bedLevel, true);
      } else {
        mixer.current.setLevels(voiceVolume, bedLevel, el.paused);
      }
    } catch {
      el.pause();
      shouldPlay.current = () => false;
      setError("无法播放分轨试听，请重新打开审阅页。");
    }
  }, [voiceVolume, musicTrackId, musicVolume, result, preview.attempt]);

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
    try {
      context.current ??= new AudioContext();
      if (context.current.state === "suspended") await context.current.resume();
    } catch {
      setError("音频设备暂时不可用，请检查后重试。");
      return;
    }
    if (!active.current) return;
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
        liveMix: true,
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
            : !("draftId" in input)
              ? "试听开场衔接"
              : hasOpening
                ? "试听衔接"
                : "试听配音与配乐"}
        </Button>
        <small className="muted">
          {musicTrackId
            ? `人声 ${voiceVolume}% + 背景乐 ${musicVolume}%`
            : `AI 配音 ${voiceVolume}%`}
        </small>
      </div>
      {result && (
        <div className="transition-preview-player">
          <audio
            key={preview.attempt}
            crossOrigin={result.liveMix ? "anonymous" : undefined}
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
              if (
                result.liveMix &&
                mixer.current?.element !== e.currentTarget
              ) {
                e.currentTarget.pause();
                setError("无法播放分轨试听，请重新打开审阅页。");
                return;
              }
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
