import { MediaDrop } from "../MediaDrop";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Modal,
  Radio,
  Segmented,
  Space,
  Spin,
  Switch,
  Tooltip,
} from "antd";
import {
  AudioLines,
  Check,
  ChevronDown,
  ChevronUp,
  Expand,
  Film,
  Image as Picture,
  LayoutGrid,
  Music2,
  Play,
  RefreshCw,
  Sliders,
  Upload,
} from "lucide-react";
import { ListingCoverPreview } from "@keagent/theme/listing-cover";
import type { OpeningCaption, Property } from "@keagent/shared-types";
import {
  factoryRequest,
  frameCraftCanvas,
  frameCraftHasCover,
  frameCraftNeedsCoverImage,
  frameCraftNeedsOpening,
  matchesMix,
  partFor,
  templateKey,
  type FactoryBundle,
  type FactoryFrameCraftPackage,
  type FactoryLibrary,
  type FactoryOpeningClip,
  type FactoryTemplate,
  type FrameCraftCoverPhoto,
} from "../factoryClient";
import { request } from "../panoramaClient";
import { OpeningCaptions, OpeningPreview } from "../OpeningCaptions";
import { openingHealthQuery } from "../OpeningImport";
import {
  FrameCraftTemplateSamples,
  useTemplateAttachments,
} from "../FrameCraftTemplateSamples";
import { isVrImporting, vrStatusQuery } from "../../lib/propertyVr";
import {
  prioritizeFeaturedItems,
  useRecentStudioChoices,
} from "../../lib/studioRecentChoices";
import {
  TemplateGalleryDrawer,
  TemplatePosterCard,
  type TemplateModeFilter,
} from "./TemplateGalleryDrawer";
import {
  getOpeningClipDisplayMeta,
  OpeningLibraryDrawer,
  OpeningVideoCard,
} from "./OpeningLibraryDrawer";

const MAX_INLINE_TEMPLATES = 4;
const MAX_INLINE_OPENINGS = 4;

function bundleThumb(library: FactoryLibrary, bundle: FactoryBundle) {
  return partFor(library.parts, bundle, "edit")?.config?.videoMode === "avatar"
    ? "/media/agent-tour.webp"
    : "/media/interior-1.jpg";
}

export interface StudioConfigStepProps {
  framecraftPackages: FactoryFrameCraftPackage[];
  templateSource: "framecraft" | "legacy";
  onTemplateSourceChange: (source: "framecraft" | "legacy") => void;
  selectedFrameCraftId?: string;
  selectedFrameCraftUnpublished?: boolean;
  onSelectFrameCraft: (pkg: FactoryFrameCraftPackage) => void;
  framecraftCoverPhoto: FrameCraftCoverPhoto | null;
  onPickFrameCraftCover: () => void;
  onClearFrameCraftCover: () => void;
  library?: FactoryLibrary;
  templates: FactoryTemplate[];
  selectedTemplateIds: string[];
  onLegacyTemplatesChange: (ids: string[]) => void;
  currentMix?: FactoryBundle;
  onMixChange: (bundle: FactoryBundle) => void;
  onMixApply: (bundle: FactoryBundle) => void;
  onMixSave: (bundle: FactoryBundle, name: string) => Promise<void>;
  onRefreshCatalog: () => void;
  refreshingCatalog: boolean;
  additionalBundles: FactoryBundle[];
  selectedAdditional: FactoryBundle[];
  onAdditionalChange: (keys: string[]) => void;
  property?: Property;
  previewReason: string;
  sceneIds?: string[];
  disabled?: boolean;
  voiceSelect: ReactNode;
  musicSelect: ReactNode;
  rateControl?: ReactNode;
  needsOpening: boolean;
  openingVideos?: FactoryOpeningClip[];
  openingVideosLoading: boolean;
  openingVideosError: boolean;
  onRefetchOpeningVideos: () => void;
  savedOpeningId?: string;
  temporaryOpening?: FactoryOpeningClip;
  openingClip?: FactoryOpeningClip;
  openingDirty: boolean;
  onOpeningDirtyChange: (dirty: boolean) => void;
  onSelectSavedOpening: (id?: string) => void;
  onOpeningRepaired: (clip: FactoryOpeningClip) => Promise<void>;
  onImportOpening: (files?: File[]) => void;
  onStoreTemporaryOpening?: () => Promise<void>;
  landscapeAvatar: boolean;
  framingRequired: boolean;
  openingFit?: "contain" | "cover";
  previewFit: "contain" | "cover";
  onOpeningFit: (fit: "contain" | "cover") => void;
  onRetryLayout?: () => void;
  equationText: string;
}

export function StudioConfigStep({
  framecraftPackages,
  templateSource,
  selectedFrameCraftId,
  selectedFrameCraftUnpublished,
  onSelectFrameCraft,
  framecraftCoverPhoto,
  onPickFrameCraftCover,
  onClearFrameCraftCover,
  library,
  templates,
  selectedTemplateIds,
  onLegacyTemplatesChange,
  currentMix,
  onMixApply,
  onRefreshCatalog,
  refreshingCatalog,
  property,
  previewReason,
  sceneIds,
  disabled,
  voiceSelect,
  musicSelect,
  rateControl,
  needsOpening,
  openingVideos,
  openingVideosLoading,
  openingVideosError,
  onRefetchOpeningVideos,
  savedOpeningId,
  temporaryOpening,
  openingClip,
  openingDirty,
  onOpeningDirtyChange,
  onSelectSavedOpening,
  onOpeningRepaired,
  onImportOpening,
  onStoreTemporaryOpening,
  landscapeAvatar,
  framingRequired,
  openingFit,
  previewFit,
  onOpeningFit,
  onRetryLayout,
  equationText,
}: StudioConfigStepProps) {
  const queryClient = useQueryClient();
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [backdropMode, setBackdropMode] = useState<"real" | "contrast">("real");
  const [zoomCover, setZoomCover] = useState(false);

  // 多模板 / 多片头扩展交互状态
  const [tplModeFilter, setTplModeFilter] = useState<TemplateModeFilter>("all");
  const [tplDrawerOpen, setTplDrawerOpen] = useState(false);
  const [openingDrawerOpen, setOpeningDrawerOpen] = useState(false);
  const [expandedCaptionClipId, setExpandedCaptionClipId] = useState<string>();
  const [stageTab, setStageTab] = useState<string>("cover");

  const {
    recentTemplateIds,
    markTemplateUsed,
    recentOpeningIds,
    markOpeningUsed,
  } = useRecentStudioChoices();

  const usingFrameCraft = templateSource === "framecraft";
  const activeFrameCraft = framecraftPackages.find(
    (pkg) => pkg.id === selectedFrameCraftId,
  );
  const fcHasCover = frameCraftHasCover(activeFrameCraft);
  const needsCoverImage = frameCraftNeedsCoverImage(activeFrameCraft);
  const fcCanvas = frameCraftCanvas(activeFrameCraft);

  // 动态连续步骤序号（彻底消除 1 -> 无序号 -> 3 断层）
  let nextStepIndex = 2;
  const coverSectionNo =
    usingFrameCraft && activeFrameCraft && needsCoverImage
      ? nextStepIndex++
      : null;
  const openingSectionNo = needsOpening ? nextStepIndex++ : null;
  const audioSectionNo = nextStepIndex;

  // 模板分类计数与主画布精选 4 张置顶
  const tplCounts = useMemo(() => {
    let avatar = 0;
    let voiceover = 0;
    for (const pkg of framecraftPackages) {
      if (frameCraftNeedsOpening(pkg)) avatar += 1;
      else voiceover += 1;
    }
    return { all: framecraftPackages.length, avatar, voiceover };
  }, [framecraftPackages]);

  const hasBothTplModes = tplCounts.avatar > 0 && tplCounts.voiceover > 0;

  const filteredFrameCraft = useMemo(() => {
    if (tplModeFilter === "all") return framecraftPackages;
    return framecraftPackages.filter((pkg) => {
      const isAvatar = frameCraftNeedsOpening(pkg);
      return tplModeFilter === "avatar" ? isAvatar : !isAvatar;
    });
  }, [framecraftPackages, tplModeFilter]);

  const featuredFrameCraft = useMemo(
    () =>
      prioritizeFeaturedItems(
        filteredFrameCraft,
        activeFrameCraft?.id,
        recentTemplateIds,
        MAX_INLINE_TEMPLATES,
      ),
    [filteredFrameCraft, activeFrameCraft?.id, recentTemplateIds],
  );

  // 开场视频：最新上传优先 + 最近使用/当前已选置顶，主画布最多展示 4 张视觉卡
  const orderedOpenings = useMemo(
    () => (openingVideos ?? []).slice().reverse(),
    [openingVideos],
  );

  const featuredOpenings = useMemo(
    () =>
      prioritizeFeaturedItems(
        orderedOpenings,
        !temporaryOpening ? savedOpeningId : undefined,
        recentOpeningIds,
        MAX_INLINE_OPENINGS,
      ),
    [orderedOpenings, temporaryOpening, savedOpeningId, recentOpeningIds],
  );

  // 当前已选开场视频健康度与已缓存字幕状态
  const selectedClipHealth = useQuery({
    ...openingHealthQuery(openingClip?.id || ""),
    enabled: !!window.desktop && !!openingClip,
  });

  const cachedSelectedCaptions = openingClip
    ? (queryClient.getQueryData<OpeningCaption[]>([
        "opening-captions",
        openingClip.id,
      ]) ?? openingClip.captions)
    : undefined;

  const selectedClipMeta = openingClip
    ? getOpeningClipDisplayMeta(openingClip, cachedSelectedCaptions)
    : undefined;

  // 何时必须自动展开内嵌字幕/画幅校对器（兼顾小白省心折叠与异常/新传视频即时引导）
  const mustShowInlineCaptionEditor =
    !usingFrameCraft ||
    Boolean(temporaryOpening) ||
    Boolean(selectedClipHealth.data) ||
    Boolean(selectedClipHealth.error) ||
    Boolean(framingRequired && !openingFit) ||
    Boolean(onRetryLayout) ||
    !Array.isArray(cachedSelectedCaptions) ||
    openingDirty;

  const showInlineCaptionEditor =
    Boolean(openingClip) &&
    (mustShowInlineCaptionEditor || expandedCaptionClipId === openingClip?.id);

  const editPart =
    library && currentMix
      ? partFor(library.parts, currentMix, "edit")
      : undefined;
  const coverPart =
    library && currentMix
      ? partFor(library.parts, currentMix, "cover")
      : undefined;

  const cover = coverPart?.cover;
  const ratio = usingFrameCraft
    ? fcCanvas?.ratio
    : (editPart?.config?.aspectRatio ?? "9:16");
  const landscape = usingFrameCraft ? fcCanvas?.landscape : ratio === "16:9";
  const listingFrame =
    !usingFrameCraft && cover?.imageSource === "listing-frame";
  const isFrameOnly = !usingFrameCraft && cover?.imageSource === "frame";
  const shortTour =
    !usingFrameCraft && editPart?.config?.design === "short-tour";
  const hasRealShot =
    !usingFrameCraft && !isFrameOnly && !!property && !!sceneIds?.length;

  const previewPhoto = needsCoverImage ? framecraftCoverPhoto?.path : undefined;
  const attachments = useTemplateAttachments(
    usingFrameCraft ? activeFrameCraft?.id : undefined,
  );
  const bundledCover = previewPhoto ? undefined : attachments.data?.coverUrl;
  const [imageSize, setImageSize] = useState<{
    src: string;
    width_px: number;
    height_px: number;
  }>();
  const previewProperty = {
    community: property?.community || property?.title || "示例小区",
    areaSqm: property?.areaSqm,
    layout: property?.layout,
    priceCents: property?.priceCents,
    sellingPoints: property?.sellingPoints,
  };
  const previewCopy = {
    cover_title: previewReason || "跟着镜头看户型",
    cover_subtitle:
      [property?.areaSqm && `建面${property.areaSqm}㎡`, property?.layout]
        .filter(Boolean)
        .join(" · ") || "房源实景带看",
  };
  const fcCoverPreviewQuery = useQuery({
    queryKey: [
      "framecraft-cover-layout",
      activeFrameCraft?.id,
      previewPhoto,
      previewProperty,
      previewCopy,
    ],
    queryFn: () =>
      request<{
        coverUrl: string;
        coverCanvas?: { width_px: number; height_px: number };
      }>("framecraft-preview", {
        packageId: activeFrameCraft!.id,
        property: previewProperty,
        copy: previewCopy,
        coverImagePath: previewPhoto,
        coverOnly: true,
      }),
    enabled:
      usingFrameCraft &&
      !!activeFrameCraft &&
      fcHasCover &&
      attachments.isSuccess &&
      !bundledCover,
    staleTime: 120_000,
    retry: false,
  });
  const previewCanvas =
    bundledCover && imageSize?.src === bundledCover
      ? imageSize
      : fcCoverPreviewQuery.data?.coverCanvas;
  const fcCoverCanvas =
    previewCanvas && activeFrameCraft
      ? frameCraftCanvas({
          ...activeFrameCraft,
          schema: { canvas: previewCanvas },
        })
      : fcCanvas;

  const vrStatus = useQuery({
    ...vrStatusQuery(property?.id || "", false),
    enabled: !!window.desktop && !!property && !property.sample,
  });
  const vrImporting = isVrImporting(vrStatus.data);

  const coverImageQuery = useQuery({
    queryKey: [
      "factory-cover-image",
      property?.id,
      sceneIds,
      cover?.imageSource,
      ratio,
      shortTour,
    ],
    queryFn: () =>
      factoryRequest<string>("cover-image", {
        propertyId: property?.id,
        sceneIds,
        last: cover?.imageSource === "last",
        aspectRatio: ratio,
        shortTour,
      }),
    enabled: hasRealShot && !!cover && !vrImporting,
    staleTime: 300_000,
    retry: false,
  });

  const bundles = library ? library.recommended : [];

  const titleText = property
    ? cover?.titleSource === "opening" && shortTour
      ? property.community || property.title
      : property.title
    : "示例小区实景房源";
  const factsText = property
    ? [
        property.areaSqm > 0 && `建面${property.areaSqm}㎡`,
        property.layout,
        property.priceCents > 0 &&
          `${Math.round(property.priceCents / 10000) / 100}万`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "三室两厅 · 128㎡";

  const handleSelectTemplate = (pkg: FactoryFrameCraftPackage) => {
    markTemplateUsed(pkg.id);
    onSelectFrameCraft(pkg);
    setStageTab("cover");
  };

  const handleSelectOpening = (clipId: string) => {
    markOpeningUsed(clipId);
    onSelectSavedOpening(clipId);
    if (usingFrameCraft) {
      setStageTab("opening");
    }
  };

  const renderPoster = (large = false) => {
    if (usingFrameCraft) {
      const renderedCoverUrl =
        bundledCover || fcCoverPreviewQuery.data?.coverUrl;
      return (
        <div
          className={`cover-render-poster${fcCoverCanvas?.landscape ? " is-landscape" : ""}${large ? " is-large" : ""}`}
          style={{
            aspectRatio: fcCoverCanvas
              ? `${fcCoverCanvas.width} / ${fcCoverCanvas.height}`
              : undefined,
          }}
        >
          {!renderedCoverUrl ? (
            <div
              className="wizard-view-loading"
              style={{
                height: "100%",
                flexDirection: "column",
                gap: 8,
                padding: 16,
                textAlign: "center",
                color: "#fff",
              }}
            >
              {!fcHasCover ? (
                "当前模板不包含单独封面"
              ) : fcCoverPreviewQuery.isError ? (
                <>
                  <span>
                    {fcCoverPreviewQuery.error.message || "封面预览生成失败"}
                  </span>
                  <Button
                    size="small"
                    onClick={() => void fcCoverPreviewQuery.refetch()}
                  >
                    重试封面预览
                  </Button>
                </>
              ) : (
                <>
                  <Spin size="small" />
                  <span>正在合成封面预览…</span>
                </>
              )}
            </div>
          ) : (
            <>
              <img
                src={renderedCoverUrl}
                alt="新版封面渲染预览"
                style={{ objectFit: "contain" }}
                onLoad={
                  bundledCover
                    ? (event) => {
                        const { naturalWidth, naturalHeight } =
                          event.currentTarget;
                        setImageSize({
                          src: bundledCover,
                          width_px: naturalWidth,
                          height_px: naturalHeight,
                        });
                      }
                    : undefined
                }
              />
              {fcCoverPreviewQuery.isFetching && (
                <div
                  style={{
                    position: "absolute",
                    right: 10,
                    bottom: 10,
                    padding: "4px 10px",
                    borderRadius: 999,
                    background: "rgba(15, 23, 42, 0.78)",
                    color: "#fff",
                    fontSize: 11,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                  }}
                >
                  <Spin size="small" /> 正在合成封面预览…
                </div>
              )}
              {showSafeZone && !fcCoverCanvas?.landscape && (
                <div className="optical-reticle-safezone" aria-hidden="true" />
              )}
            </>
          )}
        </div>
      );
    }
    const realImg =
      backdropMode === "contrast" ? undefined : coverImageQuery.data;
    return (
      <div
        className={`cover-render-poster${landscape ? " is-landscape" : ""}${large ? " is-large" : ""}`}
        style={
          {
            "--cover-brand": cover?.brandColor || "#FFD447",
          } as CSSProperties
        }
      >
        {listingFrame ? (
          <ListingCoverPreview
            property={property}
            reason={previewReason}
            landscape={landscape}
            backgroundImage={
              backdropMode === "contrast"
                ? "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><rect width='10' height='10' fill='%230b1220'/></svg>"
                : realImg
            }
            showSafeZone={showSafeZone}
          />
        ) : isFrameOnly ? (
          <video
            src="/media/demo-property.mp4"
            muted
            playsInline
            preload="auto"
          />
        ) : (
          <>
            {backdropMode === "contrast" ? (
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  background:
                    "radial-gradient(circle at 50% 30%, #1e293b 0%, #060913 100%)",
                }}
              />
            ) : vrImporting ? (
              <div
                className="wizard-view-loading"
                style={{
                  height: "100%",
                  flexDirection: "column",
                  gap: 8,
                  padding: 16,
                  textAlign: "center",
                }}
              >
                <Spin />
                <span style={{ fontSize: 12, color: "rgba(255,255,255,0.85)" }}>
                  VR 全景图获取中，完成后将显示真实房源封面
                </span>
              </div>
            ) : coverImageQuery.isPending && hasRealShot ? (
              <div className="wizard-view-loading" style={{ height: "100%" }}>
                <Spin />
              </div>
            ) : property && hasRealShot && !realImg ? (
              <div
                className="wizard-view-loading"
                style={{
                  height: "100%",
                  flexDirection: "column",
                  gap: 8,
                  padding: 16,
                  textAlign: "center",
                  background:
                    "radial-gradient(circle at 50% 30%, #1e293b 0%, #060913 100%)",
                }}
              >
                <span style={{ fontSize: 12, color: "rgba(255,255,255,0.85)" }}>
                  暂时无法加载房源封面
                </span>
                <Button
                  size="small"
                  onClick={() => void coverImageQuery.refetch()}
                >
                  点击重试
                </Button>
              </div>
            ) : (
              <img
                src={
                  realImg ||
                  (cover?.imageSource === "last"
                    ? "/media/interior-2.jpg"
                    : "/media/interior-1.jpg")
                }
                alt="封面实时预览底图"
              />
            )}
            <div
              className={`cover-render-overlay ${
                cover?.design === "short-tour" ? "is-short-tour" : "is-standard"
              }`}
            >
              {cover?.design !== "short-tour" &&
                cover?.design !== "classic" && (
                  <span className="cover-overlay-badge">温度家 · 实景看房</span>
                )}
              <span className="cover-overlay-line1">{titleText}</span>
              {cover?.design === "short-tour" &&
                property?.sellingPoints?.[0] && (
                  <span className="cover-overlay-line2">
                    {property.sellingPoints[0]}
                  </span>
                )}
              {(cover?.showFacts ?? true) && factsText && (
                <span className="cover-overlay-facts">{factsText}</span>
              )}
            </div>
            {showSafeZone && !landscape && (
              <div className="optical-reticle-safezone" aria-hidden="true" />
            )}
          </>
        )}
      </div>
    );
  };

  const rightStageOpeningNode =
    usingFrameCraft && needsOpening && openingClip ? (
      <div>
        <div className="cover-stage-header">
          <strong>
            开场与字幕预演（{openingClip.duration.toFixed(1)} 秒）
          </strong>
          {!showInlineCaptionEditor && (
            <Button
              size="small"
              className="optical-glass-btn"
              onClick={() => setExpandedCaptionClipId(openingClip.id)}
            >
              微调字幕
            </Button>
          )}
        </div>
        <div className="cover-stage-frame-wrap is-opening-stage">
          <div className="cinema-phone-halo" aria-hidden="true" />
          <OpeningPreview
            url={openingClip.url}
            name={`${openingClip.name} 舞台预演`}
            captions={cachedSelectedCaptions}
            landscape={landscapeAvatar}
            fit={previewFit}
          />
        </div>
      </div>
    ) : undefined;

  return (
    <section
      className="wizard-canvas-step flagship-glass"
      aria-label="第三步：声画定调（风格搭配、音色与实时封面预演）"
    >
      <div className="wizard-step-header">
        <div>
          <h2>定调画面风格与讲房声音</h2>
          <p className="muted">
            常用风格与开场片头自动置顶，更多素材可打开右侧画廊抽屉检索；右侧真机舞台可联动预演封面、开场字幕与样片。
          </p>
        </div>
        <div className="wizard-step-header-actions">
          <Button
            data-diag="ui.StudioConfigStep.刷新云端模板"
            size="small"
            icon={<RefreshCw size={14} />}
            loading={refreshingCatalog}
            onClick={onRefreshCatalog}
          >
            刷新云端模板
          </Button>
        </div>
      </div>

      <div className="wizard-config-layout">
        {/* 左侧：聚焦主流程配置列 */}
        <div className="wizard-config-main">
          {/* 模块 1：成套全流程模板（主画布精选 1 行 + 抽屉画廊支持 30+ 套扩展） */}
          {usingFrameCraft ? (
            <>
              <div className="wizard-config-card">
                <div className="wizard-config-card-head">
                  <div className="wizard-card-title-group">
                    <h3>1. 选择成片风格</h3>
                    {framecraftPackages.length > MAX_INLINE_TEMPLATES && (
                      <span className="wizard-inline-pill">常用置顶</span>
                    )}
                  </div>
                  {framecraftPackages.length > 0 && (
                    <div className="wizard-card-head-controls">
                      {hasBothTplModes && (
                        <Segmented
                          size="small"
                          value={tplModeFilter}
                          onChange={(val) =>
                            setTplModeFilter(val as TemplateModeFilter)
                          }
                          options={[
                            {
                              label: `全部 (${tplCounts.all})`,
                              value: "all",
                            },
                            {
                              label: `真人出镜 (${tplCounts.avatar})`,
                              value: "avatar",
                            },
                            {
                              label: `纯口播 (${tplCounts.voiceover})`,
                              value: "voiceover",
                            },
                          ]}
                        />
                      )}
                      <Button
                        size="small"
                        icon={<LayoutGrid size={13} />}
                        onClick={() => setTplDrawerOpen(true)}
                      >
                        {framecraftPackages.length > MAX_INLINE_TEMPLATES
                          ? `全部 ${framecraftPackages.length} 套风格`
                          : `风格画廊 (${framecraftPackages.length})`}
                      </Button>
                    </div>
                  )}
                </div>

                {selectedFrameCraftUnpublished && (
                  <Alert
                    type="warning"
                    showIcon
                    style={{ marginBottom: 12 }}
                    title="之前选中的成套模板已在云端下架，请重新选择其他模板"
                  />
                )}

                {framecraftPackages.length > 0 ? (
                  <div
                    className={`wizard-bundle-grid is-poster-grid${
                      featuredFrameCraft.length <= 2 ? " is-compact-pair" : ""
                    }`}
                  >
                    {featuredFrameCraft.map((pkg) => (
                      <TemplatePosterCard
                        key={pkg.id}
                        pkg={pkg}
                        active={pkg.id === activeFrameCraft?.id}
                        disabled={disabled}
                        onSelect={handleSelectTemplate}
                      />
                    ))}
                  </div>
                ) : (
                  <Alert
                    type="info"
                    showIcon
                    title="当前没有已上架的成套全流程模板"
                    description="请联系管理员在管理后台组合并上架成套模板后，点击右上角「刷新云端模板」。"
                  />
                )}
              </div>

              {activeFrameCraft && needsCoverImage && (
                <div className="wizard-config-card is-highlight">
                  <div className="wizard-config-card-head">
                    <h3>
                      <Picture size={16} aria-hidden="true" /> {coverSectionNo}.
                      选择封面底图（必选）
                    </h3>
                    <Space size={8}>
                      <Button
                        data-diag="ui.StudioConfigStep.选择封面底图"
                        size="small"
                        type={framecraftCoverPhoto ? "default" : "primary"}
                        icon={<Upload size={14} />}
                        disabled={disabled}
                        onClick={onPickFrameCraftCover}
                      >
                        {framecraftCoverPhoto ? "更换封面底图" : "选择封面底图"}
                      </Button>
                      {framecraftCoverPhoto && (
                        <Button
                          size="small"
                          disabled={disabled}
                          onClick={onClearFrameCraftCover}
                        >
                          清除
                        </Button>
                      )}
                    </Space>
                  </div>
                  <p className="muted" style={{ margin: "0 0 10px" }}>
                    选择实景照片后，可在右侧预览封面效果。
                  </p>
                  {framecraftCoverPhoto ? (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 12,
                        padding: 10,
                        borderRadius: 10,
                        border: "1px solid var(--line)",
                        background: "var(--surface-soft, rgba(15,23,42,0.03))",
                      }}
                    >
                      <img
                        src={framecraftCoverPhoto.url}
                        alt="已选封面底图"
                        style={{
                          width: 56,
                          height: 56,
                          borderRadius: 8,
                          objectFit: "cover",
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontWeight: 600,
                            fontSize: 13,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          {framecraftCoverPhoto.name}
                        </div>
                        <div className="muted" style={{ fontSize: 12 }}>
                          已就绪 · 将作为本批任务的封面底图
                        </div>
                      </div>
                    </div>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      title="尚未选择封面底图"
                      description="请点击右上角「选择封面底图」，选择一张 JPG / PNG 实景照片。"
                    />
                  )}
                </div>
              )}
            </>
          ) : library && currentMix ? (
            <div className="wizard-config-card">
              <div className="wizard-config-card-head">
                <h3>1. 历史任务成套模板</h3>
                <span className="muted">
                  当前为历史旧版任务，仅支持选用管理员已上架的整套方案
                </span>
              </div>
              <div className="wizard-bundle-grid">
                {bundles.map((bundle) => {
                  const active = matchesMix(currentMix, bundle);
                  return (
                    <button
                      key={templateKey(bundle)}
                      type="button"
                      disabled={disabled}
                      className={`wizard-bundle-card${active ? " is-selected" : ""}`}
                      onClick={() => onMixApply(bundle)}
                    >
                      <img
                        src={bundle.thumbnail || bundleThumb(library, bundle)}
                        alt=""
                      />
                      <div className="wizard-bundle-info">
                        <strong>{bundle.name}</strong>
                        <small>{bundle.description || "标准带看搭配"}</small>
                      </div>
                      <span className="wizard-bundle-state">
                        {active ? (
                          <>
                            <Check size={14} /> 当前使用
                          </>
                        ) : (
                          "使用"
                        )}
                      </span>
                    </button>
                  );
                })}
                {!bundles.length && (
                  <p className="muted" style={{ margin: 0 }}>
                    暂无可用的历史整套方案。
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="wizard-config-card">
              <div className="wizard-config-card-head">
                <h3>1. 选择视频模板</h3>
              </div>
              <div className="wizard-part-chips">
                {templates.map((tpl) => {
                  const key = templateKey(tpl);
                  const active = selectedTemplateIds.includes(key);
                  return (
                    <button
                      key={key}
                      type="button"
                      disabled={disabled}
                      className={`wizard-part-chip${active ? " is-selected" : ""}`}
                      onClick={() =>
                        onLegacyTemplatesChange(
                          active
                            ? selectedTemplateIds.filter((id) => id !== key)
                            : [...selectedTemplateIds, key],
                        )
                      }
                    >
                      <strong>{tpl.name}</strong>
                      <small>
                        {tpl.config.aspectRatio} · {tpl.config.resolution}
                      </small>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* 模块 2/3：真人开场视频（人物首帧卡 + 台词摘要 + 片头库抽屉 + 紧凑确认条） */}
          {needsOpening && (
            <div className="wizard-config-card is-highlight">
              <div className="wizard-config-card-head">
                <div className="wizard-card-title-group">
                  <h3>
                    <Film size={16} aria-hidden="true" /> {openingSectionNo}.
                    选择真人开场视频（必选）
                  </h3>
                  {(openingVideos ?? []).length > MAX_INLINE_OPENINGS && (
                    <span className="wizard-inline-pill">最近常用</span>
                  )}
                </div>
                <MediaDrop
                  label="或拖入开场视频"
                  disabled={disabled || openingDirty}
                  onFiles={onImportOpening}
                >
                  <Button
                    size="small"
                    icon={<Upload size={14} />}
                    disabled={disabled || openingDirty}
                    onClick={() => onImportOpening()}
                  >
                    {temporaryOpening ? "更换临时视频" : "临时上传视频"}
                  </Button>
                  <Button
                    size="small"
                    icon={<LayoutGrid size={13} />}
                    disabled={disabled || openingDirty}
                    onClick={() => setOpeningDrawerOpen(true)}
                  >
                    {(openingVideos ?? []).length > MAX_INLINE_OPENINGS
                      ? `全部片头库 (${(openingVideos ?? []).length})`
                      : `管理片头库 (${(openingVideos ?? []).length})`}
                  </Button>
                </MediaDrop>
              </div>

              {featuredOpenings.length > 0 ? (
                <div className="wizard-opening-grid is-visual-grid">
                  {featuredOpenings.map((clip) => {
                    const selected =
                      !temporaryOpening && savedOpeningId === clip.id;
                    const cachedCues =
                      queryClient.getQueryData<OpeningCaption[]>([
                        "opening-captions",
                        clip.id,
                      ]) ?? clip.captions;
                    return (
                      <OpeningVideoCard
                        key={clip.id}
                        clip={clip}
                        selected={selected}
                        disabled={disabled || openingDirty}
                        cachedCaptions={cachedCues}
                        onSelect={() => handleSelectOpening(clip.id)}
                      />
                    );
                  })}
                </div>
              ) : (
                !openingVideosLoading && (
                  <div className="opening-empty-hint">
                    <span className="muted">
                      片头库暂无已存视频，可点击右上角「临时上传视频」，或打开「管理片头库」存入常用真人开场（支持
                      2–30 秒、50MB 内）。
                    </span>
                  </div>
                )
              )}

              {openingVideosError && (
                <Alert
                  type="error"
                  showIcon
                  style={{ marginTop: 10 }}
                  title="片头库读取失败"
                  action={
                    <Button
                      data-diag="ui.StudioConfigStep.重试"
                      size="small"
                      onClick={onRefetchOpeningVideos}
                    >
                      重试
                    </Button>
                  }
                />
              )}

              {temporaryOpening && (
                <p className="muted" style={{ margin: "10px 0 0" }}>
                  本次临时开场：{temporaryOpening.name}（
                  {temporaryOpening.duration.toFixed(1)} 秒）
                </p>
              )}

              {/* 已就绪熟片：默认收拢为清爽单行确认条，告别双视频框与长表单 */}
              {openingClip && selectedClipMeta && !showInlineCaptionEditor && (
                <div className="selected-opening-summary-bar">
                  <div className="selected-opening-summary-main">
                    <span
                      className="selected-opening-check"
                      aria-hidden="true"
                    >
                      <Check size={13} />
                    </span>
                    <div className="selected-opening-copy">
                      <div className="selected-opening-headline">
                        <strong>
                          已选开场：{selectedClipMeta.displayTitle}
                        </strong>
                        <span>{openingClip.duration.toFixed(1)} 秒</span>
                        {selectedClipMeta.isNoisyFilename && (
                          <small title={selectedClipMeta.rawFilename}>
                            原文件：{selectedClipMeta.rawFilename}
                          </small>
                        )}
                      </div>
                      <p className="selected-opening-quote">
                        识别台词：{selectedClipMeta.quoteText}
                      </p>
                    </div>
                  </div>
                  <div className="selected-opening-actions">
                    {usingFrameCraft && (
                      <Button
                        size="small"
                        icon={<Play size={13} />}
                        onClick={() => setStageTab("opening")}
                      >
                        右侧预演
                      </Button>
                    )}
                    <Button
                      size="small"
                      icon={<ChevronDown size={14} />}
                      onClick={() => setExpandedCaptionClipId(openingClip.id)}
                    >
                      微调字幕与语速
                    </Button>
                  </div>
                </div>
              )}

              {/* 需要核对或用户主动展开时：显示完整字幕与语速面板 */}
              {openingClip && showInlineCaptionEditor && (
                <div className="selected-opening-editor-box">
                  {!mustShowInlineCaptionEditor && (
                    <div className="selected-opening-editor-head">
                      <span>开场原声字幕与衔接语速微调</span>
                      <Button
                        size="small"
                        type="text"
                        icon={<ChevronUp size={14} />}
                        onClick={() => setExpandedCaptionClipId(undefined)}
                      >
                        收起面板
                      </Button>
                    </div>
                  )}
                  {rateControl}
                  {framingRequired && (
                    <fieldset className="opening-framing">
                      <legend>横屏开场在竖屏成片中的显示方式</legend>
                      <Radio.Group
                        value={openingFit}
                        disabled={disabled}
                        onChange={(event) => onOpeningFit(event.target.value)}
                      >
                        <Radio.Button value="contain">完整显示</Radio.Button>
                        <Radio.Button value="cover">裁切铺满</Radio.Button>
                      </Radio.Group>
                      <span className="muted">
                        {previewFit === "contain"
                          ? "保留完整画面，上下留黑边"
                          : "填满竖屏画面，裁掉左右两侧"}
                      </span>
                    </fieldset>
                  )}
                  {onRetryLayout && (
                    <Button
                      data-diag="ui.StudioConfigStep.重新读取开场画幅"
                      onClick={onRetryLayout}
                    >
                      重新读取开场画幅
                    </Button>
                  )}
                  <OpeningCaptions
                    key={openingClip.id}
                    onDirtyChange={onOpeningDirtyChange}
                    onRepaired={onOpeningRepaired}
                    clip={openingClip}
                    auto
                    disabled={disabled}
                    landscape={landscapeAvatar}
                    fit={previewFit}
                    onStore={onStoreTemporaryOpening}
                  />
                </div>
              )}
            </div>
          )}

          {/* 模块 3/4：音色与背景音乐（序号自动连续顺延） */}
          <div className="wizard-config-card">
            <div className="wizard-config-card-head">
              <h3>
                <Sliders size={16} aria-hidden="true" /> {audioSectionNo}.
                声音与背景音乐
              </h3>
            </div>
            <div className="wizard-audio-grid">
              <div className="wizard-audio-field">
                <label className="wizard-field-label">
                  <AudioLines size={14} aria-hidden="true" /> 配音音色
                </label>
                {voiceSelect}
              </div>
              <div className="wizard-audio-field">
                <label className="wizard-field-label">
                  <Music2 size={14} aria-hidden="true" /> 背景音乐与音量
                </label>
                {musicSelect}
              </div>
            </div>
          </div>
        </div>

        {/* 右侧：唯一的粘性流光手机真机预演舱（封面 / 开场字幕 / 字幕样板 / 样片视频联动） */}
        <aside className="wizard-config-preview">
          <div className="cover-stage-card obsidian-pod">
            <FrameCraftTemplateSamples
              key={activeFrameCraft?.id}
              packageId={usingFrameCraft ? activeFrameCraft?.id : undefined}
              openingPreview={rightStageOpeningNode}
              activeTab={stageTab}
              onTabChange={setStageTab}
            >
              <div className="cover-stage-header">
                <strong>
                  {bundledCover
                    ? "模板自带封面样板"
                    : usingFrameCraft && fcHasCover && !previewPhoto
                      ? "封面效果预览（示例底图）"
                      : "9:16 封面真机预演"}
                </strong>
                <Button
                  data-diag="ui.StudioConfigStep.单独精看"
                  size="small"
                  className="optical-glass-btn"
                  icon={<Expand size={13} />}
                  onClick={() => setZoomCover(true)}
                >
                  放大查看
                </Button>
              </div>
              {!usingFrameCraft && (
                <div style={{ marginBottom: 10 }}>
                  <Segmented
                    block
                    size="small"
                    value={backdropMode}
                    onChange={(val) =>
                      setBackdropMode(val as "real" | "contrast")
                    }
                    options={[
                      { label: "实景底图", value: "real" },
                      { label: "深色背景（方便核对文字）", value: "contrast" },
                    ]}
                  />
                </div>
              )}
              <div className="cover-stage-frame-wrap">
                <div className="cinema-phone-halo" aria-hidden="true" />
                {renderPoster(false)}
              </div>
              <div className="cover-stage-caption">
                <span>
                  {usingFrameCraft
                    ? fcCoverCanvas
                      ? `${fcCoverCanvas.ratio} · ${fcCoverCanvas.width}×${fcCoverCanvas.height}`
                      : "比例待识别"
                    : `${ratio} · ${editPart?.config?.resolution || "1080p"}`}
                </span>
                <Tooltip title="开启后可参考防遮挡框线，避免封面文字被抖音/视频号底部按钮遮挡">
                  <label
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      cursor: "pointer",
                    }}
                  >
                    <span>防遮挡参考线</span>
                    <Switch
                      size="small"
                      checked={showSafeZone}
                      onChange={setShowSafeZone}
                    />
                  </label>
                </Tooltip>
              </div>
            </FrameCraftTemplateSamples>
            <p className="muted" style={{ margin: "10px 0 0", fontSize: 13 }}>
              点击下一步生成文案后，可免费核对标题与口播字数，确认无误再开始合成。
            </p>
          </div>

          <div className="precheck-checklist">
            <div className="precheck-checklist-row">
              <span>预计生成规模</span>
              <strong>{equationText}</strong>
            </div>
          </div>
        </aside>
      </div>

      {/* 抽屉 1：全部成片风格画廊 */}
      <TemplateGalleryDrawer
        open={tplDrawerOpen}
        packages={framecraftPackages}
        selectedId={activeFrameCraft?.id}
        disabled={disabled}
        initialMode={tplModeFilter}
        onClose={() => setTplDrawerOpen(false)}
        onSelect={handleSelectTemplate}
      />

      {/* 抽屉 2：真人开场片头库 */}
      <OpeningLibraryDrawer
        open={openingDrawerOpen}
        clips={openingVideos ?? []}
        selectedId={!temporaryOpening ? savedOpeningId : undefined}
        disabled={disabled || openingDirty}
        onClose={() => setOpeningDrawerOpen(false)}
        onSelectClip={handleSelectOpening}
        onRefetchClips={onRefetchOpeningVideos}
      />

      <Modal
        open={zoomCover}
        centered
        width={landscape ? 740 : 480}
        title="封面效果预览 · 放大查看"
        onCancel={() => setZoomCover(false)}
        footer={
          <Button
            data-diag="ui.StudioConfigStep.关闭预览"
            type="primary"
            onClick={() => setZoomCover(false)}
          >
            关闭预览
          </Button>
        }
      >
        <div className="cover-stage-frame-wrap" style={{ padding: 20 }}>
          {renderPoster(true)}
        </div>
      </Modal>
    </section>
  );
}
