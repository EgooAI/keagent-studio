const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const sentry = require("./sentry.cjs");

const taskContext = new AsyncLocalStorage();
const operationContext = new AsyncLocalStorage();
const openingContext = new AsyncLocalStorage();
const catalog = require("../../../services/cloud/diagnostic_catalog.json");
const windowMs = 5 * 60_000;
const retentionMs = 30 * 24 * 3600_000;
const maxIncidents = 12;
const maxUploadHistory = 100;
const isBackgroundEvent = (entry) =>
  entry?.kind === "request" &&
  entry?.code === "ok" &&
  !entry?.operationId &&
  !entry?.taskId;
const isBusinessAction = (action) =>
  typeof action === "string" &&
  (Object.hasOwn(catalog.operations, action) ||
    action.startsWith("platform.") ||
    action.startsWith("factory_"));
function snapshotMeta(snapshot) {
  const entries = Array.isArray(snapshot?.entries) ? snapshot.entries : [];
  const meaningful = entries.filter((entry) => !isBackgroundEvent(entry));
  const firstFailure = meaningful.find((entry) =>
    catalog.failures.includes(entry.code),
  );
  let primary = meaningful.find((entry) => isBusinessAction(entry.action));
  if (!primary) {
    primary =
      meaningful.find(
        (entry) => entry.action && Object.hasOwn(catalog.actions, entry.action),
      ) ||
      firstFailure ||
      meaningful[0] ||
      entries[0];
  }
  const last = meaningful.at(-1) || entries.at(-1);
  return {
    kind: snapshot.incident
      ? "incident"
      : snapshot.selectedOperationId
        ? "operation"
        : "window",
    action: primary?.action || firstFailure?.action || "",
    stage: firstFailure?.stage || primary?.stage || last?.stage || "",
    outcome: firstFailure?.code || last?.code || "",
    detail: firstFailure?.detail || last?.detail || "",
    operationId: snapshot.selectedOperationId || primary?.operationId || "",
    taskId: firstFailure?.taskId || primary?.taskId || "",
    windowStart: snapshot.windowStart || entries[0]?.at || snapshot.windowEnd,
    windowEnd: snapshot.windowEnd,
    omitted: snapshot.omitted || 0,
  };
}
const safeID = (value) =>
  typeof value === "string" &&
  /^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(value)
    ? value
    : undefined;

function rawErrorText(error) {
  if (!error) return "";
  if (typeof error === "string") return error;
  return [error.technicalDetail, error.cause?.message, error.message]
    .filter((value) => typeof value === "string" && value.trim())
    .join(" ");
}

function failureKind(error, stage) {
  const message = rawErrorText(error);
  const code = error?.code || error?.cause?.code;
  const diagnosticDetail = error?.diagnosticDetail;
  if (stage === "archive") return "archive";
  if (/退出导致中断|任务已中断|client interrupted/i.test(message))
    return "interrupted";
  if (
    [
      "invalid_container",
      "missing_video",
      "codec_error",
      "probe_failed",
    ].includes(diagnosticDetail) ||
    /codec|unsupported|invalid data|moov atom|格式|解码|缺少视频轨|没有视频|无法读取视频|无法读取该视频/i.test(
      message,
    )
  )
    return "media_format";
  if (
    code === "PROVIDER_TIMEOUT" ||
    code === "ETIMEDOUT" ||
    /timeout|timed out|超时/i.test(message + " " + error?.name)
  )
    return ["script", "tts", "voice", "opening", "preparing"].includes(stage)
      ? "ai_timeout"
      : "network";
  if (
    diagnosticDetail === "encoder_failed" ||
    /ffmpeg|转码|编码器|渲染失败|视频处理失败|视频合成失败/i.test(message) ||
    stage === "render"
  )
    return "transcode";
  if (
    code === "VR_IMPORT_IN_PROGRESS" ||
    code === "ENOENT" ||
    /素材|房源|图片|找不到|不存在|ENOENT/i.test(message)
  )
    return "asset_source";
  if (
    ["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"].includes(code) ||
    /network|fetch failed|ECONN|网络|连接/i.test(message)
  )
    return "network";
  if (
    /供应商|百炼|配音|AI 服务|智能服务|文案/i.test(message) ||
    ["script", "tts", "voice", "opening"].includes(stage)
  )
    return "ai_service";
  return "unknown";
}
// Convert diagnostic evidence into fixed tokens before writing anything to disk.
function errorDetail(error) {
  const diagnosticDetail = error?.diagnosticDetail;
  if (
    [
      "invalid_container",
      "missing_video",
      "codec_error",
      "probe_failed",
      "encoder_failed",
      "ENOSPC",
      "ENOENT",
    ].includes(diagnosticDetail)
  )
    return diagnosticDetail;
  const code = error?.code || error?.cause?.code;
  if (
    [
      "CREDITS_INSUFFICIENT",
      "ACCOUNT_EXPIRED",
      "DEVICE_REPLACED",
      "ACCOUNT_DISABLED",
      "ACCOUNT_ARCHIVED",
      "PASSWORD_CHANGED",
      "PROVIDER_TIMEOUT",
      "unsupported_source",
      "ENOSPC",
      "EACCES",
      "EPERM",
      "ENOENT",
      "ECONNRESET",
      "ECONNREFUSED",
      "ETIMEDOUT",
    ].includes(code)
  )
    return code;
  const message = rawErrorText(error);
  if (/moov atom/i.test(message)) return "invalid_container";
  if (/视频流|视频轨|有效画面|无画面/.test(message)) return "missing_video";
  if (/编解码|codec|解码|unsupported/i.test(message)) return "codec_error";
  if (/ffprobe/i.test(message)) return "probe_failed";
  if (/ffmpeg/i.test(message)) return "encoder_failed";
  if (/ENOSPC|磁盘空间不足/i.test(message)) return "ENOSPC";
  if (/ENOENT/.test(message)) return "ENOENT";
  return undefined;
}
function mediaEvidence(info) {
  if (!Array.isArray(info?.streams)) return {};
  const codec = (stream) =>
    !stream
      ? "none"
      : catalog.codecs.includes(stream.codec_name)
        ? stream.codec_name
        : "other";
  return {
    videoCodec: codec(
      info.streams.find(
        (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
      ),
    ),
    audioCodec: codec(info.streams.find((s) => s.codec_type === "audio")),
  };
}
async function openingStep(action, work, evidence) {
  const context = openingContext.getStore();
  if (!context?.record) return work();
  const started = Date.now();
  context.record({ action, code: "running" });
  try {
    const value = await work();
    context.record({
      action,
      code: "ok",
      durationMs: Date.now() - started,
      ...evidence?.(value),
    });
    return value;
  } catch (error) {
    const exit = error?.code;
    const defaults = {
      opening_probe: ["media_format", "probe_failed"],
      opening_transcode: ["transcode", "encoder_failed"],
      opening_validate: ["media_format", "cause_unknown"],
    };
    const [code, fallback] = defaults[action] ?? ["failed", "cause_unknown"];
    const detail = Object.hasOwn(catalog.openingDetails, exit)
      ? exit
      : errorDetail(error) || fallback;
    context.failures?.set(error, { code, detail });
    context.record({
      action,
      code,
      detail,
      ...(Number.isInteger(exit) &&
        exit >= -2147483648 &&
        exit <= 4294967295 && { exitCode: exit }),
      durationMs: Date.now() - started,
    });
    throw error;
  }
}
function openingAction(method, input) {
  if (method === "panorama.opening-clip-import")
    return input?.seconds === undefined ? "opening_import" : "opening_trim";
  if (method === "panorama.opening-clip-repair") return "opening_repair";
  if (method === "panorama.opening-review-finish") return "opening_save";
}
function desktopStage(method) {
  if (typeof method !== "string") return;
  if (
    /^panorama\.(?:opening-clip-import|opening-clip-trim|music-import|property.*import|import)/.test(
      method,
    )
  )
    return "assets";
  if (method === "panorama.factory-shot-preview") return "assets";
  if (/^voice\.(?:prepare|create|preview)/.test(method)) return "voice";
  if (/^panorama\.(?:start|retry|preview|export)/.test(method)) return "render";
}
function requestStage(route) {
  if (/^\/v1\/(diagnostics|monitor)\//.test(route)) return undefined;
  if (/session|devices\/register/.test(route)) return "session";
  if (/\/credits/.test(route)) return "credits";
  if (/script/.test(route)) return "script";
  if (/tts/.test(route)) return "tts";
  if (/voices/.test(route)) return "voice";
  if (/opening/.test(route)) return "opening";
  if (/^\/v1\/douyin\//.test(route)) return "publish";
  if (/beike/.test(route)) return "beike";
  if (/artifact/.test(route)) return "archive";
  if (/library|properties/.test(route)) return "assets";
  if (/capabilities|catalog/.test(route)) return "catalog";
  return route.startsWith("/v1/") ? "service" : undefined;
}
const phaseState = {
  pending: "queued",
  queued: "queued",
  preparing: "running",
  review: "review",
  running: "running",
  done: "succeeded",
  archiving: "succeeded",
  archived: "succeeded",
  archiveFailed: "succeeded",
  failed: "failed",
  canceled: "canceled",
};
function taskProjection(item, job) {
  const phase = item.phase;
  const archive =
    { archiving: "pending", archived: "succeeded", archiveFailed: "failed" }[
      phase
    ] || "none";
  let state = phaseState[phase];
  if (!state) return;
  let stage =
    {
      archiving: "archive",
      archived: "finished",
      archiveFailed: "archive",
      done: "finished",
      failed: "running",
    }[phase] || phase;
  if (phase === "running" || phase === "failed") {
    stage =
      {
        images: "preparing",
        tts: "tts",
        tts_wait: "tts",
        opening: "opening",
        avatar: "opening",
        render: "render",
        cover: "render",
      }[job?.stage] ||
      (phase === "failed" && item.failureStage === "preparing"
        ? "preparing"
        : "running");
    if (job?.status === "failed" && phase === "running") state = "failed";
  }
  const error = item.error || job?.error;
  const failure =
    archive === "failed"
      ? "archive"
      : state === "failed" || (phase === "review" && item.error)
        ? (phase === "running" ? job?.failureKind : item.failureKind) ||
          job?.failureKind ||
          failureKind(error, stage)
        : "";
  return { state, stage, archive, failure };
}
function projectTasks(state, emit, timestamp = Date.now()) {
  const reports = (state.runtimeReports ??= {});
  const items = state.production?.items || [];
  const jobs = new Map(state.jobs.map((job) => [job.id, job]));
  const linked = new Set(items.map((item) => item.jobId));
  const record = (taskId, item, job) => {
    if (!safeID(taskId) || !Number.isFinite(Date.parse(item.createdAt))) return;
    const next = taskProjection(item, job);
    if (!next) return;
    const prior = reports[taskId];
    if (
      prior &&
      (!item.interruptedPreparation || prior.firstFailure) &&
      Object.keys(next).every((key) => prior[key] === next[key])
    )
      return;
    const changedAt = new Date(
      Math.max(timestamp, Date.parse(item.createdAt)),
    ).toISOString();
    reports[taskId] = {
      taskId,
      createdAt: item.createdAt,
      changedAt,
      revision: (prior?.revision || 0) + 1,
      firstFailure:
        prior?.firstFailure ||
        (item.interruptedPreparation ? "interrupted" : next.failure),
      ...next,
    };
    emit({
      at: changedAt,
      kind: "task",
      operationId: safeID(item.diagnosticOperationId),
      stage: next.stage,
      code: next.failure || next.state,
      taskId,
    });
  };
  for (const item of items) record(item.id, item, jobs.get(item.jobId));
  for (const job of jobs.values()) {
    if (linked.has(job.id)) continue;
    const phase = {
      running: "running",
      succeeded: "done",
      failed: "failed",
      canceled: "canceled",
    }[job.status];
    record(job.id, { ...job, phase }, job);
  }
}
function recentEntries(text, start, end, memory = []) {
  const entries = [];
  const seen = new Set();
  function add(row) {
    const time = Date.parse(row.at);
    if (
      !(time >= start && time <= end) ||
      (row.eventId && seen.has(row.eventId))
    )
      return;
    if (row.eventId) seen.add(row.eventId);
    entries.push(row);
  }
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      add(JSON.parse(line));
    } catch {}
  }
  for (const { entry } of memory) add(entry);
  return entries.slice(-1500);
}

const historyLimit = 512 * 1024;
const recentLimit = 1024 * 1024;
const privateFile = { mode: 0o600 };
const historyNames = (names) =>
  names.filter((n) => /^\d{13}\.jsonl$/.test(n)).sort();
const recordBytes = (rows) => rows.reduce((sum, row) => sum + row.bytes, 0);
function diskRecord(entry) {
  const line = JSON.stringify(entry) + "\n";
  return { entry, line, bytes: Buffer.byteLength(line), time: Date.now() };
}
function hasPending(buffer) {
  return buffer.pendingRecent.length || buffer.pendingHistory.length;
}
function takePending(buffer) {
  buffer.inflightRecent = buffer.pendingRecent;
  buffer.inflightHistory = buffer.pendingHistory;
  buffer.pendingRecent = [];
  buffer.pendingHistory = [];
  buffer.bytes = 0;
}
function requeue(buffer) {
  buffer.pendingRecent = buffer.inflightRecent.concat(buffer.pendingRecent);
  buffer.pendingHistory = buffer.inflightHistory.concat(buffer.pendingHistory);
  buffer.bytes += recordBytes(buffer.inflightRecent);
  buffer.inflightRecent = [];
  buffer.inflightHistory = [];
}

// Share the commit boundaries and rotation rules between the two writers.
// Each yielded fs result is available immediately or after its promise settles.
function* ensureDiskDir(io, dir, dirs) {
  if (!dirs.has(dir)) {
    yield io.mkdir(dir, { recursive: true });
    dirs.add(dir);
  }
}
function* rotateHistory(io, dir, now, day) {
  const names = historyNames(yield io.readdir(dir));
  let total = 0;
  for (const name of names.reverse()) {
    const file = path.join(dir, name);
    const { size } = yield io.stat(file);
    if (
      now - Number(name.slice(0, 13)) >= 7 * 86400000 ||
      total + size > 32 * 1024 * 1024 - historyLimit
    )
      yield io.unlink(file);
    else total += size;
  }
  let timestamp = now;
  while (names.includes(timestamp + ".jsonl")) timestamp++;
  return { file: path.join(dir, timestamp + ".jsonl"), size: 0, day };
}
function* appendChunk(io, state, file, size, text) {
  // Also bounds what stats() can count while the append promise is pending.
  state.appendBoundary = { file, size };
  yield io.appendFile(file, text, privateFile);
  state.appendBoundary = null;
}
function* writeRecent(io, dir, state) {
  const records = state.inflightRecent;
  if (!records.length) return;
  const file = path.join(dir, "recent.jsonl");
  if (state.recentSize === undefined) {
    try {
      state.recentSize = (yield io.stat(file)).size;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      state.recentSize = 0;
    }
  }
  const bytes = recordBytes(records);
  const text = records.map((row) => row.line).join("");
  if (state.recentSize + bytes <= recentLimit) {
    yield* appendChunk(io, state, file, state.recentSize, text);
    state.recentSize += bytes;
  } else {
    const prior = state.recentSize ? yield io.readFile(file, "utf8") : "";
    const now = records[0].time;
    const retained = recentEntries(prior, now - windowMs, now);
    let compacted =
      retained.map((row) => JSON.stringify(row) + "\n").join("") + text;
    if (Buffer.byteLength(compacted) > recentLimit) {
      // A large batch may itself span more than the retained window. Keep the
      // newest arrival even when it reports a fault with an older timestamp.
      const last = records.at(-1);
      const earlier = recentEntries(
        compacted.slice(0, -last.line.length),
        last.time - windowMs,
        last.time,
      );
      compacted =
        earlier
          .slice(-1499)
          .map((row) => JSON.stringify(row) + "\n")
          .join("") + last.line;
    }
    yield io.writeFile(file + ".tmp", compacted, privateFile);
    yield io.rename(file + ".tmp", file);
    state.recentSize = Buffer.byteLength(compacted);
  }
  records.length = 0;
}
function* writeHistory(io, dir, state, dirs) {
  const records = state.inflightHistory;
  while (records.length) {
    const first = records[0];
    const day = Math.floor(first.time / 86400000);
    if (
      state.historyWriter?.day !== day ||
      state.historyWriter.size + first.bytes > historyLimit
    ) {
      yield* ensureDiskDir(io, dir, dirs);
      state.historyWriter = yield* rotateHistory(io, dir, first.time, day);
    }
    const writer = state.historyWriter;
    let count = 0,
      bytes = 0;
    do {
      bytes += records[count++].bytes;
    } while (
      count < records.length &&
      Math.floor(records[count].time / 86400000) === day &&
      writer.size + bytes + records[count].bytes <= historyLimit
    );
    const text = records
      .slice(0, count)
      .map((row) => row.line)
      .join("");
    yield* appendChunk(io, state, writer.file, writer.size, text);
    writer.size += bytes;
    records.splice(0, count);
  }
}
function* writeBatch(io, dir, state, dirs) {
  const operations = path.join(dir, "operations");
  for (let attempt = 0; ; attempt++) {
    try {
      // A failed append can leave a prefix on disk. Roll it back before retry,
      // even if the next flush uses the other writer.
      if (state.appendBoundary) {
        const { file, size } = state.appendBoundary;
        try {
          yield io.truncate(file, size);
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        state.appendBoundary = null;
      }
      yield* ensureDiskDir(io, dir, dirs);
      yield* writeRecent(io, dir, state);
      yield* writeHistory(io, operations, state, dirs);
      return;
    } catch (error) {
      if (error.code !== "ENOENT" || attempt) throw error;
      dirs.delete(dir);
      dirs.delete(operations);
      state.recentSize = undefined;
      state.historyWriter = null;
    }
  }
}
async function writeBatchAsync(dir, buffer, dirs) {
  const batch = writeBatch(fs.promises, dir, buffer, dirs);
  let step = batch.next();
  while (!step.done) {
    let result;
    try {
      result = await step.value;
    } catch (error) {
      step = batch.throw(error);
      continue;
    }
    step = batch.next(result);
  }
}
function writeBatchSync(dir, buffer, dirs) {
  const batch = writeBatch(
    {
      mkdir: fs.mkdirSync,
      readdir: fs.readdirSync,
      stat: fs.statSync,
      unlink: fs.unlinkSync,
      readFile: fs.readFileSync,
      writeFile: fs.writeFileSync,
      rename: fs.renameSync,
      appendFile: fs.appendFileSync,
      truncate: fs.truncateSync,
    },
    dir,
    buffer,
    dirs,
  );
  let step = batch.next();
  while (!step.done) step = batch.next(step.value);
}
class DesktopObservability {
  constructor(
    workflow,
    currentUser,
    send,
    version,
    { flushDelayMs = 500 } = {},
  ) {
    this.workflow = workflow;
    this.currentUser = currentUser;
    this.send = send;
    this.version = version;
    this.timers = new Map();
    this.syncing = new Set();
    this.uploads = new Map();
    this.incidentIndex = new Map();
    this.flushDelayMs = flushDelayMs;
    this.ensuredDirs = new Set();
    this.buffers = new Map();
    this.diskFlushChain = Promise.resolve();
    this.diskTimer = null;
    this.polls = new Map();
  }
  directoryPath(owner) {
    return path.join(this.workflow.directory(owner), "diagnostics");
  }
  directory(owner) {
    return this.ensureDir(this.directoryPath(owner));
  }
  ensureDir(dir) {
    if (!this.ensuredDirs.has(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      this.ensuredDirs.add(dir);
    }
    return dir;
  }
  withDirectory(dir, operation) {
    this.ensureDir(dir);
    try {
      return operation();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      this.ensuredDirs.delete(dir);
      this.ensureDir(dir);
      return operation();
    }
  }
  replaceFile(file, text) {
    this.withDirectory(path.dirname(file), () => {
      fs.writeFileSync(file + ".tmp", text, privateFile);
      fs.renameSync(file + ".tmp", file);
    });
  }
  flushPolls(owner) {
    const bucket = this.polls.get(owner);
    if (!bucket) return;
    this.polls.delete(owner);
    for (const entry of bucket.stages.values())
      this.appendHistory(owner, entry);
  }
  historyFiles(owner) {
    const dir = path.join(this.directory(owner), "operations");
    return {
      dir,
      files: historyNames(this.withDirectory(dir, () => fs.readdirSync(dir))),
    };
  }
  buffer(owner) {
    let buffer = this.buffers.get(owner);
    if (!buffer) {
      buffer = {
        pendingRecent: [],
        pendingHistory: [],
        inflightRecent: [],
        inflightHistory: [],
        bytes: 0,
        flushing: null,
        recentSize: undefined,
        historyWriter: null,
      };
      this.buffers.set(owner, buffer);
    }
    return buffer;
  }
  appendHistory(owner, entry, record) {
    if (
      entry.kind === "request" &&
      entry.code === "ok" &&
      !entry.operationId &&
      !entry.taskId &&
      entry.action !== "poll_summary"
    ) {
      const minute = entry.at.slice(0, 16);
      let bucket = this.polls.get(owner);
      if (!bucket || bucket.minute !== minute) {
        this.flushPolls(owner);
        bucket = { minute, stages: new Map() };
        this.polls.set(owner, bucket);
      }
      const prior = bucket.stages.get(entry.stage);
      bucket.stages.set(entry.stage, {
        at: entry.at,
        kind: "request",
        stage: entry.stage,
        action: "poll_summary",
        code: "ok",
        count: Math.min(100000, (prior?.count || 0) + 1),
      });
      return;
    }
    this.buffer(owner).pendingHistory.push(record ?? diskRecord(entry));
  }
  flushDiskAsync(owner) {
    const flushes = [];
    for (const key of owner === undefined ? this.buffers.keys() : [owner]) {
      const buffer = this.buffers.get(key);
      if (!buffer) continue;
      if (!buffer.flushing && hasPending(buffer)) {
        takePending(buffer);
        buffer.flushing = this.diskFlushChain.then(async () => {
          try {
            for (;;) {
              await writeBatchAsync(
                this.directoryPath(key),
                buffer,
                this.ensuredDirs,
              );
              if (!hasPending(buffer)) break;
              takePending(buffer);
            }
          } catch (error) {
            requeue(buffer);
            this.scheduleDiskFlush();
            throw error;
          } finally {
            buffer.flushing = null;
          }
        });
        this.diskFlushChain = buffer.flushing.catch(() => {});
      }
      if (buffer.flushing) flushes.push(buffer.flushing);
    }
    if (flushes.length <= 1) return flushes[0] ?? Promise.resolve();
    return Promise.allSettled(flushes).then((results) => {
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    });
  }
  flushDiskSync(owner) {
    let firstError;
    for (const key of owner === undefined ? this.buffers.keys() : [owner]) {
      const buffer = this.buffers.get(key);
      if (!buffer || buffer.flushing || !hasPending(buffer)) continue;
      takePending(buffer);
      try {
        writeBatchSync(this.directoryPath(key), buffer, this.ensuredDirs);
      } catch (error) {
        requeue(buffer);
        this.scheduleDiskFlush();
        firstError ??= error;
      }
    }
    if (firstError) throw firstError;
  }
  scheduleDiskFlush(immediate = false) {
    if (this.closing) return;
    if (immediate) {
      clearTimeout(this.diskTimer);
      this.diskTimer = null;
      void this.flushDiskAsync().catch(() => {});
    } else if (!this.diskTimer) {
      this.diskTimer = setTimeout(() => {
        this.diskTimer = null;
        void this.flushDiskAsync().catch(() => {});
      }, this.flushDelayMs);
      this.diskTimer.unref();
    }
  }
  async shutdown() {
    this.closing = true;
    clearTimeout(this.diskTimer);
    this.diskTimer = null;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await this.diskFlushChain;
    let retrying = false;
    do {
      for (const owner of this.polls.keys()) this.flushPolls(owner);
      try {
        await this.flushDiskAsync();
        retrying = false;
      } catch (error) {
        if (retrying) throw error;
        retrying = true;
      }
    } while (this.polls.size || [...this.buffers.values()].some(hasPending));
  }
  async history(owner, start, end, operationId) {
    this.flushPolls(owner);
    await this.flushDiskAsync(owner);
    const out = [];
    const { dir, files } = this.historyFiles(owner);
    const cutoff = Date.now() - 7 * 86400000;
    for (const name of files) {
      if (Number(name.slice(0, 13)) > end + 86400000) continue;
      const file = path.join(dir, name);
      let data;
      try {
        if ((await fs.promises.stat(file)).mtimeMs < Math.max(cutoff, start))
          continue;
        data = await fs.promises.readFile(file, "utf8");
      } catch (error) {
        if (error.code === "ENOENT") continue;
        throw error;
      }
      for (const line of data.split("\n")) {
        if (!line) continue;
        try {
          const row = JSON.parse(line),
            t = Date.parse(row.at);
          if (
            t >= Math.max(start, cutoff) &&
            t <= end &&
            (!operationId || row.operationId === operationId)
          )
            out.push(row);
        } catch {}
      }
    }
    return out;
  }
  recent(owner, end) {
    try {
      this.flushDiskSync(owner);
    } catch {
      // The uncommitted suffix is back in memory. An independent incident
      // file can still be saved if a recent or history append failed.
    }
    const file = path.join(this.directory(owner), "recent.jsonl");
    const buffer = this.buffers.get(owner);
    const memory = buffer
      ? buffer.inflightRecent.concat(buffer.pendingRecent)
      : [];
    const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
    return recentEntries(text, end - windowMs, end, memory);
  }
  log(owner, entry) {
    if (!owner) return;
    entry = { ...entry, eventId: randomUUID() };
    sentry.addDiagnosticBreadcrumb(entry);
    // Only internal callers construct entries; raw messages, headers, routes and paths never enter the log.
    try {
      const buffer = this.buffer(owner);
      const record = diskRecord(entry);
      buffer.pendingRecent.push(record);
      buffer.bytes += record.bytes;
      this.appendHistory(owner, entry, record);
      if (catalog.failures.includes(entry.code))
        return this.capture(owner, entry);
      if (!buffer.flushing)
        this.scheduleDiskFlush(
          buffer.bytes >= 256 * 1024 || buffer.pendingRecent.length >= 500,
        );
    } catch {
      this.scheduleDiskFlush();
    }
  }
  incidentDirectory(owner) {
    const dir = path.join(this.directory(owner), "incidents");
    return this.ensureDir(dir);
  }
  incidentSummary(snapshot) {
    const trigger = snapshot.entries.at(-1);
    const {
      at,
      stage,
      code,
      action,
      detail,
      taskId,
      operationId,
      assetId,
      requestId,
    } = trigger;
    return {
      id: snapshot.id,
      at,
      stage,
      code,
      action,
      detail,
      taskId,
      operationId,
      assetId,
      requestId,
      entries: snapshot.entries.length,
      windowStart: snapshot.entries[0]?.at || snapshot.windowEnd,
      windowEnd: snapshot.windowEnd,
    };
  }
  incidentDetail(owner, id) {
    if (!safeID(id) || !this.incidents(owner).some((row) => row.id === id))
      throw Error("这份故障现场已上传或已过期");
    const file = path.join(this.incidentDirectory(owner), id + ".json");
    const snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      id: snapshot.id,
      version: snapshot.version,
      incident: true,
      windowStart: snapshot.entries[0]?.at || snapshot.windowEnd,
      windowEnd: snapshot.windowEnd,
      triggerAt: snapshot.triggerAt,
      triggerEventId: snapshot.triggerEventId,
      entries: snapshot.entries,
    };
  }
  uploadsFile(owner) {
    return path.join(this.directory(owner), "uploads.json");
  }
  uploadHistory(owner) {
    const file = this.uploadsFile(owner);
    if (!fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!Array.isArray(parsed)) return [];
      const now = Date.now();
      return parsed
        .filter(
          (row) =>
            row &&
            typeof row.id === "string" &&
            (!row.expiresAt || Date.parse(row.expiresAt) > now),
        )
        .sort(
          (a, b) =>
            Date.parse(b.uploadedAt || 0) - Date.parse(a.uploadedAt || 0),
        );
    } catch {
      return [];
    }
  }
  recordUpload(owner, snapshot, receipt) {
    try {
      const now = Date.now();
      const meta = snapshotMeta(snapshot);
      const record = {
        id: receipt.id,
        uploadedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + retentionMs).toISOString(),
        entries:
          typeof receipt.entries === "number"
            ? receipt.entries
            : snapshot.entries.length,
        ...meta,
      };
      const next = [
        record,
        ...this.uploadHistory(owner).filter((row) => row.id !== record.id),
      ].slice(0, maxUploadHistory);
      this.replaceFile(this.uploadsFile(owner), JSON.stringify(next));
    } catch {}
  }
  incidents(owner) {
    const dir = this.incidentDirectory(owner);
    if (!this.incidentIndex.has(owner)) {
      const rows = [];
      for (const file of this.withDirectory(dir, () => fs.readdirSync(dir))) {
        if (!file.endsWith(".json") || !safeID(file.slice(0, -5))) continue;
        try {
          const snapshot = JSON.parse(
            fs.readFileSync(path.join(dir, file), "utf8"),
          );
          if (snapshot.id === file.slice(0, -5))
            rows.push(this.incidentSummary(snapshot));
        } catch {}
      }
      this.incidentIndex.set(
        owner,
        rows.sort((a, b) => b.at.localeCompare(a.at)),
      );
    }
    const rows = this.incidentIndex.get(owner);
    for (let i = rows.length - 1; i >= 0; i--) {
      if (
        i < maxIncidents &&
        Date.now() - Date.parse(rows[i].at) <= retentionMs
      )
        continue;
      if (!this.uploads.has(owner + "/" + rows[i].id))
        this.removeIncident(owner, rows[i].id);
    }
    return rows;
  }
  removeIncident(owner, id) {
    fs.rmSync(path.join(this.incidentDirectory(owner), id + ".json"), {
      force: true,
    });
    fs.rmSync(path.join(this.incidentDirectory(owner), id + ".json.upload"), {
      force: true,
    });
    const rows = this.incidentIndex.get(owner);
    const i = rows?.findIndex((row) => row.id === id);
    if (i >= 0) rows.splice(i, 1);
  }
  capture(owner, event) {
    const end = Date.parse(event.at);
    const entries = this.recent(owner, end);
    const rows = this.incidents(owner);
    const prior = rows.find((row) => {
      if (event.operationId) return row.operationId === event.operationId;
      if (end - Date.parse(row.at) > windowMs) return false;
      if (event.taskId) return row.taskId === event.taskId;
      if (event.assetId)
        return row.assetId === event.assetId && row.action === event.action;
      return (
        !row.taskId &&
        !row.operationId &&
        !row.assetId &&
        row.stage === event.stage &&
        row.code === event.code
      );
    });
    if (prior) return prior.id;
    const snapshot = {
      id: randomUUID(),
      version: this.version(),
      windowEnd: event.at,
      incident: true,
      triggerEventId: event.eventId,
      entries,
    };
    this.replaceFile(
      path.join(this.incidentDirectory(owner), snapshot.id + ".json"),
      JSON.stringify(snapshot),
    );
    rows.unshift(this.incidentSummary(snapshot));
    this.incidents(owner);
    return snapshot.id;
  }
  wake(owner, delay = 250) {
    if (
      this.closing ||
      !this.currentUser() ||
      owner !== this.workflow.owner(this.currentUser()) ||
      this.timers.has(owner) ||
      this.syncing.has(owner)
    )
      return;
    const timer = setTimeout(() => {
      this.timers.delete(owner);
      void this.flush(owner);
    }, delay);
    timer.unref?.();
    this.timers.set(owner, timer);
  }
  async flush(owner) {
    if (
      !this.currentUser() ||
      owner !== this.workflow.owner(this.currentUser()) ||
      this.syncing.has(owner)
    )
      return;
    this.syncing.add(owner);
    let retry = false,
      delay = 250;
    try {
      const state = this.workflow.store(owner);
      const pending = Object.values(state.runtimeReports || {})
        .filter((row) => row.ack !== row.revision)
        .slice(0, 100);
      if (!pending.length) return;
      const sent = pending.map(({ ack, ...row }) => row);
      await this.send("/v1/monitor/tasks", { tasks: sent });
      if (
        !this.currentUser() ||
        owner !== this.workflow.owner(this.currentUser())
      )
        return;
      for (const snapshot of sent) {
        const row = state.runtimeReports[snapshot.taskId];
        if (row?.revision === snapshot.revision) row.ack = snapshot.revision;
      }
      this.workflow.persist(owner);
      retry = Object.values(state.runtimeReports).some(
        (row) => row.ack !== row.revision,
      );
    } catch {
      retry = true;
      delay = 30000;
    } finally {
      this.syncing.delete(owner);
      if (retry) this.wake(owner, delay);
    }
  }
  pending(owner) {
    const file = path.join(this.directory(owner), "pending.json");
    if (!fs.existsSync(file)) return null;
    const snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Date.now() - Date.parse(snapshot.windowEnd) > 30 * 24 * 3600_000) {
      fs.unlinkSync(file);
      return null;
    }
    return snapshot;
  }
  pendingSummary(owner) {
    const snapshot = this.pending(owner);
    if (!snapshot) return null;
    return {
      id: snapshot.id,
      count: Array.isArray(snapshot.entries) ? snapshot.entries.length : 0,
      ...snapshotMeta(snapshot),
    };
  }
  discardPending(owner) {
    if (this.uploads.has(owner + "/recent"))
      throw Error("当前正在上传原日志，请稍候");
    fs.rmSync(path.join(this.directory(owner), "pending.json"), {
      force: true,
    });
    return true;
  }
  stats(owner) {
    this.flushPolls(owner);
    this.flushDiskSync(owner);
    const { dir, files } = this.historyFiles(owner);
    const buffer = this.buffers.get(owner);
    const memoryBytes = buffer
      ? recordBytes(buffer.inflightHistory) + recordBytes(buffer.pendingHistory)
      : 0;
    let usedBytes = memoryBytes;
    for (const name of files) {
      try {
        const file = path.join(dir, name);
        const size = fs.statSync(file).size;
        // The OS may expose appended bytes before the promise settles.
        usedBytes +=
          buffer?.appendBoundary?.file === file
            ? Math.min(size, buffer.appendBoundary.size)
            : size;
      } catch {}
    }
    return {
      usedBytes,
      limitBytes: 32 * 1024 * 1024,
      retentionDays: 7,
      fileCount: files.length || (memoryBytes ? 1 : 0),
      incidentCount: this.incidents(owner).length,
      maxIncidents,
      uploadCount: this.uploadHistory(owner).length,
      pending: this.pendingSummary(owner),
    };
  }
  async listLogs(owner, options = {}) {
    const now = Date.now();
    const cutoff = now - 7 * 86400000;
    const mode = options.mode === "events" ? "events" : "operations";
    const end = Number.isFinite(Number(options.end))
      ? Math.min(now, Number(options.end))
      : now;
    const start = Number.isFinite(Number(options.start))
      ? Math.max(cutoff, Math.min(end, Number(options.start)))
      : cutoff;
    const status = typeof options.status === "string" ? options.status : "all";
    const stageFilter =
      Array.isArray(options.stages) && options.stages.length
        ? new Set(options.stages.filter((s) => typeof s === "string"))
        : null;
    const keyword =
      typeof options.keyword === "string"
        ? options.keyword.trim().toLowerCase()
        : "";
    const includePolls = options.includePolls === true;
    const page = Math.max(1, Math.floor(Number(options.page) || 1));
    const pageSize = Math.min(
      100,
      Math.max(1, Math.floor(Number(options.pageSize) || 15)),
    );
    const rows = await this.history(owner, start, end);
    const matchesStatus = (code, hasFailure) => {
      if (status === "failed")
        return hasFailure || catalog.failures.includes(code);
      if (status === "blocked") return code === "blocked";
      if (status === "ok")
        return code === "ok" || code === "succeeded" || code === "observed";
      return true;
    };
    const matchesKeyword = (fields) => {
      if (!keyword) return true;
      return fields.some(
        (value) =>
          typeof value === "string" && value.toLowerCase().includes(keyword),
      );
    };
    if (mode === "events") {
      let hiddenPolls = 0;
      let total = 0;
      let failedCount = 0;
      const offset = (page - 1) * pageSize;
      const items = [];
      for (let i = rows.length - 1; i >= 0; i--) {
        const row = rows[i];
        const bg = isBackgroundEvent(row);
        if (bg && !includePolls) {
          hiddenPolls += row.count || 1;
          continue;
        }
        const rowFailed = catalog.failures.includes(row.code);
        if (stageFilter && !stageFilter.has(row.stage)) continue;
        if (!matchesStatus(row.code, rowFailed)) continue;
        const actionLabel = row.action ? catalog.actions[row.action] || "" : "";
        if (
          !matchesKeyword([
            actionLabel,
            row.action,
            row.stage,
            row.code,
            row.detail,
            row.operationId,
            row.taskId,
            row.requestId,
          ])
        )
          continue;
        if (rowFailed) failedCount++;
        if (total >= offset && items.length < pageSize)
          items.push({
            ...row,
            id: row.eventId || `${row.at}-${i}`,
            hasFailure: rowFailed,
          });
        total++;
      }
      return { mode, items, total, page, pageSize, failedCount, hiddenPolls };
    }
    let hiddenPolls = 0;
    const groups = new Map();
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const bg = isBackgroundEvent(row);
      if (bg && !includePolls) {
        hiddenPolls += row.count || 1;
        continue;
      }
      const key = row.operationId
        ? "op:" + row.operationId
        : row.taskId
          ? "task:" + row.taskId
          : "ev:" + (row.eventId || `${row.at}-${i}`);
      let group = groups.get(key);
      if (!group) {
        group = {
          id: key,
          operationId: row.operationId || "",
          taskId: row.taskId || "",
          requestId: row.requestId || "",
          assetId: row.assetId || "",
          startedAt: row.at,
          endedAt: row.at,
          primaryAction: "",
          primaryBusiness: false,
          primaryStage: row.stage,
          firstFailure: null,
          hasBlocked: false,
          lastMeaningful: null,
          lastEvent: row,
          eventCount: 0,
          failedEvents: 0,
          singleDurationMs: row.durationMs,
          bgCount: 0,
          actionsSeen: new Set(),
          detailsSeen: new Set(),
        };
        groups.set(key, group);
      }
      if (Date.parse(row.at) < Date.parse(group.startedAt))
        group.startedAt = row.at;
      if (Date.parse(row.at) >= Date.parse(group.endedAt)) {
        group.endedAt = row.at;
        group.lastEvent = row;
      }
      if (row.taskId && !group.taskId) group.taskId = row.taskId;
      if (row.operationId && !group.operationId)
        group.operationId = row.operationId;
      if (row.requestId && !group.requestId) group.requestId = row.requestId;
      if (row.assetId && !group.assetId) group.assetId = row.assetId;
      if (row.action) group.actionsSeen.add(row.action);
      if (row.detail) group.detailsSeen.add(row.detail);
      if (bg) {
        group.bgCount += row.count || 1;
      } else {
        group.eventCount += 1;
        group.lastMeaningful = row;
      }
      if (row.action && Object.hasOwn(catalog.actions, row.action)) {
        const business = isBusinessAction(row.action);
        if (
          !group.primaryAction ||
          (business && !group.primaryBusiness) ||
          (!group.primaryBusiness &&
            row.kind === "desktop" &&
            !Object.hasOwn(catalog.actions, group.primaryAction))
        ) {
          group.primaryAction = row.action;
          group.primaryBusiness = business;
          group.primaryStage = row.stage;
        }
      }
      if (catalog.failures.includes(row.code)) {
        group.failedEvents += 1;
        if (!group.firstFailure) group.firstFailure = row;
      }
      if (row.code === "blocked") group.hasBlocked = true;
    }
    const aggregated = [];
    let failedCount = 0;
    for (const group of groups.values()) {
      const outcome = group.firstFailure
        ? group.firstFailure.code
        : group.hasBlocked
          ? "blocked"
          : (group.lastMeaningful || group.lastEvent).code;
      const hasFailure = Boolean(group.firstFailure);
      const stage =
        group.firstFailure?.stage ||
        group.primaryStage ||
        (group.lastMeaningful || group.lastEvent).stage;
      const action =
        group.primaryAction ||
        group.firstFailure?.action ||
        (group.lastMeaningful || group.lastEvent).action ||
        "";
      const detail =
        group.firstFailure?.detail ||
        (group.lastMeaningful || group.lastEvent).detail ||
        "";
      const httpStatus =
        group.firstFailure?.status ||
        (group.lastMeaningful || group.lastEvent).status;
      const exitCode =
        group.firstFailure?.exitCode ??
        (group.lastMeaningful || group.lastEvent).exitCode;
      const spanMs = Math.max(
        0,
        Date.parse(group.endedAt) - Date.parse(group.startedAt),
      );
      const durationMs =
        group.eventCount > 1
          ? spanMs
          : typeof group.singleDurationMs === "number"
            ? group.singleDurationMs
            : spanMs;
      if (stageFilter && !stageFilter.has(stage)) continue;
      if (!matchesStatus(outcome, hasFailure)) continue;
      const searchable = [
        action,
        catalog.actions[action] || "",
        group.firstFailure?.action || "",
        group.firstFailure?.action
          ? catalog.actions[group.firstFailure.action] || ""
          : "",
        stage,
        outcome,
        detail,
        group.operationId,
        group.taskId,
        group.requestId,
        ...[...group.actionsSeen].map((a) => catalog.actions[a] || a),
        ...group.detailsSeen,
      ];
      if (!matchesKeyword(searchable)) continue;
      if (hasFailure) failedCount++;
      aggregated.push({
        id: group.id,
        operationId: group.operationId || undefined,
        taskId: group.taskId || undefined,
        requestId: group.requestId || undefined,
        assetId: group.assetId || undefined,
        startedAt: group.startedAt,
        endedAt: group.endedAt,
        action,
        failedAction: group.firstFailure?.action || undefined,
        stage,
        outcome,
        detail: detail || undefined,
        status: httpStatus || undefined,
        exitCode,
        durationMs,
        eventCount: Math.max(1, group.eventCount),
        bgCount: group.bgCount,
        hasFailure,
        failedEvents: group.failedEvents,
      });
    }
    aggregated.sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt));
    const offset = (page - 1) * pageSize;
    return {
      mode,
      items: aggregated.slice(offset, offset + pageSize),
      total: aggregated.length,
      page,
      pageSize,
      failedCount,
      hiddenPolls,
    };
  }
  async operationDetail(owner, query = {}) {
    const end = Date.now();
    const cutoff = end - 7 * 86400000;
    if (safeID(query.operationId)) {
      const entries = (
        await this.history(owner, cutoff, end, query.operationId)
      ).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return {
        kind: "operation",
        operationId: query.operationId,
        taskId: entries.find((e) => e.taskId)?.taskId,
        windowStart: entries[0]?.at,
        windowEnd: entries.at(-1)?.at,
        entries,
      };
    }
    if (safeID(query.taskId)) {
      const entries = (await this.history(owner, cutoff, end))
        .filter((e) => e.taskId === query.taskId)
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      return {
        kind: "task",
        taskId: query.taskId,
        operationId: entries.find((e) => e.operationId)?.operationId,
        windowStart: entries[0]?.at,
        windowEnd: entries.at(-1)?.at,
        entries,
      };
    }
    const anchor = Date.parse(query.at);
    if (Number.isFinite(anchor)) {
      const start = Math.max(cutoff, anchor - 2 * 60_000);
      const stop = Math.min(end, anchor + 2 * 60_000);
      const entries = (await this.history(owner, start, stop))
        .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
        .slice(-200);
      return {
        kind: "window",
        windowStart: entries[0]?.at || new Date(start).toISOString(),
        windowEnd: entries.at(-1)?.at || new Date(stop).toISOString(),
        entries,
      };
    }
    throw Error("日志查询参数无效");
  }
  async selection(owner, end, choice, startup = []) {
    const start = Number(choice.start),
      stop = Number(choice.end);
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(stop) ||
      start > stop ||
      (!choice.operationId && start < end - 7 * 86400000 - 60000) ||
      stop > end ||
      (!choice.operationId && stop - start > 3600000)
    )
      throw Error("请选择最近七天内不超过一小时的时段");
    if (choice.operationId && !safeID(choice.operationId))
      throw Error("操作编号无效");
    const rows = await this.history(owner, start, stop, choice.operationId);
    if (!rows.length && (choice.operationId || !startup.length))
      throw Error("所选时段没有已记录的操作");
    if (choice.operationId) {
      const first = Date.parse(rows[0].at);
      const context = (
        await this.history(owner, first - windowMs, first)
      ).filter(
        (row) =>
          row.operationId !== choice.operationId && row.kind === "desktop",
      );
      rows.unshift(...context);
    }
    const loginSteps = startup.filter((row) => {
      const at = Date.parse(row.at);
      return at >= stop - 7 * 86400000 && at <= stop;
    });
    rows.push(...loginSteps);
    rows.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    if (!rows.length) throw Error("所选时段没有已记录的操作");
    const first = Date.parse(rows[0].at);
    return {
      ...this.makeReport(
        rows,
        choice.operationId ? first : Math.min(first, start),
        stop,
      ),
      selectedOperationId: choice.operationId,
    };
  }
  makeReport(rows, start, end) {
    const limit = 48000;
    let entries = rows;
    if (rows.length > limit) {
      const keep = new Set([0, rows.length - 1]);
      for (let i = rows.length - 1; i >= 0 && keep.size < limit; i--) {
        if (
          rows[i].action &&
          (rows[i].kind === "desktop" ||
            catalog.failures.includes(rows[i].code))
        )
          keep.add(i);
      }
      for (let i = rows.length - 1; i >= 0 && keep.size < limit; i--)
        keep.add(i);
      entries = rows.filter((_, i) => keep.has(i));
    }
    return {
      id: randomUUID(),
      version: this.version(),
      windowStart: new Date(start).toISOString(),
      windowEnd: new Date(end).toISOString(),
      entries,
      omitted: rows.length - entries.length,
    };
  }
  async upload(owner, end, incidentId, choice, startup) {
    const key = owner + "/" + (incidentId || "recent");
    if (this.uploads.has(key)) return this.uploads.get(key);
    const pending = Promise.resolve()
      .then(() => this.sendSnapshot(owner, end, incidentId, choice, startup))
      .finally(() => this.uploads.delete(key));
    this.uploads.set(key, pending);
    return pending;
  }
  async sendSnapshot(owner, end, incidentId, choice, startup) {
    await this.flushDiskAsync(owner);
    if (
      incidentId &&
      (!safeID(incidentId) ||
        !this.incidents(owner).some((row) => row.id === incidentId))
    )
      throw Error("这份故障现场已上传或已过期");
    const file = incidentId
      ? path.join(this.incidentDirectory(owner), incidentId + ".json")
      : path.join(this.directory(owner), "pending.json");
    let snapshot =
      (incidentId
        ? JSON.parse(fs.readFileSync(file, "utf8"))
        : this.pending(owner)) ||
      (choice
        ? await this.selection(owner, end, choice, startup)
        : {
            id: randomUUID(),
            version: this.version(),
            windowEnd: new Date(end).toISOString(),
            entries: this.recent(owner, end),
          });
    if (incidentId && snapshot.entries.at(-1)?.operationId) {
      const frozen = file + ".upload";
      if (fs.existsSync(frozen))
        snapshot = JSON.parse(fs.readFileSync(frozen, "utf8"));
      else {
        const trigger = snapshot.entries.at(-1);
        const tail = await this.history(
          owner,
          Date.parse(trigger.at),
          end,
          trigger.operationId,
        );
        const triggerOffset = tail.findIndex((row) =>
          trigger.eventId
            ? row.eventId === trigger.eventId
            : row.at === trigger.at &&
              row.action === trigger.action &&
              row.code === trigger.code,
        );
        const following =
          triggerOffset < 0 ? [] : tail.slice(triggerOffset + 1);
        // Preserve the original fault window when later rows only repeat the same failure.
        if (
          following.some(
            (row) =>
              row.action !== trigger.action ||
              !catalog.failures.includes(row.code),
          )
        ) {
          const before = snapshot.entries.filter(
            (row) =>
              row.kind !== "request" || row.code !== "ok" || row.operationId,
          );
          const entries = [...before, ...following];
          snapshot = {
            ...this.makeReport(
              entries,
              Date.parse(before[0].at),
              Date.parse(entries.at(-1).at),
            ),
            id: incidentId,
            version: snapshot.version,
            incident: true,
            triggerAt: trigger.at,
            triggerEventId: trigger.eventId,
          };
        }
        this.replaceFile(frozen, JSON.stringify(snapshot));
      }
    }
    if (!incidentId) this.replaceFile(file, JSON.stringify(snapshot));
    return Promise.resolve()
      .then(async () => {
        if (
          !this.currentUser() ||
          owner !== this.workflow.owner(this.currentUser())
        )
          throw Error("账号已切换");
        const size = 750;
        if (snapshot.entries.length <= 1500)
          return this.send("/v1/diagnostics/upload", snapshot);
        const total = Math.ceil(snapshot.entries.length / size);
        for (let part = 0; part < total; part++) {
          if (
            !this.currentUser() ||
            this.workflow.owner(this.currentUser()) !== owner
          )
            throw Error("账号已切换");
          const receipt = await this.send("/v1/diagnostics/upload", {
            ...snapshot,
            entries: snapshot.entries.slice(part * size, (part + 1) * size),
            part: part + 1,
            parts: total,
          });
          if (receipt?.id !== snapshot.id) throw Error("分段回执无效");
          if (part + 1 === total) return receipt;
        }
      })
      .then((receipt) => {
        if (receipt?.id !== snapshot.id) throw Error("日志回执无效");
        this.recordUpload(owner, snapshot, receipt);
        if (incidentId) this.removeIncident(owner, incidentId);
        else fs.unlinkSync(file);
        return receipt;
      });
  }
}
module.exports = {
  DesktopObservability,
  projectTasks,
  taskContext,
  openingContext,
  operationContext,
  openingAction,
  openingStep,
  mediaEvidence,
  catalog,
  safeID,
  requestStage,
  failureKind,
  errorDetail,
  desktopStage,
};
