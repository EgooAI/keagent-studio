const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { Readable, Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");

const publicID = /^cloud-([a-f0-9]{64})\.(mp3|wav)$/;
const maxBytes = 50 * 1024 * 1024;
function publicFile(directory, id) {
  if (!publicID.test(id)) throw Error("云端音乐编号无效");
  return path.join(directory, "public-music", id);
}
class PublicMusic {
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
  async list(owner, requireFresh = false) {
    this.assertOwner(owner);
    const state = this.workflow.store(owner);
    let pending = this.catalogs.get(owner);
    if (!pending) {
      const signal = this.controller.signal;
      pending = this.api("/v1/music/tracks", false, signal)
        .then((rows) => {
          signal.throwIfAborted();
          this.assertOwner(owner);
          if (!Array.isArray(rows)) throw Error("云端音乐目录无效");
          const tracks = rows.map(({ id, name, duration, style, scene }) => {
            if (
              !publicID.test(id) ||
              typeof name !== "string" ||
              !Number.isFinite(duration) ||
              duration <= 0
            )
              throw Error("云端曲目信息无效");
            return {
              id,
              name,
              duration,
              style,
              scene,
              builtin: true,
              cloud: true,
            };
          });
          if (
            JSON.stringify(state.publicMusicTracks) !== JSON.stringify(tracks)
          ) {
            state.publicMusicTracks = tracks;
            this.workflow.persist(owner);
          }
          return tracks;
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
      return state.publicMusicTracks || [];
    }
  }
  async resolve(owner, id) {
    this.assertOwner(owner);
    const target = publicFile(this.workflow.directory(owner), id);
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
  async obtain(owner, id, target, signal) {
    const digest = publicID.exec(id)[1];
    let stat;
    try {
      stat = await fsp.stat(target);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (stat && stat.size > 0 && stat.size <= maxBytes) {
      const stamp = stat.size + "-" + stat.mtimeMs;
      if (this.verified.get(target) !== stamp) {
        const sum = createHash("sha256");
        for await (const chunk of fs.createReadStream(target, { signal }))
          sum.update(chunk);
        if (sum.digest("hex") === digest) this.verified.set(target, stamp);
      }
      if (this.verified.get(target) === stamp) {
        this.assertOwner(owner);
        return target;
      }
    }
    const response = await this.api("/v1/music/file/" + id, true, signal);
    const size = Number(response.headers.get("content-length"));
    if (
      !response.body ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > maxBytes
    ) {
      await response.body?.cancel();
      throw Error("云端音乐大小无效");
    }
    const dir = path.dirname(target);
    await fsp.mkdir(dir, { recursive: true });
    const temp = path.join(dir, randomUUID() + ".part"),
      sum = createHash("sha256");
    let bytes = 0;
    try {
      const verify = new Transform({
        transform(chunk, _enc, done) {
          bytes += chunk.length;
          if (bytes > size) {
            done(Error("云端音乐大小不匹配"));
            return;
          }
          sum.update(chunk);
          done(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(response.body),
        verify,
        fs.createWriteStream(temp, { flags: "wx", mode: 0o600 }),
        { signal },
      );
      if (bytes !== size || sum.digest("hex") !== digest)
        throw Error("云端音乐校验失败，请重新试听或重试制作");
      this.assertOwner(owner);
      signal.throwIfAborted();
      await fsp.rename(temp, target);
      const saved = await fsp.stat(target);
      this.verified.set(target, saved.size + "-" + saved.mtimeMs);
      return target;
    } finally {
      await fsp.rm(temp, { force: true });
    }
  }
}
module.exports = { PublicMusic, publicFile, publicID };
