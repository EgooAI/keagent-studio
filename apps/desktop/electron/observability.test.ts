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
