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
  ArrowLeft,
  ArrowRight,
  Check,
  Compass,
  Download,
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
  disabled?: boolean;
  onChange: (value: Record<string, string[]>) => void;
}

export function StudioShotStep({
  properties,
  value,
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
      <section className="wizard-canvas-step">
        <div className="wizard-empty-box">
          <Empty description="请先在第一步选择房源" />
        </div>
      </section>
    );
  }

  function addShot(id: string, slot?: number) {
    if (slot === undefined && selected.length >= 6) {
      recordAction("blocked_shot_limit");
      return "已选满 6 个镜头，请先移除一个再选";
    }
    const shot = parseShotId(id);
    if (
      selected.some(
        (s, i) => i !== slot && readShot(s) && closeShots(parseShotId(s), shot),
      )
    ) {
      recordAction("blocked_shot_angle");
      return "这个角度和同一拍摄点已选的画面太接近了，请把画面多转动一点再选";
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
      if (r.saved) void toast.success("已保存 " + (r.count ?? 1) + " 张图片");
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
      className="wizard-canvas-step"
      aria-label="第二步：导播台挑选 6 个实景镜头"
    >
      <div className="wizard-step-header">
        <div>
          <h2>导播台挑选实景镜头（每套选满 6 镜）</h2>
          <p className="muted">
            按拍摄点浏览前/右/后/左四向高清画面，点击即可加入底部胶片轨；也可打开
            360° 自主取景精确构图，支持键盘 ← / → 切换拍摄点。
          </p>
        </div>
        <div className="wizard-step-header-actions">
          <span className="wizard-shot-counter">
            当前房源已选 <strong>{selected.length} / 6</strong> 镜
          </span>
        </div>
      </div>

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
                  className={`precheck-batch-dot${count === 6 ? " is-done" : " is-review"}`}
                />
                <span>
                  #{i + 1} {p.title}
                </span>
                <small>({count}/6)</small>
              </button>
            );
          })}
        </div>
      )}

      {vrImporting ? (
        <div className="wizard-loading-box">
          <Spin size="large" />
          <p style={{ marginTop: 12, fontWeight: 500 }}>
            正在为您获取该房源的 VR 全景图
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
          <p className="muted">请稍候，获取完成后会自动加载可选画面</p>
        </div>
      ) : materials.isPending ? (
        <div className="wizard-loading-box">
          <Spin size="large" />
          <p className="muted">正在加载 VR 全景拍摄点…</p>
        </div>
      ) : vrFailed && !scenes.length ? (
        <Alert
          type="warning"
          showIcon
          title="该房源的 VR 全景图获取失败"
          description={
            vrStatus.data?.error ||
            "请前往房源详情重新获取 VR 全景图后再来挑选镜头。"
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
            "暂时无法读取该房源的 VR 画面，请稍后重试",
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
                去房源详情导入素材
              </Link>
            </Space>
          }
        />
      ) : !scenes.length ? (
        <div className="wizard-empty-box">
          <Empty description="这套房源还没有导入 VR 全景图">
            <Link to={`/properties/${property.id}?tab=materials`}>
              <Button type="primary">前往房源详情导入 VR 全景图</Button>
            </Link>
          </Empty>
        </div>
      ) : (
        <>
          {/* 拍摄点编号矩阵 */}
          <div className="wizard-station-panel">
            <div className="wizard-station-head">
              <div>
                <strong>
                  拍摄点 {String(stationIndex + 1).padStart(2, "0")} ·{" "}
                  {station?.room || "空间"}
                </strong>
                <span className="muted" style={{ marginLeft: 10 }}>
                  共 {scenes.length} 个拍摄点
                </span>
              </div>
              <Space>
                <Button
                  data-diag="ui.StudioShotStep.上一机位"
                  size="small"
                  icon={<ArrowLeft size={14} />}
                  disabled={stationIndex === 0}
                  onClick={() => setStationIndex((i) => Math.max(0, i - 1))}
                >
                  上一拍摄点
                </Button>
                <Button
                  data-diag="ui.StudioShotStep.下一机位"
                  size="small"
                  disabled={stationIndex >= scenes.length - 1}
                  onClick={() =>
                    setStationIndex((i) => Math.min(scenes.length - 1, i + 1))
                  }
                >
                  下一拍摄点 <ArrowRight size={14} />
                </Button>
              </Space>
            </div>

            <div
              className="wizard-station-matrix"
              role="listbox"
              aria-label="拍摄点列表"
            >
              {scenes.map((scene, idx) => {
                const pickedHere = selected.filter(
                  (id) => readShot(id)?.stationId === scene.id,
                ).length;
                return (
                  <button
                    key={scene.id}
                    type="button"
                    className={`wizard-station-btn${idx === stationIndex ? " is-active" : ""}${pickedHere > 0 ? " has-picks" : ""}`}
                    title={`${String(idx + 1).padStart(2, "0")} · ${scene.room}`}
                    onClick={() => setStationIndex(idx)}
                  >
                    <span>{String(idx + 1).padStart(2, "0")}</span>
                    {pickedHere > 0 && <i>{pickedHere}</i>}
                  </button>
                );
              })}
            </div>

            {/* 四向实景高清大图 */}
            <div className="wizard-views-grid">
              {views.map((view) => {
                const pickOrder = selected.indexOf(view.id);
                const isPicked = pickOrder >= 0;
                const parsed = readShot(view.id);
                return (
                  <div
                    key={view.id}
                    className={`wizard-view-card${isPicked ? " is-picked" : ""}`}
                  >
                    <div className="wizard-view-photo">
                      <ShotThumb
                        propertyId={property.id}
                        id={view.id}
                        url={view.url}
                        alt={`${station?.room} ${view.label}`}
                      />
                      <button
                        type="button"
                        className="wizard-view-image-btn"
                        disabled={disabled}
                        onClick={() => toggleView(view.id)}
                      >
                        <span
                          className={`wizard-view-pill${isPicked ? " is-picked" : ""}`}
                        >
                          {isPicked ? (
                            <>
                              <Check size={13} /> 第 {pickOrder + 1} 镜
                            </>
                          ) : (
                            "+ 选入镜头"
                          )}
                        </span>
                      </button>
                    </div>
                    <div className="wizard-view-foot">
                      <span>{view.label}</span>
                      {parsed && station && (
                        <Button
                          size="small"
                          type="text"
                          icon={<Compass size={13} />}
                          disabled={disabled}
                          onClick={() =>
                            setFraming({ shot: parsed, room: station.room })
                          }
                        >
                          360° 自主取景
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* 底部 6 镜胶片排布轨 */}
          <div className="wizard-filmstrip-panel">
            {previews.some(
              (p) => p.video !== preview.video || p.speed !== preview.speed,
            ) && (
              <label>
                试看搭配{" "}
                <Select
                  value={preview.key}
                  onChange={setPreviewKey}
                  options={previews.map((p) => ({
                    label: p.name,
                    value: p.key,
                  }))}
                />
              </label>
            )}
            <div className="wizard-filmstrip-head">
              <div>
                <strong>已选 6 镜胶片排布轨（{selected.length} / 6）</strong>
                <span className="muted" style={{ marginLeft: 10 }}>
                  成片将按第 1 镜至第 6 镜顺序横摇播放，第 1
                  镜默认作为封面实景底图
                </span>
              </div>
              <Space wrap>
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
                <Button
                  size="small"
                  icon={<Download size={13} />}
                  loading={downloading}
                  disabled={!selected.length}
                  onClick={() => void download()}
                >
                  下载已选静图 ({selected.length})
                </Button>
              </Space>
            </div>

            <div className="wizard-filmstrip-slots">
              {Array.from({ length: 6 }).map((_, slotIdx) => {
                const shotId = selected[slotIdx];
                if (!shotId) {
                  return (
                    <div key={slotIdx} className="wizard-film-slot is-empty">
                      <span>第 {slotIdx + 1} 镜</span>
                      <small>点击上方画面加入</small>
                    </div>
                  );
                }
                const parsed = readShot(shotId);
                const st = parsed
                  ? stationMap.get(parsed.stationId)
                  : undefined;
                return (
                  <div key={shotId} className="wizard-film-slot is-filled">
                    <div className="wizard-film-thumb">
                      <ShotThumb
                        propertyId={property.id}
                        id={shotId}
                        url={viewUrlMap.get(shotId)}
                      />
                      <span className="wizard-film-order">
                        #{slotIdx + 1}
                        {slotIdx === 0 && " · 封面首镜"}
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
                    <div className="wizard-film-meta">
                      <strong title={st?.room}>
                        {st?.room || "实景"}
                        {parsed?.framing === "custom" ? " · 自定义视角" : ""}
                      </strong>
                      <div className="wizard-film-actions">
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
