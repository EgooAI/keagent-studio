import { expect, it } from "vitest";
import {
  estimateBatchCost,
  estimateSummaryText,
  type CreditPricing,
} from "./creditEstimate";
const pricing: CreditPricing = {
  version: "default",
  prices: {
    video_produce: 180,
    voice_clone: 200,
    script: 5,
    tts_per_kilo_char: 10,
    image_expand: 0,
  },
};

it("estimates per-task cost from current prices", () => {
  const estimate = estimateBatchCost(pricing, 3);
  expect(estimate).toBeDefined();
  expect(estimate?.perTask).toBe(180);
  expect(estimate?.total).toBe(540);
  expect(estimate?.items.map((item) => item.label)).toEqual(["视频制作"]);
});

it("uses the effective personal production price", () => {
  const estimate = estimateBatchCost(
    { ...pricing, prices: { video_produce: 270 } },
    1,
  );
  expect(estimate?.perTask).toBe(270);
});

it("returns no estimate without pricing, tasks or chargeable items", () => {
  expect(estimateBatchCost(undefined, 3)).toBeUndefined();
  expect(estimateBatchCost(pricing, 0)).toBeUndefined();
  const free: CreditPricing = { version: "v0", prices: {} };
  expect(estimateBatchCost(free, 3)).toBeUndefined();
});

it("renders a summary line with the breakdown", () => {
  const estimate = estimateBatchCost(pricing, 2);
  expect(estimate && estimateSummaryText(estimate)).toBe(
    "预计消耗约 360 积分（每条 180：视频制作 180）",
  );
});
