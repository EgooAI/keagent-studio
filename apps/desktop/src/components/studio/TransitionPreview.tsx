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

export type TransitionPreviewProps = PreviewInput & {
  disabled: boolean;
  hasOpening?: boolean;
  voiceVolume?: number;
  musicTrackUrl?: string;
  musicTrackId?: string;
  musicVolume?: number;
  musicDucking?: boolean;
};

type WebAudioGraph = {
  ctx: AudioContext;
  limiter: DynamicsCompressorNode;
  nodes: WeakMap<
    HTMLMediaElement,
    { source: MediaElementAudioSourceNode; gain: GainNode }
  >;
};

let sharedAudioGraph: WebAudioGraph | null = null;

function getOrCreateGainNode(el: HTMLMediaElement): {
  ctx: AudioContext;
  gain: GainNode;
} | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;

  try {
    if (!sharedAudioGraph) {
      const ctx = new AudioCtx();
      const limiter = ctx.createDynamicsCompressor();
      // 软限幅防破音保护：当用户把人声放大到 200%~300% 或配乐拉高时防止数字削顶爆音
      limiter.threshold.value = -1.2;
      limiter.knee.value = 3;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.12;
      limiter.connect(ctx.destination);
      sharedAudioGraph = {
        ctx,
        limiter,
        nodes: new WeakMap(),
      };
    }
    const existing = sharedAudioGraph.nodes.get(el);
    if (existing) {
      return { ctx: sharedAudioGraph.ctx, gain: existing.gain };
    }
    const source = sharedAudioGraph.ctx.createMediaElementSource(el);
    const gain = sharedAudioGraph.ctx.createGain();
    source.connect(gain);
    gain.connect(sharedAudioGraph.limiter);
    sharedAudioGraph.nodes.set(el, { source, gain });
    return { ctx: sharedAudioGraph.ctx, gain };
  } catch {
    return null;
  }
}

function applyElementGain(el: HTMLMediaElement | null, targetGain: number) {
  if (!el) return;
  const clamped = Math.max(0, Math.min(3.5, targetGain));
  const hooked = getOrCreateGainNode(el);
  if (hooked) {
    el.volume = 1;
    const now = hooked.ctx.currentTime;
    hooked.gain.gain.setTargetAtTime(clamped, now, 0.012);
    if (hooked.ctx.state === "suspended" && !el.paused) {
      void hooked.ctx.resume().catch(() => {});
    }
  } else {
    el.volume = Math.max(0, Math.min(1, clamped));
  }
}

function computeBgmPreviewGain(volume = 0, ducking = true): number {
  const raw = Math.max(0, Math.min(200, volume)) / 100;
  // 模拟成片人声说话期间 sidechain 自动压低后的真实听感比例
  return Math.max(0, Math.min(2.5, raw * (ducking ? 0.68 : 1)));
}

export function TransitionPreview({
  disabled,
  hasOpening = true,
  voiceVolume = 100,
  musicTrackUrl,
  musicTrackId,
  musicVolume = 0,
  musicDucking = true,
  ...input
}: TransitionPreviewProps) {
  const [result, setResult] = useState<{
    url: string;
    rate: number;
    openingDuration?: number;
  }>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const audio = useRef<HTMLAudioElement>(null);
  const bgmAudio = useRef<HTMLAudioElement>(null);

  const preview = usePreviewPlayback("audio", result?.url);
  const bgmPreview = usePreviewPlayback("audio", musicTrackUrl, musicTrackId);
  const effectiveBgmGain = computeBgmPreviewGain(musicVolume, musicDucking);
  const targetNarrationGain = Math.max(0, Math.min(300, voiceVolume)) / 100;
  const openingBoundary =
    hasOpening && Number.isFinite(result?.openingDuration)
      ? Math.max(0, Number(result?.openingDuration))
      : 0;
  const hasActiveBgm = Boolean(bgmPreview.url && effectiveBgmGain > 0);

  const computeCurrentVoiceGain = (currentTime: number) => {
    // 真人开场前段保持原片真人原声 100% 不变，切入后段 AI 配音时应用用户设定的配音音量
    if (openingBoundary > 0 && currentTime < openingBoundary - 0.04) {
      return 1;
    }
    return targetNarrationGain;
  };

  useEffect(() => {
    const el = audio.current;
    const bgmEl = bgmAudio.current;
    return () => {
      bgmEl?.pause();
      releaseAudio(el);
    };
  }, [result, preview.attempt]);

  // 播放过程中拖动「AI 配音音量」滑块时，0 延迟实时更新 WebAudio 增益（支持 >100% 无破音放大）
  useEffect(() => {
    const voiceEl = audio.current;
    if (!voiceEl) return;
    applyElementGain(voiceEl, computeCurrentVoiceGain(voiceEl.currentTime));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetNarrationGain, openingBoundary, result?.url]);

  // 真人开场过渡到 AI 配音的精确时间点自动切换增益（前段原声 100% -> 后段 AI 配音 voiceVolume%）
  useEffect(() => {
    if (openingBoundary <= 0) return;
    const timer = window.setInterval(() => {
      const voiceEl = audio.current;
      if (!voiceEl || voiceEl.paused) return;
      applyElementGain(voiceEl, computeCurrentVoiceGain(voiceEl.currentTime));
    }, 45);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openingBoundary, targetNarrationGain]);

  // 音量滑块或曲目在播放过程中变化时，0 延迟实时响应耳边配乐大小（支持 0%~200%）
  useEffect(() => {
    const voiceEl = audio.current;
    const bgmEl = bgmAudio.current;
    if (!bgmEl) return;
    applyElementGain(bgmEl, effectiveBgmGain);

    const voiceIsPlaying = Boolean(
      voiceEl && !voiceEl.paused && !voiceEl.ended,
    );
    if (!voiceIsPlaying) return;

    if (bgmPreview.url && effectiveBgmGain > 0) {
      if (bgmEl.paused) {
        void bgmEl.play().catch(() => {});
      }
    } else if (!bgmEl.paused) {
      bgmEl.pause();
    }
  }, [effectiveBgmGain, bgmPreview.url]);

  function syncAndPlayBgm() {
    const voiceEl = audio.current;
    const bgmEl = bgmAudio.current;
    if (!bgmEl || !bgmPreview.url || effectiveBgmGain <= 0) {
      bgmEl?.pause();
      return;
    }
    applyElementGain(bgmEl, effectiveBgmGain);
    if (voiceEl && Number.isFinite(bgmEl.duration) && bgmEl.duration > 0) {
      bgmEl.currentTime = voiceEl.currentTime % bgmEl.duration;
    } else if (voiceEl && voiceEl.currentTime === 0) {
      bgmEl.currentTime = 0;
    }
    void bgmEl.play().catch(() => {});
  }

  async function listen() {
    setError("");
    setLoading(true);
    if (sharedAudioGraph?.ctx.state === "suspended") {
      void sharedAudioGraph.ctx.resume().catch(() => {});
    }
    try {
      if (result && audio.current) {
        if (audio.current.error || preview.message) {
          preview.retry();
          return;
        }
        audio.current.currentTime = 0;
        applyElementGain(audio.current, computeCurrentVoiceGain(0));
        if (bgmAudio.current) bgmAudio.current.currentTime = 0;
        await audio.current.play();
      } else {
        const rpcPayload =
          "draftId" in input
            ? {
                draftId: input.draftId,
                revision: input.revision,
                text: input.text,
                reviewRate: input.reviewRate,
              }
            : {
                id: input.id,
                voiceId: input.voiceId,
                preset: input.preset,
                manualRate: input.manualRate,
              };
        setResult(await request("preview-opening-transition", rpcPayload));
      }
    } catch (e) {
      const rawMsg = e instanceof Error ? e.message : "试听失败";
      setError(
        !hasOpening && rawMsg.includes("请重新选择开场视频")
          ? "纯口播试听服务刚更新，请在 Codex 中重启一次温度家桌面端进程后即可试听"
          : rawMsg,
      );
    } finally {
      setLoading(false);
    }
  }

  const initialLabel =
    "draftId" in input
      ? preview.message
        ? "重试试听"
        : result
          ? "再听一次"
          : hasOpening
            ? "试听衔接"
            : "试听配音与配乐"
      : "试听开场衔接";

  return (
    <div className="transition-preview-box">
      <div className="transition-preview-controls">
        <Button
          loading={loading}
          disabled={disabled}
          onClick={() => void listen()}
        >
          {initialLabel}
        </Button>
        <small className="muted">
          {hasActiveBgm
            ? `人声 ${voiceVolume}% + 背景乐 ${musicVolume}% · 播放中拖动任一滑块可实时听变化`
            : `AI 配音 ${voiceVolume}% · 播放中拖动滑块可实时听音量变化`}
        </small>
      </div>
      {bgmPreview.url && (
        <audio
          key={`bgm-${bgmPreview.url}-${bgmPreview.attempt}`}
          ref={bgmAudio}
          src={bgmPreview.url}
          loop
          preload="auto"
          aria-hidden="true"
          style={{ display: "none" }}
        />
      )}
      {result && (
        <div className="transition-preview-player">
          <audio
            key={preview.attempt}
            ref={audio}
            aria-label={
              hasOpening ? "开场与配音衔接试听" : "口播与配乐试听"
            }
            controls
            autoPlay
            src={preview.url}
            onError={(event) => {
              bgmAudio.current?.pause();
              void preview.failed(event.currentTarget.error?.code);
            }}
            onPlay={(e) => {
              playExclusiveAudio(e.currentTarget);
              applyElementGain(
                e.currentTarget,
                computeCurrentVoiceGain(e.currentTarget.currentTime),
              );
              syncAndPlayBgm();
            }}
            onTimeUpdate={(e) => {
              if (openingBoundary > 0) {
                applyElementGain(
                  e.currentTarget,
                  computeCurrentVoiceGain(e.currentTarget.currentTime),
                );
              }
            }}
            onPause={() => {
              bgmAudio.current?.pause();
            }}
            onEnded={() => {
              bgmAudio.current?.pause();
            }}
            onSeeked={(e) => {
              applyElementGain(
                e.currentTarget,
                computeCurrentVoiceGain(e.currentTarget.currentTime),
              );
              if (audio.current && !audio.current.paused) {
                syncAndPlayBgm();
              }
            }}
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
