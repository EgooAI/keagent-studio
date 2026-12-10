import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import type { DouyinPublishRecord } from "@keagent/shared-types";
import { PublishingError } from "./core";
import { PublishQueue, PublishLimitWait, nextMessageTime } from "./queue";

vi.mock("electron", () => ({ dialog: {}, nativeImage: {} }));
const identity = { userId: "owner-a", deviceId: "device-a", generation: 1 };
const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    expect(path.dirname(root)).toBe(os.tmpdir());
    expect(path.basename(root)).toMatch(/^publish-queue-test-/);
    fs.rmSync(root, { recursive: true });
  }
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "publish-queue-test-"));
  roots.push(root);
  const entries = ["a", "b"].map((value) => ({
    artifactId: value.repeat(32),
    expectedReviewRevision: 2,
    title: "发布 " + value,
    description: "已验收文案",
  }));
  const input = {
    requestKey: randomUUID(),
    accountId: "c".repeat(32),
    entries,
  };
  const record = (
    artifactId: string,
    state: DouyinPublishRecord["state"],
  ): DouyinPublishRecord => ({
    ...identity,
    ownerId: identity.userId,
    artifactId,
    id: artifactId,
    state,
    progress: 100,
    requestKey: randomUUID(),
    handoffId: "d".repeat(32),
    accountId: input.accountId,
    title: "批量发布测试",
    description: "",
    hashtags: [],
    logs: [],
    createdAt: "",
    updatedAt: "",
  });
  const ports = {
    identity: async () => identity,
    directory: (scope: typeof identity) => path.join(root, scope.userId),
    changed: vi.fn(),
    record: vi.fn(async (id: string) => record(id, "unknown")),
    execute: vi.fn<ConstructorParameters<typeof PublishQueue>[0]["execute"]>(),
  };
  return { input, ports, record };
}

it("keeps an existing Douyin batch independent from a Channels batch for the same artifact", async () => {
  const { input, ports, record } = setup();
  ports.execute.mockImplementation(async (entry) =>
    record(entry.artifactId, "accepted"),
  );
  const queue = new PublishQueue(ports);
  const batch = { ...input, entries: input.entries.slice(0, 1) };
  queue.add(identity, batch);
  expect(queue.updateBusy).toBe(true);
  queue.add(identity, {
    ...batch,
    accountId: "d".repeat(32),
    requestKey: randomUUID(),
    platform: "channels",
  });
  expect(() =>
    queue.add(identity, { ...batch, requestKey: randomUUID() }),
  ).toThrow("已有排队任务");
  await vi.waitFor(() =>
    expect(
      queue
        .view(identity)
        .rows.map((row) => [row.platform ?? "douyin", row.state]),
    ).toEqual([
      ["channels", "accepted"],
      ["douyin", "accepted"],
    ]),
  );
  expect(queue.updateBusy).toBe(false);
});

it("excludes retired platform messages when reopening a saved queue", () => {
  const { ports } = setup();
  const directory = ports.directory(identity);
  fs.mkdirSync(directory);
  const old = {
    id: randomUUID(),
    kind: "message",
    platform: "xhs",
    state: "unknown",
  };
  const douyin = { id: randomUUID(), platform: "douyin", state: "accepted" };
  fs.writeFileSync(
    path.join(directory, "publish-queue.json"),
    JSON.stringify({
      paused: true,
      pausedForMessage: old.id,
      batches: {},
      entries: [old, douyin],
    }),
  );
  const queue = new PublishQueue(ports);
  expect(queue.view(identity).paused).toBe(false);
  expect(queue.view(identity).rows.map((row) => row.id)).toEqual([douyin.id]);
  expect(ports.execute).not.toHaveBeenCalled();
});

it("continues the other four videos after the second result is unknown, without replay", async () => {
  const { input, ports, record } = setup();
  for (const id of ["3", "4", "5"])
    input.entries.push({ ...input.entries[0], artifactId: id.repeat(32) });
  ports.execute.mockImplementation(async (entry, _, check, started) => {
    await check();
    started(record(entry.artifactId, "running"));
    return record(
      entry.artifactId,
      entry.artifactId === input.entries[1].artifactId ? "unknown" : "accepted",
    );
  });
  const queue = new PublishQueue(ports);
  queue.add(identity, input);
  queue.add(identity, input);
  await vi.waitFor(() => expect(queue.busy).toBe(false));
  expect(ports.execute.mock.calls.map(([entry]) => entry.artifactId)).toEqual(
    input.entries.map((e) => e.artifactId),
  );
  const unknown = queue.view(identity).rows.find((r) => r.state === "unknown")!;
  expect(queue.view(identity).paused).toBe(false);
  await queue.control(identity, "defer-review", unknown.id);
  expect(queue.row(identity, unknown.id)).toMatchObject({
    state: "unknown",
    reviewDeferred: true,
  });
  expect(() =>
    queue.add(identity, {
      ...input,
      requestKey: randomUUID(),
      entries: [input.entries[1]],
    }),
  ).toThrow("待核对");
  ports.record.mockImplementation(async (id) => record(id, "accepted"));
  await queue.refreshVideoResults(identity);
  expect(queue.row(identity, unknown.id)?.state).toBe("accepted");
  expect(ports.execute).toHaveBeenCalledTimes(5);
});

it.each(["accepted", "failed"] as const)(
  "refreshes a saved unknown video to %s without resuming or changing other tasks",
  async (state) => {
    const { input, ports, record } = setup();
    const folder = ports.directory(identity);
    fs.mkdirSync(folder);
    const id = input.entries[0].artifactId;
    const stale = {
      id: "old-job",
      artifactId: id,
      recordId: id,
      state: "unknown",
      errorCode: "PUBLISH_OUTCOME_UNKNOWN",
      errorMessage: "旧结果",
    };
    const others = [
      { id: "message", kind: "message", state: "unknown" },
      { ...stale, id: "other-attempt", recordId: "other" },
    ];
    fs.writeFileSync(
      path.join(folder, "publish-queue.json"),
      JSON.stringify({
        paused: true,
        batches: {},
        entries: [stale, ...others],
      }),
    );
    const queue = new PublishQueue(ports);
    ports.record.mockRejectedValue(new Error("offline"));
    await queue.refreshVideoResults(identity);
    expect(queue.row(identity, stale.id)?.state).toBe("unknown");
    const result = {
      ...record(id, state),
      resultSource: "manual" as const,
      errorCode:
        state === "accepted" ? undefined : "USER_CONFIRMED_NOT_PUBLISHED",
    };
    ports.record.mockImplementation(async (key) =>
      key === id ? result : record(key, "unknown"),
    );
    await queue.refreshVideoResults(identity);
    const restarted = new PublishQueue(ports);
    expect(restarted.row(identity, stale.id)).toMatchObject({
      state,
      resultSource: "manual",
      errorCode: result.errorCode,
      progress: 100,
      errorMessage: undefined,
    });
    for (const other of others)
      expect(restarted.row(identity, other.id)?.state).toBe("unknown");
    expect(restarted.view(identity).paused).toBe(true);
    expect(ports.execute).not.toHaveBeenCalled();
  },
);

it("persists a corrected Channels result even after a previous manual confirmation", async () => {
  const { input, ports, record } = setup();
  const batch = {
    ...input,
    platform: "channels" as const,
    entries: input.entries.slice(0, 1),
  };
  const accepted = {
    ...record(batch.entries[0].artifactId, "accepted"),
    platform: batch.platform,
    resultSource: "manual" as const,
  };
  ports.execute.mockImplementation(
    async (_entry, _identity, _check, started) => {
      started(accepted);
      return accepted;
    },
  );
  const queue = new PublishQueue(ports);
  queue.add(identity, batch);
  await vi.waitFor(() =>
    expect(queue.view(identity).rows[0].state).toBe("accepted"),
  );
  queue.applyVideoResult(identity, {
    ...accepted,
    state: "canceled",
    errorCode: "USER_CONFIRMED_SCHEDULE_CANCELED",
  });
  queue.applyVideoResult(identity, accepted);
  expect(new PublishQueue(ports).view(identity).rows[0]).toMatchObject({
    state: "canceled",
    resultSource: "manual",
  });
  expect(ports.execute).toHaveBeenCalledTimes(1);
});

it("keeps a recovered Channels submission pending manual verification", async () => {
  const { input, ports, record } = setup();
  const folder = ports.directory(identity);
  fs.mkdirSync(folder);
  const id = input.entries[0].artifactId;
  fs.writeFileSync(
    path.join(folder, "publish-queue.json"),
    JSON.stringify({
      paused: false,
      batches: {},
      entries: [
        {
          id: "crashed",
          platform: "channels",
          artifactId: id,
          recordId: id,
          state: "running",
        },
      ],
    }),
  );
  ports.record.mockResolvedValue({
    ...record(id, "unknown"),
    platform: "channels",
  });
  const restarted = new PublishQueue(ports);
  await expect(
    restarted.control(identity, "clear-interrupted", "crashed"),
  ).rejects.toMatchObject({ code: "QUEUE_CONFLICT" });
  expect(restarted.view(identity)).toMatchObject({
    paused: false,
    rows: [{ state: "unknown" }],
  });
  expect(ports.execute).not.toHaveBeenCalled();
});

it("recovers a persisted queue without replaying its interrupted item", async () => {
  const { input, ports } = setup();
  ports.execute.mockReturnValueOnce(new Promise(() => {}));
  const original = new PublishQueue(ports);
  original.add(identity, input);
  original.stop();
  const restarted = new PublishQueue(ports);
  expect(restarted.view(identity)).toMatchObject({
    paused: false,
    rows: [{ state: "interrupted" }, { state: "queued" }],
  });
  expect(restarted.view({ ...identity, userId: "owner-b" }).rows).toEqual([]);
  expect(() =>
    restarted.add(identity, { ...input, requestKey: randomUUID() }),
  ).toThrow("已有排队任务或待核对结果");
  const next = restarted.view(identity).rows[1];
  await restarted.control(identity, "cancel", next.id);
  expect(restarted.view(identity).rows.map((row) => row.state)).toEqual([
    "interrupted",
    "canceled",
  ]);
  expect(ports.execute).toHaveBeenCalledTimes(1);
});

it("serializes messages, direct publishing and batch publishing, including idempotent replay", async () => {
  const { input, ports, record } = setup();
  const order: string[] = [];
  let finishMessage!: () => void;
  const hold = new Promise<void>((resolve) => {
    finishMessage = resolve;
  });
  const queue = new PublishQueue({
    ...ports,
    sendMessage: async (_message, _identity, beforeSubmit) => {
      order.push("dm");
      await beforeSubmit();
      await hold;
    },
  });
  const message = {
    platform: "douyin" as const,
    accountId: input.accountId,
    profileUrl: "https://www.douyin.com/user/" + "a".repeat(24),
    recipientName: "收件人",
    text: "你好",
    requestKey: randomUUID(),
    source: { workId: "7".repeat(19), commentId: "c".repeat(32) },
  };
  const row = queue.enqueueMessage(identity, message);
  expect(queue.enqueueMessage(identity, message).id).toBe(row.id);
  expect(queue.row(identity, row.id)).not.toHaveProperty("message");
  ports.execute.mockImplementation(async (entry, _, check, started) => {
    await check();
    order.push(entry.direct ? "direct" : "batch");
    started(record(entry.artifactId, "running"));
    return record(entry.artifactId, "accepted");
  });
  await vi.waitFor(() =>
    expect(queue.row(identity, row.id)?.state).toBe("submitting"),
  );
  const video = {
    requestKey: randomUUID(),
    accountId: input.accountId,
    handoffId: "d".repeat(32),
    hashtags: [],
    title: "单条视频",
    description: "正文",
  };
  const artifactId = "e".repeat(32);
  const acknowledgement = { id: video.requestKey, state: "queued" };
  await expect(queue.direct(identity, video, artifactId)).resolves.toEqual(
    acknowledgement,
  );
  await expect(queue.direct(identity, video, artifactId)).resolves.toEqual(
    acknowledgement,
  );
  expect(queue.row(identity, video.requestKey)?.state).toBe("queued");
  queue.add(identity, input);
  expect(order).toEqual(["dm"]);
  finishMessage();
  await vi.waitFor(() =>
    expect(
      queue.view(identity).rows.every((row) => row.state === "accepted"),
    ).toBe(true),
  );
  expect(order).toEqual(["dm", "direct", "batch", "batch"]);
  expect(queue.row(identity, row.id)).toMatchObject({
    state: "accepted",
    checkedAt: expect.any(String),
    sourceWorkId: message.source.workId,
    sourceCommentId: message.source.commentId,
  });
});

it("keeps the conversation check result on an unverified message without resending", async () => {
  const { input, ports } = setup();
  const detail = "重新打开目标会话后仍未核实消息";
  const sendMessage = vi.fn<
    NonNullable<ConstructorParameters<typeof PublishQueue>[0]["sendMessage"]>
  >(async (_message, _identity, beforeSubmit, steps) => {
    steps.complete();
    steps.start("open_conversation");
    steps.complete();
    steps.start("fill_message");
    steps.complete();
    steps.start("trigger_send");
    await beforeSubmit();
    steps.complete();
    steps.start("verify_conversation");
    throw new PublishingError("DM_OUTCOME_UNKNOWN", detail);
  });
  const queue = new PublishQueue({ ...ports, sendMessage });
  const message = {
    platform: "douyin" as const,
    accountId: input.accountId,
    profileUrl: "https://www.douyin.com/user/recipient",
    recipientName: "用户",
    text: "你好",
    requestKey: randomUUID(),
    source: { workId: "123456", commentId: "b".repeat(32) },
  };
  queue.enqueueMessage(identity, message);
  await vi.waitFor(() => expect(queue.view(identity).paused).toBe(true));
  expect(queue.enqueueMessage(identity, message)).toMatchObject({
    state: "unknown",
    errorCode: "DM_OUTCOME_UNKNOWN",
    errorMessage: detail,
    messageSteps: [
      { step: "check_account", status: "completed" },
      { step: "open_conversation", status: "completed" },
      { step: "fill_message", status: "completed" },
      { step: "trigger_send", status: "completed" },
      {
        step: "verify_conversation",
        status: "failed",
        errorCode: "DM_OUTCOME_UNKNOWN",
        errorMessage: detail,
        durationMs: expect.any(Number),
      },
    ],
  });
  expect(sendMessage).toHaveBeenCalledTimes(1);
  // A different process only has the old queue row, which contains no message text.
  const recovered = new PublishQueue({
    ...ports,
    sendMessage,
    verifyMessage: async (scope, receipt, matches) => {
      expect(scope).toEqual(identity);
      expect(receipt).toMatchObject({
        accountId: message.accountId,
        workId: message.source.workId,
        commentId: message.source.commentId,
        submittedAt: expect.any(Number),
      });
      expect(matches(message.profileUrl, "不同内容")).toBe(false);
      expect(matches("https://www.douyin.com/user/another", message.text)).toBe(
        false,
      );
      return matches(message.profileUrl, message.text);
    },
  });
  expect(recovered.row(identity, message.requestKey)?.messageSteps).toEqual(
    queue.row(identity, message.requestKey)?.messageSteps,
  );
  await recovered.recoverMessageReceipt(identity);
  expect(recovered.view(identity)).toMatchObject({
    paused: false,
    rows: [
      {
        id: message.requestKey,
        state: "accepted",
        resultSource: "platform",
        checkedAt: expect.any(String),
        errorMessage: undefined,
        errorCode: undefined,
      },
    ],
  });
  expect(
    recovered.row(identity, message.requestKey)?.messageSteps?.at(-1),
  ).toMatchObject({ step: "recheck_conversation", status: "completed" });
  expect(sendMessage).toHaveBeenCalledTimes(1);
});

it("reads a legacy hash-only receipt once and preserves an unattributed pause", async () => {
  const { input, ports } = setup();
  const profile = "https://www.douyin.com/user/recipient";
  const submittedAt = Date.now() - 300_000;
  const signature = createHash("sha256")
    .update(JSON.stringify(["douyin", input.accountId, profile, "测试一下"]))
    .digest("hex");
  const taskId = randomUUID();
  const legacy = {
    paused: true,
    batches: {},
    entries: [
      {
        kind: "message",
        state: "unknown",
        signature,
        accountId: input.accountId,
        id: taskId,
        batchId: taskId,
        sourceWorkId: "1234567890",
        sourceCommentId: "b".repeat(32),
        submittedAt,
        errorCode: "DM_OUTCOME_UNKNOWN",
      },
    ],
  };
  const dir = ports.directory(identity);
  fs.mkdirSync(dir);
  fs.writeFileSync(
    path.join(dir, "publish-queue.json"),
    JSON.stringify(legacy),
  );
  const sendMessage = vi.fn(async () => {
    throw new Error("Unexpected send");
  });
  let resolve!: (text: string) => void;
  const firstRead = new Promise<string>((done) => (resolve = done));
  const verifyMessage = vi.fn<
    NonNullable<ConstructorParameters<typeof PublishQueue>[0]["verifyMessage"]>
  >(async (_scope, receipt, matches) => {
    expect(receipt.submittedAt).toBe(submittedAt);
    return matches(profile, await firstRead);
  });
  const queue = new PublishQueue({ ...ports, sendMessage, verifyMessage });
  const first = queue.recoverMessageReceipt(identity);
  await queue.recoverMessageReceipt(identity);
  resolve("此前发过的内容");
  await first;
  expect(verifyMessage).toHaveBeenCalledTimes(1);
  expect(queue.row(identity, taskId)?.state).toBe("unknown");
  const restarted = new PublishQueue({
    ...ports,
    sendMessage,
    verifyMessage: async (_i, _r, match) => match(profile, "测试一下"),
  });
  await restarted.recoverMessageReceipt(identity);
  expect(restarted.view(identity)).toMatchObject({
    paused: true,
    rows: [{ id: taskId, state: "accepted", resultSource: "platform" }],
  });
  expect(sendMessage).not.toHaveBeenCalled();
  expect(ports.execute).not.toHaveBeenCalled();
});

it.each([
  { status: "sent", state: "accepted", manualPause: false },
  { status: "failed", state: "failed", manualPause: false },
  { status: "sent", state: "accepted", manualPause: true },
] as const)(
  "handles manual confirmation $status with explicit pause $manualPause",
  async ({ status, state, manualPause }) => {
    const { input, ports } = setup();
    const first = {
      platform: "douyin" as const,
      accountId: input.accountId,
      profileUrl: "https://www.douyin.com/user/recipient",
      recipientName: "收件人",
      text: "原私信",
      requestKey: randomUUID(),
    };
    const next = {
      ...first,
      accountId: "e".repeat(32),
      requestKey: randomUUID(),
    };
    const sendMessage = vi.fn<
      NonNullable<ConstructorParameters<typeof PublishQueue>[0]["sendMessage"]>
    >(async (message, _scope, beforeSubmit) => {
      await beforeSubmit();
      if (message.requestKey === first.requestKey)
        throw new PublishingError("DM_OUTCOME_UNKNOWN", "会话中没有发送回执");
    });
    const queue = new PublishQueue({ ...ports, sendMessage });
    queue.enqueueMessage(identity, first);
    await vi.waitFor(() => expect(queue.view(identity).paused).toBe(true));
    await expect(
      queue.control(identity, "resume-message", undefined),
    ).rejects.toMatchObject({ code: "QUEUE_CONFLICT" });
    queue.enqueueMessage(identity, next);
    if (manualPause) await queue.control(identity, "pause", undefined);
    queue.confirmMessage(identity, first.requestKey, status);
    expect(queue.row(identity, first.requestKey)).toMatchObject({
      state,
      resultSource: "manual",
    });
    expect(queue.view(identity)).toMatchObject({
      paused: manualPause,
      messageResumeAvailable: manualPause,
    });
    if (manualPause) {
      expect(queue.row(identity, next.requestKey)?.state).toBe("queued");
    } else {
      await vi.waitFor(() =>
        expect(queue.row(identity, next.requestKey)?.state).toBe("accepted"),
      );
    }
    expect(
      sendMessage.mock.calls.map(([message]) => message.requestKey),
    ).toEqual(
      manualPause ? [first.requestKey] : [first.requestKey, next.requestKey],
    );
  },
);

it("allows the account queue to release a stale private-message pause", async () => {
  const { input, ports } = setup();
  const settledId = randomUUID();
  const directory = ports.directory(identity);
  fs.mkdirSync(directory);
  fs.writeFileSync(
    path.join(directory, "publish-queue.json"),
    JSON.stringify({
      paused: true,
      pausedForMessage: settledId,
      batches: {},
      entries: [
        {
          id: settledId,
          kind: "message",
          state: "accepted",
          resultSource: "manual",
          accountId: input.accountId,
        },
      ],
    }),
  );
  const sendMessage = vi.fn<
    NonNullable<ConstructorParameters<typeof PublishQueue>[0]["sendMessage"]>
  >(async (_message, _scope, beforeSubmit) => beforeSubmit());
  const queue = new PublishQueue({ ...ports, sendMessage });
  const queued = queue.enqueueMessage(identity, {
    platform: "douyin",
    accountId: input.accountId,
    profileUrl: "https://www.douyin.com/user/recipient",
    recipientName: "另一位收件人",
    text: "新任务",
    requestKey: randomUUID(),
  });
  expect(queue.view(identity)).toMatchObject({
    paused: true,
    messageResumeAvailable: true,
  });
  expect(sendMessage).not.toHaveBeenCalled();
  await queue.control(identity, "resume-message", undefined);
  await vi.waitFor(() =>
    expect(queue.row(identity, queued.id)?.state).toBe("accepted"),
  );
  expect(queue.view(identity)).toMatchObject({
    paused: false,
    messageResumeAvailable: false,
  });
  expect(sendMessage.mock.calls.map(([message]) => message.requestKey)).toEqual(
    [queued.id],
  );
  expect(queue.row(identity, settledId)).toMatchObject({
    state: "accepted",
    resultSource: "manual",
  });
});

it.each(["message", "video"] as const)(
  "checks interrupted private messages before resuming a waiting %s",
  async (nextKind) => {
    const { input, ports, record } = setup();
    ports.execute.mockImplementation(async (entry) =>
      record(entry.artifactId, "accepted"),
    );
    const firstId = randomUUID();
    const directory = ports.directory(identity);
    fs.mkdirSync(directory);
    fs.writeFileSync(
      path.join(directory, "publish-queue.json"),
      JSON.stringify({
        paused: false,
        batches: {},
        entries: [
          {
            id: firstId,
            kind: "message",
            state: "running",
            accountId: input.accountId,
          },
        ],
      }),
    );
    const sendMessage = vi.fn<
      NonNullable<ConstructorParameters<typeof PublishQueue>[0]["sendMessage"]>
    >(async (_message, _scope, before) => before());
    const queue = new PublishQueue({ ...ports, sendMessage });
    expect(queue.row(identity, firstId)?.state).toBe("interrupted");
    const nextId =
      nextKind === "message"
        ? queue.enqueueMessage(identity, {
            platform: "douyin",
            accountId: input.accountId,
            profileUrl: "https://www.douyin.com/user/recipient",
            recipientName: "收件人",
            text: "新任务",
            requestKey: randomUUID(),
          }).id
        : queue.add(identity, input).rows.find((row) => row.state === "queued")
            ?.id;
    if (nextKind === "video") {
      await vi.waitFor(() =>
        expect(ports.execute).toHaveBeenCalledTimes(input.entries.length),
      );
      expect(queue.row(identity, firstId)?.state).toBe("interrupted");
      expect(sendMessage).not.toHaveBeenCalled();
      return;
    }
    await expect(
      queue.control(identity, "resume", undefined),
    ).rejects.toMatchObject({ code: "OUTCOME_UNRESOLVED" });
    expect(queue.view(identity)).toMatchObject({
      paused: true,
      messageResumeAvailable: false,
    });
    queue.confirmMessage(identity, firstId, "failed");
    expect(queue.view(identity)).toMatchObject({
      paused: true,
      messageResumeAvailable: nextKind === "message",
    });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(ports.execute).not.toHaveBeenCalled();
    await queue.control(identity, "resume-message", undefined);
    await vi.waitFor(() =>
      expect(queue.row(identity, nextId!)?.state).toBe("accepted"),
    );
    expect(
      sendMessage.mock.calls.map(([message]) => message.requestKey),
    ).toEqual([nextId]);
  },
);

it("recovers an unconfirmed send without replaying it or its duplicate", async () => {
  const { input, ports } = setup();
  const queue = new PublishQueue({
    ...ports,
    sendMessage: async (_message, _identity, beforeSubmit) => {
      await beforeSubmit();
      await new Promise(() => {});
    },
  });
  const message = {
    platform: "douyin" as const,
    accountId: input.accountId,
    profileUrl: "https://www.douyin.com/user/recipient",
    recipientName: "用户",
    text: "你好",
    requestKey: randomUUID(),
    source: { workId: "123456", commentId: "d".repeat(32) },
  };
  queue.enqueueMessage(identity, message);
  await vi.waitFor(() =>
    expect(queue.row(identity, message.requestKey)?.state).toBe("submitting"),
  );
  let finishRead!: (confirmed: boolean) => void;
  const platformReceipt = new Promise<boolean>((resolve) => {
    finishRead = resolve;
  });
  const verifyMessage = vi.fn(() => platformReceipt);
  const resumed = new PublishQueue({ ...ports, verifyMessage });
  expect(resumed.row(identity, message.requestKey)?.state).toBe("unknown");
  expect(() =>
    resumed.enqueueMessage(identity, { ...message, requestKey: randomUUID() }),
  ).toThrow(/等待核对/);
  await expect(resumed.control(identity, "resume", null)).rejects.toMatchObject(
    { code: "OUTCOME_UNRESOLVED" },
  );
  const checking = resumed.recoverMessageReceipt(identity);
  await vi.waitFor(() => expect(verifyMessage).toHaveBeenCalledTimes(1));
  resumed.confirmMessage(identity, message.requestKey, "sent");
  finishRead(true);
  await checking;
  expect(resumed.row(identity, message.requestKey)).toMatchObject({
    state: "accepted",
    resultSource: "manual",
  });
  await resumed.control(identity, "resume", null);
  expect(ports.execute).not.toHaveBeenCalled();
});

it("defers repeat sends per account, allowing a video and another account's private message through", async () => {
  const { input, ports, record } = setup();
  const checkpoint = new PublishQueue({
    ...ports,
    sendMessage: async (_input, _identity, before) => before(),
  });
  ports.execute.mockImplementation(async (entry) =>
    record(entry.artifactId, "accepted"),
  );
  const base = {
    platform: "douyin" as const,
    accountId: input.accountId,
    profileUrl: "https://www.douyin.com/user/recipient",
    recipientName: "甲",
    text: "正文",
    requestKey: randomUUID(),
  };
  checkpoint.enqueueMessage(identity, base);
  await vi.waitFor(() =>
    expect(checkpoint.row(identity, base.requestKey)?.state).toBe("accepted"),
  );
  const queued = checkpoint.enqueueMessage(identity, {
    ...base,
    text: "第二条",
    requestKey: randomUUID(),
  });
  expect(queued.state).toBe("queued");
  expect(queued.eligibleAt).toBeGreaterThan(Date.now() + 14 * 60000);
  const other = checkpoint.enqueueMessage(identity, {
    ...base,
    accountId: "f".repeat(32),
    requestKey: randomUUID(),
  });
  checkpoint.add(identity, input);
  await vi.waitFor(() =>
    expect(checkpoint.row(identity, other.id)?.state).toBe("accepted"),
  );
  await vi.waitFor(() => expect(ports.execute).toHaveBeenCalledTimes(2));
  checkpoint.stop();
  const restarted = new PublishQueue(ports);
  expect(restarted.row(identity, queued.id)?.eligibleAt).toBe(
    queued.eligibleAt,
  );
  const hour = 3600000,
    now = 100 * hour;
  expect(nextMessageTime([now - hour / 2, now - hour / 3], now)).toBe(
    now + hour / 2,
  );
  expect(
    nextMessageTime(
      Array.from({ length: 8 }, (_, i) => now - (i + 1) * hour),
      now,
    ),
  ).toBe(now + 16 * hour);
});

it("keeps hourly-limited videos queued across a restart and wakes them when the admin changes the limit", async () => {
  const { input, ports, record } = setup();
  const until = Date.now() + 3_600_000;
  ports.execute
    .mockRejectedValueOnce(new PublishLimitWait(until, 2))
    .mockImplementation(async (entry) => record(entry.artifactId, "accepted"));
  const queue = new PublishQueue(ports);
  queue.add(identity, input);
  await vi.waitFor(() => expect(queue.busy).toBe(false));
  expect(
    queue
      .view(identity)
      .rows.every(
        (row) =>
          row.state === "queued" &&
          row.eligibleAt === until &&
          row.errorCode === "PUBLISH_HOURLY_LIMIT",
      ),
  ).toBe(true);
  queue.stop();
  const restarted = new PublishQueue(ports);
  expect(restarted.view(identity).rows[0].eligibleAt).toBe(until);
  restarted.publishLimitChanged(identity);
  await vi.waitFor(() =>
    expect(
      restarted.view(identity).rows.every((row) => row.state === "accepted"),
    ).toBe(true),
  );
  restarted.stop();
});

it("publishes another platform while waiting and resumes automatically at the hourly boundary", async () => {
  const { input, ports, record } = setup();
  const batch = { ...input, entries: input.entries.slice(0, 1) };
  vi.useFakeTimers();
  const queue = new PublishQueue(ports);
  try {
    const until = Date.now() + 3_600_000;
    ports.execute
      .mockRejectedValueOnce(new PublishLimitWait(until, 2))
      .mockImplementation(async (entry) => {
        if (entry.accountId === input.accountId && Date.now() < until)
          throw new PublishLimitWait(until, 2);
        return record(entry.artifactId, "accepted");
      });
    queue.add(identity, batch);
    await vi.advanceTimersByTimeAsync(0);
    queue.add(identity, {
      ...batch,
      platform: "channels",
      accountId: "e".repeat(32),
      requestKey: randomUUID(),
    });
    await vi.advanceTimersByTimeAsync(0);
    const stateFor = (accountId: string) =>
      queue.view(identity).rows.find((row) => row.accountId === accountId)
        ?.state;
    expect(stateFor("e".repeat(32))).toBe("accepted");
    expect(stateFor(input.accountId)).toBe("queued");
    await vi.advanceTimersByTimeAsync(3_599_999);
    expect(stateFor(input.accountId)).toBe("queued");
    await vi.advanceTimersByTimeAsync(1);
    expect(queue.view(identity).rows.every((r) => r.state === "accepted")).toBe(
      true,
    );
  } finally {
    queue.stop();
    vi.useRealTimers();
  }
});

it("isolates an account awaiting login and continues automatically once it is ready", async () => {
  const { input, ports, record } = setup();
  ports.execute
    .mockRejectedValueOnce(new PublishingError("LOGIN_REQUIRED", "请登录"))
    .mockImplementation(async (entry) => record(entry.artifactId, "accepted"));
  const queue = new PublishQueue(ports);
  queue.add(identity, input);
  await vi.waitFor(() => expect(queue.busy).toBe(false));
  expect(
    queue
      .view(identity)
      .rows.every(
        (r) => r.state === "queued" && r.errorCode === "LOGIN_REQUIRED",
      ),
  ).toBe(true);
  queue.add(identity, {
    ...input,
    requestKey: randomUUID(),
    platform: "channels",
    accountId: "e".repeat(32),
    entries: [input.entries[0]],
  });
  await vi.waitFor(() => expect(queue.busy).toBe(false));
  expect(ports.execute.mock.calls.map(([row]) => row.accountId)).toEqual([
    input.accountId,
    "e".repeat(32),
  ]);
  queue.accountReady(identity, input.accountId);
  await vi.waitFor(() => expect(queue.busy).toBe(false));
  expect(queue.view(identity).rows.every((r) => r.state === "accepted")).toBe(
    true,
  );
});

it("backs off only before a record exists and moves exhausted retries to history", async () => {
  vi.useFakeTimers();
  try {
    const { input, ports, record } = setup();
    ports.execute.mockImplementation(async (entry) => {
      if (entry.artifactId === input.entries[0].artifactId)
        throw new TypeError("fetch failed");
      return record(entry.artifactId, "accepted");
    });
    const queue = new PublishQueue(ports);
    queue.add(identity, input);
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.view(identity).rows.map((r) => r.state)).toEqual([
      "queued",
      "accepted",
    ]);
    for (const delay of [5000, 10000, 20000])
      await vi.advanceTimersByTimeAsync(delay);
    expect(queue.history(identity, "failed", 1)).toMatchObject({
      total: 1,
      rows: [{ artifactId: input.entries[0].artifactId }],
    });
    expect(queue.view(identity).localFailedArtifacts).toEqual([
      { id: input.entries[0].artifactId, platform: "douyin" },
    ]);
    await queue.control(
      identity,
      "return-to-todo",
      queue.history(identity, "failed", 1).rows[0].id,
    );
    expect(queue.view(identity).returnedArtifacts).toEqual([
      { id: input.entries[0].artifactId, platform: "douyin" },
    ]);
    expect(queue.view(identity).localFailedArtifacts).toEqual([]);
    expect(ports.execute).toHaveBeenCalledTimes(5);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a matching verification wait alive beyond the stall deadline and resumes its timer after expiry", async () => {
  vi.useFakeTimers();
  try {
    const { ports, input, record } = setup();
    const expires = Date.now() + 10 * 60_000;
    let waiting = false;
    let waitingKey = "";
    const queue = new PublishQueue({
      ...ports,
      verificationUntil: (_, key) => (key === waitingKey ? expires : undefined),
    });
    ports.execute
      .mockImplementationOnce(async (entry, _, check, started, signal) => {
        await check();
        started(record(entry.artifactId, "running"));
        waiting = true;
        waitingKey = entry.id;
        return new Promise((_, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason), {
            once: true,
          }),
        );
      })
      .mockImplementation(async (entry) =>
        record(entry.artifactId, "accepted"),
      );
    queue.add(identity, input);
    await vi.advanceTimersByTimeAsync(360000);
    expect(waiting).toBe(true);
    expect(queue.view(identity).stalled).toBe(false);
    expect(ports.execute).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60000);
    expect(ports.execute).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
it("requests five additional minutes when a scheduled video joins a waiting queue", async () => {
  const { ports, input } = setup();
  const queue = new PublishQueue(ports);
  await queue.control(identity, "pause", undefined);
  queue.add(identity, input);
  const video = {
    requestKey: randomUUID(),
    accountId: input.accountId,
    handoffId: "d".repeat(32),
    hashtags: [],
    title: "预约",
    description: "测试",
    scheduledAt: Math.ceil((Date.now() / 1000 + 7250) / 60) * 60,
  };
  await expect(queue.direct(identity, video, "e".repeat(32))).rejects.toThrow(
    "预留至少 5 分钟",
  );
});
it.each(["automatic", "repair"])(
  "fences a stalled upload, preserves its record and starts the next job (%s)",
  async (mode) => {
    vi.useFakeTimers();
    try {
      const { input, ports, record } = setup();
      let staleCheck!: () => Promise<void>;
      ports.execute
        .mockImplementationOnce(async (entry, _, check, started, signal) => {
          staleCheck = check;
          started(record(entry.artifactId, "submitting"));
          return new Promise((_, reject) =>
            signal.addEventListener(
              "abort",
              () => setTimeout(() => reject(signal.reason), 2000),
              { once: true },
            ),
          );
        })
        .mockImplementation(async (entry) =>
          record(entry.artifactId, "accepted"),
        );
      const queue = new PublishQueue(ports);
      queue.add(identity, input);
      await vi.advanceTimersByTimeAsync(100000);
      queue.progress(queue.view(identity).rows[0].id);
      await vi.advanceTimersByTimeAsync(100000);
      expect(queue.view(identity).stalled).toBe(false);
      await vi.advanceTimersByTimeAsync(mode === "repair" ? 21000 : 205000);
      if (mode === "repair") await queue.control(identity, "repair", undefined);
      await vi.advanceTimersByTimeAsync(0);
      await expect(staleCheck()).rejects.toMatchObject({
        code: "EXECUTION_STALLED",
      });
      expect(ports.execute).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2100);
      expect(queue.view(identity).rows.map((r) => r.state)).toEqual([
        "interrupted",
        "accepted",
      ]);
      await queue.refreshVideoResults(identity);
      expect(queue.view(identity).rows[0].state).toBe("unknown");
      expect(ports.execute).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("resumes untouched queued entries after startup but preserves an identifiable manual pause", async () => {
  const { input, ports, record } = setup();
  ports.execute.mockImplementation(async (entry) =>
    record(entry.artifactId, "accepted"),
  );
  const pausedQueue = new PublishQueue(ports);
  await pausedQueue.control(identity, "pause", undefined);
  pausedQueue.add(identity, input);
  const restarted = new PublishQueue(ports);
  restarted.advance(identity);
  expect(ports.execute).not.toHaveBeenCalled();
  const file = path.join(ports.directory(identity), "publish-queue.json");
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  state.pauseReason = "session";
  fs.writeFileSync(file, JSON.stringify(state));
  const resumed = new PublishQueue(ports);
  resumed.advance(identity);
  await vi.waitFor(() => expect(resumed.busy).toBe(false));
  expect(ports.execute).toHaveBeenCalledTimes(2);
});

it("defers all uncertain video review rows at once via defer-all-review", async () => {
  const { input, ports, record } = setup();
  ports.execute.mockImplementation(async (entry, _, check, started) => {
    await check();
    started(record(entry.artifactId, "running"));
    return record(entry.artifactId, "unknown");
  });
  const queue = new PublishQueue(ports);
  queue.add(identity, input);
  await vi.waitFor(() => expect(queue.busy).toBe(false));
  expect(
    queue
      .view(identity)
      .rows.filter((r) => !r.reviewDeferred && r.state === "unknown"),
  ).toHaveLength(2);
  await queue.control(identity, "defer-all-review", undefined);
  expect(
    queue
      .view(identity)
      .rows.filter((r) => !r.reviewDeferred && r.state === "unknown"),
  ).toHaveLength(0);
  expect(queue.view(identity).rows.every((r) => r.reviewDeferred)).toBe(true);
});
