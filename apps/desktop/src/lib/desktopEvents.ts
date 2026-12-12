import { useEffect, useSyncExternalStore } from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { creditSummaryQuery } from "./creditSummary";

const materialKey = ["property-production-material"] as const;
const workspaceKey = ["workspace"] as const;
const studioPropertiesKey = ["studio-step1-properties"] as const;
const topicKeys = new Map<string, QueryKey[]>([
  [
    "production",
    [["factory-list"], ["factory-detail"], ["dashboard-factory-summary"]],
  ],
  [
    "vr",
    [["property-vr-status"], workspaceKey, materialKey, studioPropertiesKey],
  ],
  [
    "listing-images",
    [["property-image-progress"], workspaceKey, studioPropertiesKey],
  ],
  [
    "library",
    [
      ["personal-cloud-library"],
      ["local-render-cache"],
      materialKey,
      ["opening-videos"],
      ["background-music"],
      ["music-categories"],
    ],
  ],
  ["credits", [creditSummaryQuery.queryKey]],
  ["announcements", [["announcements"]]],
  ["catalog", [["factory-catalog"], ["framecraft-status"]]],
]);

const healthListeners = new Set<() => void>();
let healthy = false;

export const hasDesktopPush = () =>
  Boolean(globalThis.window?.desktop?.events?.subscribe);
export const isSseHealthy = () =>
  Boolean(globalThis.window?.desktop && healthy);

function setHealthy(next: boolean) {
  if (healthy === next) return;
  healthy = next;
  for (const listener of healthListeners) listener();
}

function subscribeHealth(listener: () => void) {
  healthListeners.add(listener);
  return () => healthListeners.delete(listener);
}

export function useSseHealthy() {
  return useSyncExternalStore(subscribeHealth, isSseHealthy, () => false);
}

export function subscribeDesktopEvents(client: QueryClient) {
  const legacyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  function invalidate(topics: string[]) {
    const keys = new Set<QueryKey>();
    for (const topic of topics) {
      clearTimeout(legacyTimers.get(topic));
      legacyTimers.delete(topic);
      for (const key of topicKeys.get(topic) ?? []) keys.add(key);
    }
    for (const queryKey of keys) void client.invalidateQueries({ queryKey });
  }
  function onSseEvent(event: Event) {
    const type = (event as CustomEvent).detail?.type;
    const topic =
      type === "credits.changed"
        ? "credits"
        : type === "announcements.changed"
          ? "announcements"
          : type === "catalog.changed"
            ? "catalog"
            : undefined;
    if (!topic) return;
    if (!hasDesktopPush()) {
      invalidate([topic]);
    } else if (!legacyTimers.has(topic)) {
      // A normal IPC batch arrives within 70 ms. Use the direct SSE only if it didn't.
      legacyTimers.set(
        topic,
        setTimeout(() => invalidate([topic]), 100),
      );
    }
  }
  let disconnected = false;
  function onState(event: Event) {
    const next = Boolean(
      window.desktop && (event as CustomEvent).detail?.healthy === true,
    );
    if (next && disconnected)
      invalidate(["credits", "announcements", "catalog"]);
    disconnected = !next;
    setHealthy(next);
  }
  function reset() {
    for (const timer of legacyTimers.values()) clearTimeout(timer);
    legacyTimers.clear();
    setHealthy(false);
  }
  window.addEventListener("keagent:sse-state", onState);
  window.addEventListener("keagent:sse-event", onSseEvent);
  window.addEventListener("keagent:unauthorized", reset);
  const unsubscribe = window.desktop?.events?.subscribe(({ topics }) =>
    invalidate(topics),
  );
  return () => {
    unsubscribe?.();
    window.removeEventListener("keagent:sse-state", onState);
    window.removeEventListener("keagent:sse-event", onSseEvent);
    window.removeEventListener("keagent:unauthorized", reset);
    reset();
  };
}

export function useDesktopEventBridge() {
  const client = useQueryClient();
  useEffect(() => subscribeDesktopEvents(client), [client]);
}
