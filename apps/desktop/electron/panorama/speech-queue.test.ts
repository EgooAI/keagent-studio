import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";
const { SpeechQueue, speechContext } = createRequire(import.meta.url)(
  "./speech-queue.cjs",
);

afterEach(() => vi.useRealTimers());

it("honors a provider cooldown and retries only twice", async () => {
  vi.useFakeTimers();
  const queue = new SpeechQueue();
  const error = Object.assign(new Error("配音繁忙"), {
    code: "TTS_RATE_LIMITED",
    retryAfterSeconds: 5,
  });
  const request = vi.fn().mockRejectedValue(error);
  const waiting = vi.fn();
  const result = expect(
    speechContext.run({ waiting }, () => queue.run(request)),
  ).rejects.toThrow("已自动重试两次");
  await vi.advanceTimersByTimeAsync(4999);
  expect(request).toHaveBeenCalledTimes(1);
  expect(waiting).toHaveBeenCalledWith(true);
  await vi.advanceTimersByTimeAsync(5001);
  await result;
  expect(request).toHaveBeenCalledTimes(3);
});

it("resumes the rejected sentence after a temporary limit", async () => {
  vi.useFakeTimers();
  const queue = new SpeechQueue();
  const request = vi
    .fn()
    .mockResolvedValueOnce("first")
    .mockRejectedValueOnce(
      Object.assign(new Error("busy"), {
        code: "TTS_RATE_LIMITED",
        retryAfterSeconds: 3,
      }),
    )
    .mockResolvedValueOnce("second");
  expect(await queue.run(() => request("first"))).toBe("first");
  const second = queue.run(() => request("second"));
  await vi.advanceTimersByTimeAsync(3000);
  expect(await second).toBe("second");
  expect(request.mock.calls).toEqual([["first"], ["second"], ["second"]]);
});

it("serves foreground first, removes canceled requests and never retries unknown results", async () => {
  const queue = new SpeechQueue();
  const calls: string[] = [];
  let release!: () => void;
  const first = queue.run(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const background = speechContext.run({ background: true }, () =>
    queue.run(() => calls.push("prefetch")),
  );
  const controller = new AbortController();
  const canceled = expect(
    queue.run(() => calls.push("canceled"), controller.signal),
  ).rejects.toThrow();
  controller.abort();
  const error = new Error("unknown result");
  const foreground = expect(
    queue.run(() => {
      calls.push("render");
      throw error;
    }),
  ).rejects.toBe(error);
  await Promise.resolve();
  release();
  await Promise.all([first, background, canceled, foreground]);
  expect(calls).toEqual(["render", "prefetch"]);
});
