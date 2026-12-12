import type {
  BackgroundMusicSelection,
  PanoramaCapabilities,
  PanoramaConfig,
  PanoramaDraft,
  PanoramaJob,
  Property,
  CoverTemplate,
  EditTemplate,
  TemplatePartOption,
  TemplatePartKind,
  TemplateBundle,
} from "@keagent/shared-types";
import { request } from "./panoramaClient";

export interface FactoryTemplate {
  id: string;
  version: string;
  name: string;
  description?: string;
  config: Pick<
    PanoramaConfig,
    | "language"
    | "videoMode"
    | "aspectRatio"
    | "resolution"
    | "speed"
    | "rate"
    | "maxSweep"
    | "design"
    | "cameraMode"
  >;
}

export type FactoryOpeningClip = {
  needsWordTiming?: boolean;
  id: string;
  name: string;
  duration: number;
  url?: string;
  captions?: import("@keagent/shared-types").OpeningCaption[];
};

export interface FactoryFrameCraftPackage {
  id: string;
  name: string;
  version: string;
  kind: "pack" | "cover" | "opening" | "body" | "ending" | "copy";
  key?: string;
  templateKey?: string;
  description?: string;
  filename?: string;
  bytes?: number;
  sha256?: string;
  source?: "cloud" | "builtin" | "local";
  schema?: {
    inputs?: Record<string, { type?: string; optional?: boolean; default?: unknown }>;
    parts?: Record<string, string>;
    templates?: Record<string, string>;
    recommended_items?: number | null;
    selection_bounds?: { min_items?: number; max_items?: number } | null;
    cover_source?: {
      mode: "uploaded_image" | "timeline_frame";
      at_ms?: number;
    } | null;
    canvas?: {
      width?: number;
      height?: number;
      width_px?: number;
      height_px?: number;
      fps?: number;
    };
    [key: string]: unknown;
  } | null;
}

export interface FrameCraftCoverPhoto {
  path: string;
  url: string;
  name: string;
  relative?: string;
}

export function frameCraftCanvas(pkg?: FactoryFrameCraftPackage) {
  const canvas = pkg?.schema?.canvas;
  const width = Number(canvas?.width_px ?? canvas?.width);
  const height = Number(canvas?.height_px ?? canvas?.height);
  if (!(
    Number.isSafeInteger(width) &&
    Number.isSafeInteger(height) &&
    width > 0 &&
    height > 0
  ))
    return;
  let a = width,
    b = height;
  while (b) [a, b] = [b, a % b];
  return {
    width,
    height,
    landscape: width > height,
    ratio: `${width / a}:${height / a}`,
  };
}

type CoverPackage = {
  kind: string;
  schema?: Pick<
    NonNullable<FactoryFrameCraftPackage["schema"]>,
    "parts" | "templates" | "cover_source"
  > | null;
};

export function frameCraftParts(pkg?: CoverPackage): Record<string, string> {
  const schema = pkg?.schema;
  if (!schema || typeof schema !== "object") return {};
  return (schema.parts || schema.templates || {}) as Record<string, string>;
}

export function frameCraftNeedsOpening(
  pkg?: FactoryFrameCraftPackage,
): boolean {
  if (!pkg) return false;
  if (pkg.kind === "opening") return true;
  const opening = frameCraftParts(pkg).opening;
  return Boolean(opening && !opening.startsWith("builtin.blank-"));
}

export function frameCraftHasCover(pkg?: CoverPackage): boolean {
  if (!pkg) return false;
  if (pkg.kind === "cover") return true;
  const cover = frameCraftParts(pkg).cover;
  return Boolean(cover && !cover.startsWith("builtin.blank-"));
}

export function frameCraftNeedsCoverImage(pkg?: CoverPackage): boolean {
  return (
    frameCraftHasCover(pkg) &&
    pkg?.schema?.cover_source?.mode !== "timeline_frame"
  );
}

export function frameCraftAutoCoverHint(pkg?: CoverPackage): string {
  const ms = pkg?.schema?.cover_source?.at_ms || 0;
  const position = ms ? `第 ${ms / 1000} 秒` : "开头";
  return `将从拼接好的原片${position}自动取帧，再叠加封面文字。`;
}

export function frameCraftHasEnding(pkg?: FactoryFrameCraftPackage): boolean {
  if (!pkg) return false;
  if (pkg.kind === "ending") return true;
  const ending = frameCraftParts(pkg).ending;
  return Boolean(ending && !ending.startsWith("builtin.blank-"));
}

export function frameCraftAsTemplate(
  pkg: FactoryFrameCraftPackage,
): FactoryTemplate {
  const landscape = frameCraftCanvas(pkg)?.landscape;
  return {
    id: pkg.id,
    version: pkg.version || "1.0.0",
    name: pkg.name,
    description: pkg.description,
    config: {
      language: "zh-CN",
      videoMode: frameCraftNeedsOpening(pkg) ? "avatar" : "voiceover",
      aspectRatio: landscape ? "16:9" : "9:16",
      resolution: "1080p",
      speed: 4,
      rate: 1,
      maxSweep: 100,
      design: "short-tour",
    },
  };
}

export type FactoryCatalog = Omit<PanoramaCapabilities, "templates"> & {
  templates: FactoryTemplate[];
  library?: FactoryLibrary;
  framecraftPackages?: FactoryFrameCraftPackage[];
};
export type FactoryBundle = {
  id: string;
  name: string;
  version: string;
  description?: string;
  thumbnail?: string;
  parts: TemplateBundle["parts"];
  backgroundMusic?: BackgroundMusicSelection;
};
export type FactoryPart = TemplatePartOption & {
  previousIds?: string[];
  narration?: boolean;
  available: boolean;
  description?: string;
  cover?: CoverTemplate;
  config?: EditTemplate["config"];
  language?: PanoramaConfig["language"];
};
export type FactoryLibrary = {
  recommended: FactoryBundle[];
  personal: FactoryBundle[];
  parts: FactoryPart[];
};
export function scriptOptions(
  library: FactoryLibrary,
  edit?: FactoryPart,
  base?: FactoryBundle,
) {
  const scripts = library.parts.filter(
    (part) => part.kind === "script" && part.available,
  );
  if (!edit) return scripts;
  const matching = library.recommended.filter(
    (bundle) => templateKey(bundle.parts.edit) === templateKey(edit),
  );
  const recommended =
    matching.find(
      (bundle) => base && templateKey(bundle) === templateKey(base),
    ) || matching[0];
  const preferred =
    recommended && partFor(library.parts, recommended, "script");
  return preferred?.available
    ? [preferred, ...scripts.filter((part) => part !== preferred)]
    : scripts;
}
export const partKinds: TemplatePartKind[] = ["edit", "cover", "script"];
export const partLabel = {
  edit: "剪辑模板",
  cover: "封面模板",
  script: "文案模板",
};
export function matchesMix(a: FactoryBundle, b: FactoryBundle) {
  return (
    a.id === b.id &&
    a.version === b.version &&
    a.backgroundMusic?.id === b.backgroundMusic?.id &&
    a.backgroundMusic?.volume === b.backgroundMusic?.volume &&
    !!a.backgroundMusic?.ducking === !!b.backgroundMusic?.ducking &&
    partKinds.every(
      (kind) => templateKey(a.parts[kind]) === templateKey(b.parts[kind]),
    )
  );
}
export function partFor(
  parts: FactoryPart[],
  bundle: FactoryBundle,
  kind: TemplatePartKind,
) {
  const ref = bundle.parts[kind];
  return parts.find(
    (part) =>
      part.kind === kind &&
      ((part.id === ref.id && part.version === ref.version) ||
        part.previousIds?.includes(ref.id)),
  );
}
export function mixTemplate(
  parts: FactoryPart[],
  bundle: FactoryBundle,
): FactoryTemplate | undefined {
  const edit = partFor(parts, bundle, "edit");
  const script = partFor(parts, bundle, "script");
  const cover = partFor(parts, bundle, "cover");
  if (
    !edit?.available ||
    !edit.config ||
    !script?.available ||
    !script.language ||
    !cover?.available ||
    !cover.cover
  )
    return;
  return {
    id: bundle.id,
    version: bundle.version,
    name: bundle.name,
    description: bundle.description,
    config: { ...edit.config, language: script.language },
  };
}
export function mixRequest(bundle: FactoryBundle) {
  const { id, version, parts } = bundle;
  return {
    id,
    version,
    parts: Object.fromEntries(
      partKinds.map((kind) => [
        kind,
        { id: parts[kind].id, version: parts[kind].version },
      ]),
    ),
  };
}
export type FactoryProperty = Pick<
  Property,
  | "id"
  | "title"
  | "community"
  | "propertyNumber"
  | "district"
  | "layout"
  | "priceCents"
  | "areaSqm"
  | "image"
  | "importStatus"
  | "vrImport"
  | "sample"
>;
export type FactoryProperties = {
  rows: FactoryProperty[];
  total: number;
  page: number;
  districts: string[];
  defaults?: {
    videoTemplate?: { id: string; version: string; unavailable?: boolean };
    voiceId?: string;
  };
};
export type FactoryPhase = keyof typeof phaseLabel;
export const phaseLabel = {
  pending: "待准备",
  preparing: "准备文案",
  review: "待核对",
  queued: "排队中",
  running: "制作中",
  done: "已成片",
  archiving: "保存成片中",
  archived: "已保存到作品库",
  archiveFailed: "保存成片失败",
  failed: "制作失败",
  canceled: "已取消",
};
export type FactoryRow = {
  sample?: boolean;
  billingEstimate?: { estimatedCredits: number; estimateVersion: string };
  coverReason?: string;
  id: string;
  batchId?: string;
  propertyId: string;
  propertyTitle: string;
  propertyNumber?: string;
  templateName: string;
  templateVersion?: string;
  phase: FactoryPhase;
  createdAt: string;
  progress: number;
  stage?: PanoramaJob["stage"];
  error?: string;
  revision?: number;
  started?: boolean;
  artifactId?: string;
};
export type FactoryDetail = FactoryRow & {
  setup?: {
    sceneIds: string[];
    mix?: FactoryBundle;
    manualRate?: number;
    pacePreset?: "calm" | "match" | "brisk";
    framecraftCoverImage?: string;
  };
  config: PanoramaConfig;
  draft?: PanoramaDraft;
  job?: PanoramaJob;
  legacy?: boolean;
  openingVideoUrl?: string;
  openingDuration?: number;
};
export type FactoryList = {
  rows: FactoryRow[];
  total: number;
  page: number;
  counts: Record<string, number>;
  batches: { id: string; createdAt: string; count: number }[];
  paused: boolean;
  interrupted: number;
  storageError?: string;
  nextReviewId?: string;
  focused?: FactoryRow;
};
export type FactoryAction =
  | "confirm"
  | "withdraw"
  | "cancel"
  | "retry"
  | "copy"
  | "archive"
  | "room-opening";
export type FactoryActionResult = {
  id: string;
  ok: boolean;
  error?: string;
  createdId?: string;
};
export type FactoryPair = {
  propertyId: string;
  templateId: string;
  version: string;
};
export type FactoryIssue = FactoryPair & {
  propertyTitle?: string;
  templateName?: string;
  error: string;
};
export const pairKey = ({ propertyId, templateId, version }: FactoryPair) =>
  JSON.stringify([propertyId, templateId, version]);
export const templateKey = (t: Pick<FactoryTemplate, "id" | "version">) =>
  JSON.stringify([t.id, t.version]);
export const factoryRequest = <T>(method: string, input?: unknown) =>
  request<T>("factory-" + method, input);
