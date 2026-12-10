import { describe, expect, it } from "vitest";
import { prioritizeFeaturedItems } from "../../lib/studioRecentChoices";
import { getOpeningClipDisplayMeta } from "./OpeningLibraryDrawer";

describe("prioritizeFeaturedItems", () => {
  const items = Array.from({ length: 12 }, (_, idx) => ({
    id: `item-${idx + 1}`,
    name: `Item ${idx + 1}`,
  }));

  it("returns all items unchanged when count does not exceed limit", () => {
    expect(
      prioritizeFeaturedItems(items.slice(0, 3), "item-2", ["item-3"], 4).map(
        (x) => x.id,
      ),
    ).toEqual(["item-1", "item-2", "item-3"]);
  });

  it("pins recently used items first and ensures selected item is always included", () => {
    const featured = prioritizeFeaturedItems(
      items,
      "item-11",
      ["item-8", "item-5"],
      4,
    );
    expect(featured.map((x) => x.id)).toEqual([
      "item-11",
      "item-8",
      "item-5",
      "item-1",
    ]);
  });
});

describe("getOpeningClipDisplayMeta", () => {
  it("denoises WeChat/hex hash filenames using recognized spoken captions", () => {
    const meta = getOpeningClipDisplayMeta({
      id: "c1",
      name: "d829225482f3bd3e69a8f14cb2_前11.6秒.mp4",
      duration: 11.6,
      captions: [
        {
          start: 0.2,
          end: 3.5,
          text: "大家好今天带大家看崇文门南北通透好房",
        },
      ],
    });
    expect(meta.isNoisyFilename).toBe(true);
    expect(meta.captionsReady).toBe(true);
    expect(meta.hasSpokenCues).toBe(true);
    expect(meta.displayTitle).toBe("大家好今天带大家看崇文门南北通透…");
    expect(meta.quoteText).toContain("大家好今天带大家看崇文门南北通透好房");
    expect(meta.rawFilename).toBe("d829225482f3bd3e69a8f14cb2_前11.6秒.mp4");
  });

  it("falls back to readable suffix for noisy filenames without captions yet", () => {
    const meta = getOpeningClipDisplayMeta({
      id: "c2",
      name: "d829225482f3bd3e69a8f14cb2_前11.6秒.mp4",
      duration: 11.6,
    });
    expect(meta.isNoisyFilename).toBe(true);
    expect(meta.captionsReady).toBe(false);
    expect(meta.displayTitle).toBe("实拍开场 · 前11.6秒");
  });

  it("keeps human-readable filenames clean while showing quote preview", () => {
    const meta = getOpeningClipDisplayMeta({
      id: "c3",
      name: "经纪人开场-前3.5秒-原声.mp4",
      duration: 3.5,
      captions: [],
    });
    expect(meta.isNoisyFilename).toBe(false);
    expect(meta.captionsReady).toBe(true);
    expect(meta.displayTitle).toBe("经纪人开场-前3.5秒-原声");
    expect(meta.quoteText).toContain("不叠加新字幕");
  });
});
