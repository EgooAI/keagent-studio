export const defaultShortTourCps = 4.4;
export const calibrationText = "您好，我是您的房产顾问，欢迎一起了解这套房源。";
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const round = (n) => Math.round(n * 100) / 100;
export const speechCharacters = (text) =>
  (text.match(/[\p{Script=Han}\p{Nd}]/gu) ?? []).length;

// Keep normal articulation gaps; remove longer gaps even when music fills them.
function wordSpans(phrases) {
  if (!Array.isArray(phrases) || !phrases.every(Array.isArray)) return;
  const spans = [];
  let previousEnd = 0;
  for (const phrase of phrases) {
    let span;
    for (const word of phrase) {
      if (
        !word ||
        typeof word.text !== "string" ||
        !Number.isFinite(word.start) ||
        !Number.isFinite(word.end) ||
        word.start < previousEnd ||
        word.end <= word.start
      )
        return;
      previousEnd = word.end;
      if (!speechCharacters(word.text)) continue;
      if (!span || word.start - span.end >= 0.25 - 1e-6) {
        span = { ...word };
        spans.push(span);
      } else {
        span.end = word.end;
        span.text += word.text;
      }
    }
  }
  return spans.length ? spans : undefined;
}
export function resolveTargetCps(captions, timing, phrases) {
  const spoken = wordSpans(phrases);
  const rates = [];
  let characters = 0,
    seconds = 0;
  for (const cue of spoken ?? captions ?? []) {
    if (
      !cue ||
      typeof cue.text !== "string" ||
      !Number.isFinite(cue.start) ||
      !Number.isFinite(cue.end) ||
      cue.start < 0 ||
      cue.end <= cue.start
    )
      continue;
    const n = speechCharacters(cue.text);
    let span = cue.end - cue.start;
    for (const gap of spoken ? [] : (timing?.silences ?? []))
      span -= Math.max(
        0,
        Math.min(cue.end, gap.end) - Math.max(cue.start, gap.start),
      );
    if (!n || span < 0.05) continue;
    rates.push(n / span);
    characters += n;
    seconds += span;
  }
  if (!seconds) return defaultShortTourCps;
  const cps = characters / seconds;
  if (characters < 18 || seconds < 3 || rates.length < 2)
    return round(0.7 * defaultShortTourCps + 0.3 * clamp(cps, 3.8, 5.2));
  rates.sort((a, b) => a - b);
  const median =
    (rates[Math.floor((rates.length - 1) / 2)] +
      rates[Math.floor(rates.length / 2)]) /
    2;
  return round(clamp((median + cps) / 2, 3.8, 5.4));
}
export function nativeRate(target, base) {
  return clamp(round(target / base), 0.85, 1.5);
}
export function residualTempo(actual, target) {
  if (
    !(actual > 0 && target > 0) ||
    Math.abs(actual / target - 1) <= 0.15 + 1e-9
  )
    return 1;
  return clamp(round(target / actual), 0.9, 1.18);
}
export function paceMultiplier(preset = "match") {
  const factors = { calm: 0.92, match: 1, brisk: 1.1 };
  if (!Object.hasOwn(factors, preset)) throw new Error("语速档位无效");
  return factors[preset];
}
// Compatibility for the local Windows synthesizer, which has no cloud voice calibration.
export function openingRate(cues) {
  return cues?.length
    ? nativeRate(resolveTargetCps(cues), defaultShortTourCps)
    : undefined;
}
