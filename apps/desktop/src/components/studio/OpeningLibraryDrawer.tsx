import { useMemo, useRef, useState } from "react";
import {
  App,
  Button,
  Drawer,
  Empty,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Space,
} from "antd";
import {
  Check,
  Edit3,
  Film,
  Scissors,
  Search,
  Trash2,
  Upload,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { OpeningCaption } from "@keagent/shared-types";
import type { FactoryOpeningClip } from "../factoryClient";
import { MediaDrop } from "../MediaDrop";
import { useOpeningImport } from "../OpeningImport";
import { request } from "../panoramaClient";

export type OpeningDurationFilter = "all" | "ready" | "short" | "long";

const HASH_PREFIX_RE =
  /^(?:[0-9a-f]{14,}|mmexport\d+|wx_camera_\d+|vid_\d+|img_\d+|dji_\d+)/i;

export interface OpeningClipDisplayMeta {
  displayTitle: string;
  quoteText: string;
  rawFilename: string;
  isNoisyFilename: boolean;
  captionsReady: boolean;
  hasSpokenCues: boolean;
}

export function getOpeningClipDisplayMeta(
  clip: FactoryOpeningClip,
  cachedCaptions?: OpeningCaption[],
): OpeningClipDisplayMeta {
  const cues = cachedCaptions ?? clip.captions;
  const captionsReady = Array.isArray(cues);
  const fullQuote = (cues ?? [])
    .map((c) => c.text.trim())
    .filter(Boolean)
    .join("，");
  const hasSpokenCues = fullQuote.length > 0;

  const rawFilename = clip.name;
  const stem = rawFilename.replace(/\.(mp4|mov|mkv|webm)$/i, "").trim();
  const isNoisyFilename = HASH_PREFIX_RE.test(stem);

  let displayTitle = stem || rawFilename;
  if (isNoisyFilename) {
    // 剥离前导哈希/相机前缀（如 d829225482..._前11.6秒 -> 前11.6秒）
    const tail = stem
      .replace(
        /^(?:[0-9a-f]{14,}|mmexport\d+|wx_camera_\d+|vid_\d+|img_\d+|dji_\d+)[-_.\s]*/i,
        "",
      )
      .trim();
    if (hasSpokenCues) {
      displayTitle =
        fullQuote.length > 16 ? `${fullQuote.slice(0, 16)}…` : fullQuote;
    } else if (tail && !/^[0-9a-f_-]+$/i.test(tail)) {
      displayTitle = `实拍开场 · ${tail}`;
    } else {
      displayTitle = `实拍开场 (${clip.duration.toFixed(1)}秒)`;
    }
  }

  const quoteText = hasSpokenCues
    ? `“${fullQuote}”`
    : captionsReady
      ? "保持原片画面与原声（不叠加新字幕）"
      : "点击选用后自动识别开场台词";

  return {
    displayTitle,
    quoteText,
    rawFilename,
    isNoisyFilename,
    captionsReady,
    hasSpokenCues,
  };
}

function OpeningThumbStage({
  url,
  duration,
}: {
  url?: string;
  duration: number;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  const seekTarget = Math.min(0.18, Math.max(0.05, duration * 0.04));

  if (!url || failed) {
    return (
      <div className="opening-card-fallback" aria-hidden="true">
        <svg viewBox="0 0 160 100" className="opening-card-fallback-svg">
          <defs>
            <linearGradient id="opFallbackBg" x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#dbeafe" />
              <stop offset="100%" stopColor="#cbd5e1" />
            </linearGradient>
          </defs>
          <rect width="160" height="100" fill="url(#opFallbackBg)" />
          <circle cx="80" cy="38" r="15" fill="#94a3b8" />
          <path d="M50 98 C53 66, 107 66, 110 98 Z" fill="#475569" />
        </svg>
        <Film size={16} className="opening-card-fallback-icon" />
      </div>
    );
  }

  return (
    <video
      ref={videoRef}
      src={url}
      muted
      playsInline
      preload="metadata"
      aria-hidden="true"
      tabIndex={-1}
      onError={() => setFailed(true)}
      onLoadedData={(event) => {
        const el = event.currentTarget;
        if (el.currentTime === 0 && Number.isFinite(seekTarget)) {
          try {
            el.currentTime = seekTarget;
          } catch {
            // ignore seek failure on partial streams
          }
        }
      }}
      onMouseEnter={(event) => {
        void event.currentTarget.play().catch(() => {});
      }}
      onMouseLeave={(event) => {
        const el = event.currentTarget;
        el.pause();
        try {
          el.currentTime = seekTarget;
        } catch {
          // ignore
        }
      }}
    />
  );
}

export function OpeningVideoCard({
  clip,
  selected,
  disabled,
  cachedCaptions,
  onSelect,
  onRename,
  onRemove,
}: {
  clip: FactoryOpeningClip;
  selected: boolean;
  disabled?: boolean;
  cachedCaptions?: OpeningCaption[];
  onSelect: () => void;
  onRename?: () => void;
  onRemove?: () => void;
}) {
  const meta = getOpeningClipDisplayMeta(clip, cachedCaptions);

  return (
    <div
      className={`opening-visual-card-wrap${selected ? " is-selected" : ""}`}
    >
      <button
        type="button"
        disabled={disabled}
        className={`opening-visual-card wizard-part-chip${selected ? " is-selected" : ""}`}
        onClick={onSelect}
      >
        <div className="opening-visual-thumb">
          <OpeningThumbStage url={clip.url} duration={clip.duration} />
          <div className="opening-visual-scrim" aria-hidden="true" />
          <span
            className={`opening-ready-pill${meta.captionsReady ? " is-ready" : " is-pending"}`}
          >
            {meta.captionsReady ? "✓ 已就绪" : "待确认"}
          </span>
          {selected && (
            <span className="opening-selected-dot" aria-hidden="true">
              <Check size={12} />
            </span>
          )}
          <span className="opening-duration-pill">
            {clip.duration.toFixed(1)}s
          </span>
        </div>

        <div className="opening-visual-body">
          <strong className="opening-visual-title" title={meta.displayTitle}>
            {meta.displayTitle}
          </strong>
          <span
            className="opening-visual-quote"
            title={`${meta.quoteText}（${meta.rawFilename}）`}
          >
            {meta.quoteText}
          </span>
          <span className="opening-sr-filename">{meta.rawFilename}</span>
        </div>
      </button>

      {(onRename || onRemove) && (
        <div className="opening-visual-card-tools">
          {onRename && (
            <button
              type="button"
              className="opening-tool-icon-btn"
              title="修改好记的备注名称"
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                onRename();
              }}
            >
              <Edit3 size={13} /> 改名
            </button>
          )}
          {onRemove && (
            <Popconfirm
              title="从片头库移除这段开场视频？"
              okText="移除"
              cancelText="取消"
              disabled={disabled}
              onConfirm={onRemove}
            >
              <button
                type="button"
                className="opening-tool-icon-btn is-danger"
                title="从片头库移除"
                disabled={disabled}
                onClick={(e) => e.stopPropagation()}
              >
                <Trash2 size={13} />
              </button>
            </Popconfirm>
          )}
        </div>
      )}
    </div>
  );
}

export function OpeningLibraryDrawer({
  open,
  clips,
  selectedId,
  disabled,
  onClose,
  onSelectClip,
  onRefetchClips,
}: {
  open: boolean;
  clips: FactoryOpeningClip[];
  selectedId?: string;
  disabled?: boolean;
  onClose: () => void;
  onSelectClip: (id: string) => void;
  onRefetchClips: () => void;
}) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const { importClip } = useOpeningImport();

  const [keyword, setKeyword] = useState("");
  const [filter, setFilter] = useState<OpeningDurationFilter>("all");
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [cropping, setCropping] = useState(false);
  const [cropSeconds, setCropSeconds] = useState<number | null>(10);

  const orderedClips = useMemo(() => clips.slice().reverse(), [clips]);

  const getCachedCaptions = (clip: FactoryOpeningClip) =>
    queryClient.getQueryData<OpeningCaption[]>(["opening-captions", clip.id]) ??
    clip.captions;

  const counts = useMemo(() => {
    let ready = 0;
    let short = 0;
    let long = 0;
    for (const clip of orderedClips) {
      if (Array.isArray(getCachedCaptions(clip))) ready += 1;
      if (clip.duration <= 6) short += 1;
      else long += 1;
    }
    return { all: orderedClips.length, ready, short, long };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderedClips, open]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return orderedClips.filter((clip) => {
      const cues = getCachedCaptions(clip);
      if (filter === "ready" && !Array.isArray(cues)) return false;
      if (filter === "short" && clip.duration > 6) return false;
      if (filter === "long" && clip.duration <= 6) return false;

      if (!q) return true;
      const meta = getOpeningClipDisplayMeta(clip, cues);
      const hay =
        `${clip.name} ${meta.displayTitle} ${meta.quoteText}`.toLowerCase();
      return hay.includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderedClips, keyword, filter, open]);

  async function handleUploadToLibrary(cropSec?: number, files?: File[]) {
    setBusy(true);
    try {
      const saved = await importClip(files, {
        saveToLibrary: true,
        seconds: cropSec,
      });
      if (!saved) return;
      setCropping(false);
      await queryClient.invalidateQueries({ queryKey: ["opening-videos"] });
      onRefetchClips();
      onSelectClip(saved.id);
      void message.success("已存入片头库并选为本次开场视频");
      onClose();
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "上传开场视频失败",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveRename() {
    if (!renaming || !renaming.name.trim()) return;
    setBusy(true);
    try {
      await request("opening-video-rename", {
        id: renaming.id,
        name: renaming.name.trim(),
      });
      setRenaming(undefined);
      await queryClient.invalidateQueries({ queryKey: ["opening-videos"] });
      onRefetchClips();
      void message.success("已更新片头名称");
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "改名失败");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove(id: string) {
    setBusy(true);
    try {
      await request("opening-video-remove", { id });
      await queryClient.invalidateQueries({ queryKey: ["opening-videos"] });
      onRefetchClips();
      void message.success("已从片头库移除");
    } catch (error) {
      void message.error(error instanceof Error ? error.message : "移除失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        size="large"
        destroyOnHidden
        title={`真人开场片头库（共 ${clips.length} 条）`}
      >
        <div className="studio-drawer-body">
          <div className="studio-drawer-upload-banner">
            <div>
              <strong>无需离开当前创作页，直接管理与检索全部开场片头</strong>
              <p className="muted" style={{ margin: "2px 0 0" }}>
                支持按「说过的台词」或备注名搜索；新上传视频会自动存入个人片头库供下次复用（2–30
                秒，50MB 内）。
              </p>
            </div>
            <MediaDrop
              label="或直接拖入视频"
              disabled={disabled || busy}
              onFiles={(files) =>
                void handleUploadToLibrary(undefined, files)
              }
            >
              <Space size={8} wrap>
                <Button
                  type="primary"
                  size="small"
                  icon={<Upload size={14} />}
                  loading={busy && !renaming && !cropping}
                  disabled={disabled || busy}
                  onClick={() => void handleUploadToLibrary()}
                >
                  上传并存入片头库
                </Button>
                <Button
                  size="small"
                  icon={<Scissors size={14} />}
                  disabled={disabled || busy}
                  onClick={() => setCropping(true)}
                >
                  从长视频截取开头
                </Button>
              </Space>
            </MediaDrop>
          </div>

          <div className="studio-drawer-toolbar">
            <Input
              allowClear
              prefix={<Search size={15} />}
              placeholder="按台词或名称搜索，如：南北通透、学区、急售、西装…"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              style={{ flex: 1, minWidth: 220 }}
            />
            <Segmented
              value={filter}
              onChange={(val) => setFilter(val as OpeningDurationFilter)}
              options={[
                { label: `全部 (${counts.all})`, value: "all" },
                { label: `字幕就绪 (${counts.ready})`, value: "ready" },
                { label: `短开场 ≤6s (${counts.short})`, value: "short" },
                { label: `详讲 >6s (${counts.long})`, value: "long" },
              ]}
            />
          </div>

          {filtered.length > 0 ? (
            <div className="studio-drawer-poster-grid">
              {filtered.map((clip) => (
                <OpeningVideoCard
                  key={clip.id}
                  clip={clip}
                  selected={clip.id === selectedId}
                  disabled={disabled || busy}
                  cachedCaptions={getCachedCaptions(clip)}
                  onSelect={() => {
                    onSelectClip(clip.id);
                    onClose();
                  }}
                  onRename={() =>
                    setRenaming({ id: clip.id, name: clip.name })
                  }
                  onRemove={() => void handleRemove(clip.id)}
                />
              ))}
            </div>
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                clips.length === 0
                  ? "片头库还没有开场视频，点击上方「上传并存入片头库」即可添加"
                  : "没有找到匹配的开场视频，换个关键词试试"
              }
            />
          )}
        </div>
      </Drawer>

      <Modal
        title="修改开场视频备注名称"
        open={!!renaming}
        confirmLoading={busy}
        okText="保存名称"
        cancelText="取消"
        okButtonProps={{ disabled: !renaming?.name.trim() }}
        onCancel={() => setRenaming(undefined)}
        onOk={() => void handleSaveRename()}
      >
        <p className="muted" style={{ marginTop: 0 }}>
          建议改成「穿搭 + 适用房源」方便快速查找，例如：西装-通用好房开场.mp4
        </p>
        <Input
          maxLength={80}
          value={renaming?.name}
          onChange={(e) =>
            renaming && setRenaming({ ...renaming, name: e.target.value })
          }
          onPressEnter={() => void handleSaveRename()}
        />
      </Modal>

      <Modal
        title="从长视频截取前段作为开场"
        open={cropping}
        confirmLoading={busy}
        okText="选择视频并截取"
        cancelText="取消"
        okButtonProps={{
          disabled:
            cropSeconds === null || cropSeconds < 2 || cropSeconds > 30,
        }}
        onCancel={() => setCropping(false)}
        onOk={() =>
          cropSeconds !== null && void handleUploadToLibrary(cropSeconds)
        }
      >
        <MediaDrop
          label="或拖入要截取的视频"
          disabled={
            busy ||
            cropSeconds === null ||
            cropSeconds < 2 ||
            cropSeconds > 30
          }
          onFiles={(files) =>
            void handleUploadToLibrary(cropSeconds ?? undefined, files)
          }
        >
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
            <span>从视频起点保留秒数（2–30 秒）：</span>
            <InputNumber
              min={2}
              max={30}
              step={0.5}
              value={cropSeconds}
              onChange={setCropSeconds}
            />
          </label>
        </MediaDrop>
      </Modal>
    </>
  );
}
