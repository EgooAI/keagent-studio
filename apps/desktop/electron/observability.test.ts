import { expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
const { DesktopObservability, projectTasks, failureKind } = createRequire(
  import.meta.url,
)("./observability.cjs");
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
