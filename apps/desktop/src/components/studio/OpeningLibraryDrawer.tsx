import { useCallback, useRef, useState } from "react";
import { App, Button, Drawer, Empty, Popconfirm, Space } from "antd";
import {
  AudioLines,
  Check,
  Edit3,
  Film,
  Scissors,
  Trash2,
  Upload,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { OpeningCaption } from "@keagent/shared-types";
import type { FactoryOpeningClip } from "../factoryClient";
import { MediaDrop } from "../MediaDrop";
import {
  OpeningCropModal,
  OpeningFilterBar,
  OpeningRenameModal,
  useOpeningClipFilter,
  useOpeningLibraryCrud,
  type OpeningDurationFilter,
} from "../OpeningLibraryShared";

export type { OpeningDurationFilter };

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
  onExportWav,
  onRemove,
}: {
  clip: FactoryOpeningClip;
  selected: boolean;
  disabled?: boolean;
  cachedCaptions?: OpeningCaption[];
  onSelect: () => void;
  onRename?: () => void;
  onExportWav?: () => void;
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

      {(onRename || onExportWav || onRemove) && (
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
          {onExportWav && (
            <button
              type="button"
              className="opening-tool-icon-btn"
              title="提取原声 WAV（可用于声音复刻）"
              disabled={disabled}
              onClick={(e) => {
                e.stopPropagation();
                onExportWav();
              }}
            >
              <AudioLines size={13} /> 提取原声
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

  const crud = useOpeningLibraryCrud({
    onChanged: onRefetchClips,
    onImported: (saved) => {
      onSelectClip(saved.id);
      void message.success("已存入片头库并选为本次开场视频");
      onClose();
    },
  });

  const getCachedCaptions = useCallback(
    (clip: FactoryOpeningClip) =>
      queryClient.getQueryData<OpeningCaption[]>([
        "opening-captions",
        clip.id,
      ]) ?? clip.captions,
    [queryClient],
  );

  const getSearchText = useCallback(
    (clip: FactoryOpeningClip, cues?: OpeningCaption[]) => {
      const meta = getOpeningClipDisplayMeta(clip, cues);
      return `${clip.name} ${meta.displayTitle} ${meta.quoteText}`;
    },
    [],
  );

  const { keyword, setKeyword, filter, setFilter, counts, filtered } =
    useOpeningClipFilter(clips, getCachedCaptions, getSearchText);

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
              disabled={disabled || crud.busy}
              onFiles={(files) => void crud.uploadOrCrop(undefined, files)}
            >
              <Space size={8} wrap>
                <Button
                  type="primary"
                  size="small"
                  icon={<Upload size={14} />}
                  loading={crud.busy && !crud.renaming && !crud.cropping}
                  disabled={disabled || crud.busy}
                  onClick={() => void crud.uploadOrCrop()}
                >
                  上传并存入片头库
                </Button>
                <Button
                  size="small"
                  icon={<Scissors size={14} />}
                  disabled={disabled || crud.busy}
                  onClick={() => crud.setCropping(true)}
                >
                  从长视频截取开头
                </Button>
              </Space>
            </MediaDrop>
          </div>

          <OpeningFilterBar
            keyword={keyword}
            onKeywordChange={setKeyword}
            filter={filter}
            onFilterChange={setFilter}
            counts={counts}
          />

          {filtered.length > 0 ? (
            <div className="studio-drawer-poster-grid">
              {filtered.map((clip) => (
                <OpeningVideoCard
                  key={clip.id}
                  clip={clip}
                  selected={clip.id === selectedId}
                  disabled={disabled || crud.busy}
                  cachedCaptions={getCachedCaptions(clip)}
                  onSelect={() => {
                    onSelectClip(clip.id);
                    onClose();
                  }}
                  onRename={() =>
                    crud.setRenaming({ id: clip.id, name: clip.name })
                  }
                  onExportWav={() => void crud.exportOriginalWav(clip.id)}
                  onRemove={() => void crud.removeClip(clip.id)}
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

      <OpeningRenameModal
        renaming={crud.renaming}
        busy={crud.busy}
        onChange={crud.setRenaming}
        onCancel={() => crud.setRenaming(undefined)}
        onSave={() => void crud.saveRename()}
      />

      <OpeningCropModal
        open={crud.cropping}
        busy={crud.busy}
        seconds={crud.cropSeconds}
        onSecondsChange={crud.setCropSeconds}
        onCancel={() => crud.setCropping(false)}
        onSubmit={(sec, files) => void crud.uploadOrCrop(sec, files)}
      />
    </>
  );
}
