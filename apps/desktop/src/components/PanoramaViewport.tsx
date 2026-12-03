import { useEffect, useRef, useState } from "react";
import { Alert, Spin } from "antd";
import { stationRenderer, type Pano } from "./stationRenderer";
import {
  panDuration,
  panYaw,
  wrapYaw,
} from "../../electron/production/shot-framing.mjs";

type Angles = { yaw: number; pitch: number };
export function PanoramaViewport({
  pano,
  loadError,
  angles,
  onAngles,
  lens,
  direction = 1,
  speed,
  playing,
  setPlaying,
  onReady,
  replayId,
}: {
  replayId?: number;
  pano?: Pano;
  loadError?: string;
  angles: Angles;
  onAngles?: (angles: Angles) => void;
  lens: { width: number; height: number; hFov: number; sweep: number };
  direction?: number;
  speed: number;
  playing: boolean;
  setPlaying: (v: boolean) => void;
  onReady?: (ready: boolean) => void;
}) {
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const renderedYaw = useRef(angles.yaw);
  const drag = useRef<{
    x: number;
    y: number;
    yaw: number;
    pitch: number;
  } | null>(null);
  const [draw, setDraw] = useState<
    ((yaw: number, pitch: number, fov: number) => void) | null
  >(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!pano || !canvas) return;
    setError("");
    setDraw(null);
    const ctl = new AbortController();
    stationRenderer(canvas, pano, ctl.signal)
      .then((fn) => {
        if (!ctl.signal.aborted) {
          setDraw(() => fn);
          onReady?.(true);
        }
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(String(e.message || e));
      });
    return () => {
      ctl.abort();
      onReady?.(false);
    };
  }, [pano, canvas, onReady]);
  useEffect(() => {
    if (!draw) return;
    if (!playing) {
      renderedYaw.current = angles.yaw;
      draw(angles.yaw, angles.pitch, lens.hFov);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const durationMs = panDuration(speed) * 1000;
    const animate = (now: number) => {
      const p = Math.min(1, (now - start) / durationMs);
      renderedYaw.current = panYaw(angles.yaw, lens.sweep, direction, p);
      draw(renderedYaw.current, angles.pitch, lens.hFov);
      if (p < 1) frame = requestAnimationFrame(animate);
      else setPlaying(false);
    };
    animate(start);
    return () => cancelAnimationFrame(frame);
  }, [draw, angles, lens, playing, speed, direction, setPlaying, replayId]);
  return (
    <div className="station-framing-stage">
      <canvas
        ref={setCanvas}
        aria-label="拖动调整全景取景"
        width={lens.width / 2}
        height={lens.height / 2}
        onPointerDown={(e) => {
          if (e.button !== 0 || !draw || !onAngles) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            yaw: renderedYaw.current,
            pitch: angles.pitch,
          };
          setPlaying(false);
          if (playing)
            onAngles({ yaw: renderedYaw.current, pitch: angles.pitch });
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !onAngles) return;
          const scale = lens.hFov / e.currentTarget.clientWidth;
          onAngles({
            yaw: wrapYaw(d.yaw + (d.x - e.clientX) * scale),
            pitch: Math.max(
              -18,
              Math.min(18, d.pitch + (e.clientY - d.y) * scale),
            ),
          });
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
      />
      {(!draw || loadError) && (
        <div className="station-framing-status">
          {error || loadError ? (
            <Alert type="error" title={error || loadError} />
          ) : (
            <Spin description="正在加载全景" />
          )}
        </div>
      )}
    </div>
  );
}
