import { it, expect } from "vitest";
import {
  resolveTargetCps,
  nativeRate,
  residualTempo,
  paceMultiplier,
} from "./opening-rate.mjs";
it("anchors brief openings and handles missing cues", () => {
  expect(resolveTargetCps([])).toBe(4.4);
  expect(
    resolveTargetCps([{ start: 0, end: 3.5, text: "好".repeat(15) }]),
  ).toBeCloseTo(4.37);
  expect(resolveTargetCps([{ start: 0, end: 1, text: "好".repeat(15) }])).toBe(
    4.64,
  );
});
it("removes pauses in each cue and bounds a multi-sentence estimate", () => {
  const cues = [
    { start: 0, end: 5, text: "好".repeat(15) },
    { start: 5, end: 8, text: "好".repeat(15) },
  ];
  expect(resolveTargetCps(cues, { silences: [{ start: 2, end: 4 }] })).toBe(5);
  expect(resolveTargetCps(cues)).toBeLessThan(5);
  expect(nativeRate(4.4, 2.7)).toBe(1.5);
  expect(nativeRate(3.8, 7)).toBe(0.85);
  expect(residualTempo(4, 4.4)).toBe(1);
  expect(residualTempo(2, 5)).toBe(1.18);
  expect(residualTempo(7, 4.4)).toBe(0.9);
  expect(paceMultiplier("brisk")).toBe(1.1);
});

it("uses word timing through music-filled pauses and keeps short articulation gaps", () => {
  const words = [
    [
      { text: "房".repeat(5), start: 0, end: 0.95 },
      { text: "景".repeat(5), start: 1.04, end: 2 },
      { text: "采".repeat(5), start: 4, end: 4.95 },
      { text: "光".repeat(5), start: 5, end: 6 },
    ],
  ];
  const caption = [{ text: "房".repeat(20), start: 0, end: 6 }];
  expect(resolveTargetCps(caption, { silences: [] }, words)).toBe(5);
  expect(resolveTargetCps([], undefined, words)).toBe(5);
  expect(resolveTargetCps(caption, { silences: [] }, [[]])).toBe(
    resolveTargetCps(caption),
  );
  expect(
    resolveTargetCps(caption, undefined, [[words[0][1], words[0][0]]]),
  ).toBe(resolveTargetCps(caption));
});
