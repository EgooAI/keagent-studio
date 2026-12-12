const fs = require("node:fs/promises");
const { createReadStream, createWriteStream } = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const { Readable } = require("node:stream");
const { hash, ensure } = require("./domain.cjs");
const { formatUserError } = require("../user-errors.cjs");

const asset = /^[a-f0-9]{64}\.(jpg|png)$/;
const digest = /^[a-f0-9]{64}$/;
const uuid = /^[a-f0-9-]{36}$/;
const spatialFile =
  /^(work\.json|source\.json|model\.at3d|(?:texture_\d+|pano-\d+-(?:right|left|front|back|up|down))\.(?:jpe?g|png|avif|webp))$/;
function stampOf(value) {
  return hash(
    JSON.stringify(value, (_, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    ),
  );
}
const keyOf = ({ kind, id }) => kind + ":" + id;
function allowed(item, relative) {
  const parts = relative.split("/");
  if (item.kind === "property")
    return (
      (parts.length === 2 && parts[0] === "assets" && asset.test(parts[1])) ||
      (parts.length === 3 &&
        parts[0] === "spatial" &&
        digest.test(parts[1]) &&
        spatialFile.test(parts[2]))
    );
  if (item.kind === "music")
    return (
      /^[a-f0-9]{64}\.(mp3|wav)$/.test(item.id) &&
      relative === "music/" + item.id
    );
  if (item.kind === "opening")
    return digest.test(item.id) && relative === "opening/" + item.id + ".mp4";
  return (
    item.kind === "film" &&
    uuid.test(item.id) &&
    ["final.mp4", "cover.jpg", "subtitle.vtt", "subtitle.srt"].some(
      (name) => relative === "jobs/" + item.id + "/" + name,
    )
  );
}
async function fingerprint(file) {
  const sha = createHash("sha256"),
    md5 = createHash("md5");
  let bytes = 0;
  for await (const data of createReadStream(file)) {
    sha.update(data);
    md5.update(data);
    bytes += data.length;
  }
  return { hash: sha.digest("hex"), md5: md5.digest("base64"), bytes };
}
function cleanScene(scene) {
  const { url, ...rest } = scene;
  return rest;
}
function catalog(state) {
  const entries = [];
  for (const [id, saved] of Object.entries(state.imports)) {
    if (
      saved.property?.sample ||
      id === "panorama-cc0-sample" ||
      (!saved.scenes?.length &&
        !saved.references?.length &&
        !saved.vrGallery?.fragments?.length)
    )
      continue;
    const data = {
      scenes: (saved.scenes || []).map(cleanScene),
      references: (saved.references || []).map(cleanScene),
      materialMode: saved.materialMode,
      spatial: saved.spatial,
      ...(saved.vrGallery ? { vrGallery: saved.vrGallery } : {}),
      remoteFingerprint: saved.remoteFingerprint,
      remoteSceneIds: saved.remoteSceneIds,
    };
    entries.push({
      kind: "property",
      id,
      title: saved.property?.title || id,
      data,
    });
  }
  for (const clip of state.openingVideos || [])
    entries.push({
      kind: "opening",
      id: clip.id,
      title: clip.name,
      data: { clip, details: state.openingAssets?.[clip.id] },
    });
  for (const track of state.musicTracks || [])
    entries.push({
      kind: "music",
      id: track.id,
      title: track.name,
      data: track,
    });
  for (const job of state.jobs) {
    if (
      job.status !== "succeeded" ||
      job.sample ||
      job.property?.sample ||
      job.property?.id === "panorama-cc0-sample"
    )
      continue;
    entries.push({
      kind: "film",
      id: job.id,
      title: job.property.title,
      data: {
        propertyId: job.property.id,
        title: job.property.title,
        revision: job.draftRevision,
        listingFrame:
          job.templateSnapshot?.cover?.imageSource === "listing-frame",
      },
    });
  }
  return entries;
}
async function fileNames(item, dir) {
  let files = [];
  if (item.kind === "property") {
    for (const s of [...item.data.scenes, ...item.data.references]) {
      for (const name of [
        s.asset,
        s.viewAsset,
        ...Object.values(s.views || {}),
        ...Object.values(s.cubeFaces || {}),
      ].filter(Boolean)) {
        ensure(asset.test(name), "房源图片文件名无效");
        files.push("assets/" + name);
      }
    }
    for (const fragment of item.data.vrGallery?.fragments || []) {
      ensure(asset.test(fragment.asset), "单方向原图文件名无效");
      files.push("assets/" + fragment.asset);
    }
    if (item.data.spatial) {
      const work = item.data.spatial.workId;
      ensure(digest.test(work), "VR 素材记录无效");
      const base = "spatial/" + work + "/";
      let workFile;
      try {
        workFile = await fs.readFile(path.join(dir, base, "work.json"));
      } catch (error) {
        if (error?.code === "ENOENT")
          throw Object.assign(
            new Error(
              "该房源的 VR 全景素材尚未准备好或本地文件缺失，请稍后重试",
            ),
            { code: "ENOENT", cause: error },
          );
        throw error;
      }
      ensure(hash(workFile) === work, "该房源的 VR 素材版本已变化，请重新获取");
      const assets = JSON.parse(workFile)._keagent?.assets;
      ensure(
        Array.isArray(assets) && assets.length > 0,
        "VR 全景素材不完整，请重新获取",
      );
      files.push(base + "work.json", base + "source.json");
      for (const f of assets) {
        ensure(
          spatialFile.test(f.file) && digest.test(f.sha256),
          "VR 全景素材记录异常，请重新获取",
        );
        files.push(base + f.file);
      }
    }
  } else if (item.kind === "film") {
    const base = "jobs/" + item.id + "/";
    files = [base + "final.mp4", base + "cover.jpg"];
    for (const name of ["subtitle.srt", "subtitle.vtt"])
      if (await fs.stat(path.join(dir, base + name)).catch(() => null))
        files.push(base + name);
  } else
    files = [
      item.kind + "/" + item.id + (item.kind === "opening" ? ".mp4" : ""),
    ];
  ensure(
    files.length > 0 && files.every((f) => allowed(item, f)),
    "素材清单包含无效路径",
  );
  return [...new Set(files)].sort();
}
function attach(workflow, owner, item, data, state) {
  if (item.kind === "property") {
    const previous = state.imports[item.id]?.property ||
      state.properties?.find((p) => p.id === item.id) || {
        id: item.id,
        title: item.title,
      };
    state.imports[item.id] = {
      ...data,
      property: previous,
      scenes: data.scenes.map((s) => ({
        ...s,
        url: workflow.url(owner, "assets/" + s.asset),
      })),
    };
  }
  if (item.kind === "music") {
    state.musicTracks = [
      ...(state.musicTracks || []).filter((t) => t.id !== item.id),
      data,
    ];
  }
  if (item.kind === "opening") {
    state.openingVideos = [
      ...(state.openingVideos || []).filter((t) => t.id !== item.id),
      data.clip,
    ];
    (state.openingAssets ??= {})[item.id] = data.details || data.clip;
  }
}
function detach(state, item) {
  if (item.kind === "property") delete state.imports[item.id];
  if (item.kind === "music")
    state.musicTracks = (state.musicTracks || []).filter(
      (t) => t.id !== item.id,
    );
  if (item.kind === "opening")
    state.openingVideos = (state.openingVideos || []).filter(
      (t) => t.id !== item.id,
    );
}
const { cacheBusy, renderCache } = require("./render-cache.cjs");
class CloudLibrary {
  constructor(workflow, call, current, { wakeCooldownMs = 120_000 } = {}) {
    this.workflow = workflow;
    this.call = call;
    this.current = current;
    this.wakeCooldownMs = wakeCooldownMs;
    this.tail = Promise.resolve();
    this.last = 0;
    this.lastCacheTrim = 0;
    this.epoch = 0;
    this.errors = new Map();
    this.remoteItems = [];
    this.remoteListAt = 0;
    this.previewFlights = new Map();
  }
  stop() {
    this.epoch++;
    this.queued = false;
    this.abort?.abort();
    this.errors.clear();
    this.remoteItems = [];
    this.remoteListAt = 0;
    this.previewFlights.clear();
    this.last = 0;
    this.lastCacheTrim = 0;
  }
  serial(user, fn) {
    const epoch = this.epoch;
    const work = this.tail.then(async () => {
      const assert = () =>
        ensure(
          this.current() === user && epoch === this.epoch,
          "登录状态已变更",
        );
      assert();
      this.abort = new AbortController();
      const owner = this.workflow.owner(user),
        state = this.workflow.store(owner);
      const ctx = {
        user,
        owner,
        state,
        index: (state.cloudLibrary ??= {}),
        dir: this.workflow.directory(owner),
        assert,
        signal: this.abort.signal,
        notify: () => {
          if (epoch === this.epoch) this.workflow.notifyEvent?.("library");
        },
        api: async (op, input) => {
          assert();
          const result = await this.call(
            "/v1/library/" + op,
            input || {},
            this.abort.signal,
          );
          assert();
          return result;
        },
        save: () => {
          assert();
          this.workflow.persist(owner);
        },
      };
      try {
        return await fn(ctx);
      } finally {
        this.abort = undefined;
      }
    });
    this.tail = work.catch(() => {});
    return work;
  }
  wake(user, force = false) {
    if (
      !user ||
      this.queued ||
      (!force && Date.now() - this.last < this.wakeCooldownMs)
    )
      return;
    this.last = Date.now();
    this.queued = true;
    const epoch = this.epoch;
    this.workflow.notifyEvent?.("library");
    this.serial(user, async (c) => {
      // Changes received during this sync need one follow-up behind it.
      this.queued = false;
      if (
        !cacheBusy(this.workflow) &&
        Date.now() - this.lastCacheTrim > 3600000
      ) {
        await renderCache(c, this.workflow, "auto");
        this.lastCacheTrim = Date.now();
      }
      return this.sync(c);
    })
      .catch((e) => {
        if (epoch !== this.epoch) return;
        this.errors.set(
          "sync",
          formatUserError(e, "云端素材同步失败，请检查网络后重试"),
        );
      })
      .finally(() => {
        if (epoch === this.epoch) this.workflow.notifyEvent?.("library");
      });
  }
  async sync(c) {
    c.notify();
    const remote = await c.api("list");
    if (!remote.configured) return remote;
    if (Array.isArray(remote.musicCategories)) {
      const changes = c.state.musicCategoryChanges ?? [];
      let names = remote.musicCategories;
      if (changes.length) {
        names = await c.api("music-categories", { changes });
        // Other edits can be persisted while the network request is in flight.
        c.state.musicCategoryChanges = (
          c.state.musicCategoryChanges ?? []
        ).slice(changes.length);
      }
      const merged = new Set(names);
      for (const change of c.state.musicCategoryChanges ?? []) {
        if (change.remove) merged.delete(change.remove);
        if (change.add) merged.add(change.add);
      }
      if (
        changes.length ||
        JSON.stringify([...merged]) !==
          JSON.stringify(c.state.musicCategories ?? [])
      ) {
        c.state.musicCategories = [...merged];
        c.save();
      }
    }
    this.remoteItems = remote.items;
    this.remoteListAt = Date.now();
    const rows = new Map(remote.items.map((i) => [keyOf(i), i]));
    const before = new Map(catalog(c.state).map((item) => [keyOf(item), item]));
    for (const item of remote.items) {
      if (
        item.deleted ||
        !["opening", "music"].includes(item.kind) ||
        item.preview?.id !== item.id
      )
        continue;
      const key = keyOf(item),
        record = c.index[key];
      const present = (
        item.kind === "opening" ? c.state.openingVideos : c.state.musicTracks
      )?.some((e) => e.id === item.id);
      const old = before.get(key);
      if (
        old &&
        record &&
        !record.deleted &&
        record.revision !== item.revision &&
        record.stamp === stampOf(old)
      ) {
        // Audio and opening files are content-addressed. Their cloud metadata can change independently.
        const latest =
          item.kind === "opening"
            ? await c.api("get", { kind: item.kind, id: item.id })
            : undefined;
        const current = catalog(c.state).find((entry) => keyOf(entry) === key);
        if (current && record.stamp === stampOf(current)) {
          attach(
            this.workflow,
            c.owner,
            item,
            latest?.manifest.data ?? item.preview,
            c.state,
          );
          record.revision = latest?.revision ?? item.revision;
          record.stamp = stampOf(
            catalog(c.state).find((entry) => keyOf(entry) === key),
          );
          c.save();
        }
      }
      if (!present) {
        // A sync record can survive a missing library entry after an upgrade.
        const sameRevision =
          record && !record.deleted && record.revision === item.revision;
        attach(
          this.workflow,
          c.owner,
          item,
          item.kind === "opening"
            ? {
                clip: item.preview,
                details: sameRevision
                  ? c.state.openingAssets?.[item.id]
                  : undefined,
              }
            : item.preview,
          c.state,
        );
        const entry = catalog(c.state).find((i) => keyOf(i) === key);
        c.index[key] = {
          ...(sameRevision && record.files?.length
            ? record
            : { evicted: true }),
          revision: item.revision,
          stamp: stampOf(entry),
        };
        c.save();
      }
    }
    const local = catalog(c.state);
    this.errors.delete("sync");
    for (const item of local) {
      c.assert();
      const key = keyOf(item),
        r = rows.get(key),
        known = c.index[key],
        stamp = stampOf(item);
      if (r?.deleted) {
        if (!known?.deleted) {
          detach(c.state, item);
          c.index[key] = { ...known, revision: r.revision, deleted: true };
          c.save();
        } else if (
          item.kind === "property" &&
          (item.data.scenes.some((s) => !s.kind || s.kind === "panorama") ||
            item.data.references.length ||
            item.data.vrGallery?.fragments?.length)
        ) {
          this.errors.set(key, "此房源的云端素材包已删除，新素材仅保存在本机");
        }
        continue;
      }
      if (known?.deleted && r && !r.deleted) {
        await this.download(c, r);
        continue;
      }
      if (
        (known?.evicted && known.stamp === stamp) ||
        (known?.stamp === stamp && r && known.revision === r.revision)
      )
        continue;
      if (known?.stamp === stamp && r && known.revision !== r.revision) {
        continue;
      }
      try {
        if (r && r.revision !== (known?.revision || 0)) {
          const existing = await c.api("get", { kind: item.kind, id: item.id });
          if (
            stampOf(existing.manifest.data) !== stampOf(item.data) ||
            r.title !== item.title
          )
            throw Error("云端有更新，请取回云端版本");
          // A commit may have reached the server before the client received its response.
          const files = existing.manifest.files;
          for (const f of files) {
            ensure(allowed(item, f.path), "素材路径无效");
            ensure(
              (await fingerprint(path.join(c.dir, f.path))).hash === f.hash,
              "本机与云端文件不同，请选择要保留的版本",
            );
          }
          c.index[key] = { revision: existing.revision, stamp, files };
          c.save();
          this.errors.delete(key);
          continue;
        }
        this.uploading = key;
        c.notify();
        // Cloud-only music has immutable audio. Reuse its verified manifest for metadata edits.
        const metadataOnly =
          known?.evicted &&
          item.kind === "music" &&
          r?.revision === known.revision;
        const files = metadataOnly
          ? (await c.api("get", { kind: item.kind, id: item.id })).manifest
              .files
          : [];
        for (const file of metadataOnly ? [] : await fileNames(item, c.dir)) {
          c.assert();
          const filename = path.join(c.dir, file),
            f = { path: file, ...(await fingerprint(filename)) };
          const res = await c.api("put", { file: f });
          if (!res.ready) {
            const headers = new Headers(res.headers);
            headers.set("Content-Length", String(f.bytes));
            headers.set("Content-MD5", f.md5);
            const h = await fetch(res.url, {
              method: "PUT",
              headers,
              body: createReadStream(filename),
              duplex: "half",
              signal: AbortSignal.any([
                c.signal,
                AbortSignal.timeout(30 * 60 * 1000),
              ]),
              redirect: "error",
            });
            if (!h.ok && h.status !== 409)
              throw Object.assign(
                new Error("素材上传到云端失败，请检查网络后重试"),
                {
                  status: h.status,
                  technicalDetail: "OSS 上传失败（" + h.status + "）",
                },
              );
            await h.body?.cancel();
            await c.api("seal", { file: f });
          }
          files.push(f);
        }
        const out = await c.api("commit", {
          kind: item.kind,
          id: item.id,
          title: item.title,
          revision: known?.revision || 0,
          manifest: { data: item.data, files },
        });
        c.index[key] = {
          revision: out.revision,
          stamp,
          files,
          ...(metadataOnly && { evicted: true }),
        };
        c.save();
        this.errors.delete(key);
      } catch (e) {
        c.assert();
        this.errors.set(
          key,
          formatUserError(e, "素材同步失败，请检查网络后重试"),
        );
      } finally {
        this.uploading = false;
        c.notify();
      }
    }
    return remote;
  }
  async download(c, item, filesOnly = false) {
    const reply = await c.api("get", item),
      { manifest, urls, revision } = reply;
    const key = keyOf(item);
    ensure(
      Array.isArray(manifest.files) &&
        manifest.files.length &&
        manifest.files.every(
          (f) => allowed(item, f.path) && digest.test(f.hash),
        ),
      "云端素材清单无效",
    );
    for (const f of manifest.files) {
      const expected =
        f.path.startsWith("assets/") ||
        item.kind === "opening" ||
        item.kind === "music"
          ? path.basename(f.path).split(".")[0]
          : f.path.endsWith("/work.json")
            ? f.path.split("/")[1]
            : undefined;
      ensure(!expected || expected === f.hash, "云端文件与素材标识不一致");
      if (f.path.startsWith("spatial/"))
        ensure(
          f.path.split("/")[1] === manifest.data.spatial?.workId,
          "VR 素材版本不一致",
        );
    }
    if (item.kind === "property") {
      ensure(
        Array.isArray(manifest.data?.scenes) &&
          Array.isArray(manifest.data?.references),
        "房源素材信息无效",
      );
      const paths = new Set(manifest.files.map((f) => f.path));
      if (manifest.data.vrGallery) {
        const g = manifest.data.vrGallery;
        ensure(
          typeof g.source === "string" &&
            typeof g.notice === "string" &&
            Number.isSafeInteger(g.count) &&
            g.count >= 0 &&
            Array.isArray(g.fragments) &&
            g.fragments.length <= 1200,
          "VR 全景图信息无效",
        );
        for (const f of g.fragments)
          ensure(
            Number.isSafeInteger(f.index) &&
              ["front", "back", "left", "right", "up", "down"].includes(
                f.face,
              ) &&
              asset.test(f.asset) &&
              paths.has("assets/" + f.asset),
            "单方向原图缺失",
          );
      }
      for (const s of [...manifest.data.scenes, ...manifest.data.references]) {
        for (const name of [
          s.asset,
          s.viewAsset,
          ...Object.values(s.views || {}),
          ...Object.values(s.cubeFaces || {}),
        ].filter(Boolean))
          ensure(
            asset.test(name) && paths.has("assets/" + name),
            "房源素材缺失",
          );
        if (s.spatial)
          ensure(
            digest.test(s.spatial.workId) &&
              paths.has("spatial/" + s.spatial.workId + "/work.json"),
            "空间资料无效",
          );
      }
    } else if (item.kind === "opening")
      ensure(manifest.data?.clip?.id === item.id, "开场素材无效");
    else if (item.kind === "music")
      ensure(manifest.data?.id === item.id, "音乐素材无效");
    for (const f of manifest.files) {
      c.assert();
      const filename = path.join(c.dir, f.path);
      if (await fs.stat(filename).catch(() => null)) {
        if ((await fingerprint(filename)).hash === f.hash) continue;
      }
      await fs.mkdir(path.dirname(filename), { recursive: true });
      const temp = filename + "." + randomUUID() + ".part";
      try {
        const res = await fetch(urls[f.hash], {
          signal: AbortSignal.any([
            c.signal,
            AbortSignal.timeout(30 * 60 * 1000),
          ]),
          redirect: "error",
        });
        if (!res.ok || !res.body) throw Error("OSS 下载失败");
        await pipeline(
          Readable.fromWeb(res.body),
          createWriteStream(temp, { flags: "wx" }),
          { signal: c.signal },
        );
        const actual = await fingerprint(temp);
        ensure(
          actual.hash === f.hash && actual.bytes === f.bytes,
          "素材下载校验失败",
        );
        c.assert();
        await fs.rename(temp, filename);
      } finally {
        await fs.rm(temp, { force: true });
      }
    }
    c.assert();
    if (filesOnly) return true;
    attach(this.workflow, c.owner, item, manifest.data, c.state);
    const entry = catalog(c.state).find((i) => keyOf(i) === key);
    c.index[key] = {
      revision,
      files: manifest.files,
      stamp: entry && stampOf(entry),
      local: true,
      listingFrame: manifest.data?.listingFrame === true,
    };
    this.errors.delete(key);
    c.save();
    c.notify();
    return item.kind === "film"
      ? this.workflow.url(c.owner, "jobs/" + item.id + "/final.mp4")
      : true;
  }
  async removeIfSynced(user, kind, id) {
    return this.serial(user, async (c) => {
      const { items } = await c.api("list"),
        item = items.find((i) => i.kind === kind && i.id === id && !i.deleted);
      if (item) {
        const r = await c.api("delete", { kind, id, revision: item.revision });
        c.index[keyOf(item)] = { deleted: true, revision: r.revision };
        c.save();
      }
    });
  }
  async ensureLocal(user, kind, id) {
    const owner = this.workflow.owner(user),
      record = this.workflow.store(owner).cloudLibrary?.[kind + ":" + id];
    if (record?.evicted) await this.action(user, "download", { kind, id });
  }
  restoreOpening(user, id) {
    return this.serial(user, (c) =>
      this.download(c, { kind: "opening", id }, true),
    );
  }
  async preparePropertyPreview(user, id) {
    ensure(this.current() === user, "登录状态已变更");
    const state = this.workflow.store(this.workflow.owner(user));
    const local = state.imports[id];
    const index = state.cloudLibrary?.["property:" + id];
    const cached = local && !index?.evicted;
    const remote = this.remoteItems.find(
      (item) => item.kind === "property" && item.id === id,
    );
    if (
      cached &&
      (!remote ||
        remote.revision === index?.revision ||
        (!index && !remote.deleted))
    )
      return;
    if (
      !local &&
      !index?.evicted &&
      (!remote || remote.deleted) &&
      this.remoteListAt &&
      Date.now() - this.remoteListAt < this.wakeCooldownMs
    )
      return;
    let pending = this.previewFlights.get(id);
    if (!pending) {
      pending = this.ensureProperty(user, id).finally(() => {
        if (this.previewFlights.get(id) === pending)
          this.previewFlights.delete(id);
      });
      this.previewFlights.set(id, pending);
    }
    if (!cached || remote?.deleted) {
      await pending;
      ensure(
        !state.cloudLibrary?.["property:" + id]?.evicted,
        "本机素材已释放，暂时无法从云端取回，请稍后重试",
      );
      return;
    }
    const epoch = this.epoch;
    void pending.catch((error) => {
      if (epoch === this.epoch)
        this.errors.set(
          "property:" + id,
          formatUserError(error, "房源素材同步失败"),
        );
    });
  }
  async ensureProperty(user, id) {
    return this.serial(user, async (c) => {
      const local = c.state.imports[id],
        known = c.index["property:" + id];
      const result = await c.api("list");
      if (!result.configured) return;
      this.remoteItems = result.items;
      this.remoteListAt = Date.now();
      const item = result.items.find(
        (x) => x.kind === "property" && x.id === id,
      );
      if (item?.deleted) {
        // Acknowledging our own deletion must preserve the local property
        // record, including any archived photos or subsequently added files.
        if (known?.deleted && known.revision === item.revision) return;
        detach(c.state, item);
        c.index[keyOf(item)] = { revision: item.revision, deleted: true };
        c.save();
        c.notify();
        return;
      }
      if (
        item &&
        (!local ||
          known?.evicted ||
          (known &&
            known.revision !== item.revision &&
            known.stamp ===
              stampOf(
                catalog(c.state).find(
                  (i) => i.kind === "property" && i.id === id,
                ),
              )))
      )
        await this.download(c, item);
    });
  }
  // Only evict verified application-managed files that have no task or queue dependencies.
  async reclaimable(c) {
    const state = c.state;
    if (
      this.workflow.active.size ||
      this.workflow.previews.size ||
      this.workflow.sourceFlight.size ||
      this.workflow.queue.rendering ||
      this.workflow.queue.archiving ||
      this.workflow.queue.preparing.size
    )
      return [];
    const pending = JSON.stringify([
      state.drafts,
      state.production?.items?.filter(
        (i) => !["archived", "canceled"].includes(i.phase),
      ),
      state.jobs.filter((j) => j.status !== "succeeded"),
    ]);
    const local = new Map(catalog(state).map((i) => [keyOf(i), i]));
    const remote = await c.api("list");
    const candidates = [];
    const protectedPaths = new Set();
    for (const [key, item] of local) {
      const known = c.index[key],
        row = remote.items.find((i) => keyOf(i) === key);
      if (
        item.kind === "film" ||
        known?.evicted ||
        (!known?.deleted &&
          known?.stamp === stampOf(item) &&
          row?.revision === known.revision &&
          !pending.includes(item.id))
      )
        continue;
      for (const name of await fileNames(item, c.dir)) protectedPaths.add(name);
    }
    for (const item of remote.items) {
      const key = keyOf(item),
        record = c.index[key];
      if (
        item.deleted ||
        record?.revision !== item.revision ||
        record?.evicted ||
        !record.files?.length
      )
        continue;
      if (
        item.kind === "film" &&
        local.has(key) &&
        !state.production?.items?.some(
          (i) => i.jobId === item.id && i.phase === "archived" && i.artifactId,
        )
      )
        continue;
      if (local.has(key) && record.stamp !== stampOf(local.get(key))) continue;
      if (
        pending.includes(item.id) ||
        record.files.some(
          (f) =>
            protectedPaths.has(f.path) ||
            pending.includes(path.basename(f.path)),
        )
      )
        continue;
      candidates.push({ item, files: record.files });
    }
    return candidates;
  }
  async list(user) {
    const epoch = this.epoch,
      r = await this.call("/v1/library/list", {});
    ensure(user === this.current() && epoch === this.epoch, "登录状态已变更");
    const state = this.workflow.store(this.workflow.owner(user));
    const local = new Map(catalog(state).map((i) => [keyOf(i), i])),
      remoteKeys = new Set(r.items.map(keyOf));
    return {
      ...r,
      error: this.errors.get("sync"),
      items: [
        ...r.items,
        ...[...local]
          .filter(([k]) => !remoteKeys.has(k))
          .map(([, i]) => ({
            id: i.id,
            kind: i.kind,
            title: i.title,
            revision: 0,
          })),
      ].map((item) => {
        const key = keyOf(item),
          known = state.cloudLibrary?.[key],
          entry = local.get(key);
        return {
          ...item,
          local: !!known?.files && !known.evicted,
          uploading: this.uploading === key,
          pending:
            !!entry &&
            !item.deleted &&
            (!item.revision ||
              (!!known?.stamp && known.stamp !== stampOf(entry))),
          error: this.errors.get(key),
        };
      }),
    };
  }
  async action(user, op, input = {}) {
    if (op === "list") return this.list(user);
    const epoch = this.epoch;
    return this.serial(user, async (c) => {
      if (op === "sync") {
        this.last = 0;
        await this.sync(c);
        return true;
      }
      if (op === "cache-estimate" || op === "cache-clean")
        return renderCache(
          c,
          this.workflow,
          op === "cache-clean" ? "clean" : "estimate",
        );
      if (op === "estimate" || op === "evict") {
        const items = await this.reclaimable(c);
        const files = new Map(
          items.flatMap((i) => i.files.map((f) => [f.path, f])),
        );
        let bytes = 0;
        for (const f of files.values()) {
          const stat = await fs
            .stat(path.join(c.dir, f.path))
            .catch(() => null);
          if (stat) {
            if (
              op === "evict" &&
              (await fingerprint(path.join(c.dir, f.path))).hash !== f.hash
            )
              throw Error("本机文件已变化，已取消释放空间");
            bytes += stat.size;
          }
        }
        if (op === "evict") {
          // Confirm OSS still holds every object before discarding the device copy.
          const hashes = new Set();
          for (const f of files.values()) {
            if (!hashes.has(f.hash)) {
              await c.api("seal", { file: f });
              hashes.add(f.hash);
            }
          }
          this.workflow.cloudCleanup = true;
          try {
            const stillSafe = new Set(
              (await this.reclaimable(c)).map((i) => keyOf(i.item)),
            );
            ensure(
              items.every((i) => stillSafe.has(keyOf(i.item))),
              "文件正在使用，请稍后重试",
            );
            for (const { item } of items) c.index[keyOf(item)].evicted = true;
            c.save();
            for (const f of files.values()) {
              c.assert();
              await fs.rm(path.join(c.dir, f.path), { force: true });
            }
          } finally {
            this.workflow.cloudCleanup = false;
            this.workflow.queue.pump?.();
          }
        }
        return (
          bytes +
          (
            await renderCache(
              c,
              this.workflow,
              op === "evict" ? "clean" : "estimate",
            )
          ).bytes
        );
      }
      const { kind, id } = input,
        remote = await c.api("list"),
        item = remote.items.find((i) => i.kind === kind && i.id === id);
      ensure(item, "云端素材不存在");
      if (op === "download") return this.download(c, item);
      if (op === "publish") {
        ensure(kind === "film", "请选择成片");
        await this.download(c, item);
        return this.bindMedia(id, c.dir, c.index[keyOf(item)].files, c.assert);
      }
      if (op === "export") {
        ensure(kind === "film", "请选择成片");
        await this.download(c, item);
        const out = await this.workflow.dialogs.save(item.title + ".mp4");
        c.assert();
        if (out)
          await require("./media.cjs").exportVideo(
            path.join(c.dir, "jobs", id),
            out,
            c.index[keyOf(item)].listingFrame === true,
          );
        return true;
      }
      ensure(op === "delete" || op === "restore", "未知操作");
      const result = await c.api(op, { kind, id, revision: item.revision });
      if (op === "delete") {
        detach(c.state, item);
        c.index[keyOf(item)] = {
          ...c.index[keyOf(item)],
          deleted: true,
          revision: result.revision,
        };
        c.save();
      } else await this.download(c, item);
      return true;
    }).finally(() => {
      if (op !== "estimate" && op !== "cache-estimate" && epoch === this.epoch)
        this.workflow.notifyEvent?.("library");
    });
  }
}
module.exports = { CloudLibrary, allowed, catalog };
