import { useCallback, useState } from "react";

const RECENT_TEMPLATES_KEY = "keagent.studio.recentTemplates.v1";
const RECENT_OPENINGS_KEY = "keagent.studio.recentOpenings.v1";
const MAX_RECENT = 24;

function readRecentList(storageKey: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

function writeRecentList(storageKey: string, ids: string[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify(ids.slice(0, MAX_RECENT)),
    );
  } catch {
    // ignore storage quota errors
  }
}

export function useRecentIds(storageKey: string) {
  const [recentIds, setRecentIds] = useState<string[]>(() =>
    readRecentList(storageKey),
  );

  const markUsed = useCallback(
    (id?: string) => {
      if (!id) return;
      setRecentIds((prev) => {
        const next = [id, ...prev.filter((item) => item !== id)].slice(
          0,
          MAX_RECENT,
        );
        writeRecentList(storageKey, next);
        return next;
      });
    },
    [storageKey],
  );

  return { recentIds, markUsed };
}

export function useRecentStudioChoices() {
  const templates = useRecentIds(RECENT_TEMPLATES_KEY);
  const openings = useRecentIds(RECENT_OPENINGS_KEY);
  return {
    recentTemplateIds: templates.recentIds,
    markTemplateUsed: templates.markUsed,
    recentOpeningIds: openings.recentIds,
    markOpeningUsed: openings.markUsed,
  };
}

/**
 * 将「当前已选 + 最近常用」排在前面，同时保持其余项原有顺序，用于主画布精选行展示。
 */
export function prioritizeFeaturedItems<T extends { id: string }>(
  items: T[],
  selectedId: string | undefined,
  recentIds: string[],
  limit: number,
): T[] {
  if (items.length <= limit) return items;

  const rank = new Map<string, number>();
  recentIds.forEach((id, idx) => rank.set(id, idx));

  const sorted = items.slice().sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id)! : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.id) ? rank.get(b.id)! : Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return 0;
  });

  const featured = sorted.slice(0, limit);
  if (selectedId && !featured.some((item) => item.id === selectedId)) {
    const selectedItem = items.find((item) => item.id === selectedId);
    if (selectedItem) {
      return [selectedItem, ...featured.slice(0, Math.max(0, limit - 1))];
    }
  }
  return featured;
}
