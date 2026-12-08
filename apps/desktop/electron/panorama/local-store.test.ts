import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
const {
  createLocalStore,
  closeAllSync,
  JsonWorkspaceStore,
  resolveStorageEngine,
} = require("./local-store.cjs");
let dir: string;
let store: ReturnType<typeof createLocalStore>;
let reader: DatabaseSync | undefined;
const file = (name: string) => path.join(dir, name);
const readJson = () =>
  JSON.parse(fs.readFileSync(file("workspace.json"), "utf8"));
const empty = () => ({ schemaVersion: 1, jobs: [], drafts: [] });

beforeEach(() => {
  vi.stubEnv("KEAGENT_STORAGE_ENGINE", undefined);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "keagent-local-store-"));
  store = createLocalStore();
});
afterEach(async () => {
  try {
    reader?.close();
    reader = undefined;
    await store.close();
  } finally {
    await closeAllSync();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SQLite workspace", () => {
  it("round-trips ordered rows, missing and duplicate IDs, empty collections and arbitrary JSON fields in WAL mode", async () => {
    const state = {
      ...empty(),
      drafts: [
        { id: "1" },
        { note: "index collision" },
        { id: "1", tags: [3, 4] },
        null,
        { id: "~index:1" },
      ],
      jobs: [{ id: "job", config: { speech: true } }],
      properties: [],
      imageTasks: [{ id: 3 }],
      templates: [{ id: "template" }],
      openingVideos: [{ id: "intro" }],
      music: [{ id: "music" }],
      production: {
        items: [{ id: "second" }, { id: "first" }],
        paused: false,
        extra: [null],
      },
      imports: JSON.parse('{"__proto__":{"id":1},"constructor":2}'),
      runtimeReports: { ["x\0y"]: { trace: [1] }, "~escaped": true },
      assetMetadata: { asset: null },
      openingAssets: {},
      production_meta: { unknown: "keep" },
      "production.items": "extension",
      ["future\0key"]: { nested: [false, 0, ""] },
    };
    expect(store.load(dir)).toStrictEqual(empty());
    store.save(dir, state);
    reader = new DatabaseSync(file("workspace.sqlite"));
    expect(reader.prepare("PRAGMA journal_mode").get()).toMatchObject({
      journal_mode: "wal",
    });
    await store.closeDir(dir);
    expect(store.load(dir)).toStrictEqual(state);

    state.drafts.reverse();
    state.production.items.pop();
    state.runtimeReports["~escaped"] = false;
    const {
      openingAssets,
      production,
      "production.items": extension,
      ...updated
    } = state;
    store.save(dir, updated);
    await store.close();
    expect(readJson()).toStrictEqual(updated);
    expect(store.load(dir)).toStrictEqual(updated);
    expect(Reflect.has(store.load(dir), "openingAssets")).toBe(false);
  });

  it("writes exactly one changed row among 1,000, and skips the transaction on an unchanged save", () => {
    const state = {
      ...empty(),
      drafts: Array.from({ length: 1000 }, (_, i) => ({
        id: "draft-" + i,
        revision: 0,
      })),
    };
    const wait = vi.spyOn(Atomics, "wait");
    store.save(dir, state);
    const db = store.directories.get(dir).db as DatabaseSync;
    const total = () =>
      Number(db.prepare("SELECT total_changes() AS n").get()!.n);
    const before = total();
    state.drafts[501].revision++;
    store.save(dir, state);
    expect(total() - before).toBe(1);
    const exec = vi.spyOn(db, "exec");
    store.save(dir, state);
    expect(exec).not.toHaveBeenCalled();
    expect(total() - before).toBe(1);
    exec.mockRestore();

    const samples = [];
    for (let i = 0; i < 300; i++) {
      state.drafts[501].revision++;
      const start = performance.now();
      store.save(dir, state);
      if (i >= 100) samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    // Allow for timing jitter from CPU contention during parallel regression runs.
    expect(samples[100]).toBeLessThan(1);
    expect(wait).not.toHaveBeenCalled();
  });

  it("rolls back all changed rows on failure and retries the same in-memory mutations", async () => {
    const state = {
      ...empty(),
      drafts: [
        { id: "a", v: 1 },
        { id: "b", v: 1 },
      ],
    };
    store.save(dir, state);
    reader = new DatabaseSync(file("workspace.sqlite"));
    reader.exec(
      "CREATE TRIGGER disk_full BEFORE INSERT ON records WHEN NEW.id = 'b' BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    for (const row of state.drafts) row.v++;
    expect(() => store.save(dir, state)).toThrow("disk full");
    expect(store.load(dir).drafts).toEqual([
      { id: "a", v: 1 },
      { id: "b", v: 1 },
    ]);
    reader.exec("DROP TRIGGER disk_full");
    store.save(dir, state);
    state.drafts[0].v = 3;
    await store.close();
    expect(readJson().drafts).toEqual([
      { id: "a", v: 2 },
      { id: "b", v: 2 },
    ]);
  });

  it("validates legacy JSON before migration and preserves the original pre-batch file", async () => {
    const legacy = {
      ...empty(),
      drafts: [{ id: "legacy", nested: { v: 0 } }],
      future: ["x"],
    };
    fs.writeFileSync(file("workspace.json"), "{}");
    expect(() => store.load(dir)).toThrow("本机工作流记录损坏");
    expect(fs.existsSync(file("workspace.sqlite"))).toBe(false);
    const original = JSON.stringify(legacy, null, 2);
    fs.writeFileSync(file("workspace.json"), original);
    expect(store.load(dir)).toStrictEqual(legacy);
    expect(fs.readFileSync(file("workspace.json.pre-batch"), "utf8")).toBe(
      original,
    );
    await store.close();
    fs.writeFileSync(file("workspace.json"), "{}");
    expect(store.load(dir)).toStrictEqual(legacy);
  });

  it("debounces JSON export, flushes the last commit on close, and opens it in fallback mode", async () => {
    store = createLocalStore({ jsonSnapshotDelayMs: 10 });
    const state = { ...empty(), production: { items: [], paused: true } };
    store.save(dir, state);
    expect(fs.existsSync(file("workspace.json"))).toBe(false);
    await vi.waitFor(() => expect(readJson()).toStrictEqual(state));
    state.production.paused = false;
    store.save(dir, state);
    await store.close();
    vi.stubEnv("KEAGENT_STORAGE_ENGINE", "json");
    expect(resolveStorageEngine()).toBe("json");
    expect(resolveStorageEngine("sqlite")).toBe("sqlite");
    const fallback = createLocalStore();
    expect(fallback).toBeInstanceOf(JsonWorkspaceStore);
    expect(fallback.load(dir)).toStrictEqual(state);
    state.production.paused = true;
    fallback.save(dir, state);
    expect(readJson()).toStrictEqual(state);
    await fallback.close();
    fs.rmSync(dir, { recursive: true });
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("falls back automatically in a runtime without node:sqlite", () => {
    const modulePath = require.resolve("./local-store.cjs");
    const result = execFileSync(
      process.execPath,
      [
        "--no-experimental-sqlite",
        "-e",
        "process.stdout.write(require(process.argv[1]).resolveStorageEngine('sqlite'))",
        modulePath,
      ],
      { encoding: "utf8" },
    );
    expect(result).toBe("json");
  });

  it("keeps a failed snapshot dirty for retry and ignores ENOENT only for a removed directory", async () => {
    const state = empty();
    store.save(dir, state);
    const rename = vi.spyOn(fs.promises, "rename");
    for (const code of ["EACCES", "ENOENT"]) {
      const error = Object.assign(Error(code), { code });
      rename.mockRejectedValueOnce(error);
      await expect(store.close()).rejects.toBe(error);
      expect(store.directories.get(dir).dirty).toBe(true);
    }
    await store.close();
    expect(readJson()).toStrictEqual(state);
    store.save(dir, { ...state, revision: 2 });
    store.closeAllSync();
    fs.rmSync(dir, { recursive: true });
    await store.close();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("releases shared Windows handles for every reopened temporary workspace", async () => {
    store.save(dir, empty());
    const reopened = createLocalStore();
    expect(reopened.load(dir)).toStrictEqual(empty());
    await closeAllSync();
    fs.rmSync(dir, { recursive: true });
    expect(fs.existsSync(dir)).toBe(false);
  });
});
