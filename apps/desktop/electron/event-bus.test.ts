import { createRequire } from "node:module";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { DesktopEventBus } = createRequire(import.meta.url)("./event-bus.cjs");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("batches distinct topics 70 ms after the first event", () => {
  const send = vi.fn();
  const bus = new DesktopEventBus({ send });
  bus.emit("production");
  vi.advanceTimersByTime(69);
  bus.emit("production");
  bus.emit("vr");
  bus.emit("listing-images");
  bus.emit("listing-images");
  bus.emit("unknown");
  expect(send).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(send.mock.calls).toEqual([
    [{ topics: ["production", "vr", "listing-images"] }],
  ]);
});

it("discards queued events on stop and starts a fresh window for the next session", () => {
  const send = vi.fn();
  const bus = new DesktopEventBus({ send });
  bus.emit("credits");
  bus.stop();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(100);
  bus.emit("library");
  vi.advanceTimersByTime(70);
  expect(send.mock.calls).toEqual([[{ topics: ["library"] }]]);
});

it("flushes immediately and never sends an empty or duplicate batch", () => {
  const send = vi.fn();
  const bus = new DesktopEventBus({ send, windowMs: 80 });
  bus.emit("announcements");
  bus.flush();
  expect(send.mock.calls).toEqual([[{ topics: ["announcements"] }]]);
  bus.flush();
  vi.advanceTimersByTime(80);
  expect(send).toHaveBeenCalledTimes(1);
});
