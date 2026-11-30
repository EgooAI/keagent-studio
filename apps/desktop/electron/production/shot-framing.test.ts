import { describe, it, expect } from "vitest";
import {
  parseShotId,
  formatCustomShotId,
  closeShots,
} from "./shot-framing.mjs";
describe("station framing", () => {
  it("keeps the original face axes and canonicalizes custom shot identity", () => {
    expect(
      ["front", "right", "back", "left"].map((f) => parseShotId("s:" + f).yaw),
    ).toEqual([0, 90, 180, -90]);
    expect(formatCustomShotId("s", -180, -0.01)).toBe("s:custom:180.0:0.0");
    expect(parseShotId("s:custom:402.54:-20").id).toBe("s:custom:42.5:-18.0");
    expect(() => parseShotId("s:custom::1")).toThrow();
  });
  it("checks both angles across the seam and keeps different stations independent", () => {
    const back = parseShotId("s:back");
    expect(closeShots(back, parseShotId("s:custom:-178:2"))).toBe(true);
    expect(closeShots(back, parseShotId("s:custom:-178:5"))).toBe(false);
    expect(closeShots(back, parseShotId("other:back"))).toBe(false);
  });
});
