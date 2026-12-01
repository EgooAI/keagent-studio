import { it, expect } from "vitest";
import { openingRate } from "./opening-rate.mjs";
it("matches voiced Chinese and digits independently of silence, and bounds fast and slow openings", () => {
  const cue = (length: number, end: number) => [
    { start: 0, end, text: "好".repeat(length) + "，！" },
  ];
  expect(openingRate(cue(11, 2))).toBe(1.25);
  expect(openingRate(cue(16, 2))).toBe(1.35);
  expect(openingRate(cue(16, 5))).toBe(0.85);
  expect(
    openingRate([
      { start: 0, end: 1, text: "这套房源" },
      { start: 9, end: 10, text: "共有123间" },
    ]),
  ).toBe(1.14);
  expect(openingRate(cue(7, 2)) ?? 1).toBe(1);
  expect(openingRate(cue(10, 1))).toBeUndefined();
  expect(openingRate([])).toBeUndefined();
});
