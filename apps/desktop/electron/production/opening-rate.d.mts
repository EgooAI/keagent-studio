type Cue = { start: number; end: number; text: string };
export function openingRate(captions?: ReadonlyArray<Cue>): number | undefined;
export function resolveTargetCps(
  captions?: ReadonlyArray<Cue>,
  timing?: { silences: { start: number; end: number }[] },
  phrases?: ReadonlyArray<ReadonlyArray<Cue>>,
): number;
export function nativeRate(target: number, base: number): number;
export function residualTempo(actual: number, target: number): number;
export function paceMultiplier(preset?: "calm" | "match" | "brisk"): number;
export function speechCharacters(text: string): number;
export const calibrationText: string, defaultShortTourCps: number;
