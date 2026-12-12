import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  estimateBodyMs,
  isDefaultTour,
  panoramaTiming,
} from "../../electron/production/panorama-sequence.mjs";
import { PreviewImage, PreviewVideo, thumbnailURL } from "./MediaPreview";
import { IncidentUpload } from "./DiagnosticUpload";
import {
  Alert,
  Button,
  Collapse,
  Input,
  InputNumber,
  Progress,
  Segmented,
  Select,
  Space,
  Tag,
} from "antd";
import { coverHooks } from "../../electron/production/cover-hooks.mjs";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Clapperboard,
  Clock,
  Download,
  FileText,
  Film,
  Music2,
  Play,
  RefreshCw,
  Send,
  Type,
} from "lucide-react";
import type {
  BackgroundMusicSelection,
  PanoramaScene,
  PanoramaSegment,
  PanoramaSequenceTiming,
} from "@keagent/shared-types";
import { formatDate } from "./common";
import { BuiltinMusicPicker, musicGroup, useMusicTracks } from "./MusicLibrary";
import {
  phaseLabel,
  type FactoryAction,
  type FactoryDetail,
  type FactoryPhase,
  type FactoryRow,
} from "./factoryClient";
import { theaterProgress } from "../lib/productionResults";
import { ReviewShotDialog } from "./ReviewShotDialog";
import { OpeningPreview } from "./OpeningCaptions";
import { TransitionPreview } from "./studio/TransitionPreview";
import { request, stageNames } from "./panoramaClient";
import { CoverRenderStage } from "./CoverRenderStage";
import { usesListingCoverRows } from "../../electron/production/listing-cover-rows.mjs";
import {
  charCount,
  checkListingLine1,
  checkListingLine3,
  checkListingReason,
  checkRange,
  checkSegmentLength,
  checkShortTourLines,
  checkStandardTitle,
  defaultListingSpecs,
  estimateSpeechSeconds,
  joinListingCustomLines,
  joinShortTourTitle,
  splitListingCustomLines,
  splitShortTourTitle,
  type CharCheck,
} from "../lib/copyLimits";

const phaseColor: Partial<Record<FactoryPhase, string>> = {
  preparing: "processing",
  review: "warning",
  queued: "processing",
  running: "processing",
  archiving: "processing",
  done: "success",
  archived: "success",
  failed: "error",
  archiveFailed: "error",
};

export function FactoryPhaseTag({ phase }: { phase: FactoryPhase }) {
  return <Tag color={phaseColor[phase]}>{phaseLabel[phase]}</Tag>;
}

function CharMeter({ check, extra }: { check: CharCheck; extra?: string }) {
  const warn = check.valid && check.count > check.max * 0.9;
  const stateClass = !check.valid ? "is-invalid" : warn ? "is-warn" : "";
  return (
    <div className="precheck-field-meta" style={{ marginTop: 6 }}>
      <span style={{ color: !check.valid ? "var(--rose)" : undefined }}>
        {check.message}
        {extra ? ` · ${extra}` : ""}
      </span>
      <span className={`char-counter-pill ${stateClass}`}>
        {check.count} / {check.min}–{check.max} 字
      </span>
    </div>
  );
}

function NarrationRateSlider({
  rate,
  automatic,
  disabled,
  onChange,
}: {
  rate: number;
  automatic: number;
  disabled: boolean;
  onChange: (rate: number | "auto") => void;
}) {
  const min = 0.5,
    max = 2;
  // Each half of the track spans from the recommendation to one synthesis limit.
  const center =
    automatic > min && automatic < max ? automatic : (min + max) / 2;
  const position =
    (100 * (rate - center)) / (rate < center ? center - min : max - center);
  function select(value: number) {
    const rounded = Math.max(min, Math.min(max, Math.round(value * 100) / 100));
    onChange(rounded === automatic ? "auto" : rounded);
  }
  return (
    <>
      <label>
        <strong>后段配音语速</strong>
        <output>{rate.toFixed(2)}×</output>
        <input
          data-diag-change="edit.FactoryResult.后段配音语速"
          type="range"
          aria-label="后段配音语速"
          min={-100}
          max={100}
          step="any"
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={rate}
          aria-valuetext={`${rate.toFixed(2)} 倍`}
          value={position}
          disabled={disabled}
          onChange={(e) => {
            const offset = e.currentTarget.valueAsNumber / 100;
            select(
              center + offset * (offset < 0 ? center - min : max - center),
            );
          }}
          onKeyDown={(e) => {
            const steps: Record<string, number> = {
              ArrowLeft: -0.01,
              ArrowDown: -0.01,
              ArrowRight: 0.01,
              ArrowUp: 0.01,
              PageDown: -0.1,
              PageUp: 0.1,
            };
            if (
              e.key === "Home" ||
              e.key === "End" ||
              Object.hasOwn(steps, e.key)
            ) {
              e.preventDefault();
              select(
                e.key === "Home"
                  ? min
                  : e.key === "End"
                    ? max
                    : rate + steps[e.key],
              );
            }
          }}
        />
      </label>
      <div className="precheck-field-meta review-rate-marks">
        <span>慢 · 0.50×</span>
        <span>
          {center === automatic ? "自动推荐" : "中间档"} {center.toFixed(2)}×
        </span>
        <span>快 · 2.00×</span>
      </div>
    </>
  );
}

function ReviewMusicMixer({
  voiceVolume = 100,
  onVoiceVolumeChange,
  hasOpening = false,
  music,
  tracks,
  loading,
  disabled,
  onChange,
}: {
  voiceVolume?: number;
  onVoiceVolumeChange?: (next: number) => void;
  hasOpening?: boolean;
  music: BackgroundMusicSelection | null;
  tracks: ReturnType<typeof useMusicTracks>["data"] extends
    (infer T)[] | undefined
    ? T[]
    : never;
  loading?: boolean;
  disabled?: boolean;
  onChange: (next: BackgroundMusicSelection | null) => void;
}) {
  const musicId = music?.id ?? "";
  const volume = music?.volume ?? 15;
  const ducking = music?.ducking ?? true;
  const matchedTrack = tracks.find((t) => t.id === musicId);

  const selectTrack = (nextId: string) => {
    if (!nextId) {
      onChange(null);
      return;
    }
    onChange({
      id: nextId,
      volume: music ? music.volume : 15,
      ducking,
    });
  };

  return (
    <div className="review-music-mixer">
      {onVoiceVolumeChange && (
        <div className="review-voice-volume-block">
          <div className="review-music-mixer-head">
            <strong>AI 配音音量</strong>
            {hasOpening && (
              <span className="muted" style={{ fontSize: 12 }}>
                仅调节后段 AI 配音，方便与开场真人原声对齐
              </span>
            )}
          </div>
          <label className="review-music-slider-label">
            <span>人声响度</span>
            <output>{voiceVolume}%</output>
            <input
              data-diag-change="edit.FactoryResult.AI配音音量"
              type="range"
              aria-label="AI 配音音量"
              min={20}
              max={300}
              step={5}
              value={voiceVolume}
              disabled={disabled}
              onChange={(e) =>
                onVoiceVolumeChange(Number(e.currentTarget.value))
              }
            />
          </label>
          <div className="review-music-presets">
            {(
              [
                ["柔和 60%", 60],
                ["标准 100%", 100],
                ["增强 140%", 140],
                ["洪亮 180%", 180],
                ["强力放大 250%", 250],
              ] as const
            ).map(([label, preset]) => (
              <button
                key={preset}
                type="button"
                disabled={disabled}
                className={`review-music-preset-btn${voiceVolume === preset ? " is-active" : ""}`}
                onClick={() => onVoiceVolumeChange(preset)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        className="review-music-mixer-head"
        style={
          onVoiceVolumeChange
            ? { paddingTop: 10, borderTop: "1px dashed var(--line)" }
            : undefined
        }
      >
        <strong>背景配乐与音量</strong>
        <div className="review-music-picker-row">
          <Select
            size="small"
            aria-label="审阅页选择背景音乐"
            showSearch={{ optionFilterProp: "label" }}
            value={musicId}
            loading={loading}
            disabled={disabled}
            style={{ minWidth: 180, flex: 1 }}
            options={[
              { value: "", label: "不使用背景音乐" },
              ...(musicId && !matchedTrack
                ? [{ value: musicId, label: "所选曲目不可用", disabled: true }]
                : []),
              ...[...new Set(tracks.map((t) => musicGroup(t)))].map(
                (group) => ({
                  label: group,
                  options: tracks
                    .filter((t) => musicGroup(t) === group)
                    .map((t) => ({ value: t.id, label: t.name })),
                }),
              ),
            ]}
            onChange={selectTrack}
          />
          <BuiltinMusicPicker
            tracks={tracks}
            disabled={Boolean(disabled)}
            onSelect={selectTrack}
          />
        </div>
      </div>

      {music && (
        <div className="review-music-volume-row">
          <label className="review-music-slider-label">
            <span>配乐音量</span>
            <output>{volume}%</output>
            <input
              data-diag-change="edit.FactoryResult.背景音乐音量"
              type="range"
              aria-label="背景音乐音量"
              min={0}
              max={200}
              value={volume}
              disabled={disabled}
              onChange={(e) =>
                onChange({
                  ...music,
                  volume: Number(e.currentTarget.value),
                })
              }
            />
          </label>
          <div className="review-music-presets">
            {(
              [
                ["轻柔衬托 15%", 15],
                ["适中 25%", 25],
                ["明显 60%", 60],
                ["强配乐 100%", 100],
                ["放大 160%", 160],
              ] as const
            ).map(([label, preset]) => (
              <button
                key={preset}
                type="button"
                disabled={disabled}
                className={`review-music-preset-btn${volume === preset ? " is-active" : ""}`}
                onClick={() => onChange({ ...music, volume: preset })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function renderTimelineState(row: FactoryDetail) {
  const phase = row.phase;
  const stage = row.stage;
  const displayProgress = theaterProgress(row);
  const isPrep = phase === "pending" || phase === "preparing";
  const isQueued = phase === "queued";
  const isRunning = phase === "running";
  const isArchiving = phase === "archiving";
  const isDone = phase === "done" || phase === "archived";

  let activeIndex = 0;
  if (isPrep) activeIndex = 0;
  else if (isQueued) activeIndex = 1;
  else if (isRunning) {
    if (stage === "images" || stage === "tts" || stage === "tts_wait")
      activeIndex = 1;
    else if (stage === "cover") activeIndex = 3;
    else activeIndex = 2;
  } else if (isArchiving) activeIndex = 3;
  else if (isDone) activeIndex = 4;

  const steps = [
    {
      title: "房源素材与文案核对",
      desc: isPrep
        ? "正在读取 VR 实景并生成文案与封面"
        : `已完成 ${row.draft?.scenes?.length || row.setup?.sceneIds?.length || 6} 镜实景与文案定稿`,
    },
    {
      title: "AI 语音配音与节奏对齐",
      desc:
        activeIndex === 1
          ? isQueued
            ? "排队中，稍后将自动开始制作"
            : stage === "tts_wait"
              ? "配音服务繁忙，正在等待重试"
              : "正在合成配音并匹配字幕时间"
          : activeIndex > 1
            ? "配音与字幕已就绪"
            : "等待执行",
    },
    {
      title: "本机运镜、字幕与成片合成",
      desc:
        activeIndex === 2
          ? `正在制作视频（已完成 ${displayProgress}%）`
          : activeIndex > 2
            ? "视频画面与配音合成已完成"
            : "等待执行",
    },
    {
      title: "生成封面并保存到作品库",
      desc:
        activeIndex === 3
          ? "正在生成封面并保存到「作品与发布」"
          : activeIndex > 3
            ? "成片已就绪，可直接验收与发布"
            : "等待执行",
    },
  ];

  return { activeIndex, steps };
}

export function FactoryTaskDetail({
  row,
  reviewing,
  segments,
  scenes,
  coverTitle,
  coverReason,
  dirty,
  busy,
  regenerating,
  batchRows,
  hasNextReview,
  onSelectTask,
  billingPath,
  onEdit,
  onCamera,
  onEditCover,
  reviewRate,
  onReviewRate,
  reviewVoiceVolume,
  onReviewVoiceVolume,
  reviewBackgroundMusic,
  onReviewBackgroundMusic,
  onRegenerateScript,
  onSave,
  onConfirm,
  reviewCost,
  reviewPriceLoading,
  onBack,
  onRefreshPrice,
  onAct,
  onExport,
}: {
  row: FactoryDetail;
  reviewing: boolean;
  segments: PanoramaSegment[];
  scenes: PanoramaScene[];
  coverTitle: string;
  coverReason: string;
  dirty: boolean;
  busy: boolean;
  regenerating?: boolean;
  batchRows?: FactoryRow[];
  hasNextReview?: boolean;
  onSelectTask?: (id: string) => void;
  billingPath?: string;
  onEdit: (id: string, text: string) => void;
  onCamera: (
    id: string,
    camera: Partial<
      Pick<PanoramaScene, "yaw" | "pitch" | "direction" | "spatial">
    >,
  ) => void;
  onEditCover: (changes: { coverTitle?: string; coverReason?: string }) => void;
  reviewRate?: number | "auto";
  onReviewRate: (rate: number | "auto") => void;
  reviewVoiceVolume?: number;
  onReviewVoiceVolume?: (volume: number) => void;
  reviewBackgroundMusic?: BackgroundMusicSelection | null;
  onReviewBackgroundMusic?: (music: BackgroundMusicSelection | null) => void;
  onRegenerateScript?: () => void;
  onSave: () => void;
  onConfirm: () => void;
  reviewCost?: number;
  reviewPriceLoading?: boolean;
  onBack: () => void;
  onRefreshPrice: () => void;
  onAct: (action: FactoryAction) => void;
  onExport: (action: () => Promise<unknown>) => void;
}) {
  const [screenTab, setScreenTab] = useState<"video" | "cover">("video");
  const [shot, setShot] = useState<{ draftId: string; sceneId: string }>();
  const { draft, job, config } = row;
  const musicTracks = useMusicTracks(!!window.desktop && reviewing);
  const activeVoiceVolume =
    reviewVoiceVolume ??
    draft?.config.voiceVolume ??
    config?.voiceVolume ??
    100;
  const activeMusic =
    reviewBackgroundMusic !== undefined
      ? reviewBackgroundMusic
      : (draft?.config.backgroundMusic ?? config?.backgroundMusic ?? null);
  const selectedMusicTrack = activeMusic
    ? musicTracks.data?.find((t) => t.id === activeMusic.id)
    : undefined;
  const shotIndex =
    shot?.draftId === draft?.id
      ? scenes.findIndex((s) => s.id === shot?.sceneId)
      : -1;
  const transitionText = segments
    .map((segment) => segment.text.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join("\n");
  const effectiveConfig = job?.config || draft?.config || config;
  const spatial = effectiveConfig?.cameraMode === "spatial";
  const coverTemplate = draft?.templateSnapshot?.cover;
  const engineListing = usesListingCoverRows(draft?.templateSnapshot);
  const listingCover = engineListing || coverTemplate?.imageSource === "listing-frame";
  const isShortTour =
    !listingCover &&
    (coverTemplate?.design === "short-tour" ||
      draft?.config.design === "short-tour");
  const editable = reviewing && row.phase === "review";
  const finished = job?.status === "succeeded";
  const inTheater = [
    "pending",
    "preparing",
    "queued",
    "running",
    "archiving",
  ].includes(row.phase);

  // 1) 严格封面标题字数校验
  const fallbackLine1 =
    draft?.property.community || draft?.property.title || row.propertyTitle;
  const fallbackLine2 = draft?.property.sellingPoints?.[0] || "";
  const fallbackLine3 = defaultListingSpecs(draft?.property);
  const [listingLine1, listingLine3] = splitListingCustomLines(
    coverTitle,
    fallbackLine1,
    fallbackLine3,
  );
  const [shortLine1, shortLine2] = splitShortTourTitle(
    coverTitle,
    fallbackLine1,
    fallbackLine2,
  );

  const listingLine1Check = listingCover
    ? checkListingLine1(listingLine1)
    : undefined;
  const listingReasonCheck = engineListing
    ? checkRange(coverReason, 4, 14, "封面第二行卖点短句")
    : listingCover
    ? checkListingReason(coverReason)
    : undefined;
  const listingLine3Check = listingCover
    ? checkListingLine3(listingLine3)
    : undefined;
  const shortTourCheck = isShortTour
    ? checkShortTourLines(shortLine1, shortLine2)
    : undefined;
  const standardTitleCheck =
    !listingCover && !isShortTour && coverTemplate?.imageSource !== "frame"
      ? checkStandardTitle(coverTitle)
      : undefined;

  const titleValid = listingCover
    ? !!(
        listingLine1Check?.valid &&
        listingReasonCheck?.valid &&
        listingLine3Check?.valid
      )
    : isShortTour
      ? !!shortTourCheck?.valid
      : (standardTitleCheck?.valid ?? true);

  // 2) 严格配音与分镜文案字数校验
  const segmentChecks = segments.map((segment) => ({
    segment,
    check: checkSegmentLength(
      segment,
      effectiveConfig?.language,
      draft?.templateSnapshot,
    ),
  }));
  const allSegmentsValid =
    segments.length > 0 && segmentChecks.every((item) => item.check.valid);

  const blockers: string[] = [];
  if (listingLine1Check && !listingLine1Check.valid)
    blockers.push(listingLine1Check.message);
  if (listingReasonCheck && !listingReasonCheck.valid)
    blockers.push(listingReasonCheck.message);
  if (listingLine3Check && !listingLine3Check.valid)
    blockers.push(listingLine3Check.message);
  if (shortTourCheck) {
    if (!shortTourCheck.line1.valid)
      blockers.push(shortTourCheck.line1.message);
    if (!shortTourCheck.line2.valid)
      blockers.push(shortTourCheck.line2.message);
  }
  if (standardTitleCheck && !standardTitleCheck.valid)
    blockers.push(standardTitleCheck.message);
  const firstBadSegment = segmentChecks.find((item) => !item.check.valid);
  if (firstBadSegment) blockers.push(firstBadSegment.check.message);

  const reviewable = !!draft && editable && titleValid && allSegmentsValid;

  const totalChars = segments.reduce(
    (sum, segment) => sum + charCount(segment.text),
    0,
  );
  const estRate =
    (reviewRate === "auto" ? draft?.automaticNarration?.rate : reviewRate) ??
    effectiveConfig?.rate ??
    1;
  const packageId =
    effectiveConfig?.framecraftPackageId ||
    (draft?.templateSnapshot?.id?.startsWith("fc-")
      ? draft.templateSnapshot.id
      : undefined);
  const savedSequence = draft?.templateSnapshot?.schema?.panorama_sequence;
  const sequenceQuery = useQuery({
    queryKey: ["framecraft-panorama-sequence", packageId],
    enabled: editable && !!packageId && savedSequence === undefined,
    queryFn: () =>
      request<PanoramaSequenceTiming | null>("framecraft-panorama-sequence", {
        packageId,
      }),
    staleTime: Infinity,
  });
  const timing = panoramaTiming(
    savedSequence === undefined ? sequenceQuery.data : savedSequence,
    scenes.length,
    { ...effectiveConfig, rate: estRate },
  );
  const totalEstSeconds = timing
    ? Math.round(totalChars / timing.charsPerSecond)
    : estimateSpeechSeconds(
        segments.map((s) => s.text).join(""),
        effectiveConfig?.language,
        estRate,
      );
  const voiceMs = timing
    ? Math.round((totalChars / timing.charsPerSecond) * 1000)
    : 0;
  const defaultTour = isDefaultTour(draft?.templateSnapshot);
  const bodyMs = timing ? estimateBodyMs(timing, voiceMs, draft?.templateSnapshot) : 0;
  const openingSeconds = effectiveConfig?.openingVideo ? row.openingDuration : 0;
  const uniformShots = timing?.durations.every(
    (ms) => ms === timing.durations[0],
  );

  const reviewRows = segmentChecks.map(({ segment, check }) => ({
    segment,
    check,
    index:
      segment.kind === "narration"
        ? -1
        : scenes.findIndex((scene) => scene.id === segment.sceneId),
  }));
  const { activeIndex, steps: theaterSteps } = renderTimelineState(row);

  const batchStrip = batchRows && batchRows.length > 1 && onSelectTask && (
    <div className="precheck-batch-strip" aria-label="本批任务快速切换">
      {batchRows.map((item, idx) => {
        const dotClass =
          item.phase === "review"
            ? "is-review"
            : item.phase === "running" ||
                item.phase === "queued" ||
                item.phase === "preparing"
              ? "is-running"
              : item.phase === "done" || item.phase === "archived"
                ? "is-done"
                : item.phase === "failed"
                  ? "is-failed"
                  : "";
        return (
          <button
            key={item.id}
            type="button"
            className={`precheck-batch-pill${item.id === row.id ? " is-active" : ""}`}
            onClick={() => onSelectTask(item.id)}
          >
            <span className={`precheck-batch-dot ${dotClass}`} />
            <span>
              #{idx + 1} {item.propertyTitle}
            </span>
            <small>({phaseLabel[item.phase]})</small>
          </button>
        );
      })}
    </div>
  );

  const renderHeader = (
    <div className="factory-detail-heading">
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <h2 style={{ margin: 0 }}>{row.propertyTitle}</h2>
          <FactoryPhaseTag phase={row.phase} />
        </div>
        <p style={{ margin: "4px 0 0", color: "var(--muted)", fontSize: 13 }}>
          {row.templateName}
          {row.templateVersion && ` · ${row.templateVersion}`}
          {row.propertyNumber && ` · 房源号 ${row.propertyNumber}`}
          {` · ${formatDate(row.createdAt)}`}
        </p>
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        {billingPath && (
          <Link to={billingPath} className="text-link">
            任务账单
          </Link>
        )}
      </div>
    </div>
  );

  // =========================================================================
  // 视图 1：生成前统一核对台（封面渲染样式预览 + 标题/文案字数限制 + 一键开渲）
  // =========================================================================
  if (editable && draft) {
    return (
      <section
        className="factory-task-detail precheck-shell"
        aria-label="视频生成前统一核对"
      >
        {renderHeader}
        {shotIndex >= 0 && (
          <ReviewShotDialog
            key={draft.id + ":" + draft.revision + ":" + scenes[shotIndex].id}
            draft={draft}
            scenes={scenes}
            index={shotIndex}
            onIndex={(index) =>
              setShot({ draftId: draft.id, sceneId: scenes[index].id })
            }
            onClose={() => setShot(undefined)}
            onApply={onCamera}
          />
        )}
        {batchStrip}
        {row.error && (
          <Alert
            showIcon
            type="error"
            title={row.error}
            action={<IncidentUpload key={row.id} taskId={row.id} />}
          />
        )}

        <div className="precheck-layout">
          <div className="precheck-editor-col">
            {/* 卡片 A：封面标题与严格字数限制 */}
            <div className="precheck-card">
              <div className="precheck-card-head">
                <h3>
                  <Type size={16} aria-hidden="true" />
                  封面标题编辑与字数规范
                </h3>
                <span className="muted" style={{ fontSize: 12 }}>
                  右侧封面预览与开场画面实时同步
                </span>
              </div>

              {listingCover ? (
                <>
                  <div className="precheck-field-row">
                    <label>
                      <div
                        className="precheck-field-meta"
                        style={{ marginBottom: 6 }}
                      >
                        <strong>第 1 行 · 小区主标题（可编辑）</strong>
                        <span>限制 2–14 字</span>
                      </div>
                      <Input
                        data-diag-change="edit.FactoryResult.封面第一行主标题"
                        aria-label="封面第一行主标题"
                        value={listingLine1}
                        maxLength={24}
                        status={
                          listingLine1Check && !listingLine1Check.valid
                            ? "error"
                            : undefined
                        }
                        placeholder="请输入小区名或主标题"
                        disabled={busy}
                        onChange={(e) =>
                          onEditCover({
                            coverTitle: joinListingCustomLines(
                              e.target.value,
                              listingLine3,
                            ),
                          })
                        }
                      />
                    </label>
                    {listingLine1Check && (
                      <CharMeter check={listingLine1Check} />
                    )}
                  </div>
                  <div className="precheck-field-row">
                    <label>
                      <div
                        className="precheck-field-meta"
                        style={{ marginBottom: 6 }}
                      >
                        <strong>
                          第 2 行 · 封面吸睛卖点短句（支持自动换）
                        </strong>
                        <Button
                          data-diag="ui.FactoryResult.换一句推荐卖点"
                          size="small"
                          icon={<RefreshCw size={12} />}
                          disabled={busy}
                          onClick={(e) => {
                            e.preventDefault();
                            const hooks = coverHooks(draft.property);
                            onEditCover({
                              coverReason:
                                hooks[
                                  (hooks.indexOf(coverReason.trim()) + 1) %
                                    hooks.length
                                ],
                            });
                          }}
                        >
                          换一句推荐卖点
                        </Button>
                      </div>
                      <Input
                        data-diag-change="edit.FactoryResult.封面第二行卖点短句"
                        aria-label="封面第二行卖点短句"
                        value={coverReason}
                        maxLength={24}
                        status={
                          listingReasonCheck && !listingReasonCheck.valid
                            ? "error"
                            : undefined
                        }
                        placeholder={engineListing ? "请输入 4–14 字房源卖点" : "请输入 4–12 字核心卖点，例如：南北通透大三居"}
                        disabled={busy}
                        onChange={(e) =>
                          onEditCover({ coverReason: e.target.value })
                        }
                      />
                    </label>
                    {listingReasonCheck && (
                      <CharMeter check={listingReasonCheck} />
                    )}
                  </div>
                  <div className="precheck-field-row">
                    <label>
                      <div
                        className="precheck-field-meta"
                        style={{ marginBottom: 6 }}
                      >
                        <strong>第 3 行 · 户型与面积规格（可编辑）</strong>
                        <span>限制 4–20 字</span>
                      </div>
                      <Input
                        data-diag-change="edit.FactoryResult.封面第三行房屋规格"
                        aria-label="封面第三行房屋规格"
                        value={listingLine3}
                        maxLength={32}
                        status={
                          listingLine3Check && !listingLine3Check.valid
                            ? "error"
                            : undefined
                        }
                        placeholder="例如：建面147㎡，4室2厅1厨4卫"
                        disabled={busy}
                        onChange={(e) =>
                          onEditCover({
                            coverTitle: joinListingCustomLines(
                              listingLine1,
                              e.target.value,
                            ),
                          })
                        }
                      />
                    </label>
                    {listingLine3Check && (
                      <CharMeter check={listingLine3Check} />
                    )}
                  </div>
                </>
              ) : isShortTour ? (
                <>
                  <div className="precheck-field-row">
                    <label>
                      <div
                        className="precheck-field-meta"
                        style={{ marginBottom: 6 }}
                      >
                        <strong>第 1 行 · 醒目主标题（必填）</strong>
                        <span>右侧实时渲染描边大字</span>
                      </div>
                      <Input
                        data-diag-change="edit.FactoryResult.封面第一行主标题"
                        aria-label="封面第一行主标题"
                        value={shortLine1}
                        maxLength={20}
                        status={
                          shortTourCheck && !shortTourCheck.line1.valid
                            ? "error"
                            : undefined
                        }
                        placeholder="建议 2–14 字，如小区名或核心地段"
                        disabled={busy}
                        onChange={(e) =>
                          onEditCover({
                            coverTitle: joinShortTourTitle(
                              e.target.value,
                              shortLine2,
                            ),
                          })
                        }
                      />
                    </label>
                    {shortTourCheck && (
                      <CharMeter check={shortTourCheck.line1} />
                    )}
                  </div>
                  <div className="precheck-field-row">
                    <label>
                      <div
                        className="precheck-field-meta"
                        style={{ marginBottom: 6 }}
                      >
                        <strong>第 2 行 · 卖点副标题（选填）</strong>
                        <span>留空则只显示单行主标题</span>
                      </div>
                      <Input
                        data-diag-change="edit.FactoryResult.封面第二行卖点副标题"
                        aria-label="封面第二行卖点副标题"
                        value={shortLine2}
                        maxLength={20}
                        status={
                          shortTourCheck && !shortTourCheck.line2.valid
                            ? "error"
                            : undefined
                        }
                        placeholder="建议 4–14 字，如：工作变动 急售看房"
                        disabled={busy}
                        onChange={(e) =>
                          onEditCover({
                            coverTitle: joinShortTourTitle(
                              shortLine1,
                              e.target.value,
                            ),
                          })
                        }
                      />
                    </label>
                    {shortTourCheck && (
                      <CharMeter check={shortTourCheck.line2} />
                    )}
                  </div>
                </>
              ) : coverTemplate?.imageSource === "frame" ? (
                <p className="muted" style={{ margin: 0 }}>
                  当前模板采用成片首秒原生实景作为封面，不额外叠字。可在右侧确认首镜构图。
                </p>
              ) : (
                <div className="precheck-field-row">
                  <label>
                    <div
                      className="precheck-field-meta"
                      style={{ marginBottom: 6 }}
                    >
                      <strong>封面主标题（留空默认使用房源标题）</strong>
                      <span>限制 2–18 字</span>
                    </div>
                    <Input
                      data-diag-change="edit.FactoryResult.封面主标题"
                      aria-label="封面主标题"
                      value={coverTitle}
                      maxLength={24}
                      status={
                        standardTitleCheck && !standardTitleCheck.valid
                          ? "error"
                          : undefined
                      }
                      placeholder={draft.property.title || "输入封面主标题"}
                      disabled={busy}
                      onChange={(e) =>
                        onEditCover({ coverTitle: e.target.value })
                      }
                    />
                  </label>
                  {standardTitleCheck && (
                    <CharMeter check={standardTitleCheck} />
                  )}
                </div>
              )}
            </div>

            {/* 卡片 B：配音与分镜口播文案 + 严格字数限制 */}
            <div className="precheck-card">
              <div className="precheck-card-head">
                <h3>
                  <FileText size={16} aria-hidden="true" />
                  配音口播文案与字数限制
                </h3>
                <Space size={10} wrap>
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      fontSize: 12,
                      color: "var(--muted)",
                    }}
                  >
                    <Clock size={13} aria-hidden="true" />共 {totalChars} 字 ·
                    预计口播约 {totalEstSeconds} 秒
                    {defaultTour && " · 正文目标 110 字（含标点，开场另计）"}
                  </span>
                  {onRegenerateScript && (
                    <Button
                      size="small"
                      icon={<RefreshCw size={13} />}
                      loading={regenerating}
                      disabled={busy || regenerating}
                      onClick={onRegenerateScript}
                    >
                      {regenerating ? "正在重新生成…" : "重新生成文案"}
                    </Button>
                  )}
                </Space>
              </div>

              <div className="factory-review-list">
                {reviewRows.map(({ segment, index, check: segCheck }) => {
                  const scene = index >= 0 ? scenes[index] : undefined;
                  const segSec =
                    timing && segment.kind === "narration"
                      ? totalEstSeconds
                      : estimateSpeechSeconds(
                          segment.text,
                          effectiveConfig?.language,
                          estRate,
                        );
                  const label =
                    segment.kind === "narration"
                      ? "整篇配音口播"
                      : segment.kind === "opening"
                        ? "开场介绍"
                        : segment.kind === "closing"
                          ? "结尾引导"
                          : `第 ${index + 1} 镜 · ${scene?.room || "实景"}`;
                  return (
                    <div
                      className="factory-review-segment"
                      key={"text:" + segment.id}
                    >
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <label>
                          <span
                            style={{
                              display: "block",
                              fontWeight: 600,
                              marginBottom: 6,
                            }}
                          >
                            {label}
                          </span>
                          <Input.TextArea
                            aria-label={label}
                            autoSize={{ minRows: 3, maxRows: 7 }}
                            maxLength={
                              segment.kind === "narration" ? undefined : 2000
                            }
                            status={!segCheck.valid ? "error" : undefined}
                            disabled={busy || regenerating}
                            value={segment.text}
                            onChange={(e) => onEdit(segment.id, e.target.value)}
                          />
                          <CharMeter
                            check={segCheck}
                            extra={`约 ${segSec} 秒`}
                          />
                        </label>
                        {scene && segment.kind === "scene" && (
                          <Button
                            data-diag="ui.FactoryResult.预览第 镜"
                            size="small"
                            disabled={busy || regenerating}
                            onClick={() =>
                              setShot({ draftId: draft.id, sceneId: scene.id })
                            }
                          >
                            预览第 {index + 1} 镜
                          </Button>
                        )}
                        {spatial && scene && segment.kind === "scene" && (
                          <Space wrap style={{ marginTop: 8 }}>
                            <label>
                              <span>镜头起始角度</span>
                              <InputNumber
                                aria-label={`${label}镜头起始角度`}
                                min={-180}
                                max={180}
                                suffix="°"
                                value={scene.yaw}
                                disabled={busy || regenerating}
                                onChange={(yaw) => {
                                  if (yaw !== null) onCamera(scene.id, { yaw });
                                }}
                              />
                            </label>
                            {scene.spatial && (
                              <label>
                                <span>走向拍摄点</span>
                                <Select
                                  aria-label={`${label}走向拍摄点`}
                                  style={{ minWidth: 170 }}
                                  value={scene.spatial.targetPanoIndex}
                                  disabled={busy || regenerating}
                                  options={scene.spatial.targets.map(
                                    (target) => ({
                                      value: target.index,
                                      label: target.label,
                                    }),
                                  )}
                                  onChange={(targetPanoIndex) =>
                                    onCamera(scene.id, {
                                      spatial: {
                                        ...scene.spatial!,
                                        targetPanoIndex,
                                      },
                                    })
                                  }
                                />
                              </label>
                            )}
                          </Space>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* 卡片 C：开场预览与语速/运镜参数 */}
            {row.openingVideoUrl && (
              <div className="precheck-card">
                <div className="precheck-card-head">
                  <h3>
                    <Film size={16} aria-hidden="true" />
                    真人开场片段核对（封面标题 + 同步字幕）
                  </h3>
                </div>
                <OpeningPreview
                  listenToOpening
                  url={row.openingVideoUrl}
                  errorAction={
                    <Button
                      data-diag="ui.FactoryResult.返回导演配置检查开场"
                      size="small"
                      disabled={busy || regenerating}
                      onClick={onBack}
                    >
                      返回导演配置检查开场
                    </Button>
                  }
                  name="开场视频"
                  captions={effectiveConfig?.openingCaptions}
                  fit={
                    effectiveConfig?.openingFit ??
                    (isShortTour ? "cover" : "contain")
                  }
                  landscape={effectiveConfig?.aspectRatio === "16:9"}
                  framecraftListing={defaultTour ? "tour" : engineListing}
                  coverRows={
                    listingCover
                      ? [
                          listingLine1 || fallbackLine1,
                          coverReason || "待填写卖点短句",
                          listingLine3 || fallbackLine3,
                        ]
                      : undefined
                  }
                  coverOverlay={
                    !listingCover && coverTemplate?.imageSource !== "frame"
                      ? {
                          design: isShortTour
                            ? "short-tour"
                            : coverTemplate?.design === "classic"
                              ? "classic"
                              : "standard",
                          line1: isShortTour
                            ? shortLine1 || fallbackLine1
                            : coverTitle || fallbackLine1,
                          line2: isShortTour ? shortLine2 : undefined,
                          facts: fallbackLine3,
                          brandColor:
                            coverTemplate?.brandColor ||
                            draft.config.brandColor ||
                            "#FFD447",
                        }
                      : undefined
                  }
                />
                {editable &&
                  draft.config.openingVideo &&
                  segments.length > 0 && (
                    <div className="review-narration-pace">
                      <NarrationRateSlider
                        rate={estRate}
                        automatic={
                          draft.automaticNarration?.rate ?? draft.config.rate
                        }
                        disabled={busy || !!regenerating}
                        onChange={onReviewRate}
                      />
                      <p>
                        试听衔接会从头播放完整开场，再接上当前文案的前两句配音。1.00×
                        是所选音色的默认语速，调节会应用到本条视频的全部后段配音。
                      </p>

                      {onReviewBackgroundMusic && (
                        <ReviewMusicMixer
                          voiceVolume={activeVoiceVolume}
                          onVoiceVolumeChange={onReviewVoiceVolume}
                          hasOpening
                          music={activeMusic}
                          tracks={musicTracks.data ?? []}
                          loading={musicTracks.isLoading}
                          disabled={busy || !!regenerating}
                          onChange={onReviewBackgroundMusic}
                        />
                      )}

                      <Space wrap align="start">
                        <TransitionPreview
                          key={JSON.stringify([
                            draft.id,
                            draft.revision,
                            transitionText,
                            reviewRate,
                          ])}
                          draftId={draft.id}
                          revision={draft.revision}
                          text={transitionText}
                          reviewRate={reviewRate}
                          hasOpening
                          voiceVolume={activeVoiceVolume}
                          musicTrackId={activeMusic?.id}
                          musicVolume={activeMusic?.volume ?? 0}
                          musicDucking={activeMusic?.ducking ?? true}
                          disabled={busy || !!regenerating || !transitionText}
                        />
                        <Button
                          data-diag="ui.FactoryResult.恢复自动"
                          type="text"
                          disabled={
                            busy ||
                            regenerating ||
                            reviewRate === "auto" ||
                            (reviewRate === undefined &&
                              draft.automaticNarration?.matched)
                          }
                          onClick={() => onReviewRate("auto")}
                        >
                          恢复自动
                        </Button>
                      </Space>
                    </div>
                  )}
              </div>
            )}

            {/* 纯实景口播任务（无真人开场）：同样提供前两句真实配音 + 背景音乐混音试听与音量微调 */}
            {!row.openingVideoUrl &&
              editable &&
              segments.length > 0 &&
              onReviewBackgroundMusic && (
                <div className="precheck-card">
                  <div className="precheck-card-head">
                    <h3>
                      <Music2 size={16} aria-hidden="true" />
                      配音与背景音乐混音试听
                    </h3>
                  </div>
                  <div className="review-narration-pace">
                    <ReviewMusicMixer
                      voiceVolume={activeVoiceVolume}
                      onVoiceVolumeChange={onReviewVoiceVolume}
                      hasOpening={false}
                      music={activeMusic}
                      tracks={musicTracks.data ?? []}
                      loading={musicTracks.isLoading}
                      disabled={busy || !!regenerating}
                      onChange={onReviewBackgroundMusic}
                    />
                    <TransitionPreview
                      key={JSON.stringify([
                        draft.id,
                        draft.revision,
                        transitionText,
                      ])}
                      draftId={draft.id}
                      revision={draft.revision}
                      text={transitionText}
                      hasOpening={false}
                      voiceVolume={activeVoiceVolume}
                      musicTrackId={activeMusic?.id}
                      musicVolume={activeMusic?.volume ?? 0}
                      musicDucking={activeMusic?.ducking ?? true}
                      disabled={busy || !!regenerating || !transitionText}
                    />
                  </div>
                </div>
              )}
          </div>

          {/* 右侧固定：独立封面准备渲染样式 + 6 镜胶片 + 规格总览 */}
          <aside className="cover-stage-col">
            <CoverRenderStage
              property={draft.property}
              config={draft.config}
              framecraftListing={defaultTour ? "tour" : engineListing}
              coverTemplate={coverTemplate}
              coverReason={coverReason}
              coverTitle={
                isShortTour
                  ? joinShortTourTitle(shortLine1, shortLine2)
                  : coverTitle
              }
              customRows={
                listingCover
                  ? [
                      listingLine1 || fallbackLine1,
                      coverReason || "待填写第二行短句",
                      listingLine3 || fallbackLine3,
                    ]
                  : undefined
              }
              scenes={scenes}
              openingVideoUrl={row.openingVideoUrl}
              titleValid={titleValid}
            />

            {scenes.length > 0 && (
              <div className="precheck-card" style={{ padding: 14 }}>
                <div
                  className="precheck-field-meta"
                  style={{ marginBottom: 8 }}
                >
                  <strong>已选实景镜头序列（{scenes.length} 镜）</strong>
                  <span>点击分镜预览或调整运镜</span>
                </div>
                <div className="shot-filmstrip">
                  {scenes.map((scene, idx) => (
                    <button
                      type="button"
                      className="shot-filmstrip-item"
                      key={scene.id}
                      disabled={busy || regenerating}
                      aria-label={`预览第 ${idx + 1} 镜 · ${scene.room}`}
                      onClick={() =>
                        setShot({ draftId: draft.id, sceneId: scene.id })
                      }
                    >
                      {(scene.originalUrl || scene.url) && (
                        <img
                          src={thumbnailURL(scene.originalUrl || scene.url)}
                          alt={scene.room}
                        />
                      )}
                      <Play aria-hidden="true" size={19} />
                      <span>
                        {idx + 1} · {scene.room}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="precheck-checklist">
              <div className="precheck-checklist-row">
                <span>输出画幅与清晰度</span>
                <strong>
                  {effectiveConfig?.aspectRatio} · {effectiveConfig?.resolution}
                </strong>
              </div>
              <div className="precheck-checklist-row">
                <span>制作方式</span>
                <strong>
                  {effectiveConfig?.openingVideo
                    ? "真人开场 + 实景口播"
                    : spatial
                      ? "VR 空间走动带看"
                      : "VR 全景横摇带看"}
                </strong>
              </div>
              <div className="precheck-checklist-row">
                <span>语速与运镜</span>
                <strong>
                  {estRate}x 语速
                  {timing &&
                    uniformShots &&
                    ` · 每镜 ${timing.durations[0] / 1000} 秒`}
                  {timing && !uniformShots && " · 各镜头按模板时长播放"}
                  {!packageId &&
                    !timing &&
                    !spatial &&
                    effectiveConfig?.speed &&
                    ` · 每画面约 ${Math.round((100 / effectiveConfig.speed) * 10) / 10} 秒`}
                </strong>
              </div>
              <div className="precheck-checklist-row">
                <span>预计口播时长</span>
                <strong>约 {totalEstSeconds} 秒</strong>
              </div>
              {timing && defaultTour ? (
                <>
                  <div className="precheck-checklist-row">
                    <span>房源画面</span>
                    <strong>{scenes.length} 张 × 4 秒 · 一轮 {timing.roundMs / 1000} 秒</strong>
                  </div>
                  <div className="precheck-checklist-row">
                    <span>预计成片</span>
                    <strong>
                      {openingSeconds === undefined
                        ? `真人开场 + 约 ${totalEstSeconds} 秒正文`
                        : `约 ${Math.round(openingSeconds + bodyMs / 1000)} 秒`}
                      {openingSeconds ? `（含真人开场 ${Math.round(openingSeconds)} 秒）` : ""}
                      {voiceMs > timing.roundMs ? " · 从第一张循环" : ""}
                      {" · 画面随实际配音结束"}
                    </strong>
                  </div>
                </>
              ) : timing && (
                <div className="precheck-checklist-row">
                  <span>后段画面</span>
                  <strong>
                    {scenes.length} 镜一轮 {timing.roundMs / 1000} 秒
                    {voiceMs > timing.roundMs &&
                      ` · 预计从第一镜循环，播至 ${bodyMs / 1000} 秒`}
                    {Math.round((bodyMs - voiceMs) / 1000) > 0 &&
                      ` · 最后约 ${Math.round((bodyMs - voiceMs) / 1000)} 秒${activeMusic && activeMusic.volume > 0 ? "仅配乐" : "无人声"}`}
                  </strong>
                </div>
              )}
              <div className="precheck-checklist-row">
                <span>AI 配音音量</span>
                <strong>
                  {activeVoiceVolume}%
                  {activeVoiceVolume === 100
                    ? "（标准）"
                    : activeVoiceVolume > 100
                      ? "（已增强）"
                      : "（已调柔）"}
                </strong>
              </div>
              <div className="precheck-checklist-row">
                <span>背景配乐</span>
                <strong>
                  {activeMusic
                    ? `${selectedMusicTrack?.name || "已选配乐"}（${activeMusic.volume}%）`
                    : "无背景音乐"}
                </strong>
              </div>
            </div>
          </aside>
        </div>

        {/* 底部统一确认行动栏 */}
        <div className="precheck-footer-bar">
          <div>
            {blockers.length > 0 ? (
              <span className="precheck-blocker-note">
                <AlertCircle size={15} aria-hidden="true" />
                开始制作前请先调整：{blockers[0]}
                {blockers.length > 1 && `（另有 ${blockers.length - 1} 项）`}
              </span>
            ) : (
              <span className="precheck-ready-note">
                <CheckCircle2 size={15} aria-hidden="true" />
                {row.sample || draft.sample
                  ? "核对完成，可开始制作示例视频"
                  : "确认开始制作后将先预扣积分，完成后正式扣除"}
              </span>
            )}
          </div>
          <Space wrap>
            <Button
              data-diag="ui.FactoryResult.取消任务"
              type="text"
              danger
              disabled={busy}
              onClick={() => onAct("cancel")}
            >
              取消任务
            </Button>
            <Button
              data-diag="ui.FactoryResult.保存草稿"
              disabled={!dirty || !reviewable || busy}
              onClick={onSave}
            >
              保存草稿
            </Button>
            <Button
              data-diag="ui.FactoryResult.上一步"
              disabled={busy || regenerating}
              onClick={onBack}
            >
              上一步
            </Button>
            {reviewCost === undefined ? (
              <Button loading={reviewPriceLoading} onClick={onRefreshPrice}>
                {reviewPriceLoading ? "正在获取制作价格" : "重新获取制作价格"}
              </Button>
            ) : (
              <span
                className="review-credit-total"
                aria-label={`本条预计消耗 ${reviewCost} 积分`}
              >
                本条预计消耗 <strong>{reviewCost}</strong> 积分
              </span>
            )}
            <Button
              type="primary"
              icon={<Clapperboard size={16} />}
              disabled={!reviewable || busy || reviewCost === undefined}
              onClick={onConfirm}
            >
              {hasNextReview
                ? "确认无误，开始制作并核对下一条"
                : "确认无误，开始制作"}
            </Button>
          </Space>
        </div>
      </section>
    );
  }

  // =========================================================================
  // 视图 2：制作进度（准备文案 / 排队 / 制作中 / 保存成片中）
  // =========================================================================
  if (inTheater) {
    const stageHeadline =
      row.phase === "pending" || row.phase === "preparing"
        ? "正在按所选文案模板生成口播…"
        : row.phase === "queued"
          ? "已通过核对，排队等待开始制作"
          : row.phase === "archiving"
            ? "成片已制作完成，正在保存到「作品与发布」"
            : row.stage
              ? stageNames[row.stage]
              : "正在制作视频";
    return (
      <section
        className="factory-task-detail precheck-shell"
        aria-label="视频制作进度"
      >
        {renderHeader}
        {batchStrip}
        {row.error && (
          <Alert
            showIcon
            type="error"
            title={row.error}
            action={<IncidentUpload key={row.id} taskId={row.id} />}
          />
        )}

        <div className="render-theater" role="status">
          <div className="render-stage-visual">
            <div className="render-deck" aria-hidden="true">
              <div className="render-deck-card is-left" />
              <div className="render-deck-card is-right" />
              <div className="render-deck-card is-front">
                <span className="render-deck-badge">AI 制作中</span>
                <div className="render-waveform">
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                  <i />
                </div>
              </div>
            </div>
            <div>
              <small
                style={{
                  color: "var(--cyan)",
                  fontWeight: 700,
                  letterSpacing: "0.06em",
                }}
              >
                第 {Math.min(activeIndex + 1, 4)} / 4 步
              </small>
              <h3 style={{ margin: "4px 0 6px", fontSize: 18 }}>
                {stageHeadline}
              </h3>
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                {row.phase === "preparing" || row.phase === "pending"
                  ? "文案就绪后将自动展开「生成前统一核对与封面渲染预览」"
                  : "可随时切换至其他页面继续操作，后台将持续渲染"}
              </p>
            </div>
            <div style={{ width: "100%", maxWidth: 280 }}>
              <Progress
                percent={theaterProgress(row)}
                status="active"
                strokeColor={{ "0%": "#9d6bff", "100%": "#38bdf8" }}
              />
            </div>
          </div>

          <div className="render-timeline">
            {theaterSteps.map((step, idx) => {
              const state =
                idx < activeIndex
                  ? "is-done"
                  : idx === activeIndex
                    ? "is-active"
                    : "";
              return (
                <div
                  className={`render-timeline-item ${state}`}
                  key={step.title}
                >
                  <div className="render-timeline-left">
                    <span className="render-timeline-node">
                      {idx < activeIndex ? <Check size={13} /> : idx + 1}
                    </span>
                    <div>
                      <strong
                        style={{
                          display: "block",
                          fontSize: 13,
                          color: "var(--ink)",
                        }}
                      >
                        {step.title}
                      </strong>
                      <small style={{ color: "var(--muted)", fontSize: 12 }}>
                        {step.desc}
                      </small>
                    </div>
                  </div>
                  <Tag
                    color={
                      idx < activeIndex
                        ? "success"
                        : idx === activeIndex
                          ? "processing"
                          : "default"
                    }
                    style={{ margin: 0 }}
                  >
                    {idx < activeIndex
                      ? "已完成"
                      : idx === activeIndex
                        ? "处理中"
                        : "待处理"}
                  </Tag>
                </div>
              );
            })}
          </div>
        </div>

        {draft && (
          <Collapse
            ghost
            items={[
              {
                key: "details",
                label: "展开查看已锁定的封面标题与口播文案",
                children: (
                  <div style={{ display: "grid", gap: 10 }}>
                    {coverReason && (
                      <p style={{ margin: 0 }}>
                        <strong>封面第二行短句：</strong>
                        {coverReason}
                      </p>
                    )}
                    {segments.map((segment) => (
                      <p
                        key={segment.id}
                        style={{ margin: 0, color: "var(--muted)" }}
                      >
                        {segment.text}
                      </p>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        )}

        <div className="factory-detail-actions">
          {row.phase === "queued" && !job && (
            <Button
              data-diag="ui.FactoryResult.撤回并重新核对文案"
              disabled={busy}
              onClick={() => onAct("withdraw")}
            >
              撤回并重新核对文案
            </Button>
          )}
          <Button
            data-diag="ui.FactoryResult.取消本次制作"
            type="text"
            danger
            disabled={busy}
            onClick={() => onAct("cancel")}
          >
            取消本次制作
          </Button>
          {row.phase === "running" && (
            <Button
              data-diag="ui.FactoryResult.复制为新任务"
              type="text"
              disabled={busy}
              onClick={() => onAct("copy")}
            >
              复制为新任务
            </Button>
          )}
        </div>
      </section>
    );
  }

  // =========================================================================
  // 视图 3：专业成片放映厅（成片完成 / 归档完成）
  // =========================================================================
  if (finished && job) {
    return (
      <section
        className="factory-task-detail precheck-shell"
        aria-label="成片验收放映厅"
      >
        {renderHeader}
        {batchStrip}
        {row.error && (
          <Alert
            showIcon
            type="error"
            title={row.error}
            action={<IncidentUpload key={row.id} taskId={row.id} />}
          />
        )}

        <div className="screening-room obsidian-pod">
          <div className="screening-player-wrap">
            {job.coverUrl && (
              <Segmented
                block
                size="small"
                value={screenTab}
                onChange={(val) => setScreenTab(val as "video" | "cover")}
                options={[
                  { label: "成片预览", value: "video" },
                  { label: "封面渲染图", value: "cover" },
                ]}
              />
            )}
            <div className="screening-player-box">
              {screenTab === "cover" && job.coverUrl ? (
                <PreviewImage
                  key={job.coverUrl}
                  src={job.coverUrl}
                  alt="成片封面预览"
                  showPosterOrigin
                />
              ) : (
                <PreviewVideo
                  key={job.id}
                  className="factory-final-video"
                  src={job.videoUrl}
                  poster={job.coverUrl}
                />
              )}
            </div>
          </div>

          <div className="screening-meta-col">
            <div className="screening-success-head">
              <span className="screening-success-icon" aria-hidden="true">
                <CheckCircle2 size={22} />
              </span>
              <div>
                <h3 style={{ margin: 0, fontSize: 18, color: "var(--ink)" }}>
                  房源讲房短片已合成就绪
                </h3>
                <p className="obsidian-muted" style={{ margin: "2px 0 0" }}>
                  可直接试映画面、保存高清 MP4 到电脑，或一键发至微信视频号
                </p>
              </div>
            </div>

            <div className="screening-spec-table">
              <div className="screening-spec-row">
                <span>输出画幅与清晰度</span>
                <strong>
                  {effectiveConfig?.aspectRatio} · {effectiveConfig?.resolution}
                </strong>
              </div>
              <div className="screening-spec-row">
                <span>制作方式</span>
                <strong>
                  {effectiveConfig?.openingVideo
                    ? "真人开场 + 实景口播"
                    : spatial
                      ? "VR 空间走动"
                      : "VR 全景横摇"}
                </strong>
              </div>
              <div className="screening-spec-row">
                <span>实景镜头数量</span>
                <strong>{scenes.length || 6} 个镜头</strong>
              </div>
              <div className="screening-spec-row">
                <span>语速与运镜参数</span>
                <strong>
                  {effectiveConfig?.rate}x 语速
                  {!packageId && !spatial && ` · ${effectiveConfig?.speed}%/秒`}
                </strong>
              </div>
            </div>

            <div style={{ display: "grid", gap: 10 }}>
              {row.artifactId ? (
                <Link to={"/publish/" + row.artifactId + "?quickPublish=1"}>
                  <Button
                    type="primary"
                    size="large"
                    block
                    icon={<Send size={16} />}
                  >
                    满意，直接发至微信视频号 →
                  </Button>
                </Link>
              ) : row.legacy && !job.sample && row.phase === "done" ? (
                <Button
                  data-diag="ui.FactoryResult.保存到作品与发布"
                  type="primary"
                  size="large"
                  block
                  disabled={busy}
                  onClick={() => onAct("archive")}
                >
                  保存到作品与发布
                </Button>
              ) : null}

              <Space wrap>
                <Button
                  data-diag="ui.FactoryResult.下载成片 MP4"
                  className="optical-glass-btn"
                  icon={<Download size={15} />}
                  disabled={busy}
                  onClick={() =>
                    onExport(() => request("export", { id: job.id }))
                  }
                >
                  下载成片 MP4
                </Button>
                <Button
                  data-diag="ui.FactoryResult.二次编辑 / 复制重做"
                  className="optical-glass-btn"
                  disabled={busy}
                  onClick={() => onAct("copy")}
                >
                  二次编辑 / 复制重做
                </Button>
              </Space>
            </div>

            {job.sample && (
              <p className="muted" style={{ margin: 0 }}>
                测试样片仅供预览与下载。使用真实房源出片后将自动归档至作品与发布。
              </p>
            )}
          </div>
        </div>
      </section>
    );
  }

  // =========================================================================
  // 视图 4：失败 / 取消 / 只读详情兜底视图
  // =========================================================================
  return (
    <section
      className="factory-task-detail precheck-shell"
      aria-label="当前任务详情"
    >
      {renderHeader}
      {batchStrip}
      {row.error && (
        <Alert
          showIcon
          type="error"
          title={row.error}
          action={<IncidentUpload key={row.id} taskId={row.id} />}
        />
      )}
      {draft && (
        <div className="precheck-card">
          <div className="precheck-card-head">
            <h3>任务文案与封面记录</h3>
          </div>
          {coverReason && (
            <p style={{ margin: "0 0 8px" }}>
              <strong>封面第二行短句：</strong>
              {coverReason}
            </p>
          )}
          {segments.map((segment) => (
            <p
              key={segment.id}
              style={{ margin: "0 0 8px", color: "var(--muted)" }}
            >
              {segment.text}
            </p>
          ))}
        </div>
      )}
      <div className="factory-detail-actions">
        {["failed", "archiveFailed", "canceled"].includes(row.phase) && (
          <Button type="primary" disabled={busy} onClick={() => onAct("retry")}>
            {row.phase === "archiveFailed" ? "重试归档" : "重试任务"}
          </Button>
        )}
        {["failed", "archiveFailed"].includes(row.phase) && (
          <Button danger disabled={busy} onClick={() => onAct("cancel")}>
            放弃任务
          </Button>
        )}
        {["review", "failed"].includes(row.phase) &&
          !config?.openingVideo &&
          (config?.openingPhoto ||
            (config?.videoMode === "avatar" && !config.roomOpening)) && (
            <Button
              data-diag="ui.FactoryResult.改用房源开场"
              disabled={busy}
              onClick={() => onAct("room-opening")}
            >
              改用房源开场
            </Button>
          )}
        <Button
          data-diag="ui.FactoryResult.复制为新任务"
          type="text"
          disabled={busy}
          onClick={() => onAct("copy")}
        >
          复制为新任务
        </Button>
      </div>
    </section>
  );
}
