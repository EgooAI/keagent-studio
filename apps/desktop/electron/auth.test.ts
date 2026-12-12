import { existsSync, mkdtempSync, rmSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { expect, it, onTestFinished, vi } from "vitest";

import { tmpdir } from "node:os";
import path from "node:path";

const sessionSummary = {
  userId: "user",
  sessionId: "sid",
  name: "owner",
  email: "",
  role: "user",
};

function desktopIdentity(beikeRoot?: string, withStores = false) {
  const require = createRequire(import.meta.url);
  const userData = mkdtempSync(path.join(tmpdir(), "desktop-auth-"));
  onTestFinished(() => rmSync(userData, { recursive: true, force: true }));
  const cacheFile = path.join(userData, "startup-cache.enc");
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: string | Buffer) =>
      value === "encrypted-test-identity"
        ? JSON.stringify({ token: "session-token", deviceId: "test-device" })
        : value.toString(),
  };
  const handle = vi.fn();
  const fetch = vi.fn();
  const unlinkSync = vi.fn();
  const logs = vi.fn();
  const targetStopped = vi.fn();
  const active = new Map();
  const send = vi.fn();
  const libraryWake = vi.fn();
  const clearMediaCache = vi.fn(
    require("./media-protocol.cjs").clearMediaCache,
  );
  const exports = {
    exports: {} as { registerAuth: (onStop: typeof targetStopped) => unknown },
  };
  runInNewContext(
    readFileSync(new URL("./auth.cjs", import.meta.url), "utf8"),
    {
      module: exports,
      __dirname: "/test/electron",
      process: { env: {}, argv: [] },
      URL,
      URLSearchParams,
      AbortSignal,
      setInterval,
      clearInterval,
      Date,
      fetch,
      require: (name: string) => {
        if (name === "electron")
          return {
            ipcMain: { handle },
            app: { getPath: () => userData, isPackaged: false, on: vi.fn() },
            safeStorage,
            BrowserWindow: {
              getAllWindows: () =>
                withStores
                  ? [
                      { isDestroyed: () => false, webContents: { send } },
                      { isDestroyed: () => true },
                    ]
                  : [],
            },
            dialog: {},
          };
        if (name === "node:fs")
          return {
            existsSync: (file: string) => file.endsWith("identity.enc"),
            readFileSync: () => "encrypted-test-identity",
            writeFileSync: vi.fn(),
            renameSync: vi.fn(),
            unlinkSync,
          };
        if (beikeRoot && name === "./beike/browser.cjs") {
          const { beikeBrowser } = require(name);
          return {
            beikeBrowser: () =>
              beikeBrowser(beikeRoot, beikeRoot, async () => {
                throw Object.assign(new Error("private-user-directory"), {
                  code: "EACCES",
                });
              }),
          };
        }
        if (name === "./media-protocol.cjs") return { clearMediaCache };
        if (withStores && name === "./panorama/cloud-library.cjs") {
          return {
            CloudLibrary: class {
              wake = libraryWake;
              stop() {}
            },
          };
        }
        if (name === "./observability.cjs") {
          const original = require(name);
          return {
            ...original,
            DesktopObservability: class extends original.DesktopObservability {
              log = logs;
              wake = vi.fn();
            },
          };
        }
        if (name === "./panorama/workflow.cjs")
          return {
            PanoramaWorkflow: class {
              stores = withStores ? new Map() : undefined;
              active = active;
              queue = { preparing: new Map(), wake: vi.fn(), steps: [] };
              vrImports = new Map();
              sourceFlight = new Map();
              retryVideoReleases = async () => {};
              owner(userId: string) {
                return userId;
              }
              handle(_owner: string, method: string) {
                return { method };
              }
              stop() {}
            },
          };
        return require(name);
      },
    },
  );
  const identity = exports.exports.registerAuth(targetStopped) as {
    previewIdentity(): Promise<{ userId: string; generation: number }>;
    publishingIdentity(): Promise<unknown>;
    businessRequest(
      route: string,
      input?: unknown,
    ): Promise<{ items: string[] }>;
    shutdown(): Promise<unknown>;
  };
  const handler = handle.mock.calls.find(
    ([channel]) => channel === "identity:request",
  )![1];
  const frame = { url: "http://127.0.0.1:5173" };
  const event = {
    senderFrame: frame,
    sender: { mainFrame: frame, isDestroyed: () => false, send },
  };
  if (!withStores)
    onTestFinished(async () => {
      await identity.shutdown();
    });
  return {
    cacheFile,
    seedCache: () =>
      new (require("./startup-cache.cjs").StartupCache)(
        userData,
        safeStorage,
      ).write("test-device", sessionSummary),
    handler,
    event,
    fetch,
    targetStopped,
    unlinkSync,
    identity,
    logs,
    active,
    send,
    libraryWake,
    clearMediaCache,
  };
}

it("shows a cached summary offline and holds cloud writes until the server verifies this session", async () => {
  const { seedCache, handler, event, fetch } = desktopIdentity();
  seedCache();
  expect(await handler(event, "session-cache")).toEqual(sessionSummary);
  expect(
    await handler(event, "panorama.factory-catalog", [{ cachedOnly: true }]),
  ).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  let finish!: (response: Response) => void;
  fetch
    .mockResolvedValueOnce(Response.json({ token: "access" }))
    .mockResolvedValueOnce(Response.json({}))
    .mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValueOnce(Response.json({ redeemed: true }));
  const check = handler(event, "session");
  const redeem = handler(event, "credits.redeem", [{}]);
  await vi.waitFor(() => expect(finish).toBeDefined());
  expect(fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
    "/api/auth/token",
    "/v1/devices/register",
    "/v1/session",
  ]);
  finish(Response.json({ ...sessionSummary, name: "updated" }));
  await check;
  expect(await redeem).toEqual({ ok: true, data: { redeemed: true } });
  expect(await handler(event, "session-cache")).toEqual({
    ...sessionSummary,
    name: "updated",
  });
});

it.each([401, 403])(
  "discards the provisional cache on HTTP %i and never sends the queued write",
  async (status) => {
    const { seedCache, cacheFile, handler, event, fetch } = desktopIdentity();
    seedCache();
    expect(await handler(event, "session-cache")).toEqual(sessionSummary);
    fetch.mockImplementation(async (url: string) => {
      switch (new URL(url).pathname) {
        case "/api/auth/token":
          return Response.json({ token: "access" });
        case "/v1/devices/register":
          return Response.json({});
        case "/v1/session":
          return Response.json({}, { status });
        default:
          throw new Error("unexpected route");
      }
    });
    const [check, redeem, bindPhone] = await Promise.all([
      handler(event, "session"),
      handler(event, "credits.redeem", [{}]),
      handler(event, "phone.verify", [{ purpose: "bind" }]),
    ]);
    expect(check.error.status).toBe(status);
    expect(redeem).toMatchObject({ ok: false, error: { status } });
    expect(bindPhone).toMatchObject({ error: { status } });
    const routes = fetch.mock.calls.map(([url]) => new URL(url).pathname);
    expect(routes).not.toContain("/v1/credits/redeem");
    expect(routes).not.toContain("/api/auth/phone/verify");
    expect(existsSync(cacheFile)).toBe(false);
    expect(await handler(event, "session-cache")).toBeNull();
  },
);

it("clears the startup cache before logout waits for the device release", async () => {
  const { seedCache, cacheFile, handler, event, fetch } = desktopIdentity();
  seedCache();
  fetch.mockImplementation(async () => Response.json({ token: "access" }));
  const logout = handler(event, "logout");
  expect(existsSync(cacheFile)).toBe(false);
  expect(await handler(event, "session-cache")).toBeNull();
  await logout;
  seedCache();
  expect(await handler(event, "session-cache")).toBeNull();
});

it("rotates only an explicitly revoked device during a fresh password login", async () => {
  const { handler, event, fetch } = desktopIdentity();
  const ids: string[] = [];
  fetch.mockImplementation(async (url: string, options: RequestInit) => {
    if (url.endsWith("/sign-in/email"))
      return Response.json({}, { headers: { "set-auth-token": "new" } });
    if (url.endsWith("/token")) return Response.json({ token: "access" });
    if (url.endsWith("/register")) {
      ids.push(JSON.parse(String(options.body)).id);
      if (ids.length === 1)
        return Response.json(
          { error: { code: "DEVICE_REVOKED" } },
          { status: 403 },
        );
    }
    return Response.json({ userId: "u" });
  });
  expect(
    await handler(event, "login", [{ email: "test", password: "test" }]),
  ).toMatchObject({ userId: "u" });
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
});
it("serves repeated production list and detail reads from the initialized local identity offline", async () => {
  const { handler, event, fetch, identity } = desktopIdentity();
  fetch
    .mockResolvedValueOnce(Response.json({ token: "test-access" }))
    .mockResolvedValueOnce(Response.json({ userId: "owner" }));
  await identity.previewIdentity();
  fetch.mockRejectedValue(new TypeError("offline"));
  for (const method of [
    "panorama.factory-list",
    "panorama.factory-detail",
    "panorama.factory-list",
  ])
    expect(await handler(event, method, [{}])).toMatchObject({
      method: method.slice(9),
    });
  expect(fetch).toHaveBeenCalledTimes(2);
});
it("stores preview failures with an opaque reference and a fixed reason for the current account", async () => {
  const { handler, event, identity, fetch, logs } = desktopIdentity();
  fetch
    .mockResolvedValueOnce(Response.json({ token: "access-token" }))
    .mockResolvedValueOnce(Response.json({ userId: "user" }));
  await identity.previewIdentity();
  logs.mockClear();
  const ref = "keagent://media/private-owner/private-file.jpg?private-query";
  await handler(event, "diagnostics.preview", [
    { kind: "image", reason: "decode", ref },
  ]);
  expect(logs).toHaveBeenCalledWith(
    "user",
    expect.objectContaining({
      stage: "assets",
      kind: "desktop",
      code: "media_format",
      detail: "codec_error",
      status: 422,
      requestId: expect.stringMatching(/^[a-f0-9]{32}$/),
    }),
  );
  expect(JSON.stringify(logs.mock.calls)).not.toContain("private");
  await handler(event, "diagnostics.preview", [
    { kind: "arbitrary", reason: "arbitrary", ref },
  ]);
  expect(logs).toHaveBeenCalledTimes(1);
});

it("links missing opening frames to an opaque asset and returns the saved incident for this account", async () => {
  const { handler, event, identity, fetch, logs } = desktopIdentity();
  fetch
    .mockResolvedValueOnce(Response.json({ token: "access-token" }))
    .mockResolvedValueOnce(Response.json({ userId: "user" }));
  await identity.previewIdentity();
  const operationId = "7d143d36-eae7-40ad-aeb1-987345e600d8";
  const input = {
    operationId,
    ref: "keagent://media/private-owner/private-clip.mp4",
    reason: "no_frame",
  };
  logs.mockClear().mockReturnValueOnce(operationId);
  expect(await handler(event, "diagnostics.opening-preview", [input])).toBe(
    operationId,
  );
  expect(logs.mock.calls[0][1]).toMatchObject({
    action: "opening_first_frame",
    code: "media_format",
    detail: "no_video_frame",
    operationId,
    assetId: expect.stringMatching(/^[a-f0-9]{32}$/),
  });
  expect(JSON.stringify(logs.mock.calls)).not.toContain("private");
  await handler(event, "diagnostics.opening-preview", [
    { ...input, reason: "private-text" },
  ]);
  expect(logs).toHaveBeenCalledTimes(1);
});
it("shares a session check for concurrent previews without renewing the local lease or surviving revocation", async () => {
  const { identity, fetch, handler, event } = desktopIdentity();
  fetch
    .mockResolvedValueOnce(Response.json({ token: "access-token" }))
    .mockResolvedValueOnce(Response.json({ userId: "user" }));
  const identities = await Promise.all(
    Array.from({ length: 6 }, () => identity.previewIdentity()),
  );
  expect(identities.every((value) => value.userId === "user")).toBe(true);
  await identity.previewIdentity();
  expect(fetch).toHaveBeenCalledTimes(2);
  fetch
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  await handler(event, "session");
  await expect(identity.previewIdentity()).rejects.toMatchObject({
    status: 401,
  });
});

it("keeps desktop credentials on a transient session error and reports confirmed rejection across IPC", async () => {
  const { handler, event, fetch, unlinkSync } = desktopIdentity();
  const session = () => handler(event, "session");
  fetch
    .mockResolvedValueOnce(Response.json({ token: "access-token" }))
    .mockRejectedValueOnce(new TypeError("fetch failed"));
  await expect(session()).resolves.toMatchObject({ error: { status: 0 } });
  fetch
    .mockResolvedValueOnce(Response.json({ id: "test-device" }))
    .mockResolvedValueOnce(Response.json({}, { status: 503 }));
  await expect(session()).resolves.toMatchObject({ error: { status: 503 } });
  fetch
    .mockResolvedValueOnce(Response.json({ id: "test-device" }))
    .mockResolvedValueOnce(Response.json({ userId: "user" }));
  await expect(session()).resolves.toEqual({ userId: "user" });
  expect(unlinkSync).not.toHaveBeenCalled();
  fetch
    .mockResolvedValueOnce(Response.json({}, { status: 401 }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  await expect(session()).resolves.toMatchObject({ error: { status: 401 } });
  expect(unlinkSync).toHaveBeenCalledTimes(1);
  const calls = fetch.mock.calls.length;
  await expect(session()).resolves.toMatchObject({ error: { status: 401 } });
  expect(fetch).toHaveBeenCalledTimes(calls);
});

it("forwards authenticated credit usage and property deletion through Electron", async () => {
  const { handler, event, fetch, targetStopped } = desktopIdentity();
  const usage = { items: [{ op: "script", spent: 5 }], total: 5 };
  fetch
    .mockResolvedValueOnce(Response.json({ token: "access-token" }))
    .mockResolvedValueOnce(Response.json(sessionSummary))
    .mockResolvedValueOnce(Response.json(usage))
    .mockResolvedValueOnce(
      Response.json({ error: { message: "日期无效" } }, { status: 422 }),
    );
  const args = [{ from: "2026-11-01", to: "2026-11-13" }];
  await expect(handler(event, "credits.usage", args)).resolves.toEqual({
    ok: true,
    data: usage,
  });
  expect(fetch.mock.calls[2]).toEqual([
    "http://127.0.0.1:18081/v1/credits/usage?from=2026-11-01&to=2026-11-13",
    expect.objectContaining({
      method: "GET",
      body: undefined,
      headers: expect.objectContaining({
        Authorization: "Bearer access-token",
      }),
    }),
  ]);
  await expect(handler(event, "credits.usage", args)).resolves.toMatchObject({
    ok: false,
    error: { message: "日期无效", status: 422 },
  });
  fetch.mockResolvedValueOnce(Response.json({ id: "property-1" }));
  await expect(
    handler(event, "deleteProperty", ["property-1"]),
  ).resolves.toEqual({ id: "property-1" });
  expect(fetch.mock.calls[4]).toEqual([
    "http://127.0.0.1:18081/v1/commands/deleteProperty",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(["property-1"]),
    }),
  ]);
  fetch.mockResolvedValueOnce(Response.json({ items: [] }));
  await expect(
    handler(event, "collection.cloud", ["runs/list", {}]),
  ).resolves.toEqual({
    ok: true,
    data: { items: [] },
  });
  expect(fetch.mock.calls[5]).toEqual([
    "http://127.0.0.1:18081/v1/collection/runs/list",
    expect.objectContaining({
      headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
    }),
  ]);
  for (const operation of [
    "runs/claim",
    "runs/finish",
    "../douyin/accounts/list",
    "comments/import",
    "comments/contact",
    "comments/grant",
    "outreach/result",
  ])
    await expect(
      handler(event, "collection.cloud", [operation]),
    ).rejects.toThrow("接口未开放");
  expect(fetch).toHaveBeenCalledTimes(6);
  fetch.mockResolvedValueOnce(
    Response.json({ criteria: "默认", defaultCriteria: "默认" }),
  );
  await expect(
    handler(event, "collection.cloud", ["lead/settings/get", {}]),
  ).resolves.toEqual({
    ok: true,
    data: { criteria: "默认", defaultCriteria: "默认" },
  });
  expect(fetch.mock.calls[6]).toEqual([
    "http://127.0.0.1:18081/v1/collection/lead/settings/get",
    expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
    }),
  ]);
  const analysisInput = {
    accountId: "4".repeat(32),
    workId: "1234567890",
    criteria: "默认",
    maxComments: 10,
    requestKey: "8".repeat(32),
  };
  fetch.mockResolvedValueOnce(
    Response.json({ id: "analysis-job" }, { status: 202 }),
  );
  await expect(
    handler(event, "collection.cloud", [
      "comments/analyze-batch",
      analysisInput,
    ]),
  ).resolves.toEqual({ ok: true, data: { id: "analysis-job" } });
  expect(fetch.mock.calls[7]).toEqual([
    "http://127.0.0.1:18081/v1/collection/comments/analyze-batch",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(analysisInput),
      headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
    }),
  ]);
  const analysisJobInput = { jobId: "9".repeat(32) };
  fetch.mockResolvedValueOnce(
    Response.json({ id: analysisJobInput.jobId, status: "done" }),
  );
  await expect(
    handler(event, "collection.cloud", [
      "comments/analysis/job",
      analysisJobInput,
    ]),
  ).resolves.toEqual({
    ok: true,
    data: { id: analysisJobInput.jobId, status: "done" },
  });
  expect(fetch.mock.calls[8]).toEqual([
    "http://127.0.0.1:18081/v1/collection/comments/analysis/job",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(analysisJobInput),
      headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
    }),
  ]);
  const analysisListInput = { jobId: analysisJobInput.jobId, limit: 10 };
  fetch.mockResolvedValueOnce(Response.json({ items: [], hasMore: false }));
  await expect(
    handler(event, "collection.cloud", [
      "comments/analysis/list",
      analysisListInput,
    ]),
  ).resolves.toEqual({ ok: true, data: { items: [], hasMore: false } });
  expect(fetch.mock.calls[9]).toEqual([
    "http://127.0.0.1:18081/v1/collection/comments/analysis/list",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(analysisListInput),
      headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
    }),
  ]);
  const outreachListInput = { accountId: "4".repeat(32), limit: 10 };
  fetch.mockResolvedValueOnce(Response.json({ items: [] }));
  await expect(
    handler(event, "collection.cloud", ["outreach/list", outreachListInput]),
  ).resolves.toEqual({ ok: true, data: { items: [] } });
  expect(fetch.mock.calls[10]).toEqual([
    "http://127.0.0.1:18081/v1/collection/outreach/list",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(outreachListInput),
      headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
    }),
  ]);
  const retryDraftInput = { analysisId: "6".repeat(32) };
  fetch.mockResolvedValueOnce(Response.json({ draft: "新的草稿" }));
  await expect(
    handler(event, "collection.cloud", [
      "comments/analysis/retry-draft",
      retryDraftInput,
    ]),
  ).resolves.toEqual({ ok: true, data: { draft: "新的草稿" } });
  expect(fetch).toHaveBeenLastCalledWith(
    "http://127.0.0.1:18081/v1/collection/comments/analysis/retry-draft",
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify(retryDraftInput),
      headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
    }),
  );
  const scope = { workId: "12345", accountId: "4".repeat(32) };
  for (const [operation, extra] of [
    ["comments/list", { limit: 10 }],
    ["comments/get", { id: "6".repeat(32) }],
    ["comments/sync", { requestKey: "7".repeat(32) }],
    ["comments/analyze", { id: "6".repeat(32) }],
  ] as const) {
    const input = { ...scope, ...extra };
    fetch.mockResolvedValueOnce(Response.json({}));
    await expect(
      handler(event, "collection.cloud", [operation, input]),
    ).resolves.toEqual({ ok: true, data: {} });
    expect(fetch).toHaveBeenLastCalledWith(
      "http://127.0.0.1:18081/v1/collection/" + operation,
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify(input),
        headers: expect.objectContaining({ "X-Keagent-Device": "test-device" }),
      }),
    );
  }
  const target = { id: "5".repeat(32), expectedVersion: 1 };
  const canceledRunId = "7".repeat(32);
  for (const operation of ["targets/pause", "targets/archive"]) {
    fetch.mockResolvedValueOnce(
      Response.json({ id: target.id, canceledRunId }),
    );
    await expect(
      handler(event, "collection.cloud", [operation, target]),
    ).resolves.toEqual({ ok: true, data: { id: target.id } });
    expect(targetStopped).toHaveBeenLastCalledWith(canceledRunId, 0);
  }
  fetch.mockResolvedValueOnce(Response.json({ id: target.id }));
  await handler(event, "collection.cloud", ["targets/archive", target]);
  fetch.mockResolvedValueOnce(
    Response.json({ message: "目标已更新" }, { status: 409 }),
  );
  await expect(
    handler(event, "collection.cloud", ["targets/pause", target]),
  ).resolves.toMatchObject({ ok: false });
  expect(targetStopped).toHaveBeenCalledTimes(2);
});

it.each(["login", "check"])(
  "links a fulfilled Beike %s failure to its actual launch evidence despite successful requests",
  async (action) => {
    const dir = mkdtempSync(path.join(tmpdir(), "beike-check-"));
    try {
      const { handler, event, identity, fetch, logs } = desktopIdentity(dir);
      fetch.mockImplementation(async (url: string) =>
        Response.json(
          url.includes("/api/auth/token")
            ? { token: "token" }
            : { userId: "user" },
        ),
      );
      await identity.previewIdentity();
      const operationId = "ae7fd422-940e-4eeb-bc8b-28bf54bd2e11";
      const method = "beikeBrowser." + action;
      const result = await handler(event, method, [{ operationId }]);
      expect(result).toMatchObject({
        loggedIn: null,
        error: expect.stringContaining("启动失败"),
      });
      const events = logs.mock.calls
        .map((call) => call[1])
        .filter((e) => e.operationId === operationId);
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ action: method, code: "running" }),
          expect.objectContaining({ kind: "request", code: "ok", status: 200 }),
          expect.objectContaining({
            action: "beike_launch",
            code: "failed",
            detail: "EACCES",
          }),
          expect.objectContaining({ action: method, code: "failed" }),
        ]),
      );
      expect(events).not.toContainEqual(
        expect.objectContaining({ action: method, code: "ok" }),
      );
      expect(JSON.stringify(events)).not.toContain("private-user-directory");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

async function streamingIdentity() {
  vi.useFakeTimers();
  const desktop = desktopIdentity(undefined, true);
  onTestFinished(async () => {
    try {
      await desktop.identity.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });
  const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
  desktop.fetch.mockImplementation(async (url: string) => {
    const route = new URL(url).pathname;
    if (route === "/api/auth/token") return Response.json({ token: "jwt" });
    if (route === "/v1/events/stream")
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller);
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    if (route === "/v1/session") return Response.json(sessionSummary);
    if (route === "/v1/devices/register") return Response.json({});
    if (route === "/v1/devices/release" || route === "/api/auth/sign-out")
      return Response.json({});
    throw new Error("Unexpected endpoint " + route);
  });
  const call = (method: string, ...args: unknown[]) =>
    desktop.handler(desktop.event, method, args);
  const emit = async (type: string, payload = {}) => {
    controllers
      .at(-1)!
      .enqueue(
        new TextEncoder().encode(
          "event: " + type + "\ndata: " + JSON.stringify(payload) + "\n\n",
        ),
      );
    await vi.advanceTimersByTimeAsync(0);
  };
  await call("session");
  await emit("ready");
  desktop.fetch.mockClear();
  return {
    ...desktop,
    call,
    emit,
    controllers,
    routes: () =>
      desktop.fetch.mock.calls.map(([url]) => new URL(url).pathname),
  };
}

it("skips the panorama precheck only while healthy and keeps publishing checks online", async () => {
  const { call, fetch, routes, send, controllers, identity } =
    await streamingIdentity();
  await call("panorama.music-categories");
  expect(routes()).toEqual([]);
  await identity.publishingIdentity();
  expect(routes()).toEqual(["/v1/session"]);
  controllers[0].close();
  await vi.advanceTimersByTimeAsync(0);
  await call("panorama.music-categories");
  expect(routes()).toEqual(["/v1/session", "/v1/session"]);
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(send).toHaveBeenCalledWith("desktop:sse-state", {
    healthy: false,
    state: "degraded",
  });
  fetch.mockClear();
  await call("panorama.music-categories");
  await call("session", { background: true });
  expect(routes()).toEqual([
    "/v1/session",
    "/v1/devices/register",
    "/v1/session",
  ]);
});

it("forwards catalog changes through the live stream and the batched desktop event bus", async () => {
  const { emit, send } = await streamingIdentity();
  await emit("catalog.changed");
  await vi.advanceTimersByTimeAsync(70);
  expect(send).toHaveBeenCalledWith("desktop:sse-event", {
    type: "catalog.changed",
  });
  expect(send).toHaveBeenCalledWith("desktop:events", { topics: ["catalog"] });
});

it("routes invalidations and synchronously clears the identity and media cache on revocation", async () => {
  const {
    call,
    emit,
    identity,
    libraryWake,
    send,
    unlinkSync,
    clearMediaCache,
    routes,
    cacheFile,
  } = await streamingIdentity();
  await emit("credits.changed");
  await emit("announcements.changed");
  await emit("library.changed");
  expect(libraryWake).toHaveBeenCalledWith("user", true);
  for (const type of ["credits.changed", "announcements.changed"])
    expect(send).toHaveBeenCalledWith("desktop:sse-event", { type });
  expect(existsSync(cacheFile)).toBe(true);
  await emit("session.revoked", {
    code: "DEVICE_REPLACED",
    message: "已切换设备",
  });
  expect(unlinkSync).toHaveBeenCalledOnce();
  expect(clearMediaCache).toHaveBeenCalledOnce();
  expect(existsSync(cacheFile)).toBe(false);
  expect(await call("session-cache")).toBeNull();
  expect(send).toHaveBeenCalledWith("identity:expired", "已切换设备");
  await expect(identity.previewIdentity()).rejects.toMatchObject({
    status: 401,
  });
  expect(await call("session", { background: true })).toMatchObject({
    error: { status: 401 },
  });
  expect(routes()).toEqual([]);
});

it("reuses the verified background session and reports each pendingWork transition once", async () => {
  const { call, fetch, routes, active } = await streamingIdentity();
  const heartbeat = () => call("session", { background: true });
  expect(await heartbeat()).toEqual(sessionSummary);
  expect(routes()).toEqual([]);
  active.set("job", {});
  await Promise.all([heartbeat(), heartbeat()]);
  active.clear();
  await heartbeat();
  expect(routes()).toEqual(["/v1/devices/register", "/v1/devices/register"]);
  expect(
    fetch.mock.calls.map(([, init]) => JSON.parse(init.body).pendingWork),
  ).toEqual([true, false]);
  fetch.mockClear();
  await call("session");
  expect(routes()).toEqual(["/v1/devices/register", "/v1/session"]);
});

it("reports pending work once from the main timer and stays idle between changes", async () => {
  const { emit, fetch, routes, active } = await streamingIdentity();
  await vi.advanceTimersByTimeAsync(30000);
  expect(routes()).toEqual([]);
  await emit("ready");
  active.set("job", {});
  await vi.advanceTimersByTimeAsync(14999);
  expect(routes()).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(routes()).toEqual(["/v1/devices/register"]);
  expect(JSON.parse(fetch.mock.calls[0][1].body).pendingWork).toBe(true);
  await vi.advanceTimersByTimeAsync(15000);
  expect(routes()).toEqual(["/v1/devices/register"]);
});

it.each([401, 403])(
  "expires a degraded session on HTTP %i from the main timer",
  async (status) => {
    const {
      controllers,
      call,
      identity,
      fetch,
      routes,
      send,
      cacheFile,
      clearMediaCache,
      unlinkSync,
    } = await streamingIdentity();
    controllers[0].close();
    fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await vi.advanceTimersByTimeAsync(1000);
    expect(send).toHaveBeenCalledWith("desktop:sse-state", {
      healthy: false,
      state: "degraded",
    });
    fetch.mockClear();
    const denied = () => Response.json({ message: "expired" }, { status });
    fetch
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(denied());
    // A 401 first gets the normal JWT renewal and one retry.
    if (status === 401)
      fetch
        .mockResolvedValueOnce(Response.json({ token: "renewed" }))
        .mockResolvedValueOnce(denied());
    expect(existsSync(cacheFile)).toBe(true);
    await vi.advanceTimersByTimeAsync(14000);
    expect(routes()).toEqual([
      "/v1/devices/register",
      "/v1/session",
      ...(status === 401 ? ["/api/auth/token", "/v1/session"] : []),
    ]);
    expect(existsSync(cacheFile)).toBe(false);
    expect(clearMediaCache).toHaveBeenCalledOnce();
    expect(unlinkSync).toHaveBeenCalledOnce();
    expect(send).toHaveBeenCalledWith("identity:expired", expect.any(String));
    expect(await call("session-cache")).toBeNull();
    await expect(identity.previewIdentity()).rejects.toMatchObject({
      status: 401,
    });
    fetch.mockClear();
    await vi.advanceTimersByTimeAsync(60000);
    expect(routes()).toEqual([]);
  },
);

it("shares a slow main-process session check across timer ticks and renderer checks", async () => {
  const { controllers, fetch, routes, call } = await streamingIdentity();
  controllers[0].close();
  fetch.mockResolvedValueOnce(new Response(null, { status: 404 }));
  await vi.advanceTimersByTimeAsync(1000);
  fetch.mockClear();
  let finish!: (response: Response) => void;
  fetch.mockResolvedValueOnce(Response.json({})).mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  await vi.advanceTimersByTimeAsync(14000);
  const checks = [call("session", { background: true }), call("session")];
  await vi.advanceTimersByTimeAsync(30000);
  finish(Response.json(sessionSummary));
  expect(await Promise.all(checks)).toEqual([sessionSummary, sessionSummary]);
  expect(routes()).toEqual(["/v1/devices/register", "/v1/session"]);
});

it.each(["shutdown", "logout"])(
  "removes the main heartbeat on %s",
  async (action) => {
    const { call, identity, fetch, routes, active } = await streamingIdentity();
    if (action === "shutdown") await identity.shutdown();
    else await call("logout");
    expect(vi.getTimerCount()).toBe(0);
    fetch.mockClear();
    active.set("job", {});
    await vi.advanceTimersByTimeAsync(60000);
    expect(routes()).toEqual([]);
  },
);

it("refreshes the cached JWT on a server reconnect and locks all windows if renewal is rejected", async () => {
  const { emit, fetch, routes, send, identity } = await streamingIdentity();
  await emit("reconnect", { reason: "token_refresh" });
  expect(routes()).toEqual(["/api/auth/token", "/v1/events/stream"]);
  await emit("ready");
  fetch.mockResolvedValueOnce(
    Response.json({ error: { message: "会话已过期" } }, { status: 401 }),
  );
  await emit("reconnect", { reason: "token_refresh" });
  expect(send).toHaveBeenCalledWith("identity:expired", "会话已过期");
  await expect(identity.previewIdentity()).rejects.toMatchObject({
    status: 401,
  });
});

it("conditionally revalidates workspace and unfiltered library JSON and discards both caches on logout", async () => {
  const { handler, event, identity, fetch, logs } = desktopIdentity();
  let account = "first";
  let issued304 = 0;
  fetch.mockImplementation(async (url: string, init: RequestInit) => {
    const route = new URL(url).pathname;
    if (route === "/api/auth/token") return Response.json({ token: "jwt" });
    if (route === "/api/auth/sign-in/email")
      return Response.json({}, { headers: { "set-auth-token": "next" } });
    if (["/api/session", "/v1/session"].includes(route))
      return Response.json({ userId: account });
    if (["/v1/workspace", "/v1/library/list"].includes(route)) {
      const filtered = JSON.parse(String(init.body ?? "{}")).filter;
      const etag = '"' + account + route + '"';
      const validator = new Headers(init.headers).get("If-None-Match");
      expect(init.method).toBe(route.endsWith("list") ? "POST" : "GET");
      if (validator) {
        expect(filtered).toBeFalsy();
        expect(validator).toBe(etag);
        issued304++;
        return new Response(null, { status: 304 });
      }
      return Response.json(
        { items: [filtered || account] },
        { headers: { ETag: etag } },
      );
    }
    return Response.json({});
  });
  await identity.previewIdentity();
  for (const route of ["/v1/workspace", "/v1/library/list"]) {
    (await identity.businessRequest(route)).items.push("mutation");
    if (route.endsWith("list"))
      expect(
        await identity.businessRequest(route, { filter: "filtered" }),
      ).toEqual({ items: ["filtered"] });
    const read = () =>
      identity.businessRequest(route, route.endsWith("list") ? {} : undefined);
    (await read()).items.pop();
    expect(await read()).toEqual({ items: ["first"] });
  }
  expect(issued304).toBe(4);
  expect(logs).toHaveBeenCalledWith(
    "first",
    expect.objectContaining({ status: 304, code: "ok" }),
  );
  // Hold a validated response in flight across the account switch.
  let finish!: (response: Response) => void;
  let started!: () => void;
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  fetch.mockImplementationOnce(
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
        started();
      }),
  );
  const lateResponse = identity.businessRequest("/v1/workspace");
  await requested;
  await handler(event, "logout");
  account = "second";
  await handler(event, "login", [{ email: "test", password: "password" }]);
  finish(new Response(null, { status: 304 }));
  await expect(lateResponse).rejects.toThrow("请重新登录");
  for (const route of ["/v1/workspace", "/v1/library/list"])
    expect(await identity.businessRequest(route)).toEqual({
      items: ["second"],
    });
  expect(issued304).toBe(4);
});
