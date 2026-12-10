import { ShotThumb } from "./ShotThumb";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Checkbox,
  Empty,
  Modal,
  Progress,
  Segmented,
  Select,
  Space,
  Spin,
  App,
} from "antd";
import { Link } from "react-router-dom";
import { factoryRequest } from "./factoryClient";
import { StationFramingModal } from "./StationFramingModal";
import {
  isVrImporting,
  vrProgressPercent,
  vrStatusQuery,
} from "../lib/propertyVr";
import { formatClientError } from "../lib/userError";
import {
  parseShotId,
  formatCustomShotId,
  closeShots,
  type Shot,
  type Ratio,
} from "../../electron/production/shot-framing.mjs";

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
export function FactoryImagePicker({
  properties,
  value,
  onConfirm,
  onClose,
  videoAspectRatio = "mixed",
  minShots = 6,
  maxShots = 16,
}: {
  properties: { id: string; title: string }[];
  value: Record<string, string[]>;
  onConfirm: (value: Record<string, string[]>) => void;
  onClose: () => void;
  videoAspectRatio?: "9:16" | "16:9" | "mixed";
  minShots?: number;
  maxShots?: number;
}) {
  const client = useQueryClient();
  const [index, setIndex] = useState(0),
    [stationIndex, setStationIndex] = useState(0);
  const [selection, setSelection] = useState(value),
    [ratio, setRatio] = useState<Ratio>("3:4");
  const [framing, setFraming] = useState<{
    shot: Shot;
    room: string;
    slot?: number;
  } | null>(null);
  const [downloading, setDownloading] = useState(false);
  const { message: toast } = App.useApp();
  const property = properties[index];
  const vrStatus = useQuery({
    ...vrStatusQuery(property.id, false),
    enabled: !!window.desktop && property.id !== "panorama-cc0-sample",
  });
  const vrImporting = isVrImporting(vrStatus.data);
  const vrFailed = vrStatus.data?.phase === "failed";
  const materials = useQuery({
    queryKey: ["factory-image-materials", property.id],
    queryFn: () =>
      factoryRequest<{ scenes: Station[] }>("materials", {
        propertyId: property.id,
      }),
    enabled: !vrImporting,
    retry: false,
    staleTime: 300000,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (vrStatus.data?.phase === "succeeded") {
      void client.invalidateQueries({
        queryKey: ["factory-image-materials", property.id],
      });
    }
  }, [client, property.id, vrStatus.data?.phase]);
  const scenes = materials.data?.scenes || [];
  const station = scenes[stationIndex];
  const pictures = useQuery({
    ...viewQuery(property.id, station?.id || ""),
    enabled: !!station,
  });
  const nextStation = scenes[stationIndex + 1];
  useEffect(() => {
    if (nextStation)
      void client.prefetchQuery(viewQuery(property.id, nextStation.id));
  }, [client, property.id, nextStation]);
  const selected = selection[property.id] || [];
  const update = (ids: string[]) =>
    setSelection((current) => ({ ...current, [property.id]: ids }));
  useEffect(() => {
    if (!materials.data) return;
    const valid = new Set(materials.data.scenes.map((s) => s.id));
    setSelection((current) => ({
      ...current,
      [property.id]: (current[property.id] || []).filter((id) =>
        valid.has(readShot(id)?.stationId || ""),
      ),
    }));
  }, [property.id, materials.data]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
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
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [framing, scenes.length]);
  const ready = properties.filter(
    (p) => (selection[p.id]?.length ?? 0) >= minShots,
  ).length;
  function addShot(id: string, slot?: number) {
    if (slot === undefined && selected.length >= maxShots)
      return maxShots > minShots
        ? `最多可选 ${maxShots} 镜，请先移除一个镜头`
        : "已选满六镜，请先移除一个镜头";
    const shot = parseShotId(id);
    if (
      selected.some(
        (s, i) => i !== slot && readShot(s) && closeShots(parseShotId(s), shot),
      )
    )
      return "这个角度和同一拍摄点已选的画面太接近了，请把画面多转动一点再选";
    if (slot === undefined) update([...selected, id]);
    else update(selected.map((v, i) => (i === slot ? id : v)));
  }
  async function download(slot?: number) {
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
  function changeProperty(i: number) {
    setIndex(i);
    setStationIndex(0);
  }
  return (
    <Modal
      open
      centered
      title="选择视频图片"
      width={1160}
      onCancel={onClose}
      className="factory-image-modal"
      classNames={{ body: "factory-image-picker" }}
      footer={
        <div className="factory-picker-footer">
          <span role="status">
            已完成 {ready} / {properties.length} 套房源选图
          </span>
          <Space>
            <Button data-diag="ui.FactoryImagePicker.取消" onClick={onClose}>
              取消
            </Button>
            <Button
              data-diag="ui.FactoryImagePicker.确认选图"
              type="primary"
              disabled={
                ready !== properties.length ||
                materials.isPending ||
                !!materials.error
              }
              onClick={() =>
                onConfirm(
                  Object.fromEntries(
                    properties.map((p) => [p.id, selection[p.id]]),
                  ),
                )
              }
            >
              确认选图
            </Button>
          </Space>
        </div>
      }
    >
      <div className="factory-image-toolbar">
        <Space wrap>
          {properties.length > 1 ? (
            <Select
              aria-label="选图房源"
              value={index}
              onChange={changeProperty}
              options={properties.map((p, i) => ({ value: i, label: p.title }))}
            />
          ) : (
            <strong>{property.title}</strong>
          )}
          <span>
            视频成片：
            {videoAspectRatio === "mixed" ? "按所选模板" : videoAspectRatio}
          </span>
        </Space>
        <Space wrap title="仅影响静图下载">
          <span>已选下载规格</span>
          <Segmented<Ratio>
            options={["3:4", "9:16", "16:9"]}
            value={ratio}
            onChange={setRatio}
          />
        </Space>
      </div>
      {vrImporting ? (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
            padding: "36px 16px",
          }}
        >
          <Spin size="large" />
          <strong>
            正在为您获取该房源的 VR 全景图
            {vrStatus.data && vrStatus.data.total > 0
              ? `（已完成 ${vrStatus.data.completed}/${vrStatus.data.total}）`
              : "…"}
          </strong>
          {vrStatus.data && vrStatus.data.total > 0 && (
            <div style={{ width: 260, maxWidth: "80%" }}>
              <Progress
                percent={vrProgressPercent(vrStatus.data)}
                size="small"
                status="active"
              />
            </div>
          )}
          <span className="muted">请稍候，获取完成后会自动加载可选画面</span>
        </div>
      ) : materials.isPending ? (
        <Spin />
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
            <Link
              to={`/properties/${property.id}?tab=materials`}
              onClick={onClose}
            >
              <Button size="small" type="primary">
                前往房源详情重试
              </Button>
            </Link>
          }
        />
      ) : materials.error ? (
        <Alert
          type="error"
          title="暂时无法加载 VR 画面"
          description={formatClientError(
            materials.error,
            "请稍后重试或前往房源详情导入 VR 全景图",
          )}
          action={
            <Button
              data-diag="ui.FactoryImagePicker.重试"
              onClick={() => void materials.refetch()}
            >
              重试
            </Button>
          }
        />
      ) : !station ? (
        <Empty
          description={
            <Link
              to={"/properties/" + property.id + "?tab=materials"}
              onClick={onClose}
            >
              去房源详情导入 VR 全景图
            </Link>
          }
        />
      ) : (
        <>
          <nav className="factory-stations" aria-label="选择拍摄点">
            {scenes.map((s, i) => (
              <Button
                key={s.id}
                type={stationIndex === i ? "primary" : "default"}
                aria-label={`拍摄点 ${i + 1} · ${s.room}`}
                aria-current={stationIndex === i}
                onClick={() => setStationIndex(i)}
              >
                {String(i + 1).padStart(2, "0")}
                {selected.some((id) => readShot(id)?.stationId === s.id) && (
                  <i />
                )}
              </Button>
            ))}
          </nav>
          <strong>
            拍摄点 {String(stationIndex + 1).padStart(2, "0")} · {station.room}
          </strong>
          {pictures.isPending ? (
            <div className="factory-image-loading">
              <Spin />
            </div>
          ) : pictures.error ? (
            <Alert
              type="error"
              title={pictures.error.message}
              action={
                <Button
                  data-diag="ui.FactoryImagePicker.重试"
                  onClick={() => void pictures.refetch()}
                >
                  重试
                </Button>
              }
            />
          ) : (
            <div className="factory-image-grid">
              {pictures.data.views.map((v) => {
                const shot = parseShotId(v.id),
                  checked = selected.includes(v.id);
                return (
                  <article
                    key={v.id}
                    className={
                      "factory-image-option " + (checked ? "is-selected" : "")
                    }
                  >
                    <div className="factory-view-photo">
                      <ShotThumb
                        propertyId={property.id}
                        id={v.id}
                        url={v.url}
                        alt={v.label}
                      />
                      <i
                        style={{
                          aspectRatio:
                            videoAspectRatio === "16:9" ? "16/9" : "9/16",
                        }}
                      />
                      <Checkbox
                        aria-label={v.label}
                        checked={checked}
                        disabled={!checked && selected.length >= maxShots}
                        onChange={() => {
                          if (checked)
                            update(selected.filter((s) => s !== v.id));
                          else {
                            const issue = addShot(v.id);
                            if (issue) void toast.warning(issue);
                          }
                        }}
                      >
                        {checked ? "已选" : "选为镜头"}
                      </Checkbox>
                    </div>
                    <div className="factory-view-actions">
                      <span>
                        {v.label} · {shot.yaw}°
                      </span>
                      <Button
                        data-diag="ui.FactoryImagePicker.自主取景"
                        size="small"
                        disabled={selected.length >= maxShots}
                        onClick={() => setFraming({ shot, room: station.room })}
                      >
                        自主取景
                      </Button>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
          <Space wrap>
            <Button
              disabled={!stationIndex}
              onClick={() => setStationIndex((i) => i - 1)}
            >
              ← 上一机位
            </Button>
            <Button
              data-diag="ui.FactoryImagePicker.下一机位 →"
              disabled={!nextStation}
              onClick={() => setStationIndex((i) => i + 1)}
            >
              下一机位 →
            </Button>
            <Button
              data-diag="ui.FactoryImagePicker.跳过并看下一个"
              type="text"
              disabled={!nextStation}
              onClick={() => setStationIndex((i) => i + 1)}
            >
              跳过并看下一个
            </Button>
          </Space>
        </>
      )}
      <div className="factory-image-toolbar factory-selected-title">
        <strong>
          已选画面 {selected.length}/
          {maxShots > minShots ? `${minShots}~${maxShots}` : minShots} ·
          按成片顺序排列
        </strong>
        <Space>
          <Button
            loading={downloading}
            disabled={!selected.length}
            onClick={() => void download()}
          >
            一键下载已选 ({selected.length})
          </Button>
          <Button
            data-diag="ui.FactoryImagePicker.清空选择"
            disabled={!selected.length}
            onClick={() => update([])}
          >
            清空选择
          </Button>
        </Space>
      </div>
      <ol className="factory-selected-shots" aria-label="成片镜头顺序">
        {selected.map((id, i) => {
          const shot = readShot(id);
          if (!shot) return null;
          const st = scenes.find((s) => s.id === shot.stationId);
          const views =
            client.getQueryData<{ views: View[] }>(
              viewQuery(property.id, shot.stationId).queryKey,
            )?.views || st?.views;
          return (
            <li key={id}>
              <ShotThumb
                propertyId={property.id}
                id={id}
                url={views?.find((v) => v.id === id)?.url}
              />
              <strong>
                第 {i + 1} 镜 · {st?.room} · {shot.yaw}°{" "}
                {shot.framing === "custom" ? "自取" : ""}
              </strong>
              <div>
                <Button
                  data-diag="ui.FactoryImagePicker.下载单张"
                  size="small"
                  disabled={downloading}
                  onClick={() => void download(i)}
                >
                  下载单张
                </Button>
                <Button
                  data-diag="ui.FactoryImagePicker.重调取景"
                  size="small"
                  onClick={() =>
                    setFraming({ shot, room: st?.room || "", slot: i })
                  }
                >
                  重调取景
                </Button>
                {[-1, 1].map((d) => (
                  <Button
                    size="small"
                    key={d}
                    aria-label={d < 0 ? "前移" : "后移"}
                    disabled={i + d < 0 || i + d >= selected.length}
                    onClick={() => {
                      const next = [...selected];
                      [next[i], next[i + d]] = [next[i + d], next[i]];
                      update(next);
                    }}
                  >
                    {d < 0 ? "前移" : "后移"}
                  </Button>
                ))}
                <Button
                  data-diag="ui.FactoryImagePicker.移除"
                  size="small"
                  onClick={() => update(selected.filter((s) => s !== id))}
                >
                  移除
                </Button>
              </div>
            </li>
          );
        })}
      </ol>
      {properties.length > 1 && (
        <Space>
          <Button
            data-diag="ui.FactoryImagePicker.上一套房源"
            disabled={!index}
            onClick={() => changeProperty(index - 1)}
          >
            上一套房源
          </Button>
          <Button
            data-diag="ui.FactoryImagePicker.下一套房源"
            disabled={index + 1 >= properties.length}
            onClick={() => changeProperty(index + 1)}
          >
            下一套房源
          </Button>
        </Space>
      )}
      {framing && (
        <StationFramingModal
          room={framing.room}
          initial={framing.shot}
          propertyId={property.id}
          video={videoAspectRatio}
          ratio={ratio}
          editing={framing.slot !== undefined}
          onClose={() => setFraming(null)}
          onSave={(yaw, pitch) => {
            const issue = addShot(
              formatCustomShotId(framing.shot.stationId, yaw, pitch),
              framing.slot,
            );
            if (!issue) setFraming(null);
            return issue;
          }}
        />
      )}
    </Modal>
  );
}
