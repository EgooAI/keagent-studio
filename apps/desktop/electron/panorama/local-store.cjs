const fs = require("node:fs");
const path = require("node:path");

let DatabaseSync;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (error) {
  if (!["ERR_UNKNOWN_BUILTIN_MODULE", "MODULE_NOT_FOUND"].includes(error.code))
    throw error;
}

function resolveStorageEngine(option) {
  const engine = option || process.env.KEAGENT_STORAGE_ENGINE || "sqlite";
  return engine === "json" || !DatabaseSync ? "json" : "sqlite";
}

function validate(state) {
  if (
    state?.schemaVersion !== 1 ||
    !Array.isArray(state.drafts) ||
    !Array.isArray(state.jobs)
  )
    throw Error("本机工作流记录损坏；原文件已保留");
  return state;
}

class JsonWorkspaceStore {
  load(dir) {
    const file = path.join(dir, "workspace.json");
    if (!fs.existsSync(file)) return { schemaVersion: 1, drafts: [], jobs: [] };
    const state = validate(JSON.parse(fs.readFileSync(file, "utf8")));
    if (!state.production && !fs.existsSync(file + ".pre-batch"))
      fs.copyFileSync(file, file + ".pre-batch", fs.constants.COPYFILE_EXCL);
    return state;
  }
  save(dir, state) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "workspace.json");
    fs.writeFileSync(file + ".tmp", JSON.stringify(state), { mode: 0o600 });
    // Windows indexers can briefly hold the destination without delete sharing.
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(file + ".tmp", file);
        return;
      } catch (error) {
        if (attempt >= 6 || !["EPERM", "EACCES", "EBUSY"].includes(error.code))
          throw error;
        Atomics.wait(
          new Int32Array(new SharedArrayBuffer(4)),
          0,
          0,
          10 * (attempt + 1),
        );
      }
    }
  }
  closeDir() {}
  closeAllSync() {}
  async close() {}
}

const arrays = new Set([
  "drafts",
  "jobs",
  "properties",
  "imageTasks",
  "templates",
  "openingVideos",
  "music",
]);
const maps = new Set([
  "imports",
  "assetMetadata",
  "openingAssets",
  "runtimeReports",
]);
const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

// SQLite TEXT bindings cannot round-trip embedded NULs or unpaired UTF-16 surrogates.
// The same escape reserves synthetic IDs and internal metadata keys.
function encodeKey(key) {
  return key.startsWith("~") || key.includes("\0") || !key.isWellFormed()
    ? "~" + JSON.stringify(key)
    : key;
}
function decodeKey(key) {
  return key.startsWith("~") ? JSON.parse(key.slice(1)) : key;
}

function splitState(state) {
  const kv = new Map();
  const collections = new Map();
  for (const [key, value] of Object.entries(state)) {
    let name = encodeKey(key);
    let meta = value;
    if (key === "production") {
      name = "production_meta";
      if (Array.isArray(value?.items)) {
        const { items, ...rest } = value;
        meta = rest;
        kv.set("production.items", "[]");
        collections.set("production.items", items);
      }
    } else if (key === "production_meta" || key === "production.items") {
      name = "~" + JSON.stringify(key);
    } else if (arrays.has(key) && Array.isArray(value)) {
      collections.set(key, value);
      kv.set(name, "[]");
      continue;
    } else if (maps.has(key) && isObject(value)) {
      collections.set(key, value);
      kv.set(name, "{}");
      continue;
    }
    const json = JSON.stringify(meta);
    if (json !== undefined) kv.set(name, json);
  }
  return { kv, collections };
}

function readSnapshot(db) {
  const kv = new Map();
  const records = new Map();
  db.exec("BEGIN");
  try {
    for (const { key, value } of db
      .prepare("SELECT key, value FROM kv")
      .iterate())
      kv.set(key, value);
    for (const { collection, id, ord, value } of db
      .prepare(
        "SELECT collection, id, ord, value FROM records ORDER BY collection, ord",
      )
      .iterate()) {
      if (!records.has(collection)) records.set(collection, new Map());
      records.get(collection).set(id, cachedRow(id, ord, value));
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  return { kv, records, ordered: new Map() };
}

function restore({ kv, records }) {
  const fields = [];
  for (const [key, json] of kv) {
    if (key === "production.items") continue;
    const name = key === "production_meta" ? "production" : decodeKey(key);
    fields.push([name, JSON.parse(json)]);
  }
  const state = Object.fromEntries(fields);
  if (kv.has("production.items")) state.production.items = [];
  for (const [name, rows] of records) {
    if (!rows.size) continue;
    if (maps.has(name)) {
      const pairs = [];
      for (const [id, row] of rows)
        pairs[row.ord] = [decodeKey(id), JSON.parse(row.json)];
      state[name] = Object.fromEntries(pairs);
    } else {
      const list =
        name === "production.items" ? state.production.items : state[name];
      for (const row of rows.values()) list[row.ord] = JSON.parse(row.json);
    }
  }
  return validate(state);
}

function flush(entry) {
  const pending = entry.pending.then(async () => {
    if (!entry.dirty) return;
    entry.dirty = false;
    try {
      const file = path.join(entry.dir, "workspace.json");
      const json = JSON.stringify(restore(entry.snapshotCache));
      await fs.promises.writeFile(file + ".tmp", json, { mode: 0o600 });
      await fs.promises.rename(file + ".tmp", file);
    } catch (error) {
      // Only deletion is benign. Permission and I/O failures must reach close().
      entry.dirty = true;
      if (
        error.code === "ENOENT" &&
        !fs.statSync(entry.dir, { throwIfNoEntry: false })
      ) {
        entry.dirty = false;
        return;
      }
      throw error;
    }
  });
  entry.pending = pending.catch(() => {});
  return pending;
}

const openDirectories = new Map();
function openDirectory(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "workspace.sqlite"));
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA temp_store = MEMORY;
      CREATE TABLE IF NOT EXISTS kv(key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS records(collection TEXT NOT NULL, id TEXT NOT NULL, ord INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY (collection, id));
      CREATE INDEX IF NOT EXISTS idx_records_col_ord ON records(collection, ord);
    `);
    return {
      db,
      putKey: db.prepare("INSERT OR REPLACE INTO kv(key,value) VALUES (?,?)"),
      delKey: db.prepare("DELETE FROM kv WHERE key=?"),
      putRow: db.prepare(
        "INSERT OR REPLACE INTO records(collection,id,ord,value) VALUES (?,?,?,?)",
      ),
      delRow: db.prepare("DELETE FROM records WHERE collection=? AND id=?"),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

// Flat task summaries are common. Comparing their scalar fields avoids allocating
// an identical JSON string for every unchanged row on every progress checkpoint.
function cachedRow(id, ord, json) {
  const row = { id, ord, json, sourceId: ord };
  if (!json.startsWith("{")) return row;
  const item = JSON.parse(json);
  row.sourceId = item.id ?? ord;
  const keys = Object.keys(item);
  const values = keys.map((key) => item[key]);
  if (values.every((v) => v === null || typeof v !== "object"))
    row.flat = { keys, values };
  return row;
}

function unchangedScalars(item, flat) {
  if (!flat || !isObject(item) || item.toJSON) return false;
  if (Object.prototype.toString.call(item) !== "[object Object]") return false;
  const keys = Object.keys(item);
  if (keys.length !== flat.keys.length) return false;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (key !== flat.keys[i] || item[key] !== flat.values[i]) return false;
  }
  return true;
}

function commit(entry, state) {
  const { kv, collections } = splitState(state);
  const previous = (entry.snapshotCache ??= readSnapshot(entry.db));
  const writes = [];
  const deletes = [];
  const keys = [];
  const removedKeys = [];
  for (const [key, json] of kv)
    if (previous.kv.get(key) !== json) keys.push([key, json]);
  for (const key of previous.kv.keys()) if (!kv.has(key)) removedKeys.push(key);
  for (const [name, values] of collections) {
    const cached = previous.records.get(name);
    // A progress checkpoint normally keeps the same array membership and order.
    // Reuse the committed IDs (including collision keys) after checking that prefix.
    if (Array.isArray(values) && cached?.size === values.length) {
      let order = previous.ordered.get(name);
      if (!order) {
        order = [];
        for (const row of cached.values()) order[row.ord] = row;
        previous.ordered.set(name, order);
      }
      if (order.every((row, i) => row.sourceId === (values[i]?.id ?? i))) {
        for (let i = 0; i < values.length; i++) {
          const row = order[i];
          if (unchangedScalars(values[i], row.flat)) continue;
          const json = JSON.stringify(values[i]) ?? "null";
          if (row.json !== json)
            writes.push({ name, id: row.id, ord: i, json });
        }
        continue;
      }
    }
    const seen = new Set();
    function visit(id, ord, item, json) {
      if (seen.has(id)) id = "~index:" + ord;
      seen.add(id);
      const row = cached?.get(id);
      json ??= JSON.stringify(item) ?? "null";
      if (row?.ord !== ord || row.json !== json)
        writes.push({ name, id, ord, json });
    }
    if (Array.isArray(values)) {
      for (let i = 0; i < values.length; i++) {
        const item = values[i];
        visit(encodeKey(String(item?.id ?? i)), i, item);
      }
    } else {
      let ord = 0;
      for (const [id, item] of Object.entries(values)) {
        const json = JSON.stringify(item);
        if (json !== undefined) visit(encodeKey(id), ord++, item, json);
      }
    }
    if (cached)
      for (const id of cached.keys())
        if (!seen.has(id)) deletes.push([name, id]);
  }
  for (const [name, rows] of previous.records) {
    if (!collections.has(name))
      for (const id of rows.keys()) deletes.push([name, id]);
  }
  if (!(keys.length || removedKeys.length || writes.length || deletes.length))
    return false;
  entry.db.exec("BEGIN IMMEDIATE");
  try {
    for (const key of removedKeys) entry.delKey.run(key);
    for (const pair of keys) entry.putKey.run(...pair);
    for (const pair of deletes) entry.delRow.run(...pair);
    for (const { name, id, ord, json } of writes)
      entry.putRow.run(name, id, ord, json);
    entry.db.exec("COMMIT");
  } catch (error) {
    if (entry.db.isTransaction) entry.db.exec("ROLLBACK");
    throw error;
  }
  previous.kv = kv;
  for (const [name, id] of deletes) {
    previous.records.get(name).delete(id);
    previous.ordered.delete(name);
  }
  for (const { name, id, ord, json } of writes) {
    if (!previous.records.has(name)) previous.records.set(name, new Map());
    const row = cachedRow(id, ord, json);
    previous.records.get(name).set(id, row);
    const order = previous.ordered.get(name);
    if (order) order[ord] = row;
  }
  return true;
}

class SqliteWorkspaceStore {
  constructor({ jsonSnapshotDelayMs = 15_000 } = {}) {
    this.delay = jsonSnapshotDelayMs;
    this.directories = new Map();
  }
  open(dir) {
    dir = path.resolve(dir);
    const current = this.directories.get(dir);
    if (current?.owners.get(this) === true) return current;
    const entry = openDirectories.get(dir) ?? {
      dir,
      // Each store holds a SQLite handle (true), is exporting (Promise), or
      // released its handle and needs to retry a failed export (false).
      owners: new Map(),
      dirty: false,
      pending: Promise.resolve(),
      snapshotCache: null,
    };
    if (!entry.db) Object.assign(entry, openDirectory(dir));
    openDirectories.set(dir, entry);
    this.directories.set(dir, entry);
    entry.owners.set(this, true);
    return entry;
  }
  load(dir) {
    if (fs.existsSync(path.join(dir, "workspace.sqlite"))) {
      const entry = this.open(dir);
      const snapshot = readSnapshot(entry.db);
      entry.snapshotCache = snapshot;
      if (snapshot.kv.size || snapshot.records.size) return restore(snapshot);
      // An interrupted first transaction can leave an empty database beside the legacy file.
    }
    const state = new JsonWorkspaceStore().load(dir);
    if (fs.existsSync(path.join(dir, "workspace.json"))) this.save(dir, state);
    return state;
  }
  save(dir, state) {
    const entry = this.open(dir);
    if (!commit(entry, state)) return;
    entry.dirty = true;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      // A failed background export stays dirty and close() retries and surfaces errors.
      flush(entry).catch(() => {});
    }, this.delay);
    entry.timer.unref?.();
  }
  closeDir(dir) {
    dir = path.resolve(dir);
    const entry = this.directories.get(dir);
    if (!entry) return;
    const closing = entry.owners.get(this);
    if (closing && closing !== true) return closing;
    clearTimeout(entry.timer);
    entry.owners.set(this, false);
    if (entry.db && !Array.from(entry.owners.values()).includes(true)) {
      entry.db.close();
      entry.db = null;
    }
    // Keep the directory's export queue across stop(), even if a late job
    // reopens its database before shutdown gets to close().
    const pending = (async () => {
      try {
        do {
          await flush(entry);
        } while (entry.dirty);
      } catch (error) {
        if (entry.owners.get(this) === pending) entry.owners.set(this, false);
        throw error;
      }
      if (entry.owners.get(this) !== pending) return;
      entry.owners.delete(this);
      this.directories.delete(dir);
      if (!entry.owners.size) openDirectories.delete(dir);
    })();
    entry.owners.set(this, pending);
    return pending;
  }
  closeAllSync() {
    for (const dir of this.directories.keys())
      this.closeDir(dir).catch(() => {});
  }
  async close() {
    const pending = Array.from(this.directories.keys(), (dir) =>
      this.closeDir(dir),
    );
    const results = await Promise.allSettled(pending);
    for (const result of results)
      if (result.status === "rejected") throw result.reason;
  }
}

// Test teardown releases SQLite synchronously. Await the returned promise
// before removing files that an already-running export might still be writing.
function closeAllSync() {
  const pending = [];
  for (const [dir, entry] of openDirectories) {
    clearTimeout(entry.timer);
    entry.dirty = false;
    entry.db?.close();
    pending.push(entry.pending);
    for (const owner of entry.owners.keys()) owner.directories.delete(dir);
    entry.owners.clear();
    openDirectories.delete(dir);
  }
  return Promise.all(pending);
}

function createLocalStore(options = {}) {
  return resolveStorageEngine(options.storageEngine) === "sqlite"
    ? new SqliteWorkspaceStore(options)
    : new JsonWorkspaceStore();
}
module.exports = {
  closeAllSync,
  resolveStorageEngine,
  createLocalStore,
  SqliteWorkspaceStore,
  JsonWorkspaceStore,
};
