import type {
  PanoramaConfig,
  PanoramaSequenceTiming,
} from "@keagent/shared-types";

interface PanoramaTiming {
  durations: number[];
  roundMs: number;
  charsPerSecond: number;
}

export function panoramaTiming(
  sequence: PanoramaSequenceTiming | null | undefined,
  count: number,
  config?: Partial<PanoramaConfig>,
): PanoramaTiming | null;
export function estimateBodyMs(timing: PanoramaTiming, voiceMs: number): number;
