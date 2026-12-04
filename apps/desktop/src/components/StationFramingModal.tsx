import { useState } from "react";
import { Alert, Button, Modal, Segmented, Space } from "antd";
import { useQuery } from "@tanstack/react-query";
import { factoryRequest } from "./factoryClient";
import { PanoramaViewport } from "./PanoramaViewport";
import type { Pano } from "./stationRenderer";
import {
  lenses,
  videoLenses,
  portraitPanSpeed,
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
  const [ready, setReady] = useState(false);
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
            data-diag="ui.StationFramingModal.复位到初始方向"
            onClick={() => {
              setPlaying(false);
              setAngles({ yaw: initial.yaw, pitch: initial.pitch });
              setFeedback("");
            }}
          >
            复位到初始方向
          </Button>
          <Button data-diag="ui.StationFramingModal.取消" onClick={onClose}>
            取消
          </Button>
          <Button
            type="primary"
            disabled={!ready}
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
      <PanoramaViewport
        pano={data.data?.pano}
        loadError={data.error?.message}
        angles={angles}
        onAngles={(a) => {
          setAngles(a);
          setFeedback("");
        }}
        lens={lens}
        playing={playing}
        setPlaying={setPlaying}
        speed={speed}
        onReady={setReady}
      />
      <div className="factory-image-toolbar">
        <span>
          水平 {angles.yaw.toFixed(1)}° · 俯仰 {angles.pitch.toFixed(1)}°
        </span>
        <Button
          disabled={!ready}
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
