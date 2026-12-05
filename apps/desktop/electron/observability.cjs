const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");

const taskContext = new AsyncLocalStorage();
const operationContext = new AsyncLocalStorage();
const openingContext = new AsyncLocalStorage();
const catalog = require("../../../services/cloud/diagnostic_catalog.json");
const windowMs = 5 * 60_000;
const retentionMs = 30 * 24 * 3600_000;
const maxIncidents = 12;
const safeID = (value) =>
  typeof value === "string" &&
  /^(?:[a-f\d]{32}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(value)
    ? value
    : undefined;

function failureKind(error, stage) {
  const message = String(error?.message || error || "");
  if (stage === "archive") return "archive";
  if (/退出导致中断|任务已中断|client interrupted/i.test(message))
    return "interrupted";
  if (
    /codec|unsupported|invalid data|moov atom|格式|解码|缺少视频轨|没有视频|无法读取视频/i.test(
      message,
    )
  )
    return "media_format";
  if (
    error?.code === "PROVIDER_TIMEOUT" ||
    /timeout|timed out|超时/i.test(message + " " + error?.name)
  )
    return ["script", "tts", "voice", "opening", "preparing"].includes(stage)
      ? "ai_timeout"
      : "network";
  if (/ffmpeg|转码|编码器|渲染失败/i.test(message) || stage === "render")
    return "transcode";
  if (/素材|房源|图片|找不到|不存在|ENOENT/i.test(message))
    return "asset_source";
  if (/network|fetch failed|ECONN|网络|连接/i.test(message)) return "network";
  if (
    /供应商|百炼|配音|AI 服务|文案/i.test(message) ||
    ["script", "tts", "voice", "opening"].includes(stage)
  )
    return "ai_service";
  return "unknown";
}
// Convert diagnostic evidence into fixed tokens before writing anything to disk.
function errorDetail(error) {
  const code = error?.code;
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
  const message = String(error?.message || "");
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
function replaceFile(file, text) {
  fs.writeFileSync(file + ".tmp", text, { mode: 0o600 });
  fs.renameSync(file + ".tmp", file);
}
class DesktopObservability {
  constructor(workflow, currentUser, send, version) {
    this.workflow = workflow;
    this.currentUser = currentUser;
    this.send = send;
    this.version = version;
    this.timers = new Map();
    this.syncing = new Set();
    this.uploads = new Map();
    this.incidentIndex = new Map();
    this.historyWriters = new Map();
    this.polls = new Map();
  }
  directory(owner) {
    const dir = path.join(this.workflow.directory(owner), "diagnostics");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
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
    fs.mkdirSync(dir, { recursive: true });
    return {
      dir,
      files: fs
        .readdirSync(dir)
        .filter((n) => /^\d{13}\.jsonl$/.test(n))
        .sort(),
    };
  }
  appendHistory(owner, entry) {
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
    const now = Date.now(),
      day = new Date(now).toISOString().slice(0, 10);
    const line = JSON.stringify(entry) + "\n";
    const bytes = Buffer.byteLength(line);
    let writer = this.historyWriters.get(owner);
    if (!writer || writer.day !== day || writer.size + bytes > 512 * 1024) {
      const { dir, files } = this.historyFiles(owner);
      let total = 0;
      for (const name of files.reverse()) {
        const file = path.join(dir, name),
          size = fs.statSync(file).size;
        if (
          now - Number(name.slice(0, 13)) >= 7 * 86400000 ||
          total + size > 32 * 1024 * 1024 - 512 * 1024
        )
          fs.unlinkSync(file);
        else total += size;
      }
      writer = { day, file: path.join(dir, now + ".jsonl"), size: 0 };
      this.historyWriters.set(owner, writer);
    }
    fs.appendFileSync(writer.file, line, { mode: 0o600 });
    writer.size += bytes;
  }
  async history(owner, start, end, operationId) {
    this.flushPolls(owner);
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
    const file = path.join(this.directory(owner), "recent.jsonl");
    if (!fs.existsSync(file)) return [];
    const entries = [];
    for (const line of fs.readFileSync(file, "utf8").split("\n")) {
      if (!line) continue;
      try {
        const row = JSON.parse(line),
          time = Date.parse(row.at);
        if (time >= end - windowMs && time <= end) entries.push(row);
      } catch {}
    }
    return entries.slice(-1500);
  }
  log(owner, entry) {
    if (!owner) return;
    entry = { ...entry, eventId: randomUUID() };
    // Only internal callers construct entries; raw messages, headers, routes and paths never enter the log.
    try {
      const file = path.join(this.directory(owner), "recent.jsonl");
      if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024)
        replaceFile(
          file,
          this.recent(owner, Date.now())
            .map((row) => JSON.stringify(row) + "\n")
            .join(""),
        );
      fs.appendFileSync(file, JSON.stringify(entry) + "\n", { mode: 0o600 });
      this.appendHistory(owner, entry);
      if (catalog.failures.includes(entry.code))
        return this.capture(owner, entry);
    } catch {}
  }
  incidentDirectory(owner) {
    const dir = path.join(this.directory(owner), "incidents");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  incidentSummary(snapshot) {
    const { at, stage, code, action, taskId, operationId, assetId, requestId } =
      snapshot.entries.at(-1);
    return {
      id: snapshot.id,
      at,
      stage,
      code,
      action,
      taskId,
      operationId,
      assetId,
      requestId,
    };
  }
  incidents(owner) {
    const dir = this.incidentDirectory(owner);
    if (!this.incidentIndex.has(owner)) {
      const rows = [];
      for (const file of fs.readdirSync(dir)) {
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
      entries: this.recent(owner, end),
    };
    replaceFile(
      path.join(this.incidentDirectory(owner), snapshot.id + ".json"),
      JSON.stringify(snapshot),
    );
    rows.unshift(this.incidentSummary(snapshot));
    this.incidents(owner);
    return snapshot.id;
  }
  wake(owner, delay = 250) {
    if (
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
        replaceFile(frozen, JSON.stringify(snapshot));
      }
    }
    if (!incidentId) replaceFile(file, JSON.stringify(snapshot));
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
