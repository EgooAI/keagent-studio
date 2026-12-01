// Chinese characters per second at normal speed. Keep the same calibration in preview and production.
const baselineCps = 4.4;
export function openingRate(captions) {
  if (!Array.isArray(captions)) return undefined;
  let characters = 0;
  let seconds = 0;
  for (const cue of captions) {
    if (
      !cue ||
      typeof cue.text !== "string" ||
      !Number.isFinite(cue.start) ||
      !Number.isFinite(cue.end) ||
      cue.start < 0 ||
      cue.end <= cue.start
    )
      continue;
    const count = cue.text.match(/[\p{Script=Han}\p{Nd}]/gu)?.length ?? 0;
    if (!count) continue;
    seconds += cue.end - cue.start;
    characters += count;
  }
  if (characters < 8 || seconds < 1.5) return undefined;
  return Math.min(
    1.35,
    Math.max(
      0.85,
      Math.round((characters / seconds / baselineCps) * 100) / 100,
    ),
  );
}
