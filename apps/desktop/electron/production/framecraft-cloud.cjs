const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const CLOUD_PKG_ID = /^fc-([a-f0-9]{64})\.(zip|yaml|yml)$/;
const MAX_BYTES = 50 * 1024 * 1024;

function cloudPackageFile(ownerDir, id) {
  if (!CLOUD_PKG_ID.test(id)) throw Error("云端模板包编号无效");
  return path.join(ownerDir, "framecraft", "cloud", id);
}

class FrameCraftCloud {
  constructor(workflow, api, assertOwner) {
    this.workflow = workflow;
    this.api = api;
    this.assertOwner = assertOwner;
    this.downloads = new Map();
    this.catalogs = new Map();
    this.verified = new Map();
    this.controller = new AbortController();
  }

  stop() {
    this.controller.abort();
    this.controller = new AbortController();
    this.catalogs.clear();
    this.downloads.clear();
    this.verified.clear();
  }

  normalizeRows(rows) {
    if (!Array.isArray(rows)) throw Error("云端模板包目录无效");
    return rows
      .filter(
        (row) =>
          row &&
          (!row.kind || row.kind === "pack") &&
          CLOUD_PKG_ID.test(row.id) &&
          typeof row.name === "string" &&
          row.name.trim(),
      )
      .map((row) => ({
        id: row.id,
        source: "cloud",
        builtin: false,
        cloud: true,
        filename: row.filename || row.id,
        key: row.templateKey || row.id,
        kind: row.kind || "pack",
        name: row.name,
        version: row.version || "1.0.0",
        description: row.description || "",
        bytes: Number(row.bytes) || 0,
        sha256: row.sha256 || CLOUD_PKG_ID.exec(row.id)[1],
        schema: row.metadata || null,
      }));
  }

  async syncPackages(owner, rows) {
    const state = this.workflow.store(owner);
    const packages = this.normalizeRows(rows);
    if (
      JSON.stringify(state.cloudFramecraftPackages) !== JSON.stringify(packages)
    ) {
      state.cloudFramecraftPackages = packages;
      this.workflow.persist(owner);
    }
    await this.pruneUnpublished(
      owner,
      new Set(packages.map((item) => item.id)),
    );
    return packages;
  }

  async pruneUnpublished(owner, activeIds) {
    const state = this.workflow.store(owner);
    const pinned = new Set(activeIds);
    const unfinishedPhases = new Set([
      "pending",
      "preparing",
      "review",
      "queued",
      "running",
      "archiving",
    ]);
    for (const item of state.production?.items || []) {
      if (
        unfinishedPhases.has(item.phase) &&
        item.config?.framecraftPackageId
      ) {
        pinned.add(item.config.framecraftPackageId);
      }
    }
    const cloudDir = path.join(
      this.workflow.directory(owner),
      "framecraft",
      "cloud",
    );
    let entries = [];
    try {
      entries = await fsp.readdir(cloudDir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!CLOUD_PKG_ID.test(entry) || pinned.has(entry)) continue;
      const file = path.join(cloudDir, entry);
      this.verified.delete(file);
      await fsp.rm(file, { force: true }).catch(() => {});
    }
  }

  async list(owner, requireFresh = false) {
    this.assertOwner(owner);
    const state = this.workflow.store(owner);
    let pending = this.catalogs.get(owner);
    if (!pending) {
      const signal = this.controller.signal;
      pending = this.api("/v1/framecraft/packages", false, signal)
        .then(async (rows) => {
          signal.throwIfAborted();
          this.assertOwner(owner);
          return this.syncPackages(owner, rows);
        })
        .finally(() => {
          if (this.catalogs.get(owner) === pending) this.catalogs.delete(owner);
        });
      this.catalogs.set(owner, pending);
    }
    try {
      return await pending;
    } catch (error) {
      this.assertOwner(owner);
      if (requireFresh || error.status === 401 || error.status === 403)
        throw error;
      return (state.cloudFramecraftPackages || []).filter(
        (row) => row.kind === "pack",
      );
    }
  }

  async resolve(owner, id) {
    this.assertOwner(owner);
    const target = cloudPackageFile(this.workflow.directory(owner), id);
    if (!this.downloads.has(target)) {
      const pending = this.obtain(
        owner,
        id,
        target,
        this.controller.signal,
      ).finally(() => {
        if (this.downloads.get(target) === pending)
          this.downloads.delete(target);
      });
      this.downloads.set(target, pending);
    }
    return this.downloads.get(target);
  }

  async downloadResponse(owner, id, signal) {
    const route = `/v1/framecraft/file/${id}?delivery=direct`;
    for (let attempt = 0; ; attempt++) {
      const response = await this.api(route, true, signal);
      signal.throwIfAborted();
      this.assertOwner(owner);
      // Database-backed packages and older servers return the bytes directly.
      if (
        response?.headers?.get("content-type")?.split(";")[0] !==
        "application/json"
      )
        return response;
      const ticket = await response.json();
      const url = typeof ticket?.url === "string" && URL.parse(ticket.url);
      if (!url || url.protocol !== "https:" || url.username || url.password)
        throw Error("模板下载地址无效");
      const download = await fetch(url, {
        method: "GET",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(240_000)]),
      });
      if (download.ok) return download;
      await download.body?.cancel();
      if (download.status !== 403 || attempt !== 0)
        throw Error(`模板文件下载失败（HTTP ${download.status}），请重试`);
      // The URL may have expired. Reauthorize once without caching the URL.
    }
  }

  async obtain(owner, id, target, signal) {
    const expectedDigest = CLOUD_PKG_ID.exec(id)[1];
    try {
      const stat = await fsp.stat(target);
      const stamp = `${stat.size}:${stat.mtimeMs}`;
      if (this.verified.get(target) === stamp) return target;
      const hash = createHash("sha256");
      for await (const chunk of fs.createReadStream(target)) {
        signal.throwIfAborted();
        hash.update(chunk);
      }
      if (hash.digest("hex") === expectedDigest) {
        this.verified.set(target, stamp);
        return target;
      }
    } catch {
      // File missing or corrupted; re-download below.
    }

    await fsp.mkdir(path.dirname(target), { recursive: true });
    const response = await this.downloadResponse(owner, id, signal);
    signal.throwIfAborted();
    this.assertOwner(owner);
    const stream = response?.body === undefined ? response : response.body;
    if (!stream) throw Error("云端模板包下载失败，服务器未返回文件内容");

    const tmp = `${target}.${randomUUID()}.tmp`;
    let total = 0;
    const hash = createHash("sha256");
    const meter = new Transform({
      transform(chunk, _enc, cb) {
        total += chunk.length;
        if (total > MAX_BYTES) {
          cb(Error("云端模板包超过 50 MB 限制"));
          return;
        }
        hash.update(chunk);
        cb(null, chunk);
      },
    });
    try {
      const readable =
        typeof stream?.getReader === "function"
          ? Readable.fromWeb(stream)
          : Buffer.isBuffer(stream)
            ? Readable.from([stream])
            : stream;
      await pipeline(readable, meter, fs.createWriteStream(tmp), { signal });
      if (hash.digest("hex") !== expectedDigest) {
        throw Error("云端模板包校验不一致，请重新拉取");
      }
      await fsp.rename(tmp, target);
      const stat = await fsp.stat(target);
      this.verified.set(target, `${stat.size}:${stat.mtimeMs}`);
      return target;
    } catch (err) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw err;
    }
  }
}

module.exports = {
  CLOUD_PKG_ID,
  FrameCraftCloud,
  cloudPackageFile,
};
