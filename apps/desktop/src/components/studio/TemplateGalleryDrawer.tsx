import { useMemo, useState } from "react";
import { Drawer, Empty, Input, Segmented } from "antd";
import { Check, Search } from "lucide-react";
import {
  frameCraftCanvas,
  frameCraftHasCover,
  frameCraftHasEnding,
  frameCraftNeedsOpening,
  type FactoryFrameCraftPackage,
} from "../factoryClient";
import { useTemplateAttachments } from "../FrameCraftTemplateSamples";

export type TemplateModeFilter = "all" | "avatar" | "voiceover";
export type TemplateRatioFilter = "all" | "portrait" | "landscape";

export function describeFrameCraftOrient(pkg: FactoryFrameCraftPackage) {
  const canvas = frameCraftCanvas(pkg);
  if (!canvas) return "竖屏 9:16";
  const prefix =
    canvas.width === canvas.height
      ? "方形"
      : canvas.landscape
        ? "横屏"
        : "竖屏";
  return `${prefix} ${canvas.ratio}`;
}

export function TemplatePosterCard({
  pkg,
  active,
  disabled,
  showDescription = false,
  onSelect,
}: {
  pkg: FactoryFrameCraftPackage;
  active: boolean;
  disabled?: boolean;
  showDescription?: boolean;
  onSelect: (pkg: FactoryFrameCraftPackage) => void;
}) {
  const needsIntro = frameCraftNeedsOpening(pkg);
  const hasCover = frameCraftHasCover(pkg);
  const hasEnding = frameCraftHasEnding(pkg);
  const canvas = frameCraftCanvas(pkg);
  const orient = canvas ? describeFrameCraftOrient(pkg) : "比例待识别";
  const attachments = useTemplateAttachments(pkg.id);
  const coverThumb =
    attachments.data?.coverUrl ||
    (needsIntro ? "/media/agent-tour.webp" : "/media/interior-1.jpg");

  return (
    <button
      type="button"
      disabled={disabled}
      className={`wizard-bundle-card is-poster-card${active ? " is-selected" : ""}`}
      onClick={() => onSelect(pkg)}
    >
      <div className="wizard-bundle-poster">
        <img src={coverThumb} alt="" loading="lazy" />
        <div className="wizard-bundle-poster-scrim" aria-hidden="true" />
        <span
          className={`wizard-bundle-mode-tag${needsIntro ? " is-avatar" : " is-voice"}`}
        >
          {needsIntro ? "真人开场" : "纯口播"}
        </span>
        {active && (
          <span className="wizard-bundle-check" aria-hidden="true">
            <Check size={13} />
          </span>
        )}
        <span className="wizard-bundle-ratio-tag">{orient}</span>
      </div>
      <div className="wizard-bundle-info">
        <strong title={pkg.name}>{pkg.name}</strong>
        <small>
          {[
            needsIntro ? "真人开场" : "纯口播",
            orient,
            hasCover ? "含封面" : "无封面",
            hasEnding ? "含结尾" : "",
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
        {showDescription && pkg.description && (
          <p className="wizard-bundle-desc">{pkg.description}</p>
        )}
      </div>
      <span className="wizard-bundle-state">
        {active ? (
          <>
            <Check size={13} /> 当前使用
          </>
        ) : (
          "选用此风格"
        )}
      </span>
    </button>
  );
}

export function TemplateGalleryDrawer({
  open,
  packages,
  selectedId,
  disabled,
  initialMode = "all",
  onClose,
  onSelect,
}: {
  open: boolean;
  packages: FactoryFrameCraftPackage[];
  selectedId?: string;
  disabled?: boolean;
  initialMode?: TemplateModeFilter;
  onClose: () => void;
  onSelect: (pkg: FactoryFrameCraftPackage) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const [mode, setMode] = useState<TemplateModeFilter>(initialMode);
  const [ratio, setRatio] = useState<TemplateRatioFilter>("all");

  const counts = useMemo(() => {
    let avatar = 0;
    let voiceover = 0;
    for (const pkg of packages) {
      if (frameCraftNeedsOpening(pkg)) avatar += 1;
      else voiceover += 1;
    }
    return { all: packages.length, avatar, voiceover };
  }, [packages]);

  const filtered = useMemo(() => {
    const q = keyword.trim().toLowerCase();
    return packages.filter((pkg) => {
      const isAvatar = frameCraftNeedsOpening(pkg);
      if (mode === "avatar" && !isAvatar) return false;
      if (mode === "voiceover" && isAvatar) return false;

      if (ratio !== "all") {
        const canvas = frameCraftCanvas(pkg);
        const isLandscape = Boolean(canvas?.landscape);
        if (ratio === "landscape" && !isLandscape) return false;
        if (ratio === "portrait" && isLandscape) return false;
      }

      if (!q) return true;
      const hay = `${pkg.name} ${pkg.description || ""} ${pkg.id}`.toLowerCase();
      return hay.includes(q);
    });
  }, [packages, keyword, mode, ratio]);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      size="large"
      destroyOnHidden
      title={`全部成片风格画廊（共 ${packages.length} 套）`}
    >
      <div className="studio-drawer-body">
        <p className="muted" style={{ margin: 0 }}>
          按出镜方式、画幅比例或关键词快速检索成片模板；点击任意卡片即可立即应用到当前房源短片。
        </p>

        <div className="studio-drawer-toolbar">
          <Input
            allowClear
            prefix={<Search size={15} />}
            placeholder="搜索模板名称或适用场景，如：经纪人、带看、大字、横屏…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            style={{ flex: 1, minWidth: 220 }}
          />
          <Segmented
            value={mode}
            onChange={(val) => setMode(val as TemplateModeFilter)}
            options={[
              { label: `全部 (${counts.all})`, value: "all" },
              { label: `真人出镜 (${counts.avatar})`, value: "avatar" },
              { label: `纯实景口播 (${counts.voiceover})`, value: "voiceover" },
            ]}
          />
          <Segmented
            value={ratio}
            onChange={(val) => setRatio(val as TemplateRatioFilter)}
            options={[
              { label: "全部画幅", value: "all" },
              { label: "竖屏", value: "portrait" },
              { label: "横屏", value: "landscape" },
            ]}
          />
        </div>

        {filtered.length > 0 ? (
          <div className="studio-drawer-poster-grid">
            {filtered.map((pkg) => (
              <TemplatePosterCard
                key={pkg.id}
                pkg={pkg}
                active={pkg.id === selectedId}
                disabled={disabled}
                showDescription
                onSelect={(picked) => {
                  onSelect(picked);
                  onClose();
                }}
              />
            ))}
          </div>
        ) : (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="没有找到匹配的成片风格，换个筛选条件试试"
          />
        )}
      </div>
    </Drawer>
  );
}
