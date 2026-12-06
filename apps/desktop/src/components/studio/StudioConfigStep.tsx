import { MediaDrop } from "../MediaDrop";
import { useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Input,
  Modal,
  Radio,
  Segmented,
  Select,
  Space,
  Spin,
  Switch,
  Tooltip,
} from "antd";
import {
  AudioLines,
  Bookmark,
  Check,
  Expand,
  Film,
  Image as Picture,
  Music2,
  RefreshCw,
  Scissors,
  Sliders,
  TextAlignStart,
  Upload,
} from "lucide-react";
import { Link } from "react-router-dom";
import { ListingCoverPreview } from "@keagent/theme/listing-cover";
import type { Property, TemplatePartKind } from "@keagent/shared-types";
import {
  factoryRequest,
  matchesMix,
  partFor,
  partKinds,
  partLabel,
  scriptOptions,
  templateKey,
  type FactoryBundle,
  type FactoryLibrary,
  type FactoryOpeningClip,
  type FactoryPart,
  type FactoryTemplate,
} from "../factoryClient";
import { OpeningCaptions } from "../OpeningCaptions";
import { isVrImporting, vrStatusQuery } from "../../lib/propertyVr";

const partIcons = {
  edit: Scissors,
  cover: Picture,
  script: TextAlignStart,
};

function describePart(part: FactoryPart) {
  if (part.config) {
    return [
      part.config.videoMode === "avatar" ? "真人开场" : "纯口播",
      part.config.aspectRatio,
      part.config.resolution,
    ].join(" · ");
  }
  if (part.cover) {
    if (part.cover.imageSource === "listing-frame")
      return "成片首帧 · 三行标题";
    if (part.cover.imageSource === "frame") return "成片首秒原生画面";
    const styleMap = {
      standard: "品牌信息栏",
      classic: "简洁标题",
      "short-tour": "醒目大标题",
    };
    return styleMap[part.cover.design];
  }
  return (
    (part.language === "en-US" ? "英文" : "中文") +
    (part.narration ? " · 按房源资料写整篇" : " · 上传图片逐镜写稿")
  );
}

function bundleThumb(library: FactoryLibrary, bundle: FactoryBundle) {
  return partFor(library.parts, bundle, "edit")?.config?.videoMode === "avatar"
    ? "/media/agent-tour.webp"
    : "/media/interior-1.jpg";
}

export interface StudioConfigStepProps {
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
  library,
  templates,
  selectedTemplateIds,
  onLegacyTemplatesChange,
  currentMix,
  onMixChange,
  onMixApply,
  onMixSave,
  onRefreshCatalog,
  refreshingCatalog,
  additionalBundles,
  selectedAdditional,
  onAdditionalChange,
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
  const [bundleTab, setBundleTab] = useState<"recommended" | "personal">(
    "recommended",
  );
  const [saveOpen, setSaveOpen] = useState(false);
  const [mixName, setMixName] = useState("");
  const [savingMix, setSavingMix] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(false);
  const [backdropMode, setBackdropMode] = useState<"real" | "contrast">("real");
  const [zoomCover, setZoomCover] = useState(false);

  const editPart =
    library && currentMix
      ? partFor(library.parts, currentMix, "edit")
      : undefined;
  const coverPart =
    library && currentMix
      ? partFor(library.parts, currentMix, "cover")
      : undefined;
  const scriptPart =
    library && currentMix
      ? partFor(library.parts, currentMix, "script")
      : undefined;

  const cover = coverPart?.cover;
  const ratio = editPart?.config?.aspectRatio ?? "9:16";
  const landscape = ratio === "16:9";
  const listingFrame = cover?.imageSource === "listing-frame";
  const isFrameOnly = cover?.imageSource === "frame";
  const shortTour = editPart?.config?.design === "short-tour";
  const hasRealShot = !isFrameOnly && !!property && !!sceneIds?.length;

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

  function pickPart(kind: TemplatePartKind, part: FactoryPart) {
    if (!library || !currentMix) return;
    const nextParts = {
      ...currentMix.parts,
      [kind]: { id: part.id, version: part.version, name: part.name },
    };
    onMixChange({ ...currentMix, parts: nextParts });
  }

  const bundles = library
    ? bundleTab === "recommended"
      ? library.recommended
      : library.personal
    : [];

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

  const renderPoster = (large = false) => {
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
              <div
                aria-hidden="true"
                style={{
                  position: "absolute",
                  inset: "7% 5% 25% 5%",
                  border: "2px dashed rgba(56, 189, 248, 0.7)",
                  borderRadius: 10,
                  pointerEvents: "none",
                }}
              />
            )}
          </>
        )}
      </div>
    );
  };

  return (
    <section
      className="wizard-canvas-step"
      aria-label="第三步：导演配置台（风格搭配、音色与实时封面预演）"
    >
      <div className="wizard-step-header">
        <div>
          <h2>配置视频风格、配音与封面样式</h2>
          <p className="muted">
            竖屏全景横摇默认每镜 4
            秒。配音语速沿用剪辑模板，右侧可预览首镜封面。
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
          {library && currentMix && (
            <Button
              data-diag="ui.StudioConfigStep.存为我的搭配"
              size="small"
              icon={<Bookmark size={14} />}
              disabled={disabled}
              onClick={() => {
                setMixName(currentMix.name + " · 常用");
                setSaveOpen(true);
              }}
            >
              存为我的搭配
            </Button>
          )}
        </div>
      </div>

      <div className="wizard-config-layout">
        {/* 左侧：全展开配置模块 */}
        <div className="wizard-config-main">
          {/* 模块 1：搭配方案 */}
          {library && currentMix ? (
            <>
              <div className="wizard-config-card">
                <div className="wizard-config-card-head">
                  <h3>1. 视频搭配方案</h3>
                  <Segmented
                    size="small"
                    value={bundleTab}
                    onChange={(val) =>
                      setBundleTab(val as "recommended" | "personal")
                    }
                    options={[
                      {
                        label: `推荐搭配 (${library.recommended.length})`,
                        value: "recommended",
                      },
                      {
                        label: `我的搭配 (${library.personal.length})`,
                        value: "personal",
                      },
                    ]}
                  />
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
                      暂无个人搭配，调整好下方配置后可点击右上角「存为我的搭配」。
                    </p>
                  )}
                </div>
              </div>

              {/* 模块 2：剪辑 / 封面 / 文案 部件直选（平铺展开，无弹窗） */}
              <div className="wizard-config-card">
                <div className="wizard-config-card-head">
                  <h3>2. 自由搭配画面风格、封面与文案</h3>
                  <span className="muted">点击任意卡片即刻切换</span>
                </div>
                <div className="wizard-parts-unfolded">
                  {partKinds.map((kind) => {
                    const Icon = partIcons[kind];
                    const options =
                      kind === "script"
                        ? scriptOptions(library, editPart, currentMix)
                        : library.parts.filter(
                            (p) => p.kind === kind && p.available,
                          );
                    const activePart =
                      kind === "edit"
                        ? editPart
                        : kind === "cover"
                          ? coverPart
                          : scriptPart;
                    return (
                      <div className="wizard-part-group" key={kind}>
                        <div className="wizard-part-label">
                          <Icon size={15} aria-hidden="true" />
                          <strong>{partLabel[kind]}</strong>
                        </div>
                        <div className="wizard-part-chips">
                          {options.map((part) => {
                            const selected =
                              activePart &&
                              templateKey(activePart) === templateKey(part);
                            return (
                              <button
                                key={templateKey(part)}
                                type="button"
                                disabled={disabled}
                                className={`wizard-part-chip${selected ? " is-selected" : ""}`}
                                onClick={() => pickPart(kind, part)}
                              >
                                <strong>{part.name}</strong>
                                <small>{describePart(part)}</small>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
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

          {/* 模块 3：真人开场视频（需要时自动全展开） */}
          {needsOpening && (
            <div className="wizard-config-card is-highlight">
              <div className="wizard-config-card-head">
                <h3>
                  <Film size={16} aria-hidden="true" />{" "}
                  真人开场视频（当前模式必选）
                </h3>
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
                  <Link to="/settings/appearance" className="text-link">
                    管理片头库
                  </Link>
                </MediaDrop>
              </div>
              <div className="wizard-opening-grid">
                {(openingVideos ?? []).map((clip) => {
                  const selected =
                    !temporaryOpening && savedOpeningId === clip.id;
                  return (
                    <button
                      key={clip.id}
                      type="button"
                      disabled={disabled || openingDirty}
                      className={`wizard-part-chip${selected ? " is-selected" : ""}`}
                      onClick={() => onSelectSavedOpening(clip.id)}
                    >
                      <strong>{clip.name}</strong>
                      <small>{clip.duration.toFixed(1)} 秒 · 已存片头</small>
                    </button>
                  );
                })}
                {!openingVideosLoading && !(openingVideos ?? []).length && (
                  <span className="muted">
                    片头库暂无视频，可直接点击右上角「临时上传视频」（支持 2–30
                    秒、50MB 内）。
                  </span>
                )}
              </div>
              {openingVideosError && (
                <Alert
                  type="error"
                  showIcon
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
              {openingClip && (
                <div style={{ marginTop: 12 }}>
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

          {/* 模块 4：音色与背景音乐（全展开，语速运镜默认沿用剪辑模板） */}
          <div className="wizard-config-card">
            <div className="wizard-config-card-head">
              <h3>
                <Sliders size={16} aria-hidden="true" /> 3. 声音与背景音乐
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
            {library && additionalBundles.length > 0 && (
              <div
                style={{
                  marginTop: 14,
                  paddingTop: 14,
                  borderTop: "1px solid var(--line)",
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <span style={{ fontWeight: 600, fontSize: 13 }}>
                  本批额外追加搭配（一房多片）：
                </span>
                <Select
                  mode="multiple"
                  allowClear
                  style={{ minWidth: 240, flex: 1, maxWidth: 420 }}
                  placeholder="可选，同时为每套房源额外产出其他风格版本"
                  value={selectedAdditional.map(templateKey)}
                  disabled={disabled}
                  options={additionalBundles.map((b) => ({
                    value: templateKey(b),
                    label: b.name,
                  }))}
                  onChange={onAdditionalChange}
                />
              </div>
            )}
          </div>
        </div>

        {/* 右侧：粘性实景封面准备渲染预览台 */}
        <aside className="wizard-config-preview">
          <div className="cover-stage-card">
            <div className="cover-stage-header">
              <strong>封面效果预览</strong>
              <Button
                data-diag="ui.StudioConfigStep.单独精看"
                size="small"
                icon={<Expand size={13} />}
                onClick={() => setZoomCover(true)}
              >
                放大查看
              </Button>
            </div>
            <div style={{ marginBottom: 10 }}>
              <Segmented
                block
                size="small"
                value={backdropMode}
                onChange={(val) => setBackdropMode(val as "real" | "contrast")}
                options={[
                  { label: "实景底图", value: "real" },
                  { label: "深色背景（方便核对文字）", value: "contrast" },
                ]}
              />
            </div>
            <div className="cover-stage-frame-wrap">{renderPoster(false)}</div>
            <div className="cover-stage-caption">
              <span>
                {ratio} · {editPart?.config?.resolution || "1080p"}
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
            <p className="muted" style={{ margin: "10px 0 0", fontSize: 12 }}>
              点击下一步生成文案后，可统一核对每一行标题与口播字数，确认无误再开始制作。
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

      {/* 仅“保存搭配命名”和“放大精看封面”使用轻量弹窗 */}
      <Modal
        open={saveOpen}
        centered
        width={420}
        title="保存为我的搭配"
        okText="保存"
        confirmLoading={savingMix}
        onCancel={() => setSaveOpen(false)}
        onOk={async () => {
          if (!currentMix || !mixName.trim()) return;
          setSavingMix(true);
          try {
            await onMixSave(currentMix, mixName.trim());
            setSaveOpen(false);
          } finally {
            setSavingMix(false);
          }
        }}
      >
        <Input
          autoFocus
          maxLength={40}
          value={mixName}
          placeholder="输入便于识别的搭配名称"
          onChange={(e) => setMixName(e.target.value)}
        />
      </Modal>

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
