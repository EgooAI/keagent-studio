import { useEffect, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
} from "antd";
import { useQuery } from "@tanstack/react-query";
import type { PanoramaDraft, PanoramaScene } from "@keagent/shared-types";
import { factoryRequest } from "./factoryClient";
import { PanoramaViewport } from "./PanoramaViewport";
import type { Pano } from "./stationRenderer";
import {
  videoLenses,
  wrapYaw,
} from "../../electron/production/shot-framing.mjs";

type Camera = Partial<
  Pick<PanoramaScene, "yaw" | "pitch" | "direction" | "spatial">
>;
type Point = {
  thumbnail?: string;
  index: number;
  position: [number, number, number];
};
type ShotSource = {
  pano?: Pano;
  points?: Point[];
  clips?: { target: number; yaw: number; url: string }[];
};

function RouteMap({
  points,
  from,
  to,
  yaw,
  playing,
  onPlaying,
  sourceLabel,
  targetLabel,
}: {
  points: Point[];
  from: number;
  to: number;
  yaw: number;
  playing: boolean;
  onPlaying: (v: boolean) => void;
  sourceLabel: string;
  targetLabel: string;
}) {
  const [progress, setProgress] = useState(0);
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const start = performance.now();
    const animate = (time: number) => {
      const value = Math.min(1, (time - start) / 2500);
      setProgress(value);
      if (value < 1) frame = requestAnimationFrame(animate);
      else onPlaying(false);
    };
    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [playing, onPlaying, from, to]);
  const first = points.find((p) => p.index === from),
    last = points.find((p) => p.index === to);
  if (!first || !last)
    return (
      <Alert
        type="warning"
        title="暂时无法显示路线示意图，可直接调整画面角度或切换目标点"
      />
    );
  const xs = points.map((p) => p.position[0]),
    zs = points.map((p) => p.position[2]);
  const dx = Math.max(...xs) - Math.min(...xs),
    dz = Math.max(...zs) - Math.min(...zs);
  const scale = Math.min(294 / Math.max(dx, 0.1), 150 / Math.max(dz, 0.1));
  const project = (point: Point) => ({
    x: 190 + (point.position[0] - (Math.min(...xs) + dx / 2)) * scale,
    y: 110 + (point.position[2] - (Math.min(...zs) + dz / 2)) * scale,
  });
  const a = project(first),
    b = project(last);
  const x = a.x + (b.x - a.x) * progress,
    y = a.y + (b.y - a.y) * progress;
  return (
    <figure className="shot-route">
      <svg viewBox="0 0 380 222" aria-label="本地拍摄点走动路线" role="img">
        {points
          .filter((p) => p.index !== from)
          .map((p) => (
            <line
              key={p.index}
              x1={a.x}
              y1={a.y}
              x2={project(p).x}
              y2={project(p).y}
              stroke="currentColor"
              opacity=".22"
              strokeDasharray="4 5"
            />
          ))}
        <line
          x1={a.x}
          y1={a.y}
          x2={b.x}
          y2={b.y}
          stroke="var(--accent)"
          strokeWidth="3"
        />
        {points.map((p) => (
          <circle
            key={p.index}
            cx={project(p).x}
            cy={project(p).y}
            r={5}
            fill="currentColor"
          />
        ))}
        <g transform={`translate(${x} ${y}) rotate(${-yaw})`}>
          <path
            d="M0 0 L-11 -23 Q0 -31 11 -23 Z"
            fill="var(--accent)"
            opacity=".42"
          />
          <circle r="5" fill="var(--accent)" />
        </g>
        <text x={a.x} y={a.y + 20} textAnchor="middle" fill="currentColor">
          起点
        </text>
        <text x={b.x} y={b.y - 12} textAnchor="middle" fill="currentColor">
          终点
        </text>
      </svg>
      {(first.thumbnail || last.thumbnail) && (
        <div className="shot-route-stills">
          {[
            { point: first, label: sourceLabel },
            { point: last, label: targetLabel },
          ].map(({ point, label }, i) => {
            const photo = point.thumbnail;
            return (
              photo && (
                <figure key={i}>
                  <img src={photo} alt={label} />
                  <figcaption>
                    {i === 0 ? "起点" : "终点"} · {label}
                  </figcaption>
                </figure>
              )
            );
          })}
        </div>
      )}
      <figcaption>
        路线示意 · {sourceLabel} → {targetLabel}
      </figcaption>
    </figure>
  );
}

export function ReviewShotDialog({
  draft,
  scenes,
  index,
  onIndex,
  onApply,
  onClose,
}: {
  draft: PanoramaDraft;
  scenes: PanoramaScene[];
  index: number;
  onIndex: (index: number) => void;
  onApply: (id: string, camera: Camera) => void;
  onClose: () => void;
}) {
  const scene = scenes[index];
  const { modal } = App.useApp();
  const spatial = draft.config.cameraMode === "spatial";
  const [angles, setAngles] = useState({
    yaw: scene.yaw,
    pitch: scene.pitch ?? 0,
  });
  const [direction, setDirection] = useState<1 | -1>(scene.direction ?? 1);
  const [target, setTarget] = useState(scene.spatial?.targetPanoIndex);
  const [playing, setPlaying] = useState(true);
  const [ready, setReady] = useState(false);
  const [playId, setPlayId] = useState(0);
  const [failedClip, setFailedClip] = useState<string>();
  const video = useRef<HTMLVideoElement>(null);
  const source = useQuery({
    queryKey: ["review-shot", draft.id, draft.revision, scene.id],
    queryFn: () =>
      factoryRequest<ShotSource>("review-shot", {
        draftId: draft.id,
        revision: draft.revision,
        sceneId: scene.id,
      }),
    staleTime: Infinity,
    retry: false,
  });
  const clip = source.data?.clips?.find(
    (c) => c.target === target && c.yaw === angles.yaw && c.url !== failedClip,
  );
  const dirty =
    angles.yaw !== scene.yaw ||
    (!spatial &&
      (angles.pitch !== (scene.pitch ?? 0) ||
        direction !== (scene.direction ?? 1))) ||
    (spatial && target !== scene.spatial?.targetPanoIndex);
  const apply = () =>
    onApply(
      scene.id,
      spatial && scene.spatial
        ? {
            yaw: angles.yaw,
            spatial: { ...scene.spatial, targetPanoIndex: target! },
          }
        : { ...angles, direction },
    );
  async function move(next: number) {
    if (dirty) {
      const yes = await modal.confirm({
        title: "应用当前分镜的调整后切换？",
        okText: "应用并切换",
        cancelText: "继续调整",
      });
      if (!yes) return;
      apply();
    }
    onIndex(next);
  }
  function replay() {
    if (clip && video.current) {
      video.current.currentTime = 0;
      void video.current.play().catch(() => {});
    } else {
      setPlaying(true);
      setPlayId((n) => n + 1);
    }
  }
  const lens = videoLenses[draft.config.aspectRatio || "9:16"];
  return (
    <Modal
      open
      centered
      width={720}
      title={`第 ${index + 1} 镜 · ${scene.room}`}
      onCancel={onClose}
      footer={
        <Space wrap>
          <Button
            data-diag="ui.ReviewShotDialog.上一镜"
            disabled={index === 0}
            onClick={() => void move(index - 1)}
          >
            上一镜
          </Button>
          <Button
            data-diag="ui.ReviewShotDialog.下一镜"
            disabled={index === scenes.length - 1}
            onClick={() => void move(index + 1)}
          >
            下一镜
          </Button>
          <Button data-diag="ui.ReviewShotDialog.取消" onClick={onClose}>
            取消
          </Button>
          <Button
            data-diag="ui.ReviewShotDialog.应用到本镜"
            type="primary"
            disabled={!dirty}
            onClick={() => {
              apply();
              onClose();
            }}
          >
            应用到本镜
          </Button>
        </Space>
      }
    >
      {source.isError ? (
        <Alert
          type="error"
          title={source.error.message}
          action={
            <Button
              data-diag="ui.ReviewShotDialog.重试"
              onClick={() => void source.refetch()}
            >
              重试
            </Button>
          }
        />
      ) : spatial ? (
        clip ? (
          <video
            key={clip.url}
            ref={video}
            className="shot-route-video"
            src={clip.url}
            onError={() => setFailedClip(clip.url)}
            controls
            autoPlay
            muted
            playsInline
          />
        ) : source.data?.points && scene.spatial && target !== undefined ? (
          <RouteMap
            key={playId}
            points={source.data.points}
            from={scene.spatial.panoIndex}
            to={target}
            yaw={angles.yaw}
            playing={playing}
            onPlaying={setPlaying}
            sourceLabel={scene.room}
            targetLabel={
              scene.spatial.targets.find((t) => t.index === target)?.label ??
              "目标点"
            }
          />
        ) : (
          <Spin />
        )
      ) : (
        <PanoramaViewport
          pano={source.data?.pano}
          angles={angles}
          lens={lens}
          direction={direction}
          speed={draft.config.speed}
          playing={playing}
          setPlaying={setPlaying}
          onReady={setReady}
          replayId={playId}
          onAngles={setAngles}
        />
      )}
      <Space wrap className="shot-review-controls">
        <label>
          {spatial ? "镜头起始角度" : "取景中心"}{" "}
          <InputNumber
            aria-label={spatial ? "镜头起始角度" : "取景中心"}
            min={-180}
            max={180}
            precision={1}
            suffix="°"
            value={angles.yaw}
            onChange={(yaw) => {
              if (yaw !== null) {
                setPlaying(false);
                setAngles({ ...angles, yaw: wrapYaw(yaw) });
              }
            }}
          />
        </label>
        {spatial ? (
          <label>
            走向拍摄点{" "}
            <Select
              aria-label="走向拍摄点"
              value={target}
              options={scene.spatial?.targets.map((t) => ({
                value: t.index,
                label: t.label,
              }))}
              onChange={(v) => {
                setTarget(v);
                setPlaying(true);
                setPlayId((n) => n + 1);
              }}
            />
          </label>
        ) : (
          <>
            <label>
              俯仰{" "}
              <InputNumber
                aria-label="俯仰角度"
                min={-18}
                max={18}
                precision={1}
                suffix="°"
                value={angles.pitch}
                onChange={(pitch) => {
                  if (pitch !== null) {
                    setPlaying(false);
                    setAngles({ ...angles, pitch });
                  }
                }}
              />
            </label>
            <Segmented<1 | -1>
              aria-label="横摇方向"
              value={direction}
              options={[
                { label: "向左转", value: -1 },
                { label: "向右转", value: 1 },
              ]}
              onChange={(v) => {
                setDirection(v);
                replay();
              }}
            />
          </>
        )}
        <Button
          data-diag="ui.ReviewShotDialog.重播本镜"
          disabled={spatial ? !source.data : !ready}
          onClick={replay}
        >
          重播本镜
        </Button>
      </Space>
    </Modal>
  );
}
