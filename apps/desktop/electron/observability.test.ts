import { expect, it, onTestFinished, vi } from "vitest";
import { createRequire } from "node:module";
import fs, { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
const { DesktopObservability, projectTasks, failureKind } = createRequire(
  import.meta.url,
)("./observability.cjs");

function bufferedDiagnostics(flushDelayMs = 60_000) {
  const root = mkdtempSync(path.join(tmpdir(), "keagent-buffer-"));
  const dir = path.join(root, "alice", "diagnostics");
  const recentFile = path.join(dir, "recent.jsonl");
  const operations = path.join(dir, "operations");
  const send = vi.fn(
    async (
      _route: string,
      snapshot: { id: string; entries: { action: string }[] },
    ) => ({
      id: snapshot.id,
    }),
  );
  const clients: InstanceType<typeof DesktopObservability>[] = [];
  const create = () => {
    const client = new DesktopObservability(
      { directory: (s: string) => path.join(root, s), owner: (s: string) => s },
      () => "alice",
      send,
      () => "test",
      { flushDelayMs },
    );
    clients.push(client);
    return client;
  };
  onTestFinished(async () => {
    try {
      for (const client of clients) await client.shutdown();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
  const client = create();
  const now = Date.now();
  const log = (action: string, code = "ok", kind = "desktop") =>
    client.log("alice", {
      at: new Date(now).toISOString(),
      kind,
      stage: "session",
      code,
      action,
    });
  const rows = (file: string) =>
    fs
      .readFileSync(file, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
  const historyRows = () =>
    fs
      .readdirSync(operations)
      .sort()
      .flatMap((name) => rows(path.join(operations, name)));
  return {
    client,
    create,
    log,
    now,
    send,
    rows,
    historyRows,
    recentFile,
    operations,
  };
}

function expectNoSyncFs(action: () => void) {
  const names = Object.keys(fs).filter(
    (name): name is Extract<keyof typeof fs, `${string}Sync`> =>
      name.endsWith("Sync") &&
      typeof fs[name as keyof typeof fs] === "function",
  );
  const spies = names.map((name) => vi.spyOn(fs, name));
  try {
    action();
    expect(names.filter((_, i) => spies[i].mock.calls.length)).toEqual([]);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

it.each(["recent", "history", "stats", "upload"])(
  "keeps log() in memory and exposes the pending batch to %s",
  async (reader) => {
    const { client, log, now, send, rows, recentFile, historyRows } =
      bufferedDiagnostics();
    expectNoSyncFs(() => {
      log("first");
      log("second");
    });
    expect(fs.existsSync(recentFile)).toBe(false);
    let entries;
    if (reader === "stats") {
      expect(client.stats("alice").usedBytes).toBe(
        fs.statSync(recentFile).size,
      );
      entries = historyRows();
    } else if (reader === "upload") {
      await client.upload("alice", now);
      entries = send.mock.calls[0][1].entries;
    } else if (reader === "history") {
      entries = await client.history("alice", now - 1000, now);
    } else {
      entries = client.recent("alice", now);
    }
    expect(entries.map((r: { action: string }) => r.action)).toEqual([
      "first",
      "second",
    ]);
    expect(rows(recentFile)).toEqual(historyRows());
  },
);

it.each([
  { count: 3, delay: 15, width: 1 },
  { count: 500, delay: 60_000, width: 1 },
  { count: 1, delay: 60_000, width: 256 * 1024 },
])(
  "automatically persists logs across restart (count $count, width $width)",
  async ({ count, delay, width }) => {
    const { create, log, now, recentFile, historyRows } =
      bufferedDiagnostics(delay);
    const actions = Array.from({ length: count }, (_, i) =>
      String(i).padEnd(width),
    );
    expectNoSyncFs(() => actions.forEach((action) => log(action)));
    // Observe the files directly so no read barrier can cause the flush.
    await vi.waitFor(() => expect(historyRows()).toHaveLength(count));
    const restarted = create();
    const recent = restarted.recent("alice", now);
    expect(recent.map((r: { action: string }) => r.action)).toEqual(actions);
    expect(fs.statSync(recentFile).size).toBeGreaterThan(0);
    expect(await restarted.history("alice", now - 1000, now)).toEqual(recent);
  },
);

// Hold delivery of the append completion after the actual bytes are visible.
function pauseAppend(match: (file: string) => boolean) {
  let entered!: () => void;
  let resume!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const append = fs.promises.appendFile.bind(fs.promises);
  const spy = vi
    .spyOn(fs.promises, "appendFile")
    .mockImplementation(async (...args) => {
      await append(...args);
      if (match(String(args[0]))) {
        entered();
        await gate;
      }
    });
  return {
    started,
    release() {
      spy.mockRestore();
      resume();
    },
  };
}

it("includes in-flight bytes before the first history file exists", async () => {
  const { client, log, now, operations } = bufferedDiagnostics();
  log("claimed");
  const writing = client.flushDiskAsync("alice");
  log("pending");
  const entries = client.recent("alice", now);
  const usedBytes = Buffer.byteLength(
    entries.map((entry: unknown) => JSON.stringify(entry) + "\n").join(""),
  );
  expect(client.stats("alice")).toMatchObject({ usedBytes, fileCount: 1 });
  expect(fs.readdirSync(operations)).toEqual([]);
  await writing;
  expect(client.stats("alice")).toMatchObject({ usedBytes, fileCount: 1 });
});

it("persists a complete incident synchronously while the recent append is in flight", async () => {
  const { create, client, log, now, historyRows, rows, recentFile } =
    bufferedDiagnostics();
  log("on disk");
  client.flushDiskSync("alice");
  const gate = pauseAppend((file) => file === recentFile);
  log("in flight");
  const writing = client.flushDiskAsync("alice");
  expect(client.buffer("alice").inflightRecent).toHaveLength(1);
  expect(client.buffer("alice").pendingRecent).toHaveLength(0);
  let incident;
  try {
    await gate.started;
    log("pending");
    const id = log("trigger", "failed");
    incident = create().incidentDetail("alice", id);
    expect(incident.entries.map((r: { action: string }) => r.action)).toEqual([
      "on disk",
      "in flight",
      "pending",
      "trigger",
    ]);
    expect(incident.triggerEventId).toBe(incident.entries.at(-1).eventId);
    expect(client.recent("alice", now)).toEqual(incident.entries);
    expect(rows(recentFile)).toEqual(incident.entries.slice(0, 2));
    expect(historyRows()).toEqual(incident.entries.slice(0, 1));
  } finally {
    gate.release();
  }
  await writing;
  expect(rows(recentFile)).toEqual(incident.entries);
  expect(historyRows()).toEqual(incident.entries);
  expect(create().recent("alice", now)).toEqual(incident.entries);
});

it("counts a visible but unacknowledged history append once and waits for pending rows before history and upload", async () => {
  const { client, log, now, send, operations, recentFile, historyRows, rows } =
    bufferedDiagnostics();
  const gate = pauseAppend((file) => path.dirname(file) === operations);
  log("first");
  const writing = client.flushDiskAsync("alice");
  let reading, uploading, recent;
  try {
    await gate.started;
    log("second");
    reading = client.history("alice", now - 1000, now);
    uploading = client.upload("alice", now);
    recent = client.recent("alice", now);
    const bytes = Buffer.byteLength(
      recent.map((row: unknown) => JSON.stringify(row) + "\n").join(""),
    );
    expect(recent.map((row: { action: string }) => row.action)).toEqual([
      "first",
      "second",
    ]);
    expect(historyRows()).toEqual(recent.slice(0, 1));
    expect(client.stats("alice")).toMatchObject({
      usedBytes: bytes,
      fileCount: 1,
    });
    client.log("bob", { ...recent[0], action: "other owner" });
    expect(client.stats("bob").fileCount).toBe(1);
    await Promise.resolve();
    expect(send).not.toHaveBeenCalled();
  } finally {
    gate.release();
  }
  await writing;
  expect(await reading).toEqual(recent);
  await uploading;
  expect(send.mock.calls[0][1].entries).toEqual(recent);
  expect(rows(recentFile)).toEqual(recent);
  expect(historyRows()).toEqual(recent);
  expect(client.stats("alice").usedBytes).toBe(fs.statSync(recentFile).size);
});

it("drains multiple owners and one poll summary on shutdown during an asynchronous flush", async () => {
  const { client, create, log, now, historyRows, rows, recentFile } =
    bufferedDiagnostics();
  log("before");
  log("session", "ok", "request");
  const writing = client.flushDiskAsync();
  await Promise.resolve();
  log("session", "ok", "request");
  log("after");
  client.log("bob", {
    kind: "desktop",
    at: new Date(now).toISOString(),
    code: "ok",
  });
  client.wake("alice", 60_000);
  await client.shutdown();
  await writing;
  expect(client.timers.size).toBe(0);
  expect(client.diskTimer).toBeNull();
  expect(client.polls.size).toBe(0);
  for (const buffer of client.buffers.values()) {
    expect(buffer).toMatchObject({
      pendingRecent: [],
      pendingHistory: [],
      inflightRecent: [],
      inflightHistory: [],
      flushing: null,
    });
  }
  const restarted = create();
  expect(restarted.recent("bob", now)).toHaveLength(1);
  const recent = rows(recentFile);
  expect(recent.map((r) => r.action)).toEqual([
    "before",
    "session",
    "session",
    "after",
  ]);
  expect(historyRows()).toEqual([
    recent[0],
    recent[3],
    expect.objectContaining({ action: "poll_summary", count: 2 }),
  ]);
  expect(await restarted.history("alice", now - 1000, now)).toEqual(
    historyRows(),
  );
});

it("retries a transient write failure while draining the last poll on shutdown", async () => {
  const { client, log, rows, recentFile, historyRows } = bufferedDiagnostics();
  log("session", "ok", "request");
  const spy = vi
    .spyOn(fs.promises, "appendFile")
    .mockRejectedValueOnce(new Error("temporary I/O failure"));
  try {
    await client.shutdown();
  } finally {
    spy.mockRestore();
  }
  expect(rows(recentFile)).toHaveLength(1);
  expect(historyRows()).toEqual([
    expect.objectContaining({ action: "poll_summary", count: 1 }),
  ]);
  expect(client.diskTimer).toBeNull();
});
it("retries only uncommitted history after a partial batch failure", async () => {
  const { client, log, historyRows, rows, recentFile, operations } =
    bufferedDiagnostics();
  fs.mkdirSync(path.dirname(operations), { recursive: true });
  fs.writeFileSync(operations, "blocked");
  log("first");
  await expect(client.flushDiskAsync()).rejects.toThrow();
  expect(rows(recentFile)).toHaveLength(1);
  fs.unlinkSync(operations);
  log("second");
  client.flushDiskSync();
  expect(historyRows()).toEqual(rows(recentFile));
  expect(historyRows().map((row) => row.action)).toEqual(["first", "second"]);
});

it.each(["sync", "async"])(
  "recovers cached directories removed before a %s flush",
  async (mode) => {
    const { client, log, historyRows, recentFile, rows } =
      bufferedDiagnostics();
    log("old");
    await client.flushDiskAsync();
    rmSync(path.dirname(recentFile), { recursive: true });
    log("new");
    if (mode === "sync") client.flushDiskSync();
    else await client.flushDiskAsync();
    expect(rows(recentFile).map((entry) => entry.action)).toEqual(["new"]);
    expect(historyRows()).toEqual(rows(recentFile));
  },
);

it.each(["sync", "async"])(
  "rolls back a short history append before a %s retry",
  async (mode) => {
    const { client, log, historyRows, operations, recentFile, rows } =
      bufferedDiagnostics();
    log("committed");
    client.flushDiskSync();
    const append = fs.promises.appendFile.bind(fs.promises);
    const spy = vi
      .spyOn(fs.promises, "appendFile")
      .mockImplementation(async (...args) => {
        if (path.dirname(String(args[0])) === operations) {
          await append(
            args[0],
            String(args[1]).split("\n")[0] + "\n{",
            args[2],
          );
          throw new Error("short write");
        }
        await append(...args);
      });
    try {
      log("retry first");
      log("retry second");
      await expect(client.flushDiskAsync()).rejects.toThrow("short write");
    } finally {
      spy.mockRestore();
    }
    log("after");
    if (mode === "sync") client.flushDiskSync();
    else await client.flushDiskAsync();
    expect(historyRows().map((entry) => entry.action)).toEqual([
      "committed",
      "retry first",
      "retry second",
      "after",
    ]);
    expect(historyRows()).toEqual(rows(recentFile));
  },
);

it.each(["sync", "async"])(
  "compacts recent logs and enforces history retention, quota, day and size boundaries on %s flush",
  async (mode) => {
    const { client, log, now, operations, recentFile, rows } =
      bufferedDiagnostics();
    fs.mkdirSync(operations, { recursive: true });
    const day = 86400000;
    const midnight = Math.floor(now / day) * day;
    const legacy = {
      at: new Date(midnight - 2).toISOString(),
      code: "ok",
      action: "legacy",
    };
    const expired = {
      ...legacy,
      at: new Date(midnight - 300_002).toISOString(),
    };
    fs.writeFileSync(
      recentFile,
      (
        JSON.stringify(expired) +
        "\n" +
        (JSON.stringify(legacy) + "\n").repeat(1600)
      ).padEnd(1024 * 1024 + (mode === "sync" ? -2 : 1)) + "\n",
    );
    const seed = (timestamp: number, bytes: number) => {
      const file = path.join(operations, timestamp + ".jsonl");
      fs.writeFileSync(file, "");
      fs.truncateSync(file, bytes);
      return file;
    };
    const old = seed(midnight - 8 * day, 1);
    const overQuota = seed(midnight - 3 * day, 512 * 1024);
    const kept = seed(midnight - 2 * day, 31.5 * 1024 * 1024);
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(midnight - 1);
      log("previous day");
      clock.mockReturnValue(midnight);
      log("new day");
      for (const char of ["a", "b", "c"]) {
        log(char.repeat(180 * 1024));
        if (mode === "sync") client.flushDiskSync();
      }
    } finally {
      clock.mockRestore();
    }
    await client.flushDiskAsync();
    const recent = rows(recentFile);
    expect(recent.slice(0, 1500)).toEqual(Array(1500).fill(legacy));
    expect(recent).toHaveLength(1505);
    expect(fs.statSync(recentFile).size).toBeLessThan(1024 * 1024);
    expect(fs.existsSync(old)).toBe(false);
    expect(fs.existsSync(overQuota)).toBe(false);
    expect(fs.existsSync(kept)).toBe(false); // A later rotation needs space for the new day.
    const chunks = fs
      .readdirSync(operations)
      .sort()
      .map((name) => {
        const file = path.join(operations, name);
        expect(fs.statSync(file).size).toBeLessThanOrEqual(512 * 1024);
        return rows(file);
      });
    expect(chunks.map((chunk) => chunk.length)).toEqual([1, 3, 1]);
    expect(chunks.flat()).toEqual(recent.slice(1500));
  },
);
it("pins the five-minute snapshot to the click, isolates accounts and retries identical bytes after restart", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "keagent-diagnostics-"));
  const end = Date.now();
  let current = "alice";
  const workflow = {
    directory: (owner: string) => path.join(root, owner),
    owner: (id: string) => id,
  };
  const attempts: string[] = [];
  const send = vi.fn(async (_route: string, snapshot: { id: string }) => {
    attempts.push(JSON.stringify(snapshot));
    if (attempts.length === 1) throw Error("offline");
    return { id: snapshot.id };
  });
  const create = () =>
    new DesktopObservability(
      workflow,
      () => current,
      send,
      () => "0.1.0",
    );
  try {
    const client = create();
    for (const [owner, delta] of [
      ["alice", -300001],
      ["alice", -300000],
      ["alice", 0],
      ["alice", 1],
      ["bob", -4],
    ] as const)
      client.log(owner, {
        kind: "request",
        stage: "script",
        code: "ok",
        at: new Date(end + delta).toISOString(),
        requestId: randomUUID(),
      });
    await expect(client.upload("alice", end)).rejects.toThrow("offline");
    const snapshot = JSON.parse(attempts[0]);
    expect(
      snapshot.entries.map((r: { at: string }) => Date.parse(r.at) - end),
    ).toEqual([-300000, 0]);
    await client.shutdown();
    const restarted = create();
    current = "bob";
    expect(restarted.pending("bob")).toBeNull();
    current = "alice";
    const [a, b] = await Promise.all([
      restarted.upload("alice", end + 1000),
      restarted.upload("alice", end + 1100),
    ]);
    expect(a.id).toBe(b.id);
    expect(attempts).toEqual([attempts[0], attempts[0]]);
    expect(restarted.pending("alice")).toBeNull();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it("preserves the first failure across restart, a late report, other faults and separate upload retries", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "keagent-incident-"));
  const end = Date.now() - 11 * 60_000,
    op = randomUUID();
  const sent: {
    id: string;
    windowEnd: string;
    incident?: boolean;
    entries: { code: string }[];
  }[] = [];
  let offline = true;
  const create = () =>
    new DesktopObservability(
      { directory: (s: string) => path.join(root, s), owner: (s: string) => s },
      () => "alice",
      async (_route: string, snapshot: (typeof sent)[number]) => {
        sent.push(snapshot);
        if (offline) throw Error("offline");
        return { id: snapshot.id };
      },
      () => "0.1.10",
    );
  try {
    const client = create();
    const log = (at: number, code: string, operationId = op) =>
      client.log("alice", {
        at: new Date(at).toISOString(),
        kind: "desktop",
        stage: "opening",
        action: "opening_probe",
        operationId,
        code,
      });
    log(end - 300001, "ok");
    log(end - 200, "ok");
    const id = log(end, "media_format");
    expect(id).toBeTruthy();
    expect(log(end + 100, "failed")).toBe(id);
    const other = log(end + 200, "failed", randomUUID());
    expect(other).not.toBe(id);
    expect(create().incidents("bob")).toEqual([]);
    await expect(client.upload("bob", Date.now(), id)).rejects.toThrow();
    await expect(client.upload("alice", Date.now())).rejects.toThrow("offline");
    await expect(client.upload("alice", Date.now(), id)).rejects.toThrow(
      "offline",
    );
    offline = false;
    const restarted = create();
    await Promise.all([
      restarted.upload("alice", Date.now(), id),
      restarted.upload("alice", Date.now(), id),
    ]);
    expect(sent[1]).toEqual(sent[2]);
    expect(sent[2]).toMatchObject({
      id,
      incident: true,
      windowEnd: new Date(end).toISOString(),
      entries: [{ code: "ok" }, { code: "media_format" }],
    });
    expect(
      restarted.incidents("alice").map((r: { id: string }) => r.id),
    ).toEqual([other]);
    expect(restarted.pending("alice").id).toBe(sent[0].id);
    await restarted.upload("alice", Date.now());
    expect(sent[3]).toEqual(sent[0]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it("scopes media probe evidence to known codecs and retains tool exit codes without file paths", async () => {
  const { openingContext, openingStep, mediaEvidence } = createRequire(
    import.meta.url,
  )("./observability.cjs");
  const record = vi.fn();
  await openingContext.run({ operationId: randomUUID(), record }, async () => {
    await openingStep(
      "opening_probe",
      async () => ({
        streams: [
          { codec_type: "video", codec_name: "private-path" },
          { codec_type: "audio", codec_name: "aac" },
        ],
      }),
      mediaEvidence,
    );
    await expect(
      openingStep("opening_transcode", async () => {
        throw Object.assign(Error("private-path"), { code: 17 });
      }),
    ).rejects.toThrow();
  });
  expect(record.mock.calls[0][0]).toEqual({
    action: "opening_probe",
    code: "running",
  });
  expect(record.mock.calls[1][0]).toMatchObject({
    action: "opening_probe",
    videoCodec: "other",
    audioCodec: "aac",
  });
  expect(record.mock.calls[2][0]).toEqual({
    action: "opening_transcode",
    code: "running",
  });
  expect(record.mock.calls[3][0]).toMatchObject({
    action: "opening_transcode",
    code: "transcode",
    exitCode: 17,
  });
  expect(JSON.stringify(record.mock.calls)).not.toContain("private-path");
});
it("keeps one logical task through retry, first failure, archive failure and archive retry", () => {
  const taskId = randomUUID(),
    jobId = randomUUID(),
    createdAt = new Date().toISOString();
  const item = {
    id: taskId,
    jobId,
    createdAt,
    phase: "failed",
    error: "unsupported codec C:\\private\\example.mp4",
  };
  const job = { id: jobId, createdAt, status: "failed", stage: "render" };
  const state = {
    production: { items: [item] },
    jobs: [job],
    runtimeReports: {} as Record<
      string,
      {
        revision: number;
        state: string;
        firstFailure: string;
        failure: string;
        archive: string;
      }
    >,
  };
  const emit = vi.fn();
  const project = () => projectTasks(state, emit);
  project();
  project();
  expect(state.runtimeReports[taskId]).toMatchObject({
    revision: 1,
    firstFailure: "media_format",
    state: "failed",
  });
  item.phase = "queued";
  item.error = "";
  project();
  job.status = "succeeded";
  item.phase = "archiveFailed";
  project();
  expect(state.runtimeReports[taskId]).toMatchObject({
    state: "succeeded",
    archive: "failed",
    firstFailure: "media_format",
    failure: "archive",
  });
  item.phase = "archived";
  project();
  expect(Object.keys(state.runtimeReports)).toEqual([taskId]);
  expect(state.runtimeReports[taskId].failure).toBe("");
  expect(JSON.stringify(emit.mock.calls)).not.toContain("private");
  expect(failureKind({ code: "PROVIDER_TIMEOUT" }, "script")).toBe(
    "ai_timeout",
  );
  expect(failureKind(new Error("FFmpeg 退出"), "render")).toBe("transcode");
});
it("keeps a newer unacknowledged transition when an older batch returns", async () => {
  const id = randomUUID(),
    state = { runtimeReports: { [id]: { taskId: id, revision: 1, ack: 0 } } };
  let done!: () => void;
  const monitor = new DesktopObservability(
    { store: () => state, owner: (s: string) => s, persist: () => {} },
    () => "alice",
    () =>
      new Promise<void>((r) => {
        done = r;
      }),
    () => "0.1.0",
  );
  const flushing = monitor.flush("alice");
  state.runtimeReports[id].revision = 2;
  done();
  await flushing;
  expect(state.runtimeReports[id].ack).toBe(0);
  for (const timer of monitor.timers.values()) clearTimeout(timer);
});

it("retains the launch error, successful status write and UI error in the same immutable Beike incident", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "beike-report-")),
    operationId = randomUUID();
  const sent: any[] = [];
  const create = () =>
    new DesktopObservability(
      { directory: (s: string) => path.join(root, s), owner: (s: string) => s },
      () => "a",
      async (_: string, r: any) => {
        sent.push(r);
        if (sent.length === 1) throw Error("offline");
        return { id: r.id };
      },
      () => "0.1.11",
    );
  try {
    const client = create(),
      start = Date.now() - 5000;
    for (let i = 0; i < 369; i++)
      client.log("a", {
        at: new Date(start + i).toISOString(),
        kind: "request",
        stage: "session",
        code: "ok",
        status: 200,
      });
    const log = (n: number, action: string, code: string, detail?: string) =>
      client.log("a", {
        at: new Date(start + n).toISOString(),
        kind: "desktop",
        stage: "beike",
        action,
        code,
        detail,
        operationId,
      });
    log(400, "beikeBrowser.login", "running");
    const id = log(410, "beike_binary", "failed", "ENOENT");
    log(415, "beike_save", "ok");
    log(420, "beike_feedback", "failed");
    await expect(client.upload("a", Date.now(), id)).rejects.toThrow("offline");
    log(430, "beike_save", "ok");
    await create().upload("a", Date.now(), id);
    expect(sent[0]).toEqual(sent[1]);
    expect(sent[0].entries.map((r: any) => r.action)).toEqual([
      "beikeBrowser.login",
      "beike_binary",
      "beike_save",
      "beike_feedback",
    ]);
    expect(sent[0].triggerAt).toBe(new Date(start + 410).toISOString());
    const choice = { start, end: Date.now(), operationId };
    const login = {
      at: new Date(start - 1000).toISOString(),
      action: "auth_login",
      kind: "desktop",
      stage: "session",
      code: "running",
    };
    const selected = await client.selection("a", Date.now(), choice, [login]);
    expect(selected.selectedOperationId).toBe(operationId);
    expect(selected.entries).toContainEqual(login);
    expect(
      (await client.selection("a", Date.now(), choice)).entries,
    ).not.toContainEqual(login);
    expect(
      (
        await client.selection("a", Date.now(), {
          start,
          end: Date.now(),
          operationId,
        })
      ).entries.length,
    ).toBe(5);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("lists logs by operations and events with filtering, details, stats, pending discard, and upload history", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "keagent-log-list-"));
  const now = Date.now();
  const opFail = randomUUID();
  const opOk = randomUUID();
  let shouldFailUpload = true;
  const create = () =>
    new DesktopObservability(
      { directory: (s: string) => path.join(root, s), owner: (s: string) => s },
      () => "alice",
      async (_route: string, snapshot: { id: string; entries: unknown[] }) => {
        if (shouldFailUpload) throw Error("network down");
        return { id: snapshot.id, entries: snapshot.entries.length };
      },
      () => "0.1.12",
    );
  try {
    const client = create();
    for (let i = 0; i < 6; i++) {
      client.log("alice", {
        at: new Date(now - 90_000 + i * 100).toISOString(),
        kind: "request",
        stage: "session",
        code: "ok",
        status: 200,
      });
    }
    client.log("alice", {
      at: new Date(now - 60_000).toISOString(),
      kind: "desktop",
      stage: "beike",
      action: "beikeBrowser.login",
      code: "running",
      operationId: opFail,
    });
    const incidentId = client.log("alice", {
      at: new Date(now - 58_000).toISOString(),
      kind: "desktop",
      stage: "beike",
      action: "beike_launch",
      code: "failed",
      detail: "browser_exited",
      exitCode: 1,
      operationId: opFail,
    });
    client.log("alice", {
      at: new Date(now - 30_000).toISOString(),
      kind: "desktop",
      stage: "production",
      action: "panorama.factory-create",
      code: "ok",
      durationMs: 420,
      operationId: opOk,
    });
    client.log("bob", {
      at: new Date(now - 20_000).toISOString(),
      kind: "desktop",
      stage: "beike",
      action: "beikeBrowser.check",
      code: "failed",
      detail: "EACCES",
      operationId: randomUUID(),
    });

    const ops = await client.listLogs("alice", {
      mode: "operations",
      start: now - 3600_000,
      end: now,
    });
    expect(ops.hiddenPolls).toBe(6);
    expect(ops.total).toBe(2);
    expect(ops.failedCount).toBe(1);
    expect(
      ops.items.map((r: { operationId: string }) => r.operationId),
    ).toEqual([opOk, opFail]);
    expect(ops.items[1]).toMatchObject({
      action: "beikeBrowser.login",
      failedAction: "beike_launch",
      outcome: "failed",
      detail: "browser_exited",
      eventCount: 2,
      hasFailure: true,
    });

    const onlyFailed = await client.listLogs("alice", {
      mode: "operations",
      status: "failed",
      stages: ["beike"],
      keyword: "登录贝壳",
    });
    expect(onlyFailed.total).toBe(1);
    expect(onlyFailed.items[0].operationId).toBe(opFail);

    const events = await client.listLogs("alice", {
      mode: "events",
      includePolls: false,
      page: 1,
      pageSize: 2,
    });
    expect(events.total).toBe(3);
    expect(events.items.length).toBe(2);
    expect(events.items[0].action).toBe("panorama.factory-create");

    const opDetail = await client.operationDetail("alice", {
      operationId: opFail,
    });
    expect(opDetail.entries).toHaveLength(2);
    expect(opDetail.entries[1].detail).toBe("browser_exited");

    const incDetail = client.incidentDetail("alice", incidentId);
    expect(incDetail.incident).toBe(true);
    expect(incDetail.entries.at(-1).detail).toBe("browser_exited");
    expect(() => client.incidentDetail("bob", incidentId)).toThrow();

    await expect(
      client.upload("alice", now, undefined, {
        start: now - 120_000,
        end: now,
      }),
    ).rejects.toThrow("network down");
    const pendingStats = client.stats("alice");
    expect(pendingStats.usedBytes).toBeGreaterThan(0);
    expect(pendingStats.incidentCount).toBe(1);
    expect(pendingStats.pending).toMatchObject({
      kind: "window",
    });

    expect(client.discardPending("alice")).toBe(true);
    expect(client.pending("alice")).toBeNull();
    expect(client.stats("alice").pending).toBeNull();

    shouldFailUpload = false;
    const receipt = await client.upload("alice", now, incidentId);
    const uploads = client.uploadHistory("alice");
    expect(uploads).toHaveLength(1);
    expect(uploads[0]).toMatchObject({
      id: receipt.id,
      kind: "incident",
      action: "beikeBrowser.login",
      outcome: "failed",
    });
    expect(client.uploadHistory("bob")).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
