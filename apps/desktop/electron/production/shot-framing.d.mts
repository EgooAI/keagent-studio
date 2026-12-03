export type Face = "front" | "right" | "back" | "left";
export type Ratio = "3:4" | "9:16" | "16:9";
export type Shot = {
  id: string;
  stationId: string;
  face?: Face;
  yaw: number;
  pitch: number;
  framing: "custom" | "preset";
};
export const lenses: Record<
  Ratio | "thumb",
  { width: number; height: number; hFov: number; sweep: number }
>;
export const headings: Record<Face, number>;
export const videoLenses: Pick<typeof lenses, "9:16" | "16:9">;
export const portraitPanSpeed: number;
export function panDuration(speed: number): number;
export function panYaw(
  center: number,
  sweep: number,
  direction: number,
  progress: number,
): number;
export function wrapYaw(n: number): number;
export function formatCustomShotId(
  stationId: string,
  yaw: number,
  pitch: number,
): string;
export function parseShotId(id: string): Shot;
export function closeShots(a: Shot, b: Shot): boolean;
