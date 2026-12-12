import { useState, type CSSProperties } from "react";
import { Button, Modal, Segmented, Switch, Tag } from "antd";
import { Expand, Eye, ShieldCheck } from "lucide-react";
import { ListingCoverPreview } from "@keagent/theme/listing-cover";
import type {
  CoverTemplate,
  PanoramaConfig,
  PanoramaScene,
} from "@keagent/shared-types";

export interface CoverRenderStageProps {
  property: {
    community?: string;
    title?: string;
    areaSqm?: number;
    layout?: string;
    priceCents?: number;
    sellingPoints?: string[];
  };
  config: PanoramaConfig;
  coverTemplate?: CoverTemplate;
  coverReason: string;
  coverTitle: string;
  customRows?: [string, string, string];
  framecraftListing?: boolean | "tour";
  scenes: PanoramaScene[];
  openingVideoUrl?: string;
  titleValid: boolean;
}

function buildFacts(
  property: CoverRenderStageProps["property"],
  language: PanoramaConfig["language"],
): string {
  const en = language === "en-US";
  const area = property.areaSqm ?? 0;
  const price = property.priceCents ?? 0;
  return [
    area > 0 && (en ? `${area} m²` : `建面${area}㎡`),
    property.layout,
    price > 0 &&
      (en
        ? `CNY ${Math.round(price / 100)}`
        : `${Math.round(price / 10000) / 100}万`),
  ]
    .filter(Boolean)
    .join(en ? " · " : " · ");
}

export function CoverRenderStage({
  property,
  config,
  coverTemplate,
  coverReason,
  coverTitle,
  customRows,
  framecraftListing,
  scenes,
  openingVideoUrl,
  titleValid,
}: CoverRenderStageProps) {
  const [zoomOpen, setZoomOpen] = useState(false);
  const [showSafeZone, setShowSafeZone] = useState(true);
  const [backdropMode, setBackdropMode] = useState<"real" | "contrast">("real");

  const landscape = config.aspectRatio === "16:9";
  const openingFit =
    config.openingFit ?? (config.design === "short-tour" ? "cover" : "contain");
  const isListingFrame = !!customRows || coverTemplate?.imageSource === "listing-frame";
  const isFrameOnly = coverTemplate?.imageSource === "frame";
  const design =
    coverTemplate?.design ||
    (config.design === "short-tour" ? "short-tour" : "standard");
  const brandColor =
    coverTemplate?.brandColor || config.brandColor || "#FFD447";

  const backgroundScene =
    coverTemplate?.imageSource === "last" ? scenes.at(-1) : scenes[0];
  const bgImage =
    backdropMode === "contrast"
      ? undefined
      : backgroundScene?.originalUrl || backgroundScene?.url;
  const bgVideo =
    backdropMode === "contrast" ? undefined : openingVideoUrl || undefined;

  const lines = coverTitle.trim()
    ? coverTitle.split(/\r?\n/).filter((line) => line.trim())
    : [
        property.community || property.title || "房源主标题",
        property.sellingPoints?.[0] || "",
      ].filter(Boolean);
  const facts = buildFacts(property, config.language);
  const styleName = isListingFrame
    ? "三行房源实景封面"
    : isFrameOnly
      ? "成片首帧原生画面"
      : design === "short-tour"
        ? "醒目大标题封面"
        : design === "classic"
          ? "简洁标题封面"
          : "品牌信息栏封面";

  const listingProp = {
    community: property.community || "",
    areaSqm: property.areaSqm ?? 0,
    layout: property.layout || "",
  };
  const renderPoster = (large = false) => (
    <div
      className={`cover-render-poster${landscape ? " is-landscape" : ""}${large ? " is-large" : ""}`}
      style={{ "--cover-brand": brandColor } as CSSProperties}
    >
      {isListingFrame ? (
        backdropMode === "contrast" ? (
          <>
            <div
              style={{
                width: "100%",
                height: "100%",
                background:
                  "radial-gradient(circle at 50% 30%, #1e293b 0%, #060913 100%)",
              }}
            />
            <ListingCoverPreview
              property={listingProp}
              reason={coverReason || "待填写第二行短句"}
              customRows={customRows}
              framecraftListing={framecraftListing}
              landscape={landscape}
              backgroundImage="data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><rect width='10' height='10' fill='%230b1220'/></svg>"
              showSafeZone={showSafeZone}
            />
          </>
        ) : (
          <ListingCoverPreview
            property={listingProp}
            reason={coverReason || "待填写第二行短句"}
            customRows={customRows}
            framecraftListing={framecraftListing}
            landscape={landscape}
            backgroundImage={bgImage}
            backgroundVideo={bgVideo}
            videoFit={openingFit}
            showSafeZone={showSafeZone}
          />
        )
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
          ) : bgVideo ? (
            <video
              src={bgVideo}
              muted
              playsInline
              preload="auto"
              style={{ objectFit: openingFit, background: "black" }}
            />
          ) : bgImage ? (
            <img src={bgImage} alt="封面渲染底图" />
          ) : (
            <img src="/media/interior-1.jpg" alt="封面渲染示例底图" />
          )}
          {!isFrameOnly && (
            <div
              className={`cover-render-overlay ${
                design === "short-tour" ? "is-short-tour" : "is-standard"
              }`}
            >
              {design !== "short-tour" && design !== "classic" && (
                <span className="cover-overlay-badge">温度家 · 实景看房</span>
              )}
              <span className="cover-overlay-line1">
                {lines[0] || property.community || property.title}
              </span>
              {design === "short-tour" && lines[1] && (
                <span className="cover-overlay-line2">{lines[1]}</span>
              )}
              {(coverTemplate?.showFacts ?? true) && facts && (
                <span className="cover-overlay-facts">{facts}</span>
              )}
            </div>
          )}
          {showSafeZone && !landscape && (
            <div className="optical-reticle-safezone" aria-hidden="true" />
          )}
        </>
      )}
    </div>
  );

  return (
    <>
      <div className="cover-stage-card obsidian-pod">
        <div className="cover-stage-header">
          <strong>
            <Eye size={15} aria-hidden="true" />
            真机封面实时预演
          </strong>
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Tag color={titleValid ? "success" : "error"} style={{ margin: 0 }}>
              {titleValid ? "字数合适" : "字数需调整"}
            </Tag>
            <Button
              size="small"
              className="optical-glass-btn"
              icon={<Expand size={13} />}
              onClick={() => setZoomOpen(true)}
            >
              放大查看
            </Button>
          </div>
        </div>
        <div className="cover-stage-frame-wrap">
          <div className="cinema-phone-halo" aria-hidden="true" />
          {renderPoster(false)}
        </div>
        <div className="cover-stage-caption">
          <span>
            {styleName} · {config.aspectRatio}
          </span>
          <label
            title="开启后可参考防遮挡框线，避免封面文字被抖音/视频号底部按钮遮挡"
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
        </div>
      </div>

      <Modal
        open={zoomOpen}
        centered
        width={landscape ? 760 : 540}
        title="封面效果预览 · 放大查看"
        onCancel={() => setZoomOpen(false)}
        footer={
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12,
                color: "var(--muted)",
              }}
            >
              <ShieldCheck size={14} aria-hidden="true" />
              制作时将按当前标题与画幅（{config.aspectRatio} ·{" "}
              {config.resolution}）输出封面
            </span>
            <Button type="primary" onClick={() => setZoomOpen(false)}>
              确认封面样式
            </Button>
          </div>
        }
      >
        <div style={{ display: "grid", gap: 14 }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 10,
            }}
          >
            <Segmented
              size="small"
              value={backdropMode}
              onChange={(val) => setBackdropMode(val as "real" | "contrast")}
              options={[
                { label: "实景底图", value: "real" },
                { label: "深色背景（方便核对文字）", value: "contrast" },
              ]}
            />
            <label
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                fontSize: 12,
                color: "var(--muted)",
              }}
            >
              <span>显示抖音/视频号安全区</span>
              <Switch
                size="small"
                checked={showSafeZone}
                onChange={setShowSafeZone}
              />
            </label>
          </div>
          <div className="cover-stage-frame-wrap" style={{ padding: 20 }}>
            {renderPoster(true)}
          </div>
        </div>
      </Modal>
    </>
  );
}
