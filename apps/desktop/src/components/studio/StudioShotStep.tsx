import { recordAction } from "../../lib/operationLog";
import { ShotThumb } from "../ShotThumb";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Empty,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  App,
} from "antd";
import {
  Check,
  Compass,
  Download,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { Link } from "react-router-dom";
import { factoryRequest } from "../factoryClient";
import {
  isVrImporting,
  vrProgressPercent,
  vrStatusQuery,
} from "../../lib/propertyVr";
import { formatClientError } from "../../lib/userError";
import { StationFramingModal } from "../StationFramingModal";
import {
  closeShots,
  formatCustomShotId,
  parseShotId,
  type Ratio,
  type Shot,
} from "../../../electron/production/shot-framing.mjs";

type View = { id: string; label: string; url?: string };
type Station = { id: string; room: string; views: View[] };

const viewQuery = (propertyId: string, stationId: string) => ({
  queryKey: ["factory-station-views", propertyId, stationId],
  queryFn: () =>
    factoryRequest<{ views: View[] }>("materials", { propertyId, stationId }),
  staleTime: Infinity,
  retry: false as const,
});

function readShot(id: string) {
  try {
    return parseShotId(id);
  } catch {
    return null;
  }
}

import {
  DEFAULT_MAX_SHOTS,
  DEFAULT_MIN_SHOTS,
} from "../../lib/templateShotLimits";

export interface StudioShotStepProps {
  properties: {
    id: string;
    title: string;
    previews: {
      key: string;
      name: string;
      video: "9:16" | "16:9";
      speed: number;
    }[];
  }[];
  value: Record<string, string[]>;
  minShots?: number;
  maxShots?: number;
  recommendedShots?: number;
  defaultTour?: boolean;
  disabled?: boolean;
  onChange: (value: Record<string, string[]>) => void;
}

export function StudioShotStep({
  properties,
  value,
  minShots = DEFAULT_MIN_SHOTS,
  maxShots = DEFAULT_MAX_SHOTS,
  recommendedShots,
  defaultTour,
  disabled,
  onChange,
}: StudioShotStepProps) {
  const client = useQueryClient();
  const [propIndex, setPropIndex] = useState(0);
  const [previewKey, setPreviewKey] = useState<string>();
  const [stationIndex, setStationIndex] = useState(0);
  const [ratio, setRatio] = useState<Ratio>("3:4");
  const [framing, setFraming] = useState<{
    shot: Shot;
    room: string;
    slot?: number;
  } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const { message: toast } = App.useApp();

  const safePropIndex = Math.min(propIndex, Math.max(0, properties.length - 1));
  const property = properties[safePropIndex];
  const previews = property?.previews ?? [];
  const preview = previews.find((p) => p.key === previewKey) ?? previews[0];

  useEffect(() => {
    setStationIndex(0);
  }, [property?.id]);

  const vrStatus = useQuery({
    ...vrStatusQuery(property?.id || "", false),
    enabled:
      !!window.desktop && !!property && property.id !== "panorama-cc0-sample",
  });
  const vrImporting = isVrImporting(vrStatus.data);
  const vrFailed = vrStatus.data?.phase === "failed";

  const materials = useQuery({
    queryKey: ["factory-image-materials", property?.id],
    queryFn: () =>
      factoryRequest<{ scenes: Station[] }>("materials", {
        propertyId: property!.id,
      }),
    enabled: !!property && !vrImporting,
    retry: false,
    staleTime: 300_000,
    refetchOnWindowFocus: false,
  });

  useEffect(() => {
    if (property && vrStatus.data?.phase === "succeeded") {
      void client.invalidateQueries({
        queryKey: ["factory-image-materials", property.id],
      });
    }
  }, [client, property, vrStatus.data?.phase]);

  const scenes = materials.data?.scenes || [];
  const station = scenes[stationIndex];
  const pictures = useQuery({
    ...viewQuery(property?.id || "", station?.id || ""),
    enabled: !!property && !!station,
  });

  const nextStation = scenes[stationIndex + 1];
  useEffect(() => {
    if (property && nextStation) {
      void client.prefetchQuery(viewQuery(property.id, nextStation.id));
    }
  }, [client, property, nextStation]);

  const selected = (property && value[property.id]) || [];

  const updateCurrent = (ids: string[]) => {
    recordAction("shot_select", ids.length);
    if (!property) return;
    onChange({ ...value, [property.id]: ids });
  };

  useEffect(() => {
    if (!property || !materials.data) return;
    const valid = new Set(materials.data.scenes.map((s) => s.id));
    const current = value[property.id] || [];
    const filtered = current.filter((id) =>
      valid.has(readShot(id)?.stationId || ""),
    );
    if (filtered.length !== current.length) {
      onChange({ ...value, [property.id]: filtered });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [property?.id, materials.data]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        framing ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        (e.target instanceof HTMLElement &&
          e.target.closest(
            "input,select,textarea,[role=radiogroup],.ant-select",
          ))
      )
        return;
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      setStationIndex((i) =>
        Math.max(
          0,
          Math.min(scenes.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)),
        ),
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [framing, scenes.length]);

  if (!property) {
    return (
      <section className="wizard-canvas-step flagship-glass">
        <div className="wizard-empty-box">
          <Empty description="请先在第 1 步甄选房源" />
        </div>
      </section>
    );
  }

  const isElastic = maxShots > minShots;
  const full = defaultTour && selected.length >= maxShots;

  function addShot(id: string, slot?: number) {
    if (slot === undefined && selected.length >= maxShots) {
      recordAction("blocked_shot_limit");
      return isElastic
        ? `最多可选 ${maxShots} 幕画面，如需替换请先移除一幕`
        : `已选满 ${maxShots} 幕画面，如需替换请先移除一幕`;
    }
    const shot = parseShotId(id);
    if (
      selected.some(
        (s, i) => i !== slot && readShot(s) && closeShots(parseShotId(s), shot),
      )
    ) {
      recordAction("blocked_shot_angle");
      return "与已选画面角度太接近了，请换一个方向以保证运镜丰富度";
    }
    if (slot === undefined) updateCurrent([...selected, id]);
    else updateCurrent(selected.map((v, i) => (i === slot ? id : v)));
    return undefined;
  }

  function toggleView(viewId: string) {
    if (disabled) return;
    if (selected.includes(viewId)) {
      updateCurrent(selected.filter((id) => id !== viewId));
      return;
    }
    const err = addShot(viewId);
    if (err) void toast.warning(err);
  }

  function moveShot(idx: number, delta: number) {
    const next = idx + delta;
    if (next < 0 || next >= selected.length) return;
    recordAction("shot_move");
    const copy = [...selected];
    const [item] = copy.splice(idx, 1);
    copy.splice(next, 0, item);
    updateCurrent(copy);
  }

  async function download(slot?: number) {
    if (!property) return;
    setDownloading(true);
    try {
      const r = await factoryRequest<{ saved: boolean; count?: number }>(
        slot === undefined ? "download-shots" : "download-shot",
        {
          propertyId: property.id,
          ratio,
          ...(slot === undefined
            ? { shotIds: selected }
            : { shotId: selected[slot], index: slot + 1 }),
        },
      );
      if (r.saved) void toast.success("已保存 " + (r.count ?? 1) + " 张实景美图");
    } catch (e) {
      void toast.error(e instanceof Error ? e.message : "下载失败");
    } finally {
      setDownloading(false);
    }
  }

  const views = pictures.data?.views || station?.views || [];
  const viewUrlMap = new Map<string, string>();
  for (const s of scenes) {
    for (const v of s.views) {
      if (v.url) viewUrlMap.set(v.id, v.url);
    }
  }
  for (const v of views) {
    if (v.url) viewUrlMap.set(v.id, v.url);
  }
  const stationMap = new Map(scenes.map((s) => [s.id, s]));

  return (
    <section
      className="obsidian-pod studio-optical-pod"
      aria-label="第二步：360° 空间光学取景"
    >
      <div className="optical-pod-header">
        <div>
          <h2>
            360° 空间光学取景 · 挑选{" "}
            {isElastic ? `${minShots}~${maxShots}` : minShots} 幕画面（
            {property.title}）
          </h2>
          <p className="obsidian-muted">
            {isElastic
              ? `先点选房间，再点击满意的角度落入下方分镜槽（选满 ${minShots} 幕即可下一步，继续点选最多可扩充至 ${maxShots} 幕全屋顺播）；第 1 幕将兼作视频封面主视觉。`
              : `先点选房间，再点击任意满意的角度画面落入下方 ${minShots} 个空槽；第 1 幕将兼作视频封面主视觉。`}
          </p>
        </div>
        <div className="optical-pod-actions">
          {scenes.length > 0 && selected.length > 0 && (
            <Button
              size="small"
              className="optical-glass-btn"
              icon={<RotateCcw size={13} />}
              disabled={disabled}
              onClick={() => updateCurrent([])}
            >
              清空重选
            </Button>
          )}
          <span className="optical-shot-counter">
            {selected.length >= minShots && isElastic ? (
              <>
                已选 <strong>{selected.length}</strong> 幕 ✓{" "}
                <small style={{ opacity: 0.78 }}>（最多 {maxShots}）</small>
              </>
            ) : (
              <>
                已选{" "}
                <strong>
                  {selected.length} / {minShots}
                </strong>{" "}
                幕
              </>
            )}
          </span>
        </div>
      </div>

      {defaultTour ? (
        <div className="optical-shot-recommendation" role="status" aria-label="模板选图建议">
          <strong>请选择 6 张房源图片</strong>
          <span>已选 {selected.length}/6 张 · 每张 4 秒，一轮 24 秒</span>
          <p>{selected.length > 6
            ? `已保留原有选图，请移除 ${selected.length - 6} 张后继续。`
            : "配音结束时画面同步结束，超过一轮会从第一张继续播放。真人开场另计。"}</p>
        </div>
      ) : recommendedShots !== undefined && (
        <div className="optical-shot-recommendation" role="status" aria-label="模板选图建议">
          <strong>当前模板推荐选 {recommendedShots} 张</strong>
          <span>
            已选 {selected.length} 张{selected.length === recommendedShots && "，已达到推荐张数"}
          </span>
          {isElastic && <p>可在 {minShots}～{maxShots} 张内自由选择。多选或少选都会改变画面与配音的配合效果。</p>}
        </div>
      )}

      {properties.length > 1 && (
        <div className="wizard-batch-pills" aria-label="切换本批房源">
          {properties.map((p, i) => {
            const count = value[p.id]?.length ?? 0;
            return (
              <button
                key={p.id}
                type="button"
                className={`precheck-batch-pill${i === safePropIndex ? " is-active" : ""}`}
                onClick={() => setPropIndex(i)}
              >
                <span
                  className={`precheck-batch-dot${count >= minShots ? " is-done" : " is-review"}`}
                />
                <span>
                  #{i + 1} {p.title}
                </span>
                <small>
                  {count > minShots && isElastic
                    ? `(${count}幕)`
                    : `(${count}/${minShots})`}
                </small>
              </button>
            );
          })}
        </div>
      )}

      {vrImporting ? (
        <div className="optical-loading-box">
          <Spin size="large" />
          <p style={{ marginTop: 12, fontWeight: 500, color: "var(--ink)" }}>
            正在为您拉取该房源的 3D 实景画面
            {vrStatus.data && vrStatus.data.total > 0
              ? `（已完成 ${vrStatus.data.completed}/${vrStatus.data.total}）`
              : "…"}
          </p>
          {vrStatus.data && vrStatus.data.total > 0 && (
            <div style={{ width: 260, maxWidth: "80%" }}>
              <Progress
                percent={vrProgressPercent(vrStatus.data)}
                size="small"
                status="active"
              />
            </div>
          )}
          <p className="obsidian-muted">获取完成后将自动展开房间视角</p>
        </div>
      ) : materials.isPending ? (
        <div className="optical-loading-box">
          <Spin size="large" />
          <p className="obsidian-muted">正在加载 360° 空间视角…</p>
        </div>
      ) : vrFailed && !scenes.length ? (
        <Alert
          type="warning"
          showIcon
          title="该房源的 3D 实景获取失败"
          description={
            vrStatus.data?.error || "请前往房源详情重新获取实景后再来取景。"
          }
          action={
            <Space>
              <Link to={`/properties/${property.id}?tab=materials`}>
                <Button size="small" type="primary">
                  前往房源详情重试
                </Button>
              </Link>
              <Button size="small" onClick={() => void materials.refetch()}>
                刷新检查
              </Button>
            </Space>
          }
        />
      ) : materials.isError ? (
        <Alert
          type="error"
          showIcon
          title={formatClientError(
            materials.error,
            "暂时无法读取该房源的 3D 实景，请稍后重试",
          )}
          action={
            <Space>
              <Button
                data-diag="ui.StudioShotStep.重试"
                size="small"
                onClick={() => void materials.refetch()}
              >
                重试
              </Button>
              <Link to={`/properties/${property.id}?tab=materials`}>
                去房源详情补充实景
              </Link>
            </Space>
          }
        />
      ) : !scenes.length ? (
        <div className="optical-loading-box">
          <Empty description={<span style={{ color: "var(--muted)" }}>这套房源尚未导入 3D 实景画面</span>}>
            <Link to={`/properties/${property.id}?tab=materials`}>
              <Button type="primary">前往房源详情获取 3D 实景</Button>
            </Link>
          </Empty>
        </div>
      ) : (
        <>
          {/* 房间直选条 + 光学方位标尺（取代原 01/02/03 编号方块） */}
          <div className="optical-room-bar">
            <div
              className="optical-room-tabs"
              aria-label="拍摄点列表"
            >
              {scenes.map((scene, idx) => {
                const pickedHere = selected.filter(
                  (id) => readShot(id)?.stationId === scene.id,
                ).length;
                const roomLabel =
                  scene.room?.trim() || `空间 ${idx + 1}`;
                return (
                  <button
                    key={scene.id}
                    type="button"
                    className={`optical-room-pill${idx === stationIndex ? " is-active" : ""}${pickedHere > 0 ? " has-picks" : ""}`}
                    title={roomLabel}
                    onClick={() => setStationIndex(idx)}
                  >
                    <span>{roomLabel}</span>
                    {pickedHere > 0 && <i>{pickedHere}</i>}
                  </button>
                );
              })}
            </div>
            <span className="optical-compass-ruler" aria-hidden="true">
              ← 0° 正前 · 90° 右侧 · 180° 后方 · 270° 左侧 →
            </span>
          </div>

          {/* 四向实景光学镜头 */}
          <div className="optical-views-grid">
            {views.map((view) => {
              const pickOrder = selected.indexOf(view.id);
              const isPicked = pickOrder >= 0;
              const parsed = readShot(view.id);
              return (
                <div
                  key={view.id}
                  className={`optical-view-card${isPicked ? " is-picked" : ""}`}
                >
                  <div className="optical-view-photo">
                    <ShotThumb
                      propertyId={property.id}
                      id={view.id}
                      url={view.url}
                      alt={`${station?.room} ${view.label}`}
                    />
                    <button
                      type="button"
                      className="wizard-view-image-btn"
                      disabled={disabled || (full && !isPicked)}
                      onClick={() => toggleView(view.id)}
                    >
                      <span
                        className={`optical-pick-badge${isPicked ? " is-picked" : ""}`}
                      >
                        {isPicked ? (
                          <>
                            <Check size={13} /> 第 {pickOrder + 1} 幕
                          </>
                        ) : (
                          full ? "已选满" : "+ 选入空槽"
                        )}
                      </span>
                    </button>
                  </div>
                  <div className="optical-view-foot">
                    <span>{view.label}</span>
                    {parsed && station && (
                      <button
                        type="button"
                        className="optical-framing-link"
                        disabled={disabled || full}
                        onClick={() =>
                          setFraming({ shot: parsed, room: station.room })
                        }
                      >
                        <Compass size={13} /> 360° 自主取景
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 底部 6 个初始电影分镜灯箱空槽 */}
          <div className="optical-lightbox-strip">
            {previews.some(
              (p) => p.video !== preview.video || p.speed !== preview.speed,
            ) && (
              <label style={{ color: "var(--muted)", fontSize: 13 }}>
                试看画幅{" "}
                <Select
                  size="small"
                  value={preview.key}
                  onChange={setPreviewKey}
                  options={previews.map((p) => ({
                    label: p.name,
                    value: p.key,
                  }))}
                />
              </label>
            )}
            <div className="optical-lightbox-head">
              <div>
                <strong style={{ color: "var(--ink)" }}>
                  电影分镜轨道
                </strong>
                <span style={{ color: "var(--accent)", marginLeft: 8, fontWeight: 600 }}>
                  {selected.length >= minShots && isElastic
                    ? `（已选 ${selected.length} 幕 ✓ · 可继续加选至 ${maxShots} 幕）`
                    : `（当前已选 ${selected.length} / ${minShots} 幕）`}
                </span>
                <span className="obsidian-muted" style={{ marginLeft: 10 }}>
                  建议将采光最敞亮的客厅放入第 1 幕作为视频封面主视觉
                </span>
              </div>
              <Space size={8} wrap>
                <Segmented
                  size="small"
                  value={ratio}
                  onChange={(val) => setRatio(val as Ratio)}
                  options={[
                    { label: "3:4", value: "3:4" },
                    { label: "9:16", value: "9:16" },
                    { label: "16:9", value: "16:9" },
                  ]}
                />
                {selected.length > 0 && (
                  <Button
                    size="small"
                    className="optical-glass-btn"
                    icon={<Download size={13} />}
                    loading={downloading}
                    onClick={() => void download()}
                  >
                    存实景图发朋友圈 ({selected.length})
                  </Button>
                )}
              </Space>
            </div>

            <div className="optical-slots-grid">
              {Array.from({
                length: Math.max(minShots, selected.length),
              }).map((_, slotIdx) => {
                const shotId = selected[slotIdx];
                const isCoverSlot = slotIdx === 0;
                if (!shotId) {
                  return (
                    <div
                      key={slotIdx}
                      className={`optical-empty-slot wizard-film-slot is-empty${isCoverSlot ? " is-cover-slot" : ""}`}
                    >
                      <strong>
                        {isCoverSlot ? "第 1 幕 · 封面主镜" : `第 ${slotIdx + 1} 幕`}
                      </strong>
                      <small>空槽待点选</small>
                    </div>
                  );
                }
                const parsed = readShot(shotId);
                const st = parsed
                  ? stationMap.get(parsed.stationId)
                  : undefined;
                return (
                  <div
                    key={shotId}
                    className="optical-filled-slot wizard-film-slot is-filled"
                  >
                    <div className="optical-slot-thumb">
                      <ShotThumb
                        propertyId={property.id}
                        id={shotId}
                        url={viewUrlMap.get(shotId)}
                      />
                      <span className="optical-slot-order">
                        #{slotIdx + 1}
                        {isCoverSlot && " · 封面主镜"}
                      </span>
                      <button
                        type="button"
                        className="wizard-film-remove"
                        aria-label={`移除第 ${slotIdx + 1} 镜`}
                        onClick={() =>
                          updateCurrent(
                            selected.filter((_, i) => i !== slotIdx),
                          )
                        }
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                    <div className="optical-slot-meta">
                      <strong title={st?.room}>
                        {st?.room || "实景"}
                        {parsed?.framing === "custom" ? " · 自由构图" : ""}
                      </strong>
                      <div className="optical-slot-actions">
                        <button
                          type="button"
                          disabled={slotIdx === 0}
                          title="前移"
                          onClick={() => moveShot(slotIdx, -1)}
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          disabled={slotIdx === selected.length - 1}
                          title="后移"
                          onClick={() => moveShot(slotIdx, 1)}
                        >
                          →
                        </button>
                        {parsed && st && (
                          <button
                            data-diag="ui.StudioShotStep.取景"
                            type="button"
                            title="360° 微调构图"
                            onClick={() =>
                              setFraming({
                                shot: parsed,
                                room: st.room,
                                slot: slotIdx,
                              })
                            }
                          >
                            取景
                          </button>
                        )}
                        <button
                          data-diag="ui.StudioShotStep.下载"
                          type="button"
                          disabled={downloading}
                          title="下载单张"
                          onClick={() => void download(slotIdx)}
                        >
                          下载
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {isElastic &&
                selected.length >= minShots &&
                selected.length < maxShots && (
                  <div
                    className="optical-empty-slot is-expand-hint wizard-film-slot is-empty"
                    aria-label="可继续加选更多镜头"
                  >
                    <strong>+ 第 {selected.length + 1} 幕（可选）</strong>
                    <small>继续点选上方画面可扩充至 {maxShots} 幕</small>
                  </div>
                )}
            </div>
          </div>
        </>
      )}

      {framing && (
        <StationFramingModal
          propertyId={property.id}
          room={framing.room}
          initial={framing.shot}
          ratio={ratio}
          video={preview?.video ?? "9:16"}
          speed={preview?.speed}
          editing={framing.slot !== undefined}
          onClose={() => setFraming(null)}
          onSave={(yaw, pitch) => {
            const id = formatCustomShotId(framing.shot.stationId, yaw, pitch);
            const err = addShot(id, framing.slot);
            if (!err) setFraming(null);
            return err;
          }}
        />
      )}
    </section>
  );
}
