import { QueryClient } from "@tanstack/react-query";
import { expect, it, onTestFinished, vi } from "vitest";
import { creditSummaryQuery } from "./creditSummary";
import {
  hasDesktopPush,
  isSseHealthy,
  subscribeDesktopEvents,
} from "./desktopEvents";

function mountBridge(desktop = true) {
  const unsubscribe = vi.fn();
  const subscribe = vi.fn(
    (_listener: (payload: { topics: string[] }) => void) => unsubscribe,
  );
  const target = Object.assign(new EventTarget(), {
    desktop: desktop ? { events: { subscribe } } : undefined,
  });
  vi.stubGlobal("window", target);
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, "invalidateQueries");
  const unmount = subscribeDesktopEvents(client);
  onTestFinished(() => {
    unmount();
    vi.unstubAllGlobals();
  });
  return { target, subscribe, unsubscribe, invalidate, unmount };
}

it.each([
  [
    "listing-images",
    [["property-image-progress"], ["workspace"], ["studio-step1-properties"]],
  ],
  [
    "production",
    [["factory-list"], ["factory-detail"], ["dashboard-factory-summary"]],
  ],
  [
    "vr",
    [
      ["property-vr-status"],
      ["workspace"],
      ["property-production-material"],
      ["studio-step1-properties"],
    ],
  ],
  [
    "library",
    [
      ["personal-cloud-library"],
      ["local-render-cache"],
      ["property-production-material"],
      ["opening-videos"],
      ["background-music"],
      ["music-categories"],
    ],
  ],
  ["credits", [creditSummaryQuery.queryKey]],
  ["announcements", [["announcements"]]],
  ["catalog", [["factory-catalog"], ["framecraft-status"]]],
] as const)("invalidates only the query keys for %s", (topic, keys) => {
  const { subscribe, invalidate } = mountBridge();
  subscribe.mock.calls[0][0]({ topics: [topic] });
  expect(invalidate.mock.calls).toEqual(keys.map((queryKey) => [{ queryKey }]));
});

it("invalidates shared keys once per batch", () => {
  const { subscribe, invalidate } = mountBridge();
  subscribe.mock.calls[0][0]({ topics: ["vr", "library", "vr", "unknown"] });
  expect(invalidate).toHaveBeenCalledTimes(9);
});

it("tracks SSE health and resets on logout and unmount", () => {
  const { target, unsubscribe, unmount } = mountBridge();
  const state = (healthy: boolean) =>
    target.dispatchEvent(
      new CustomEvent("keagent:sse-state", { detail: { healthy } }),
    );
  expect(hasDesktopPush()).toBe(true);
  expect(isSseHealthy()).toBe(false);
  state(true);
  expect(isSseHealthy()).toBe(true);
  state(false);
  expect(isSseHealthy()).toBe(false);
  state(true);
  target.dispatchEvent(new Event("keagent:unauthorized"));
  expect(isSseHealthy()).toBe(false);
  state(true);
  unmount();
  state(true);
  expect(isSseHealthy()).toBe(false);
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it("keeps browser polling enabled without a desktop", () => {
  const { target } = mountBridge(false);
  target.dispatchEvent(
    new CustomEvent("keagent:sse-state", { detail: { healthy: true } }),
  );
  expect(hasDesktopPush()).toBe(false);
  expect(isSseHealthy()).toBe(false);
});

it("handles direct SSE and avoids a second refresh when IPC delivers the same change", () => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { target, subscribe, invalidate } = mountBridge();
  for (const type of ["credits.changed", "announcements.changed"])
    target.dispatchEvent(
      new CustomEvent("keagent:sse-event", { detail: { type } }),
    );
  vi.advanceTimersByTime(70);
  subscribe.mock.calls[0][0]({ topics: ["credits"] });
  vi.runAllTimers();
  expect(invalidate.mock.calls).toEqual([
    [{ queryKey: creditSummaryQuery.queryKey }],
    [{ queryKey: ["announcements"] }],
  ]);
});
