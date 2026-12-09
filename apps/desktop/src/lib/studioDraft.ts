import type { FactoryBundle } from "../components/factoryClient";

export interface StudioDraft {
  wizardStep: 1 | 2 | 3;
  propertyIds: string[];
  sceneIdsByProperty: Record<string, string[]>;
  legacyTemplateIds: string[];
  chosenMix?: FactoryBundle;
  additionalMixes: string[];
  templateSource?: "framecraft" | "legacy";
  framecraftPackageId?: string;
  framecraftCover?: { path: string; name: string };
  voiceId?: string;
  musicId: string;
  musicVolume: number;
  musicDucking?: boolean;
  savedOpeningId?: string;
  temporaryOpeningId?: string;
  openingFraming?: { id: string; fit: "contain" | "cover" };
  manualRate?: number;
  pacePreset?: "calm" | "match" | "brisk";
  excluded: string[];
}
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");
const key = (owner: string) => "keagent.studio-draft.v1." + owner;
export function readDraft(owner: string): StudioDraft | undefined {
  try {
    const stored = localStorage.getItem(key(owner));
    const d = JSON.parse(
      stored ?? sessionStorage.getItem(key(owner)) ?? "null",
    );
    if (
      !d ||
      ![1, 2, 3].includes(d.wizardStep) ||
      ![
        d.propertyIds,
        d.legacyTemplateIds,
        d.additionalMixes,
        d.excluded,
      ].every(strings) ||
      !d.sceneIdsByProperty ||
      typeof d.sceneIdsByProperty !== "object" ||
      !Object.values(d.sceneIdsByProperty).every(strings) ||
      typeof d.musicId !== "string" ||
      !Number.isFinite(d.musicVolume) ||
      d.musicVolume < 0 ||
      d.musicVolume > 100
    )
      return;
    if (
      d.chosenMix &&
      !["edit", "cover", "script"].every(
        (kind) => typeof d.chosenMix.parts?.[kind]?.id === "string",
      )
    )
      delete d.chosenMix;
    if (
      !Number.isFinite(d.manualRate) ||
      d.manualRate < 0.85 ||
      d.manualRate > 1.5
    )
      delete d.manualRate;
    if (!["calm", "match", "brisk"].includes(d.pacePreset)) delete d.pacePreset;
    if (
      typeof d.framecraftCover?.path !== "string" ||
      typeof d.framecraftCover?.name !== "string"
    )
      delete d.framecraftCover;
    if (stored == null) saveDraft(owner, d);
    return d;
  } catch {
    return undefined;
  }
}
export function saveDraft(owner: string, draft?: StudioDraft) {
  try {
    if (draft) localStorage.setItem(key(owner), JSON.stringify(draft));
    else localStorage.removeItem(key(owner));
    sessionStorage.removeItem(key(owner));
  } catch {}
}
