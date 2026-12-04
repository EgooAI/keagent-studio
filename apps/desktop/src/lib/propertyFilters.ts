import type { Property } from "@keagent/shared-types";

export type PropertyFilters = {
  mode: "number" | "conditions";
  propertyNumber?: string;
  search?: string;
  district?: string;
  community?: string;
  material?: string;
  rooms?: string[];
  minPrice?: number;
  maxPrice?: number;
  minArea?: number;
  maxArea?: number;
};

export type PropertyPublishFilter =
  "all" | "unpublished" | "published" | "scheduled";

export type PropertyViewMode = "grid" | "table";

export type PropertySortKey =
  | "default"
  | "updated_desc"
  | "price_asc"
  | "price_desc"
  | "area_desc"
  | "area_asc"
  | "videos_asc"
  | "videos_desc";

export interface PropertyLibraryQuery {
  status: PropertyPublishFilter;
  search: string;
  material?: "ready" | "incomplete";
  district?: string;
  rooms: string[];
  minPrice?: number;
  maxPrice?: number;
  minArea?: number;
  maxArea?: number;
  sort: PropertySortKey;
  view: PropertyViewMode;
  page: number;
}

export const initialPropertyFilters: PropertyFilters = { mode: "conditions" };

export const initialPropertyLibraryQuery: PropertyLibraryQuery = {
  status: "all",
  search: "",
  material: undefined,
  district: undefined,
  rooms: [],
  minPrice: undefined,
  maxPrice: undefined,
  minArea: undefined,
  maxArea: undefined,
  sort: "default",
  view: "grid",
  page: 1,
};

export const propertySortOptions: { value: PropertySortKey; label: string }[] =
  [
    { value: "default", label: "默认排序" },
    { value: "updated_desc", label: "最近更新优先" },
    { value: "price_asc", label: "总价从低到高" },
    { value: "price_desc", label: "总价从高到低" },
    { value: "area_desc", label: "面积从大到小" },
    { value: "area_asc", label: "面积从小到大" },
    { value: "videos_asc", label: "成片从少到多" },
    { value: "videos_desc", label: "成片从多到少" },
  ];

const validStatuses = new Set<PropertyPublishFilter>([
  "all",
  "unpublished",
  "published",
  "scheduled",
]);
const validSorts = new Set<PropertySortKey>(
  propertySortOptions.map((option) => option.value),
);

export function roomType(layout = "") {
  const count = layout.match(
    /([0-9]+|[一二两三四五六七八九十]+)\s*[室房居]/,
  )?.[1];
  if (!count || Number(count) === 0) return layout.trim();
  const names = ["", "一居", "二居", "三居", "四居"];
  const n = /^\d+$/.test(count)
    ? Number(count)
    : "一二三四".indexOf(count === "两" ? "二" : count) + 1;
  return names[n] || "五居及以上";
}

export function invalidPropertyRange(f: PropertyFilters) {
  if (f.mode === "number") return "";
  if (f.minPrice != null && f.maxPrice != null && f.minPrice > f.maxPrice)
    return "最低总价不能高于最高总价";
  if (f.minArea != null && f.maxArea != null && f.minArea > f.maxArea)
    return "最小面积不能大于最大面积";
  return "";
}

export function matchesProperty(p: Property, f: PropertyFilters) {
  if (f.mode === "number")
    return (
      !!f.propertyNumber?.trim() &&
      p.propertyNumber?.trim() === f.propertyNumber.trim()
    );
  const price = p.priceCents / 1_000_000;
  const tokens = (f.search ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const haystack = [
    p.title,
    p.community,
    p.propertyNumber,
    p.city,
    p.district,
    p.layout,
    ...(p.sellingPoints ?? []),
  ]
    .join(" ")
    .toLowerCase();
  const hasPriceRange = f.minPrice != null || f.maxPrice != null;
  const hasAreaRange = f.minArea != null || f.maxArea != null;
  const matchesMaterial =
    !f.material ||
    (f.material === "ready"
      ? p.importStatus === "ready"
      : p.importStatus !== "ready");
  return (
    (!tokens.length || tokens.every((token) => haystack.includes(token))) &&
    matchesMaterial &&
    (!f.district || p.district === f.district) &&
    (!f.community || p.community === f.community) &&
    (!f.rooms?.length || f.rooms.includes(roomType(p.layout))) &&
    (!hasPriceRange ||
      (!p.sample &&
        (f.minPrice == null || price >= f.minPrice) &&
        (f.maxPrice == null || price <= f.maxPrice))) &&
    (!hasAreaRange ||
      (!p.sample &&
        (f.minArea == null || p.areaSqm >= f.minArea) &&
        (f.maxArea == null || p.areaSqm <= f.maxArea)))
  );
}

export function sortProperties(
  items: Property[],
  sort: PropertySortKey,
  videoCountOf?: (property: Property) => number,
): Property[] {
  if (sort === "default") return [...items];
  const indexed = items.map((property, index) => ({ property, index }));
  const compareSampleLast = (a: Property, b: Property) =>
    Boolean(a.sample) === Boolean(b.sample) ? 0 : a.sample ? 1 : -1;
  const videosOf = (property: Property) =>
    videoCountOf ? videoCountOf(property) : property.videoCount;
  const timestampOf = (property: Property) => {
    const parsed = Date.parse(property.lastVerifiedAt || "");
    return Number.isFinite(parsed) ? parsed : 0;
  };
  indexed.sort((left, right) => {
    const a = left.property;
    const b = right.property;
    let delta = 0;
    if (sort === "updated_desc") {
      delta = timestampOf(b) - timestampOf(a);
    } else if (sort === "price_asc") {
      delta = compareSampleLast(a, b) || a.priceCents - b.priceCents;
    } else if (sort === "price_desc") {
      delta = compareSampleLast(a, b) || b.priceCents - a.priceCents;
    } else if (sort === "area_asc") {
      delta = compareSampleLast(a, b) || a.areaSqm - b.areaSqm;
    } else if (sort === "area_desc") {
      delta = compareSampleLast(a, b) || b.areaSqm - a.areaSqm;
    } else if (sort === "videos_asc") {
      delta = videosOf(a) - videosOf(b);
    } else if (sort === "videos_desc") {
      delta = videosOf(b) - videosOf(a);
    }
    return delta || left.index - right.index;
  });
  return indexed.map((entry) => entry.property);
}

function parsePositiveNumber(raw: string | null) {
  if (raw == null || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function parsePropertyLibraryQuery(
  params: URLSearchParams,
): PropertyLibraryQuery {
  const statusRaw = params.get("status") as PropertyPublishFilter | null;
  const materialRaw = params.get("material");
  const sortRaw = params.get("sort") as PropertySortKey | null;
  const viewRaw = params.get("view");
  const pageRaw = Number(params.get("page"));
  return {
    status: statusRaw && validStatuses.has(statusRaw) ? statusRaw : "all",
    search: params.get("q") ?? "",
    material:
      materialRaw === "ready" || materialRaw === "incomplete"
        ? materialRaw
        : undefined,
    district: params.get("district") || undefined,
    rooms: params
      .getAll("room")
      .map((room) => room.trim())
      .filter(Boolean),
    minPrice: parsePositiveNumber(params.get("minPrice")),
    maxPrice: parsePositiveNumber(params.get("maxPrice")),
    minArea: parsePositiveNumber(params.get("minArea")),
    maxArea: parsePositiveNumber(params.get("maxArea")),
    sort: sortRaw && validSorts.has(sortRaw) ? sortRaw : "default",
    view: viewRaw === "table" ? "table" : "grid",
    page: Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1,
  };
}

export function writePropertyLibraryQuery(
  query: PropertyLibraryQuery,
  existing?: URLSearchParams,
): URLSearchParams {
  const next = new URLSearchParams(existing);
  for (const key of [
    "status",
    "q",
    "material",
    "district",
    "room",
    "minPrice",
    "maxPrice",
    "minArea",
    "maxArea",
    "sort",
    "view",
    "page",
  ]) {
    next.delete(key);
  }
  if (query.status !== "all") next.set("status", query.status);
  if (query.search.trim()) next.set("q", query.search.trim());
  if (query.material) next.set("material", query.material);
  if (query.district) next.set("district", query.district);
  for (const room of query.rooms) if (room) next.append("room", room);
  if (query.minPrice != null) next.set("minPrice", String(query.minPrice));
  if (query.maxPrice != null) next.set("maxPrice", String(query.maxPrice));
  if (query.minArea != null) next.set("minArea", String(query.minArea));
  if (query.maxArea != null) next.set("maxArea", String(query.maxArea));
  if (query.sort !== "default") next.set("sort", query.sort);
  if (query.view !== "grid") next.set("view", query.view);
  if (query.page > 1) next.set("page", String(query.page));
  return next;
}

export function countActiveConditionFilters(query: PropertyLibraryQuery) {
  let count = 0;
  if (query.material) count++;
  if (query.district) count++;
  if (query.rooms.length > 0) count++;
  if (query.minPrice != null || query.maxPrice != null) count++;
  if (query.minArea != null || query.maxArea != null) count++;
  return count;
}
