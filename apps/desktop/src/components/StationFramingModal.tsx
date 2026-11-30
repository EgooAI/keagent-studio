import { useState, useEffect, useRef } from "react";
import { Alert, Button, Modal, Segmented, Space, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { factoryRequest } from "./factoryClient";
import { stationRenderer, type Pano } from "./stationRenderer";
import {
  lenses,
  videoLenses,
  panDuration,
  portraitPanSpeed,
  wrapYaw,
  type Ratio,
  type Shot,
} from "../../electron/production/shot-framing.mjs";

export function StationFramingModal({
  propertyId,
  room,
  initial,
  ratio,
  video,
  speed = portraitPanSpeed,
  editing,
  onSave,
  onClose,
}: {
  propertyId: string;
  room: string;
  initial: Shot;
  ratio: Ratio;
  video: "9:16" | "16:9" | "mixed";
  speed?: number;
  editing: boolean;
  onSave: (yaw: number, pitch: number) => string | undefined;
  onClose: () => void;
}) {
  const [angles, setAngles] = useState({
    yaw: initial.yaw,
    pitch: initial.pitch,
  });
  const [guide, setGuide] = useState<"download" | "9:16" | "16:9">(
    video === "mixed" ? "9:16" : video,
  );
  const lens = guide === "download" ? lenses[ratio] : videoLenses[guide];
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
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
  const [feedback, setFeedback] = useState("");
  const [playing, setPlaying] = useState(false);
  const data = useQuery({
    queryKey: ["factory-station-pano", propertyId, initial.stationId],
    queryFn: () =>
      factoryRequest<{ pano: Pano }>("materials", {
        propertyId,
        stationId: initial.stationId,
        includeCube: true,
      }),
    staleTime: Infinity,
    retry: false,
  });
  useEffect(() => {
    if (!data.data || !canvas) return;
    const ctl = new AbortController();
    stationRenderer(canvas, data.data.pano, ctl.signal)
      .then((fn) => {
        if (!ctl.signal.aborted) setDraw(() => fn);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(String(e.message || e));
      });
    return () => ctl.abort();
  }, [data.data, canvas]);
  useEffect(() => {
    if (!draw) return;
    if (!playing) {
      draw(angles.yaw, angles.pitch, lens.hFov);
      return;
    }
    let frame = 0;
    const start = performance.now();
    const durationMs = panDuration(speed) * 1000;
    const animate = (now: number) => {
      const p = Math.min(1, (now - start) / durationMs);
      draw(angles.yaw + lens.sweep * (p - 0.5), angles.pitch, lens.hFov);
      if (p < 1) frame = requestAnimationFrame(animate);
      else setPlaying(false);
    };
    animate(start);
    return () => cancelAnimationFrame(frame);
  }, [draw, angles, lens, playing, speed]);
  return (
    <Modal
      open
      centered
      width={800}
      title={room + " · 自主取景"}
      onCancel={onClose}
      footer={
        <Space wrap>
          <Button
            onClick={() => {
              setPlaying(false);
              setAngles({ yaw: initial.yaw, pitch: initial.pitch });
              setFeedback("");
            }}
          >
            复位到初始方向
          </Button>
          <Button onClick={onClose}>取消</Button>
          <Button
            type="primary"
            disabled={!draw}
            onClick={() => setFeedback(onSave(angles.yaw, angles.pitch) || "")}
          >
            {editing ? "更新此镜头" : "确认选用"}
          </Button>
        </Space>
      }
    >
      <Segmented<"download" | "9:16" | "16:9">
        value={guide}
        onChange={(v) => {
          setGuide(v);
          setPlaying(false);
        }}
        options={[
          ...(video === "mixed" ? (["9:16", "16:9"] as const) : [video]).map(
            (v) => ({ label: "视频 " + v, value: v }),
          ),
          { label: "下载 " + ratio, value: "download" },
        ]}
      />
      <div className="station-framing-stage">
        <canvas
          ref={setCanvas}
          aria-label="拖动调整全景取景"
          width={lens.width / 2}
          height={lens.height / 2}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            drag.current = { x: e.clientX, y: e.clientY, ...angles };
            setPlaying(false);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const scale = lens.hFov / e.currentTarget.clientWidth;
            setAngles({
              yaw: wrapYaw(d.yaw + (d.x - e.clientX) * scale),
              pitch: Math.max(
                -18,
                Math.min(18, d.pitch + (e.clientY - d.y) * scale),
              ),
            });
            setFeedback("");
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        />
        {!draw && (
          <div className="station-framing-status">
            {error || data.error ? (
              <Alert type="error" title={error || data.error?.message} />
            ) : (
              <Spin description="正在加载全景" />
            )}
          </div>
        )}
      </div>
      <div className="factory-image-toolbar">
        <span>
          水平 {angles.yaw.toFixed(1)}° · 俯仰 {angles.pitch.toFixed(1)}°
        </span>
        <Button
          disabled={!draw}
          onClick={() => {
            if (!playing && guide === "download")
              setGuide(video === "mixed" ? "9:16" : video);
            setPlaying(!playing);
          }}
        >
          {playing ? "停止试看" : "试看横摇"}
        </Button>
      </div>
      {feedback && <Alert type="warning" title={feedback} />}
    </Modal>
  );
}
