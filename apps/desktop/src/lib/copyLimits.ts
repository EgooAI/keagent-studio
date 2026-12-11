import type { PanoramaConfig, PanoramaSegment } from "@keagent/shared-types";
import { narrationLength } from "../../electron/production/narration-length.mjs";

export interface CharCheck {
  count: number;
  min: number;
  max: number;
  valid: boolean;
  message: string;
}

export const COVER_LIMITS = {
  listingLine1Min: 2,
  listingLine1Max: 14,
  listingReasonMin: 4,
  listingReasonMax: 12,
  listingLine3Min: 4,
  listingLine3Max: 20,
  shortTourLine1Min: 2,
  shortTourLine1Max: 14,
  shortTourLine2Min: 4,
  shortTourLine2Max: 14,
  standardTitleMin: 2,
  standardTitleMax: 18,
} as const;

export const SCRIPT_LIMITS = {
  zhSegmentMin: 8,
  zhSegmentMax: 80,
  enNarrationMin: 40,
  enNarrationMax: 420,
  enSegmentMin: 10,
  enSegmentMax: 240,
} as const;

export function charCount(value: string): number {
  return Array.from(value.trim()).length;
}

export function checkRange(
  value: string,
  min: number,
  max: number,
  label: string,
  optional = false,
): CharCheck {
  const count = charCount(value);
  if (optional && count === 0) {
    return { count, min, max, valid: true, message: `${label}可留空` };
  }
  const valid = count > 0 && count >= min && count <= max;
  const message =
    count === 0
      ? `请填写${label}（${min}–${max} 字）`
      : count < min
        ? `${label}偏短，至少 ${min} 字（当前 ${count} 字）`
        : count > max
          ? `${label}超出上限，最多 ${max} 字（当前 ${count} 字）`
          : `符合规范（${count} / ${min}–${max} 字）`;
  return { count, min, max, valid, message };
}

export function defaultListingSpecs(property?: {
  areaSqm?: number;
  layout?: string;
}): string {
  if (!property) return "";
  return [
    (property.areaSqm ?? 0) > 0 && `建面${property.areaSqm}㎡`,
    property.layout,
  ]
    .filter(Boolean)
    .join("，");
}

export function splitListingCustomLines(
  coverTitle: string,
  defaultLine1: string,
  defaultLine3: string,
): [string, string] {
  if (!coverTitle) return [defaultLine1, defaultLine3];
  const parts = coverTitle.split(/\r?\n/);
  return [parts[0] ?? defaultLine1, parts[1] ?? defaultLine3];
}

export function joinListingCustomLines(line1: string, line3: string): string {
  const a = line1.replace(/[\r\n]+/g, " ");
  const b = line3.replace(/[\r\n]+/g, " ");
  return `${a}\n${b}`;
}

export function checkListingLine1(line1: string): CharCheck {
  return checkRange(
    line1,
    COVER_LIMITS.listingLine1Min,
    COVER_LIMITS.listingLine1Max,
    "封面第一行主标题",
    false,
  );
}

export function checkListingReason(reason: string): CharCheck {
  return checkRange(
    reason,
    COVER_LIMITS.listingReasonMin,
    COVER_LIMITS.listingReasonMax,
    "封面第二行卖点短句",
    false,
  );
}

export function checkListingLine3(line3: string): CharCheck {
  return checkRange(
    line3,
    COVER_LIMITS.listingLine3Min,
    COVER_LIMITS.listingLine3Max,
    "封面第三行房屋规格",
    false,
  );
}

export function splitShortTourTitle(
  coverTitle: string,
  fallbackLine1: string,
  fallbackLine2: string,
): [string, string] {
  if (!coverTitle.trim()) return [fallbackLine1, fallbackLine2];
  const parts = coverTitle.split(/\r?\n/);
  return [parts[0] ?? "", parts.slice(1).join(" ")];
}

export function joinShortTourTitle(line1: string, line2: string): string {
  const a = line1.replace(/[\r\n]+/g, " ").trim();
  const b = line2.replace(/[\r\n]+/g, " ").trim();
  if (!a && !b) return "";
  return b ? `${a}\n${b}` : a;
}

export function checkShortTourLines(
  line1: string,
  line2: string,
): { line1: CharCheck; line2: CharCheck; valid: boolean } {
  const c1 = checkRange(
    line1,
    COVER_LIMITS.shortTourLine1Min,
    COVER_LIMITS.shortTourLine1Max,
    "封面第一行主标题",
    false,
  );
  const c2 = checkRange(
    line2,
    COVER_LIMITS.shortTourLine2Min,
    COVER_LIMITS.shortTourLine2Max,
    "封面第二行卖点副标题",
    true,
  );
  return { line1: c1, line2: c2, valid: c1.valid && c2.valid };
}

export function checkStandardTitle(title: string): CharCheck {
  return checkRange(
    title,
    COVER_LIMITS.standardTitleMin,
    COVER_LIMITS.standardTitleMax,
    "封面主标题",
    true,
  );
}

export function checkSegmentLength(
  segment: PanoramaSegment,
  language: PanoramaConfig["language"] = "zh-CN",
  snapshot?: Parameters<typeof narrationLength>[2],
): CharCheck {
  const backendCheck = narrationLength(segment, language, snapshot);
  if (backendCheck) {
    return checkRange(
      segment.text,
      backendCheck.min,
      backendCheck.max,
      "整篇口播文案",
      false,
    );
  }
  if (language === "en-US") {
    const isNarration = segment.kind === "narration";
    return checkRange(
      segment.text,
      isNarration ? SCRIPT_LIMITS.enNarrationMin : SCRIPT_LIMITS.enSegmentMin,
      isNarration ? SCRIPT_LIMITS.enNarrationMax : SCRIPT_LIMITS.enSegmentMax,
      isNarration ? "英文整篇口播" : "英文分段口播",
      false,
    );
  }
  return checkRange(
    segment.text,
    SCRIPT_LIMITS.zhSegmentMin,
    SCRIPT_LIMITS.zhSegmentMax,
    segment.kind === "opening"
      ? "开场文案"
      : segment.kind === "closing"
        ? "结尾文案"
        : "分镜口播文案",
    false,
  );
}

export function estimateSpeechSeconds(
  text: string,
  language: PanoramaConfig["language"] = "zh-CN",
  rate = 1,
): number {
  const safeRate = Math.max(0.6, Math.min(2, Number(rate) || 1));
  const count = charCount(text);
  if (!count) return 0;
  const charsPerSec = language === "en-US" ? 13 : 4.3;
  return Math.max(1, Math.round(count / (charsPerSec * safeRate)));
}
