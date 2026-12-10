import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  validateDouyinInput,
  validatePublishSchedule,
  type DouyinBatchInput,
  type DouyinMessageStepLog,
  type DouyinPublishRecord,
  type DouyinPublishInput,
  type DouyinPublishStartResult,
  type DouyinQueue,
  type DouyinQueueEntry,
  type DouyinQueueRow,
} from "@keagent/shared-types";
import { PublishingError, type PublishingIdentity } from "./core";
import { desktopErrorMessage } from "./errors";
import { atomicJSON } from "./files";

import {
  validateMessage,
  type MessageExecutionSteps,
  type MessageInput,
} from "../social/message";

type VideoEntry = DouyinQueueRow &
  DouyinQueueEntry & {
    kind?: "video";
    diagnosticOperationId?: string;
    direct?: DouyinPublishInput;
    retryAt?: number;
    retries?: number;
  };
type MessageEntry = DouyinQueueRow & {
  kind: "message";
  message?: MessageInput;
  signature: string;
  submittedAt?: number;
};
type Entry = VideoEntry | MessageEntry;

export class PublishLimitWait extends PublishingError {
  constructor(
    readonly until: number,
    readonly limit: number,
  ) {
    super(
      "PUBLISH_HOURLY_LIMIT",
      `每小时最多提交 ${limit} 条，正在等待发布名额`,
    );
  }
}

function messageSignature(
  platform: MessageInput["platform"],
  accountId: string,
  profileUrl: string,
  text: string,
) {
  return createHash("sha256")
    .update(JSON.stringify([platform, accountId, profileUrl, text]))
    .digest("hex");
}

const hour = 3600000;
export function nextMessageTime(submits: number[], now: number) {
  const recent = submits
    .filter((time) => time > now - 24 * hour)
    .sort((a, b) => b - a);
  return Math.max(
    0,
    (recent[0] ?? -Infinity) + hour / 4,
    (recent[1] ?? -Infinity) + hour,
    (recent[7] ?? -Infinity) + 24 * hour,
  );
}

function eligibleAt(data: Checkpoint, entry: Entry) {
  if (entry.state !== "queued") return 0;
  const accountTime = data.accountWaits?.[entry.accountId]?.checkAt ?? 0;
  if (entry.kind !== "message")
    return Math.max(
      accountTime,
      entry.retryAt ?? 0,
      data.publishWaits?.[entry.accountId]?.checkAt ?? 0,
    );
  const submits = data.entries.flatMap((row) =>
    row.kind === "message" &&
    row.accountId === entry.accountId &&
    row.submittedAt
      ? [row.submittedAt]
      : [],
  );
  return Math.max(accountTime, nextMessageTime(submits, Date.now()));
}

function latestVideos(entries: Entry[]) {
  const latest = new Map<string, Entry>();
  for (const row of entries)
    if (row.kind !== "message" && row.artifactId)
      latest.set((row.platform ?? "douyin") + ":" + row.artifactId, row);
  return latest;
}

function publicRow(entry: Entry, data: Checkpoint): DouyinQueueRow {
  const wait =
    entry.kind !== "message" && entry.state === "queued"
      ? data.publishWaits?.[entry.accountId]
      : undefined;
  const time = Math.max(eligibleAt(data, entry), wait?.until ?? 0);
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    checkedAt: entry.checkedAt,
    sourceWorkId: entry.sourceWorkId,
    sourceCommentId:
      entry.sourceCommentId ??
      (entry.kind === "message" ? entry.message?.source?.commentId : undefined),
    batchId: entry.batchId,
    accountId: entry.accountId,
    platform: entry.platform,
    title: entry.title,
    eligibleAt: time > Date.now() ? time : undefined,
    kind: entry.kind,
    artifactId: entry.artifactId,
    state: entry.state,
    recordId: entry.recordId,
    progress: entry.progress,
    reviewDeferred: entry.reviewDeferred,
    returnedToTodo: entry.returnedToTodo,
    errorCode:
      (wait && "PUBLISH_HOURLY_LIMIT") ||
      (entry.state === "queued" &&
        data.accountWaits?.[entry.accountId]?.code) ||
      entry.errorCode,
    errorMessage: wait
      ? `每小时最多提交 ${wait.limit} 条，正在等待发布名额`
      : entry.errorMessage,
    messageSteps: entry.messageSteps,
    resultSource: entry.resultSource,
  };
}

function finishMessageStep(
  entry: MessageEntry,
  result: Pick<DouyinMessageStepLog, "status" | "errorCode" | "errorMessage">,
) {
  const steps = entry.messageSteps;
  const step = steps?.at(-1);
  if (!steps || step?.status !== "started") return;
  entry.messageSteps = [
    ...steps.slice(0, -1),
    {
      ...step,
      ...result,
      durationMs: Math.max(0, Date.now() - Date.parse(step.timestamp)),
    },
  ];
}
interface Checkpoint {
  paused: boolean;
  pausedForMessage?: string;
  pauseReason?: "manual" | "storage" | "session";
  accountWaits?: Record<string, { code: string; checkAt: number }>;
  publishWaits?: Record<
    string,
    { until: number; checkAt: number; limit: number }
  >;
  batches: Record<string, string>;
  entries: Entry[];
  retiredEntries?: Entry[];
}

const id = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const live = (entry: Entry) =>
  ["queued", "running", "submitting"].includes(entry.state);
const uncertain = (entry: Entry) =>
  entry.state === "unknown" || entry.state === "interrupted";

function canResumeMessagePause(data: Checkpoint) {
  return (
    data.paused &&
    !!data.pausedForMessage &&
    data.entries.some(
      (entry) =>
        entry.id === data.pausedForMessage &&
        entry.kind === "message" &&
        (entry.state === "accepted" || entry.state === "failed"),
    ) &&
    !data.entries.some(uncertain)
  );
}

function resumeMessagePause(data: Checkpoint) {
  if (!canResumeMessagePause(data)) return false;
  clearQueuePause(data);
  return true;
}

function clearQueuePause(data: Checkpoint) {
  delete data.pausedForMessage;
  delete data.pauseReason;
  data.paused = false;
}

function canResumeFromAccountQueue(data: Checkpoint) {
  return (
    data.paused &&
    !data.entries.some(uncertain) &&
    data.entries.some(
      (entry) => entry.kind === "message" && entry.state === "queued",
    ) &&
    !data.entries.some((entry) => entry.kind !== "message" && live(entry))
  );
}

export const samePublisher = (a: PublishingIdentity, b: PublishingIdentity) =>
  a.userId === b.userId &&
  a.deviceId === b.deviceId &&
  a.generation === b.generation;

export class PublishQueue {
  private checkpoints = new Map<string, Checkpoint>();
  private context?: PublishingIdentity;
  private worker?: Promise<void>;
  private epoch = 0;
  private attempt?: {
    id: string;
    controller: AbortController;
    lastProgress: number;
  };
  progress(id: string) {
    if (this.attempt?.id === id) this.attempt.lastProgress = Date.now();
  }

  private stalledFor(identity: PublishingIdentity, ms: number) {
    if (!this.attempt) return false;
    const now = Date.now();
    if (
      (this.ports.verificationUntil?.(identity, this.attempt.id) ?? 0) > now
    ) {
      this.attempt.lastProgress = now;
      return false;
    }
    return now - this.attempt.lastProgress >= ms;
  }
  private wake?: ReturnType<typeof setTimeout>;
  private checkingReceipt = false;
  private videoCheckAt = new WeakMap<Entry, number>();
  private checkingVideos = new Set<Entry>();
  private receiptRetryAt = new WeakMap<MessageEntry, number>();

  constructor(
    private readonly ports: {
      identity: () => Promise<PublishingIdentity>;
      directory: (identity: PublishingIdentity) => string;
      verificationUntil?: (
        identity: PublishingIdentity,
        requestKey: string,
      ) => number | undefined;
      execute: (
        entry: VideoEntry,
        identity: PublishingIdentity,
        assertCurrent: () => Promise<void>,
        started: (record: DouyinPublishRecord) => void,
        signal: AbortSignal,
      ) => Promise<DouyinPublishRecord>;
      sendMessage?: (
        message: MessageInput,
        identity: PublishingIdentity,
        beforeSubmit: () => Promise<void>,
        steps: MessageExecutionSteps,
      ) => Promise<void>;
      verifyMessage?: (
        identity: PublishingIdentity,
        receipt: {
          accountId: string;
          workId: string;
          commentId: string;
          submittedAt: number;
        },
        matchesText: (profileUrl: string, text: string) => boolean,
      ) => Promise<boolean>;
      record: (id: string) => Promise<DouyinPublishRecord>;
      changed: () => void;
      stateChanged?: (identity: PublishingIdentity, entry: Entry) => void;
    },
  ) {}

  get updateBusy() {
    if (this.worker || this.checkingReceipt) return true;
    if (!this.context) return false;
    const data = this.data(this.context);
    return !data.paused && data.entries.some(live);
  }

  get busy() {
    return !!this.worker;
  }

  private file(identity: PublishingIdentity) {
    return path.join(this.ports.directory(identity), "publish-queue.json");
  }

  private data(identity: PublishingIdentity) {
    const file = this.file(identity);
    const current = this.checkpoints.get(file);
    if (current) return current;
    let data: Checkpoint = { paused: false, batches: {}, entries: [] };
    try {
      data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (
        !Array.isArray(data.entries) ||
        !data.batches ||
        typeof data.paused !== "boolean"
      )
        throw new Error("invalid checkpoint");
      const retired = data.entries.filter(
        (row) =>
          String(row.platform) === "xhs" ||
          (row.kind === "message" && String(row.message?.platform) === "xhs"),
      );
      if (retired.length) {
        const retiredIds = new Set(retired.map((row) => row.id));
        data.retiredEntries = [...(data.retiredEntries ?? []), ...retired];
        data.entries = data.entries.filter((row) => !retiredIds.has(row.id));
        if (data.pausedForMessage && retiredIds.has(data.pausedForMessage)) {
          delete data.pausedForMessage;
          data.paused = data.entries.some(uncertain);
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new PublishingError(
          "QUEUE_UNREADABLE",
          "无法读取本机发布队列，原记录已保留",
        );
    }
    const interruptedMessages = data.entries.some(
      (entry) =>
        entry.kind === "message" &&
        (uncertain(entry) || ["running", "submitting"].includes(entry.state)),
    );
    const videoRecovery = data.entries.some(
      (entry) =>
        entry.kind !== "message" &&
        (uncertain(entry) || ["running", "submitting"].includes(entry.state)),
    );
    const oldAccountIssue =
      !data.pauseReason &&
      data.paused &&
      !data.pausedForMessage &&
      data.entries.some((row) => row.state === "queued")
        ? data.entries
            .filter(
              (row) =>
                row.kind !== "message" &&
                row.state === "failed" &&
                ["VERIFICATION_REQUIRED", "LOGIN_REQUIRED"].includes(
                  row.errorCode ?? "",
                ),
            )
            .at(-1)
        : undefined;
    if (
      data.entries.some(live) ||
      videoRecovery ||
      data.pauseReason === "session"
    ) {
      if (interruptedMessages) {
        data.paused = true;
        if (data.pauseReason === "session") delete data.pauseReason;
      } else if (
        data.pauseReason === "session" ||
        ((oldAccountIssue || videoRecovery) &&
          !data.pauseReason &&
          !data.pausedForMessage &&
          !data.entries.some(
            (entry) => entry.kind === "message" && uncertain(entry),
          ))
      )
        clearQueuePause(data);
      if (oldAccountIssue)
        (data.accountWaits ??= {})[oldAccountIssue.accountId] = {
          code: oldAccountIssue.errorCode!,
          checkAt: Date.now() + 5000,
        };
      const recovered = data.entries.filter(
        (entry) => entry.state === "running" || entry.state === "submitting",
      );
      for (const entry of recovered) {
        entry.state =
          entry.kind === "message" && entry.state === "submitting"
            ? "unknown"
            : "interrupted";
        if (entry.kind === "message")
          finishMessageStep(entry, {
            status: "failed",
            errorCode: "INTERRUPTED",
            errorMessage: "桌面端在步骤完成前退出",
          });
      }
      atomicJSON(file, data);
      for (const entry of recovered) this.ports.stateChanged?.(identity, entry);
    }
    this.checkpoints.set(file, data);
    return data;
  }

  private save(
    identity: PublishingIdentity,
    data: Checkpoint,
    change: () => void,
  ) {
    const previous = structuredClone(data);
    const entries = [...data.entries];
    change();
    try {
      atomicJSON(this.file(identity), data);
    } catch (error) {
      entries.forEach((entry, index) => {
        for (const key of Object.keys(entry)) {
          if (!(key in previous.entries[index]))
            Reflect.deleteProperty(entry, key);
        }
        Object.assign(entry, previous.entries[index]);
      });
      for (const key of Object.keys(data))
        if (!(key in previous)) Reflect.deleteProperty(data, key);
      Object.assign(data, previous, { entries });
      throw error;
    }
    if (this.ports.stateChanged) {
      const states = new Map(
        previous.entries.map((entry) => [entry.id, entry.state]),
      );
      for (const entry of data.entries) {
        if (states.get(entry.id) !== entry.state)
          this.ports.stateChanged(identity, entry);
      }
    }
    this.ports.changed();
  }

  view(identity: PublishingIdentity): DouyinQueue {
    const data = this.data(identity);
    const { paused, entries } = data;
    const lastFailed = [...latestVideos(entries).values()].filter(
      (row) => row.state === "failed",
    );
    const recent = entries
      .filter((entry) => !live(entry) && !uncertain(entry))
      .slice(-100);
    const outstanding = entries.filter(
      (entry) => live(entry) || uncertain(entry),
    );
    return {
      paused,
      pauseReason: data.pauseReason,
      stalled:
        !!this.attempt &&
        this.context &&
        samePublisher(this.context, identity) &&
        this.stalledFor(identity, 120000),
      historyCount: entries.filter((entry) => !live(entry)).length,
      // Include local failures before a cloud record existed, including attempts outside the history window.
      localFailedArtifacts: lastFailed
        .filter((row) => !row.recordId && !row.returnedToTodo)
        .map((row) => ({
          id: row.artifactId!,
          platform: row.platform ?? "douyin",
        })),
      returnedArtifacts: lastFailed
        .filter((row) => row.returnedToTodo)
        .map((row) => ({
          id: row.artifactId!,
          platform: row.platform ?? "douyin",
        })),
      messageResumeAvailable: !this.worker && canResumeFromAccountQueue(data),
      rows: [...outstanding, ...recent.reverse()].map((entry) =>
        publicRow(entry, data),
      ),
    };
  }

  history(identity: PublishingIdentity, view: unknown, page: unknown) {
    if (
      (view !== "history" && view !== "failed") ||
      typeof page !== "number" ||
      !Number.isSafeInteger(page) ||
      page < 1
    )
      throw new PublishingError("INVALID_INPUT", "历史页码无效");
    const data = this.data(identity);
    const entries =
      view === "failed"
        ? data.entries.filter((entry) => entry.state === "failed")
        : data.entries.filter((entry) => !live(entry));
    const end = Math.max(0, entries.length - (page - 1) * 30);
    const latest = latestVideos(data.entries);
    return {
      total: entries.length,
      rows: entries
        .slice(Math.max(0, end - 30), end)
        .reverse()
        .map((entry) => ({
          ...publicRow(entry, data),
          canReturnToTodo:
            entry.state === "failed" &&
            !entry.returnedToTodo &&
            latest.get(
              (entry.platform ?? "douyin") + ":" + entry.artifactId,
            ) === entry,
        })),
    };
  }

  row(identity: PublishingIdentity, id: string) {
    const entry = this.data(identity).entries.find((row) => row.id === id);
    return entry && publicRow(entry, this.data(identity));
  }

  private assertRoom(identity: PublishingIdentity, data: Checkpoint) {
    if (
      this.worker &&
      (!this.context || !samePublisher(this.context, identity))
    )
      throw new PublishingError("DEVICE_BUSY", "前一会话的队列正在停止");
    if (data.entries.filter(live).length >= 100)
      throw new PublishingError(
        "QUEUE_FULL",
        "本机队列中已有 100 个待处理任务",
      );
  }

  enqueueMessage(identity: PublishingIdentity, input: MessageInput) {
    validateMessage(input);
    const data = this.data(identity);
    const signature = messageSignature(
      input.platform,
      input.accountId,
      input.profileUrl,
      input.text,
    );
    const existing = data.entries.find((row) => row.id === input.requestKey);
    if (existing) {
      if (existing.kind !== "message" || existing.signature !== signature)
        throw new PublishingError(
          "IDEMPOTENCY_CONFLICT",
          "该请求编号已关联另一条任务",
        );
      return publicRow(existing, data);
    }
    if (
      data.entries.some(
        (row) =>
          row.kind === "message" &&
          row.signature === signature &&
          (live(row) || uncertain(row)),
      )
    )
      throw new PublishingError(
        "ALREADY_QUEUED",
        "这条私信已在队列中或等待核对",
      );
    this.assertRoom(identity, data);
    const entry: MessageEntry = {
      createdAt: new Date().toISOString(),
      sourceWorkId: input.source?.workId,
      sourceCommentId: input.source?.commentId,
      id: input.requestKey,
      batchId: input.requestKey,
      accountId: input.accountId,
      title:
        "私信 · " + (input.recipientName || input.profileUrl.split("/").pop()),
      kind: "message",
      platform: input.platform,
      state: "queued",
      signature,
      message: {
        platform: input.platform,
        accountId: input.accountId,
        profileUrl: input.profileUrl,
        text: input.text,
        recipientName: input.recipientName,
        requestKey: input.requestKey,
        source: input.source,
      },
    };
    this.save(identity, data, () => data.entries.push(entry));
    this.kick(identity);
    return publicRow(entry, data);
  }

  async recoverMessageReceipt(identity: PublishingIdentity) {
    if (this.worker || this.checkingReceipt || !this.ports.verifyMessage)
      return;
    const data = this.data(identity);
    const now = Date.now();
    const entry = data.entries.find(
      (
        row,
      ): row is MessageEntry & { sourceWorkId: string; submittedAt: number } =>
        row.kind === "message" &&
        row.state === "unknown" &&
        !!row.submittedAt &&
        /^\d{5,30}$/.test(row.sourceWorkId ?? "") &&
        id(row.sourceCommentId ?? row.message?.source?.commentId) &&
        now >= (this.receiptRetryAt.get(row) ?? 0),
    );
    const commentId =
      entry?.sourceCommentId ?? entry?.message?.source?.commentId;
    if (!entry || !commentId) return;
    this.checkingReceipt = true;
    this.receiptRetryAt.set(entry, now + 5 * 60_000);
    const epoch = this.epoch;
    try {
      await this.assertCurrent(identity);
      const confirmed = await this.ports.verifyMessage(
        identity,
        {
          accountId: entry.accountId,
          workId: entry.sourceWorkId,
          commentId,
          submittedAt: entry.submittedAt,
        },
        (profile, text) =>
          messageSignature("douyin", entry.accountId, profile, text) ===
          entry.signature,
      );
      if (!confirmed) return;
      await this.assertCurrent(identity);
      if (epoch !== this.epoch || entry.state !== "unknown") return;
      let resumed = false;
      this.save(identity, data, () => {
        entry.state = "accepted";
        entry.resultSource = "platform";
        entry.checkedAt = new Date().toISOString();
        entry.messageSteps = [
          ...(entry.messageSteps ?? []),
          {
            step: "recheck_conversation",
            status: "completed",
            timestamp: new Date(now).toISOString(),
            durationMs: Math.max(0, Date.now() - now),
          },
        ];
        delete entry.errorCode;
        delete entry.errorMessage;
        delete entry.message;
        resumed = resumeMessagePause(data);
      });
      if (resumed) this.kick(identity);
    } finally {
      this.checkingReceipt = false;
    }
  }

  confirmMessage(
    identity: PublishingIdentity,
    id: string,
    status: "sent" | "failed",
  ) {
    const data = this.data(identity);
    const entry = data.entries.find((row) => row.id === id);
    if (entry?.kind !== "message" || (status !== "sent" && status !== "failed"))
      throw new PublishingError("QUEUE_CONFLICT", "无效的私信核对请求");
    const state = status === "sent" ? "accepted" : "failed";
    if (entry.state === state) return publicRow(entry, data);
    if (!uncertain(entry))
      throw new PublishingError("QUEUE_CONFLICT", "该私信不处于待核对状态");
    let resumed = false;
    this.save(identity, data, () => {
      entry.state = state;
      entry.resultSource = "manual";
      entry.checkedAt = new Date().toISOString();
      delete entry.errorCode;
      delete entry.errorMessage;
      delete entry.message;
      resumed = resumeMessagePause(data);
    });
    if (resumed) this.kick(identity);
    return publicRow(entry, data);
  }

  async direct(
    identity: PublishingIdentity,
    input: DouyinPublishInput,
    artifactId: string,
    diagnosticOperationId?: string,
  ): Promise<DouyinPublishStartResult> {
    const data = this.data(identity);
    let entry = data.entries.find((row) => row.id === input.requestKey);
    if (
      typeof input.requestKey !== "string" ||
      !/^[A-Za-z0-9_-]{16,100}$/.test(input.requestKey) ||
      !id(input.accountId) ||
      !id(artifactId) ||
      (input.platform !== undefined &&
        !["channels", "douyin"].includes(input.platform)) ||
      validateDouyinInput(input)
    )
      throw new PublishingError("INVALID_INPUT", "单条发布参数无效");
    if (input.scheduledAt !== undefined) {
      const issue = validatePublishSchedule(
        input.platform ?? "douyin",
        input.scheduledAt,
      );
      if (issue && !entry)
        throw new PublishingError("INVALID_SCHEDULE", issue, 422);
      if (
        !entry &&
        data.entries.some(live) &&
        validatePublishSchedule(
          input.platform ?? "douyin",
          input.scheduledAt,
          Date.now() / 1000 + 300,
        )
      )
        throw new PublishingError(
          "INVALID_SCHEDULE",
          "前方已有排队任务，请在平台最短预约时间外再预留至少 5 分钟，调整时间后提交",
          422,
        );
    }
    if (entry) {
      if (
        entry.kind === "message" ||
        !entry.direct ||
        JSON.stringify(entry.direct) !== JSON.stringify(input)
      )
        throw new PublishingError(
          "IDEMPOTENCY_CONFLICT",
          "该请求编号已关联其他任务",
        );
    } else {
      this.assertRoom(identity, data);
      if (
        data.entries.some(
          (row) =>
            row.artifactId === artifactId &&
            (row.platform ?? "douyin") === (input.platform ?? "douyin") &&
            (live(row) || uncertain(row)),
        )
      )
        throw new PublishingError(
          "ALREADY_QUEUED",
          "该成片已在队列中或等待核对",
        );
      const created: VideoEntry = {
        createdAt: new Date().toISOString(),
        id: input.requestKey,
        batchId: input.requestKey,
        accountId: input.accountId,
        artifactId,
        platform: input.platform,
        expectedReviewRevision: 0,
        title: input.title,
        description: input.description,
        state: "queued",
        direct: input,
        diagnosticOperationId,
      };
      this.save(identity, data, () => data.entries.push(created));
      entry = created;
      this.kick(identity);
    }
    while (!entry.recordId) {
      if (entry.state === "queued") return { id: entry.id, state: "queued" };
      await this.assertCurrent(identity);
      if (!live(entry))
        throw new PublishingError(
          entry.errorCode || "EXECUTION_FAILED",
          entry.errorMessage || "发布未启动，请检查队列记录",
        );
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await this.assertCurrent(identity);
    return this.ports.record(entry.recordId);
  }

  add(
    identity: PublishingIdentity,
    input: DouyinBatchInput,
    diagnosticOperationId?: string,
  ): DouyinQueue {
    if (
      this.worker &&
      (!this.context || !samePublisher(this.context, identity))
    )
      throw new PublishingError(
        "DEVICE_BUSY",
        "上一账号的发布正在停止，请稍后再试",
      );
    const { requestKey, accountId, entries } = input;
    if (
      (input.platform !== undefined &&
        !["channels", "douyin"].includes(input.platform)) ||
      typeof requestKey !== "string" ||
      !/^[a-f0-9-]{36}$/.test(requestKey) ||
      !id(accountId) ||
      !Array.isArray(entries) ||
      entries.length < 1 ||
      entries.length > 20
    )
      throw new PublishingError(
        "INVALID_INPUT",
        "每批请选择 1 至 20 条成片与一个发布账号",
        422,
      );
    for (const entry of entries)
      if (
        !entry ||
        !id(entry.artifactId) ||
        !Number.isSafeInteger(entry.expectedReviewRevision) ||
        entry.expectedReviewRevision < 1 ||
        validateDouyinInput({
          ...entry,
          platform: input.platform,
          hashtags: entry.hashtags === undefined ? [] : entry.hashtags,
        })
      )
        throw new PublishingError(
          "INVALID_INPUT",
          "请检查成片、验收版本和发布文案",
          422,
        );
    if (
      new Set(entries.map((entry) => entry.artifactId)).size !== entries.length
    )
      throw new PublishingError(
        "INVALID_INPUT",
        "同一批次不能重复添加一份成片",
        422,
      );

    const data = this.data(identity);
    const signature = createHash("sha256")
      .update(
        JSON.stringify(
          input.platform === "channels"
            ? [accountId, entries, "channels"]
            : [accountId, entries],
        ),
      )
      .digest("hex");
    if (data.batches[requestKey]) {
      if (data.batches[requestKey] !== signature)
        throw new PublishingError(
          "IDEMPOTENCY_CONFLICT",
          "批次编号已绑定另一份配置",
        );
      return this.view(identity);
    }
    if (data.entries.filter(live).length + entries.length > 100)
      throw new PublishingError(
        "QUEUE_FULL",
        "本机最多保留 100 条待执行任务，请先处理现有队列",
      );
    if (
      entries.some(({ artifactId }) =>
        data.entries.some(
          (entry) =>
            entry.artifactId === artifactId &&
            (entry.platform ?? "douyin") === (input.platform ?? "douyin") &&
            (live(entry) || uncertain(entry)),
        ),
      )
    )
      throw new PublishingError(
        "ALREADY_QUEUED",
        "选中成片已有排队任务或待核对结果",
      );
    this.save(identity, data, () => {
      data.batches[requestKey] = signature;
      for (const entry of entries)
        data.entries.push({
          createdAt: new Date().toISOString(),
          artifactId: entry.artifactId,
          expectedReviewRevision: entry.expectedReviewRevision,
          title: entry.title,
          shortTitle: entry.shortTitle,
          description: entry.description,
          hashtags: entry.hashtags,
          id: randomUUID(),
          batchId: requestKey,
          diagnosticOperationId,
          accountId,
          platform: input.platform,
          state: "queued",
        });
    });
    this.kick(identity);
    return this.view(identity);
  }

  applyVideoResult(identity: PublishingIdentity, record: DouyinPublishRecord) {
    if (
      record.ownerId !== identity.userId ||
      record.deviceId !== identity.deviceId ||
      !["accepted", "failed", "canceled", "unknown"].includes(record.state)
    )
      return;
    const data = this.data(identity);
    const entry = data.entries.find(
      (row) =>
        row.kind !== "message" &&
        row.recordId === record.id &&
        row.artifactId === record.artifactId,
    );
    if (!entry) return;
    const correctedChannelsResult =
      entry.platform === "channels" &&
      entry.state === "accepted" &&
      (record.state === "failed" || record.state === "canceled");
    if (
      (record.state === "unknown" && entry.state !== "interrupted") ||
      (!uncertain(entry) &&
        (record.resultSource !== "manual" ||
          (entry.resultSource === "manual" && !correctedChannelsResult) ||
          live(entry)))
    )
      return;
    this.save(identity, data, () => {
      entry.state = record.state;
      entry.resultSource = record.resultSource;
      entry.progress = record.progress;
      entry.errorCode = record.errorCode;
      delete entry.errorMessage;
    });
  }

  private async refreshVideoRow(
    identity: PublishingIdentity,
    entry: Entry,
    checkActive = false,
  ) {
    if (entry.kind === "message" || !entry.recordId || !uncertain(entry))
      return;
    let record: DouyinPublishRecord;
    try {
      record = await this.ports.record(entry.recordId);
    } catch (error) {
      if (checkActive) throw error;
      return;
    }
    await this.assertCurrent(identity);
    if (
      checkActive &&
      (record.state === "running" || record.state === "submitting")
    )
      throw new PublishingError(
        "DEVICE_BUSY",
        "上一次提交仍在确认中，请稍后查看结果",
      );
    if (record.id === entry.recordId && uncertain(entry))
      this.applyVideoResult(identity, record);
  }

  async refreshVideoResults(identity: PublishingIdentity) {
    for (const entry of this.data(identity).entries.filter(uncertain))
      await this.refreshVideoRow(identity, entry);
  }

  checkReceipts(identity: PublishingIdentity) {
    const now = Date.now();
    const candidates = this.data(identity)
      .entries.filter(
        (entry) =>
          entry.kind !== "message" &&
          entry.recordId &&
          uncertain(entry) &&
          !this.checkingVideos.has(entry) &&
          (this.videoCheckAt.get(entry) ?? 0) <= now,
      )
      .sort(
        (a, b) =>
          (this.videoCheckAt.get(a) ?? 0) - (this.videoCheckAt.get(b) ?? 0),
      );
    for (const entry of candidates.slice(
      0,
      Math.max(0, 3 - this.checkingVideos.size),
    )) {
      this.videoCheckAt.set(entry, now + 60000);
      this.checkingVideos.add(entry);
      void this.refreshVideoRow(identity, entry)
        .catch(() => {})
        .finally(() => this.checkingVideos.delete(entry));
    }
  }

  async control(identity: PublishingIdentity, action: unknown, id: unknown) {
    const data = this.data(identity);
    if (action === "confirm-sent" || action === "confirm-failed") {
      this.confirmMessage(
        identity,
        String(id),
        action === "confirm-sent" ? "sent" : "failed",
      );
    } else if (action === "cancel") {
      const entry = data.entries.find(
        (row) => row.id === id && row.state === "queued",
      );
      if (!entry)
        throw new PublishingError("QUEUE_CONFLICT", "只能取消还未执行的任务");
      this.save(identity, data, () => {
        entry.state = "canceled";
        if (entry.kind === "message") delete entry.message;
      });
    } else if (action === "repair" && this.attempt) {
      if (
        !this.context ||
        !samePublisher(identity, this.context) ||
        !this.stalledFor(identity, 120000)
      )
        throw new PublishingError("DEVICE_BUSY", "当前任务仍有进展");
      this.attempt.controller.abort(
        new PublishingError(
          "EXECUTION_STALLED",
          "执行长时间没有进展，请查看本次发布记录",
        ),
      );
    } else if (action === "repair") {
      this.advance(identity);
    } else if (action === "return-to-todo") {
      const entry = data.entries.find((row) => row.id === id);
      if (
        !entry?.artifactId ||
        entry.state !== "failed" ||
        latestVideos(data.entries).get(
          (entry.platform ?? "douyin") + ":" + entry.artifactId,
        ) !== entry
      )
        throw new PublishingError(
          "QUEUE_CONFLICT",
          "成片状态已更新，请刷新历史",
        );
      this.save(identity, data, () => {
        entry.returnedToTodo = true;
      });
    } else if (action === "defer-review") {
      const entry = data.entries.find(
        (row) => row.id === id && row.kind !== "message" && uncertain(row),
      );
      if (!entry)
        throw new PublishingError("QUEUE_CONFLICT", "此任务已完成核对");
      this.save(identity, data, () => {
        entry.reviewDeferred = true;
      });
      this.kick(identity);
    } else if (action === "defer-all-review") {
      const targets = data.entries.filter(
        (row) =>
          row.kind !== "message" && uncertain(row) && !row.reviewDeferred,
      );
      if (targets.length) {
        this.save(identity, data, () => {
          for (const entry of targets) entry.reviewDeferred = true;
        });
        this.kick(identity);
      }
    } else if (action === "pause") {
      this.save(identity, data, () => {
        delete data.pausedForMessage;
        data.pauseReason = "manual";
        data.paused = true;
      });
    } else if (action === "resume-message") {
      if (!data.paused) return this.view(identity);
      if (this.worker || !canResumeFromAccountQueue(data))
        throw new PublishingError(
          "QUEUE_CONFLICT",
          "当前暂停不能在账号队列恢复，请检查待核对任务或前往发布中心",
        );
      this.save(identity, data, () => clearQueuePause(data));
      this.kick(identity);
    } else if (action === "resume") {
      if (this.worker)
        throw new PublishingError("DEVICE_BUSY", "请等待当前发布结束再恢复");
      const message = data.entries.find(
        (entry) => entry.kind === "message" && uncertain(entry),
      );
      if (message && data.pauseReason !== "manual")
        throw new PublishingError(
          "OUTCOME_UNRESOLVED",
          "请先在 AI 获客的账号队列核对私信结果",
        );
      this.save(identity, data, () => {
        clearQueuePause(data);
        if (message) {
          data.paused = true;
          data.pausedForMessage = message.id;
        }
      });
      this.kick(identity);
    } else if (action === "clear-interrupted") {
      const candidate = data.entries.find((row) => row.id === id);
      if (candidate) await this.refreshVideoRow(identity, candidate, true);
      const entry = data.entries.find(
        (row) => row.id === id && row.state === "interrupted",
      );
      if (!entry)
        throw new PublishingError("QUEUE_CONFLICT", "该任务不处于中断状态");
      this.save(identity, data, () => {
        entry.state = "canceled";
        if (entry.kind === "message") delete entry.message;
      });
    } else throw new PublishingError("INVALID_INPUT", "未知的队列操作", 422);
    return this.view(identity);
  }

  private async assertCurrent(identity: PublishingIdentity) {
    if (!samePublisher(identity, await this.ports.identity()))
      throw new PublishingError(
        "SESSION_CHANGED",
        "登录状态已变更，本机队列已停止",
        403,
      );
  }

  advance(identity: PublishingIdentity) {
    if (this.worker) return;
    const data = this.data(identity);
    if (data.pauseReason === "session" || data.pauseReason === "storage")
      this.save(identity, data, () => {
        // A failed checkpoint may have rolled a completed worker back to running.
        for (const row of data.entries) {
          if (row.state === "running" || row.state === "submitting")
            row.state =
              row.kind === "message" && row.state === "submitting"
                ? "unknown"
                : "interrupted";
        }
        clearQueuePause(data);
        if (
          data.entries.some((row) => row.kind === "message" && uncertain(row))
        )
          data.paused = true;
      });
    this.kick(identity);
  }

  accountReady(identity: PublishingIdentity, accountId: string) {
    const data = this.data(identity);
    if (!data.accountWaits?.[accountId]) return;
    this.save(identity, data, () => {
      delete data.accountWaits![accountId];
    });
    this.kick(identity);
  }

  publishLimitChanged(identity: PublishingIdentity) {
    const data = this.data(identity);
    if (!Object.keys(data.publishWaits ?? {}).length) return;
    this.save(identity, data, () => {
      delete data.publishWaits;
    });
    this.kick(identity);
  }

  private kick(identity: PublishingIdentity) {
    this.context = identity;
    if (this.worker) return;
    const data = this.data(identity);
    clearTimeout(this.wake);
    const privateMessageHold =
      data.paused &&
      !data.pauseReason &&
      (data.pausedForMessage ||
        data.entries.some((row) => row.kind === "message" && uncertain(row)));
    if (data.paused && !privateMessageHold) return;
    let earliest = Infinity;
    const now = Date.now();
    const entry = data.entries.find((row) => {
      if (
        row.state !== "queued" ||
        (privateMessageHold && row.kind === "message")
      )
        return false;
      const time = eligibleAt(data, row);
      if (time <= now) return true;
      earliest = Math.min(earliest, time);
      return false;
    });
    if (!entry) {
      if (Number.isFinite(earliest)) {
        this.wake = setTimeout(
          () => {
            this.wake = undefined;
            if (this.context && samePublisher(identity, this.context))
              this.kick(identity);
          },
          Math.min(2147483647, Math.max(1, earliest - now)),
        );
        this.wake.unref?.();
      }
      return;
    }
    const epoch = this.epoch;
    const controller = new AbortController();
    const assertCurrent = async () => {
      await this.assertCurrent(identity);
      controller.signal.throwIfAborted();
      if (epoch !== this.epoch)
        throw new PublishingError("SESSION_CHANGED", "发布队列已停止", 403);
    };
    this.save(identity, data, () => {
      entry.state = "running";
      if (entry.kind === "message")
        entry.messageSteps = [
          {
            step: "check_account",
            status: "started",
            timestamp: new Date().toISOString(),
          },
        ];
    });
    const execute = async () => {
      if (entry.kind === "message") {
        await assertCurrent();
        if (!this.ports.sendMessage || !entry.message)
          throw new PublishingError("INVALID_INPUT", "私信内容不可用");
        await this.ports.sendMessage(
          entry.message,
          identity,
          async () => {
            await assertCurrent();
            this.save(identity, data, () => {
              entry.state = "submitting";
              entry.submittedAt = Date.now();
            });
          },
          {
            start: (step) =>
              this.save(identity, data, () => {
                entry.messageSteps = [
                  ...(entry.messageSteps ?? []),
                  {
                    step,
                    status: "started",
                    timestamp: new Date().toISOString(),
                  },
                ];
              }),
            complete: () =>
              this.save(identity, data, () => {
                finishMessageStep(entry, { status: "completed" });
              }),
          },
        );
        this.save(identity, data, () => {
          finishMessageStep(entry, { status: "completed" });
          entry.state = "accepted";
          entry.resultSource = "platform";
          entry.checkedAt = new Date().toISOString();
          delete entry.message;
        });
        return;
      }
      const attempt = { id: entry.id, controller, lastProgress: Date.now() };
      this.attempt = attempt;
      const timer = setInterval(() => {
        if (this.stalledFor(identity, 300000))
          controller.abort(
            new PublishingError(
              "EXECUTION_STALLED",
              "发布长时间没有进展，已结束本次执行",
            ),
          );
      }, 15000);
      timer.unref?.();
      const aborted = new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          "abort",
          () => reject(controller.signal.reason),
          { once: true },
        ),
      );
      let record: DouyinPublishRecord;
      const running = this.ports.execute(
        entry,
        identity,
        assertCurrent,
        (record) => {
          controller.signal.throwIfAborted();
          this.save(identity, data, () => {
            entry.recordId = record.id;
          });
        },
        controller.signal,
      );
      try {
        record = await Promise.race([running, aborted]);
      } finally {
        clearInterval(timer);
        if (controller.signal.aborted) await running.catch(() => {});
        this.attempt = undefined;
      }
      this.save(identity, data, () => {
        delete entry.errorMessage;
        if (data.publishWaits) delete data.publishWaits[entry.accountId];
        Object.assign(entry, {
          recordId: record.id,
          state: record.state,
          errorCode: record.errorCode,
          progress: record.progress,
        });
        if (record.state === "running" || record.state === "submitting")
          entry.state = "interrupted";
        if (
          ["VERIFICATION_REQUIRED", "LOGIN_REQUIRED"].includes(
            record.errorCode ?? "",
          )
        )
          (data.accountWaits ??= {})[entry.accountId] = {
            code: record.errorCode!,
            checkAt: Date.now() + 60000,
          };
        else if (data.accountWaits) delete data.accountWaits[entry.accountId];
      });
    };
    this.worker = execute()
      .catch((error: unknown) => {
        if (epoch !== this.epoch && !live(entry)) return;
        const code = (error as { code?: string })?.code || "EXECUTION_FAILED";
        this.save(identity, data, () => {
          entry.state =
            entry.kind === "message" &&
            entry.state === "submitting" &&
            code !== "DM_NOT_DISPATCHED"
              ? "unknown"
              : entry.recordId || code === "QUEUE_WRITE"
                ? "interrupted"
                : "failed";
          if (entry.kind === "message") {
            if (code === "DM_NOT_DISPATCHED") delete entry.submittedAt;
            delete entry.message;
            entry.errorMessage =
              entry.state === "unknown"
                ? error instanceof PublishingError &&
                  code === "DM_OUTCOME_UNKNOWN"
                  ? error.message
                  : "已提交，需在平台会话核对。队列不会重发。"
                : error instanceof PublishingError
                  ? error.message
                  : "网页私信执行失败";
            finishMessageStep(entry, {
              status: "failed",
              errorCode: code,
              errorMessage: entry.errorMessage,
            });
          }
          entry.errorCode = code;
          if (entry.kind !== "message")
            entry.errorMessage =
              error instanceof PublishingError
                ? error.message
                : desktopErrorMessage(error);
          if (entry.kind !== "message" && !entry.recordId) {
            const accountBlocked = [
              "LOGIN_REQUIRED",
              "VERIFICATION_REQUIRED",
              "ACCOUNT_BUSY",
            ].includes(code);
            const status = Number((error as { status?: number })?.status);
            const transient =
              error instanceof TypeError ||
              (error instanceof Error && error.name === "TimeoutError") ||
              [408, 429, 502, 503, 504].includes(status) ||
              ["NETWORK_ERROR", "DEVICE_BUSY"].includes(code);
            if (error instanceof PublishLimitWait) {
              entry.state = "queued";
              (data.publishWaits ??= {})[entry.accountId] = {
                until: error.until,
                limit: error.limit,
                checkAt: Math.min(error.until, Date.now() + 60_000),
              };
            } else if (accountBlocked) {
              entry.state = "queued";
              (data.accountWaits ??= {})[entry.accountId] = {
                code,
                checkAt: Date.now() + 60000,
              };
            } else if (transient && (entry.retries ?? 0) < 3) {
              entry.state = "queued";
              entry.retries = (entry.retries ?? 0) + 1;
              entry.retryAt = Date.now() + 5000 * 2 ** (entry.retries - 1);
            }
          }
          if (
            entry.kind === "message" &&
            entry.state === "unknown" &&
            !data.paused
          )
            data.pausedForMessage = entry.id;
          if (code === "QUEUE_WRITE" || code === "SESSION_CHANGED") {
            if (!data.paused || data.pauseReason !== "manual")
              data.pauseReason = code === "QUEUE_WRITE" ? "storage" : "session";
            data.paused = true;
          } else if (entry.kind === "message" && uncertain(entry)) {
            data.paused = true;
          } else if (
            entry.kind === "message" &&
            ["LOGIN_REQUIRED", "VERIFICATION_REQUIRED"].includes(code)
          ) {
            (data.accountWaits ??= {})[entry.accountId] = {
              code,
              checkAt: Date.now() + 60000,
            };
          }
        });
      })
      .catch((error) => {
        data.paused = true;
        data.pauseReason = "storage";
        console.error("publish queue checkpoint failed", error);
      })
      .finally(() => {
        this.worker = undefined;
        if (this.context && epoch === this.epoch) {
          try {
            this.kick(this.context);
          } catch (error) {
            data.paused = true;
            data.pauseReason = "storage";
            console.error("publish queue could not advance", error);
          }
        }
        this.ports.changed();
      });
  }

  idle() {
    return this.worker ?? Promise.resolve();
  }
  stop() {
    clearTimeout(this.wake);
    this.epoch++;
    this.attempt?.controller.abort(
      new PublishingError("SESSION_CHANGED", "桌面会话已结束"),
    );
    const identity = this.context;
    this.context = undefined;
    if (!identity) return;
    const data = this.data(identity);
    if (data.entries.some(live)) {
      try {
        this.save(identity, data, () => {
          for (const entry of data.entries) {
            if (entry.state === "running" || entry.state === "submitting") {
              entry.state =
                entry.kind === "message" && entry.state === "submitting"
                  ? "unknown"
                  : "interrupted";
            }
          }
          if (!data.paused) {
            data.paused = true;
            data.pauseReason = "session";
          }
        });
      } catch (error) {
        data.paused = true;
        console.error("publish queue could not save pause", error);
      }
    }
  }
}
