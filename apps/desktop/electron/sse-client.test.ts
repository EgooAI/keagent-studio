import { createRequire } from "node:module";
import { afterEach, expect, it, vi } from "vitest";

const { DesktopEventStream } = createRequire(import.meta.url)(
  "./sse-client.cjs",
);
const flush = () => vi.advanceTimersByTimeAsync(0);
const encoder = new TextEncoder();

function setup(options = {}) {
  vi.useFakeTimers();
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const fetchFn = vi.fn((_url: string, _init: RequestInit) =>
    Promise.resolve(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streams.push(controller);
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
    ),
  );
  const onRevoked = vi.fn();
  const onEvent = vi.fn();
  const onStateChange = vi.fn();
  let version = 1;
  const client = new DesktopEventStream({
    apiBase: "http://localhost",
    fetchFn,
    getAuth: (_generation: number, refreshToken: boolean) => {
      if (refreshToken) version++;
      return { accessToken: "jwt-" + version, deviceId: "device" };
    },
    onUnauthorized: () => {
      version++;
    },
    onRevoked,
    onEvent,
    onStateChange,
    ...options,
  });
  const send = (frame: string) =>
    streams.at(-1)!.enqueue(encoder.encode(frame));
  return { client, streams, send, fetchFn, onRevoked, onEvent, onStateChange };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("becomes healthy on ready, decodes split UTF-8, CRLF and multiline data, and renews activity on comments", async () => {
  const { client, streams, send, onEvent } = setup();
  client.start(7);
  expect(client.status().state).toBe("connecting");
  expect(client.isHealthy()).toBe(false);
  await flush();
  send("event: rea");
  send("dy\r");
  send("\ndata: {}\r\n\r");
  send("\n");
  await flush();
  expect(client.status()).toMatchObject({
    state: "connected",
    healthy: true,
    disconnectedSince: null,
  });
  const activity = client.status().lastActivityAt;
  await vi.advanceTimersByTimeAsync(12000);
  send(": ping\r\n");
  await flush();
  expect(client.status().lastActivityAt).toBe(activity + 12000);
  const frame = encoder.encode(
    'event: library.changed\ndata: {\ndata: "name":"素材"}\n\n',
  );
  for (const byte of frame) streams[0].enqueue(Uint8Array.of(byte));
  await flush();
  expect(onEvent).toHaveBeenCalledWith("library.changed", { name: "素材" }, 7);
  client.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("refreshes the JWT immediately on reconnect and ignores trailing frames of the old connection", async () => {
  const { client, send, fetchFn, onRevoked } = setup();
  client.start(1);
  await flush();
  send(
    'event: reconnect\ndata: {"reason":"token_refresh"}\n\nevent: session.revoked\ndata: {}\n\n',
  );
  await flush();
  expect(fetchFn).toHaveBeenCalledTimes(2);
  expect(fetchFn.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(fetchFn.mock.calls[1][1].headers).toMatchObject({
    Authorization: "Bearer jwt-2",
    "X-Keagent-Device": "device",
  });
  expect(onRevoked).not.toHaveBeenCalled();
  send(": ping\n");
  await flush();
  expect(client.isHealthy()).toBe(true);
  client.stop();
});

it("stops immediately on session.revoked", async () => {
  const { client, send, onRevoked, fetchFn } = setup();
  client.start(2);
  await flush();
  send(
    'event: session.revoked\ndata: {"code":"DEVICE_REPLACED","message":"已切换"}\n\n',
  );
  await flush();
  expect(onRevoked).toHaveBeenCalledWith(
    { code: "DEVICE_REPLACED", message: "已切换" },
    2,
  );
  expect(client.status()).toMatchObject({ state: "idle", healthy: false });
  expect(fetchFn.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

it("backs off at 1, 2, 4, 8, 15 seconds and degrades at the exact thirty-second boundary", async () => {
  const { client, send, streams, fetchFn } = setup();
  client.start(1);
  await flush();
  send("event: ready\ndata: {}\n\n");
  await flush();
  fetchFn.mockRejectedValue(new TypeError("offline"));
  streams[0].close();
  await flush();
  expect(client.isHealthy()).toBe(false);
  let calls = 1;
  for (const delay of [1000, 2000, 4000, 8000, 15000]) {
    await vi.advanceTimersByTimeAsync(delay - 1);
    expect(client.status().state).toBe("reconnecting");
    expect(fetchFn).toHaveBeenCalledTimes(calls);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchFn).toHaveBeenCalledTimes(++calls);
  }
  expect(client.status()).toMatchObject({ state: "degraded", healthy: false });
  client.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it("expires health at the stale boundary and aborts the silent stream with the watchdog", async () => {
  const { client, send, fetchFn } = setup({ staleTimeoutMs: 1000 });
  client.start(1);
  await flush();
  send(": ping\n");
  await flush();
  expect(client.isHealthy(Date.now() + 999)).toBe(true);
  expect(client.isHealthy(Date.now() + 1000)).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetchFn.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(client.status().state).toBe("reconnecting");
  await vi.advanceTimersByTimeAsync(1000);
  expect(fetchFn).toHaveBeenCalledTimes(2);
  client.stop();
});

it.each([404, 503])(
  "degrades immediately on unsupported/disabled stream (%s) and retries after a minute",
  async (status) => {
    const { client, fetchFn, send } = setup();
    fetchFn.mockResolvedValueOnce(
      Response.json({ error: { code: "SSE_DISABLED" } }, { status }),
    );
    client.start(1);
    await flush();
    expect(client.status()).toMatchObject({
      state: "degraded",
      healthy: false,
    });
    await vi.advanceTimersByTimeAsync(59999);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    send(": ping\n");
    await flush();
    expect(client.isHealthy()).toBe(true);
    client.stop();
  },
);

it.each([401, 403])(
  "stops on HTTP %s, retrying a 401 with fresh credentials exactly once",
  async (status) => {
    const { client, fetchFn, onRevoked } = setup();
    fetchFn.mockImplementation(async () =>
      Response.json(
        { error: { code: "ACCOUNT_DISABLED", message: "expired" } },
        { status },
      ),
    );
    client.start(4);
    await flush();
    expect(fetchFn).toHaveBeenCalledTimes(status === 401 ? 2 : 1);
    if (status === 401)
      expect(fetchFn.mock.calls[1][1].headers).toMatchObject({
        Authorization: "Bearer jwt-2",
      });
    expect(onRevoked).toHaveBeenCalledWith(
      {
        status,
        code: status === 401 ? "UNAUTHORIZED" : "ACCOUNT_DISABLED",
        message: "expired",
      },
      4,
    );
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("remains disabled when KEAGENT_SSE_ENABLED=false", async () => {
  vi.stubEnv("KEAGENT_SSE_ENABLED", "false");
  const { client, fetchFn } = setup();
  client.start(1);
  client.reconnectNow();
  client.stop();
  await flush();
  expect(client.status()).toMatchObject({ state: "disabled", healthy: false });
  expect(fetchFn).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
