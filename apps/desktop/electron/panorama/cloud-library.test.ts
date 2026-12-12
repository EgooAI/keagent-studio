import { createRequire } from "node:module";
import { setImmediate } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";

const { CloudLibrary } = createRequire(import.meta.url)("./cloud-library.cjs");
const user = "local-user";
const start = Date.UTC(2026, 0, 1);

function setup(options?: { wakeCooldownMs: number }) {
  const clock = vi.spyOn(Date, "now").mockReturnValue(start);
  const state = { imports: {}, jobs: [] };
  const workflow = {
    owner: () => user,
    store: () => state,
    directory: () => ".",
    queue: { rendering: true }, // Keep the unrelated cache trim out of this test.
  };
  const api = vi.fn().mockResolvedValue({ configured: true, items: [] });
  const library = new CloudLibrary(workflow, api, () => user, options);
  async function wakeAt(elapsed: number) {
    clock.mockReturnValue(start + elapsed);
    library.wake(user);
    await setImmediate();
  }
  return { api, library, wakeAt };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("opens cached property materials while cloud sync is busy and shares a cloud-only restore", async () => {
  const { api, library } = setup();
  const saved = { scenes: [{ id: "vr", kind: "panorama" }], references: [] };
  const state = {
    imports: { house: saved },
    cloudLibrary: {} as Record<string, { evicted: boolean }>,
    jobs: [],
  };
  library.workflow.store = () => state;
  let release!: () => void;
  library.tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  const check = vi.spyOn(library, "ensureProperty");
  try {
    await library.preparePropertyPreview(user, "house");
    expect(check).not.toHaveBeenCalled();
    state.cloudLibrary["property:house"] = { evicted: true };
    const missing = Promise.allSettled([
      library.preparePropertyPreview(user, "house"),
      library.preparePropertyPreview(user, "house"),
    ]);
    expect(check).toHaveBeenCalledTimes(1);
    expect(api).not.toHaveBeenCalled();
    release();
    const results = await missing;
    expect(results.map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(api).toHaveBeenCalledTimes(1);
    // Once the cloud listing has been checked, an empty house can open immediately too.
    await library.preparePropertyPreview(user, "empty");
    expect(api).toHaveBeenCalledTimes(1);
  } finally {
    release();
  }
});

it("restores files for a cloud-only property before returning its preview", async () => {
  const { api, library } = setup();
  const remote = { kind: "property", id: "cloud", revision: 2 };
  api.mockResolvedValue({ configured: true, items: [remote] });
  const download = vi.spyOn(library, "download").mockResolvedValue(true);
  await library.preparePropertyPreview(user, "cloud");
  expect(download).toHaveBeenCalledWith(
    expect.objectContaining({ user }),
    remote,
  );
});

it("preserves the local record after removing the last synced property material", async () => {
  const { api, library } = setup();
  const saved = {
    scenes: [{ id: "archive", kind: "photo" }],
    references: [] as object[],
  };
  const state = { imports: { house: saved }, jobs: [] };
  library.workflow.store = () => state;
  library.workflow.persist = vi.fn();
  const remote = { kind: "property", id: "house", revision: 4, deleted: false };
  api.mockImplementation(async (route: string) => {
    if (route === "/v1/library/list")
      return { configured: true, items: [remote] };
    if (route === "/v1/library/delete") {
      remote.deleted = true;
      return { revision: ++remote.revision };
    }
    throw Error("Unexpected cloud operation " + route);
  });
  await library.removeIfSynced(user, "property", "house");
  await library.ensureProperty(user, "house");
  expect(state.imports.house).toBe(saved);
  saved.references.push({ id: "new", kind: "reference", category: "photo" });
  await library.action(user, "sync");
  expect(library.errors.get("property:house")).toContain("新素材仅保存在本机");
  await library.ensureProperty(user, "house");
  expect(state.imports.house).toBe(saved);
});

it("repairs missing opening and music entries even when their sync revisions are current", async () => {
  const { library, api } = setup();
  const clip = { id: "a".repeat(64), name: "带看片头" };
  const details = { ...clip, captions: [{ text: "欢迎看房" }] };
  const track = { id: "b".repeat(64) + ".mp3", name: "背景音乐" };
  const openingKey = "opening:" + clip.id;
  const musicKey = "music:" + track.id;
  const files = [{ path: "opening/" + clip.id + ".mp4" }];
  const state = {
    imports: {},
    jobs: [],
    openingVideos: [],
    musicTracks: [],
    openingAssets: { [clip.id]: details },
    cloudLibrary: {
      [openingKey]: { revision: 3, files },
      [musicKey]: { revision: 1, evicted: true },
    },
  };
  library.workflow.store = () => state;
  library.workflow.persist = vi.fn();
  api.mockResolvedValue({
    configured: true,
    items: [
      { kind: "opening", id: clip.id, revision: 3, preview: clip },
      { kind: "music", id: track.id, revision: 1, preview: track },
      {
        kind: "opening",
        id: "removed",
        deleted: true,
        preview: { id: "removed" },
      },
    ],
  });
  await library.action(user, "sync");
  await library.action(user, "sync");
  expect(state.openingVideos).toEqual([clip]);
  expect(state.musicTracks).toEqual([track]);
  expect(state.openingAssets[clip.id]).toEqual(details);
  expect(state.cloudLibrary[openingKey]).toMatchObject({ revision: 3, files });
  expect(state.cloudLibrary[musicKey]).toMatchObject({ evicted: true });
  expect(api.mock.calls.map(([route]) => route)).toEqual([
    "/v1/library/list",
    "/v1/library/list",
  ]);
});

it("forces a sync during cooldown and coalesces overlapping wakes", async () => {
  const { api, library, wakeAt } = setup();
  await wakeAt(0);
  library.wake(user, true);
  library.wake(user, true);
  await setImmediate();
  expect(api).toHaveBeenCalledTimes(2);
  await wakeAt(1);
  expect(api).toHaveBeenCalledTimes(2);
});

it("rechecks once when another device changes the library during a list request", async () => {
  const { library, api } = setup();
  api.mockImplementationOnce(async () => {
    library.wake(user, true);
    library.wake(user, true);
    return { configured: true, items: [] };
  });
  library.wake(user);
  await setImmediate();
  expect(api).toHaveBeenCalledTimes(2);
});

it("syncs on the first wake and then once per two minutes of session heartbeats", async () => {
  const { api, wakeAt } = setup();
  await wakeAt(0);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api).toHaveBeenCalledWith(
    "/v1/library/list",
    {},
    expect.any(AbortSignal),
  );
  for (let elapsed = 15_000; elapsed < 120_000; elapsed += 15_000) {
    await wakeAt(elapsed);
    expect(api).toHaveBeenCalledTimes(1);
  }
  await wakeAt(120_000);
  expect(api).toHaveBeenCalledTimes(2);
  await wakeAt(135_000);
  expect(api).toHaveBeenCalledTimes(2);
});

it("honors a custom wake cooldown and lets manual sync reset it immediately", async () => {
  const { api, library, wakeAt } = setup({ wakeCooldownMs: 5000 });
  await wakeAt(0);
  await wakeAt(4999);
  expect(api).toHaveBeenCalledTimes(1);
  await wakeAt(5001);
  expect(api).toHaveBeenCalledTimes(2);
  await library.action(user, "sync");
  expect(api).toHaveBeenCalledTimes(3);
  await wakeAt(5001);
  expect(api).toHaveBeenCalledTimes(4);
});
