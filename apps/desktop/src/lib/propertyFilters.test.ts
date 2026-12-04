import { describe, expect, it } from "vitest";
import type { Property } from "@keagent/shared-types";
import {
  countActiveConditionFilters,
  invalidPropertyRange,
  matchesProperty,
  parsePropertyLibraryQuery,
  roomType,
  sortProperties,
  writePropertyLibraryQuery,
} from "./propertyFilters";

function makeProperty(overrides: Partial<Property> = {}): Property {
  return {
    id: "p1",
    propertyNumber: "101138285186",
    title: "南北通透精装大三居 满五唯一",
    city: "北京",
    district: "朝阳·望京",
    community: "融科橄榄城",
    priceCents: 980_000_000,
    areaSqm: 138.6,
    layout: "3室2厅2卫",
    description: "",
    sellingPoints: ["南北通透", "满五唯一", "近地铁"],
    image: "",
    images: [],
    videoCount: 1,
    importStatus: "ready",
    lastVerifiedAt: "2026-11-10T08:00:00Z",
    ...overrides,
  };
}

describe("propertyFilters", () => {
  it("matches keywords across community, number, district, layout, and selling points", () => {
    const property = makeProperty();
    expect(
      matchesProperty(property, { mode: "conditions", search: "融科" }),
    ).toBe(true);
    expect(
      matchesProperty(property, { mode: "conditions", search: "10113828" }),
    ).toBe(true);
    expect(
      matchesProperty(property, { mode: "conditions", search: "望京 近地铁" }),
    ).toBe(true);
    expect(
      matchesProperty(property, { mode: "conditions", search: "望京 学区房" }),
    ).toBe(false);
  });

  it("filters by material readiness, district, rooms, and numeric ranges", () => {
    const ready = makeProperty({ id: "ready", importStatus: "ready" });
    const incomplete = makeProperty({
      id: "incomplete",
      importStatus: "incomplete",
      district: "顺义·中央别墅区",
      layout: "两居室",
      priceCents: 468_000_000,
      areaSqm: 96.4,
    });
    const sample = makeProperty({
      id: "sample",
      sample: true,
      priceCents: 0,
      areaSqm: 0,
    });

    expect(
      matchesProperty(ready, { mode: "conditions", material: "ready" }),
    ).toBe(true);
    expect(
      matchesProperty(incomplete, { mode: "conditions", material: "ready" }),
    ).toBe(false);
    expect(
      matchesProperty(incomplete, {
        mode: "conditions",
        material: "incomplete",
        rooms: ["二居"],
        minPrice: 400,
        maxPrice: 500,
        minArea: 90,
        maxArea: 110,
      }),
    ).toBe(true);
    expect(matchesProperty(sample, { mode: "conditions", minPrice: 0 })).toBe(
      false,
    );
    expect(matchesProperty(sample, { mode: "conditions", minArea: 0 })).toBe(
      false,
    );
    expect(roomType("两室一厅")).toBe("二居");
    expect(roomType("5室2厅")).toBe("五居及以上");
    expect(
      invalidPropertyRange({
        mode: "conditions",
        minPrice: 900,
        maxPrice: 500,
      }),
    ).toContain("最低总价");
  });

  it("sorts properties and keeps sample items last for price and area sorts", () => {
    const low = makeProperty({
      id: "low",
      priceCents: 468_000_000,
      areaSqm: 96,
      videoCount: 3,
      lastVerifiedAt: "2026-11-01T08:00:00Z",
    });
    const high = makeProperty({
      id: "high",
      priceCents: 1_560_000_000,
      areaSqm: 186,
      videoCount: 0,
      lastVerifiedAt: "2026-11-12T08:00:00Z",
    });
    const sample = makeProperty({
      id: "sample",
      sample: true,
      priceCents: 0,
      areaSqm: 0,
      videoCount: 1,
      lastVerifiedAt: "2026-11-05T08:00:00Z",
    });
    const list = [sample, high, low];

    expect(sortProperties(list, "default").map((p) => p.id)).toEqual([
      "sample",
      "high",
      "low",
    ]);
    expect(sortProperties(list, "price_asc").map((p) => p.id)).toEqual([
      "low",
      "high",
      "sample",
    ]);
    expect(sortProperties(list, "price_desc").map((p) => p.id)).toEqual([
      "high",
      "low",
      "sample",
    ]);
    expect(sortProperties(list, "area_desc").map((p) => p.id)).toEqual([
      "high",
      "low",
      "sample",
    ]);
    expect(sortProperties(list, "area_asc").map((p) => p.id)).toEqual([
      "low",
      "high",
      "sample",
    ]);
    expect(sortProperties(list, "updated_desc").map((p) => p.id)).toEqual([
      "high",
      "sample",
      "low",
    ]);
    expect(
      sortProperties(list, "videos_asc", (p) => p.videoCount).map((p) => p.id),
    ).toEqual(["high", "sample", "low"]);
    expect(
      sortProperties(list, "videos_desc", (p) => p.videoCount).map((p) => p.id),
    ).toEqual(["low", "sample", "high"]);
  });

  it("round-trips library query parameters cleanly", () => {
    const params = writePropertyLibraryQuery(
      {
        status: "unpublished",
        search: "望京",
        material: "ready",
        district: "朝阳·望京",
        rooms: ["二居", "三居"],
        minPrice: 400,
        maxPrice: 900,
        minArea: 80,
        maxArea: 150,
        sort: "price_asc",
        view: "table",
        page: 2,
      },
      new URLSearchParams("import=1"),
    );
    expect(params.get("import")).toBe("1");
    const parsed = parsePropertyLibraryQuery(params);
    expect(parsed).toEqual({
      status: "unpublished",
      search: "望京",
      material: "ready",
      district: "朝阳·望京",
      rooms: ["二居", "三居"],
      minPrice: 400,
      maxPrice: 900,
      minArea: 80,
      maxArea: 150,
      sort: "price_asc",
      view: "table",
      page: 2,
    });
    expect(countActiveConditionFilters(parsed)).toBe(5);
  });
});
