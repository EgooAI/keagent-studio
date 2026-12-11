export interface BackgroundMusicSelection {
  ducking?: boolean;
  id: string;
  volume: number;
}

export interface OpeningCaption {
  text: string;
  start: number;
  end: number;
}

export interface PanoramaConfig {
  pace?: { targetCps: number; baseCps: number; speaker: string };
  cameraMode?: "panorama" | "spatial";
  materialMode?: "panorama" | "expand";
  templateId: string;
  language: "zh-CN" | "en-US";
  scriptProvider: "template" | "ai";
  openingTemplate: string;
  sceneTemplate: string;
  closingTemplate: string;
  videoMode: "voiceover" | "avatar";
  ttsProvider: "system" | "bailian" | "personal";
  voice: string;
  rate: number;
  voiceVolume?: number;
  backgroundMusic?: BackgroundMusicSelection;
  openingVideo?: string;
  openingFit?: "contain" | "cover";
  openingCaptions?: OpeningCaption[];
  openingClip?: string;
  openingPhoto?: string;
  openingLocation?: {
    source: "property" | "fixed" | "personal";
    asset?: string;
  };
  roomOpening?: boolean;
  speed: number;
  direction: 1 | -1;
  maxSweep: number;
  aspectRatio: "9:16" | "16:9";
  resolution: "720p" | "1080p";
  subtitles: boolean;
  design?: "standard" | "classic" | "short-tour";
  brandColor?: string;
  subtitleSize?: "standard" | "large";
  leadSceneId?: string;
  coverSceneId?: string;
  coverTitle?: string;
  agentName?: string;
  agentContact?: string;
  framecraftPackageId?: string;
  framecraftParams?: Record<string, unknown>;
  framecraftKey?: string;
  framecraftCoverImage?: string;
  framecraftCopy?: Record<string, unknown>;
}
export interface PanoramaTemplate {
  id: string;
  name: string;
  version: number;
  config: Partial<PanoramaConfig>;
  updatedAt: string;
}
export type PropertyMaterialCategory = "panorama" | "floorplan" | "photo";

export interface PanoramaScene {
  beikeGroup?: "floorplan" | "interior" | "community";
  spatial?: {
    workId: string;
    panoIndex: number;
    targetPanoIndex: number;
    targets: { index: number; label: string }[];
  };
  kind?: "panorama" | "photo" | "expanded" | "reference";
  category?: PropertyMaterialCategory;
  approved?: boolean;
  sourceAsset?: string;
  id: string;
  asset: string;
  viewAsset?: string;
  framing?: "custom" | "preset";
  pitch?: number;
  cubeFaces?: Record<
    "front" | "right" | "back" | "left" | "up" | "down",
    string
  >;
  room: string;
  description: string;
  yaw: number;
  direction?: 1 | -1;
  url?: string;
  originalUrl?: string;
}
export interface PanoramaSegment {
  id: string;
  kind: "opening" | "scene" | "closing" | "narration";
  sceneId: string;
  text: string;
}
export interface PanoramaProperty {
  id: string;
  title: string;
  community?: string;
  description: string;
  areaSqm: number;
  priceCents: number;
  layout: string;
  sellingPoints: string[];
  sample?: boolean;
}
export interface PanoramaDraft {
  automaticNarration?: { rate: number; matched: boolean };
  coverReason?: string;
  confirmation?: "whole";
  templateVersion?: string;
  templateSnapshot?: import("./production-template").ProductionTemplateSnapshot;
  id: string;
  revision: number;
  property: PanoramaProperty;
  sample: boolean;
  config: PanoramaConfig;
  scenes: PanoramaScene[];
  segments: PanoramaSegment[];
  createdAt: string;
}
export interface PanoramaJob extends Omit<PanoramaDraft, "revision"> {
  draftId: string;
  draftRevision: number;
  status: "running" | "succeeded" | "failed" | "canceled";
  stage:
    "images" | "tts" | "tts_wait" | "avatar" | "opening" | "render" | "cover";
  confirmedAt?: string;
  progress: number;
  error?: string;
  videoUrl?: string;
  coverUrl?: string;
  audioUrl?: string;
  duration?: number;
  completedAt?: string;
  timeline?: {
    id: string;
    sceneId: string;
    start: number;
    duration: number;
    camera: { start: number; end: number; sweep: number } | null;
  }[];
}
export interface PanoramaState {
  templates?: PanoramaTemplate[];
  properties?: PanoramaProperty[];
  imageTasks?: {
    id: string;
    sceneId: string;
    status: string;
    error?: string;
  }[];
  drafts: PanoramaDraft[];
  jobs: PanoramaJob[];
}
export interface PanoramaCapabilities {
  catalogRefreshSeconds?: number;
  beike?: boolean;
  ffmpeg: boolean;
  ffprobe: boolean;
  voices: { name: string; language: string }[];
  ai: boolean;
  bailianTts: boolean;
  minimaxOpening?: boolean;
  managedVoices: boolean;
  defaultConfig: PanoramaConfig;
  templates: {
    id: string;
    version: string;
    name: string;
    description?: string;
    production?: import("./production-template").ProductionTemplateRecipe;
    opening: string;
    scene: string;
    closing: string;
  }[];
}
