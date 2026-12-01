const {
  CloudLibrary,
} = require("../../../apps/desktop/electron/panorama/cloud-library.cjs");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises"),
  path = require("node:path"),
  { createHash } = require("node:crypto");
const [base, root] = process.argv.slice(2);
function device(id) {
  const state = {
    imports: {},
    jobs: [],
    drafts: [],
    musicTracks: [],
    openingVideos: [],
  };
  const dir = path.join(root, id);
  const workflow = {
    owner: () => id,
    store: () => state,
    directory: () => dir,
    persist() {},
    url: (owner, p) => p,
    active: new Set(),
    previews: new Set(),
    sourceFlight: new Set(),
    queue: { preparing: new Set() },
  };
  const api = async (route, input) => {
    const r = await fetch(base + route, {
      method: "POST",
      headers: { "X-Test-Device": id },
      body: JSON.stringify(input),
    });
    const d = await r.json();
    if (!r.ok) throw Error(d.error.message);
    return d;
  };
  const library = new CloudLibrary(workflow, api, () => id);
  return {
    dir,
    state,
    activate: () => api("/switch", { id, name: id, takeover: true }),
    call: (op, item) => library.action(id, op, item),
    library,
  };
}
(async () => {
  const a = device("a"),
    b = device("b");
  await a.activate();
  const audio = Buffer.from("private personal audio");
  const track = {
    id: createHash("sha256").update(audio).digest("hex") + ".mp3",
    name: "测试背景音乐",
    duration: 3,
    category: "高端质感",
  };
  await fs.mkdir(path.join(a.dir, "music"), { recursive: true });
  await fs.writeFile(path.join(a.dir, "music", track.id), audio);
  a.state.musicTracks.push(track);
  a.state.musicCategoryChanges = [{ add: "高端质感" }, { add: "空合集" }];
  // A pending failed attempt must not publish an incomplete manifest.
  const missing = path.join(a.dir, "music", track.id);
  await fs.rename(missing, missing + ".hold");
  await a.call("sync");
  let view = await a.call("list");
  assert.equal(view.items[0].revision, 0);
  assert.ok(view.items[0].error);
  await fs.rename(missing + ".hold", missing);
  await a.call("sync");
  view = await a.call("list");
  assert.equal(view.items[0].revision, 1, JSON.stringify(view));
  assert.equal(view.items[0].error, undefined);
  const filmId = "11111111-2222-4333-8444-555555555555",
    film = { kind: "film", id: filmId };
  a.state.jobs.push({
    id: filmId,
    status: "succeeded",
    property: { id: "house", title: "成片" },
    draftRevision: 1,
  });
  const filmDir = path.join(a.dir, "jobs", filmId);
  await fs.mkdir(filmDir, { recursive: true });
  await fs.writeFile(path.join(filmDir, "final.mp4"), "finished movie");
  await fs.writeFile(path.join(filmDir, "cover.jpg"), "cover");
  await fs.writeFile(path.join(filmDir, "narration.wav"), "never upload");
  await a.call("sync");
  assert.equal(
    (await a.call("list")).items.find((i) => i.kind === "film").revision,
    1,
  );
  const image = Buffer.from("house-material"),
    img = createHash("sha256").update(image).digest("hex") + ".jpg";
  await fs.mkdir(path.join(a.dir, "assets"), { recursive: true });
  await fs.writeFile(path.join(a.dir, "assets", img), image);
  const house = { id: "test-house", title: "测试房源" };
  a.state.imports[house.id] = {
    property: house,
    scenes: [{ id: "scene", room: "客厅", kind: "panorama", asset: img }],
    references: [],
  };
  await a.call("sync");
  await b.activate();
  await b.library.ensureProperty("b", house.id);
  assert.equal(b.state.imports[house.id].scenes[0].room, "客厅");
  assert.deepEqual(await fs.readFile(path.join(b.dir, "assets", img)), image);
  await b.call("sync");
  const key = { kind: "music", id: track.id };
  assert.equal(b.state.musicTracks[0].name, track.name);
  assert.equal(b.state.musicTracks[0].category, "高端质感");
  assert.ok(b.state.musicCategories.includes("空合集"));
  b.state.musicTracks[0] = { ...b.state.musicTracks[0], category: "温馨刚需" };
  b.state.musicCategoryChanges = [{ remove: "高端质感", add: "温馨刚需" }];
  await b.call("sync");
  await b.library.ensureLocal("b", "music", track.id);
  assert.equal(b.state.musicTracks[0].category, "温馨刚需");
  assert.deepEqual(
    await fs.readFile(path.join(b.dir, "music", track.id)),
    audio,
  );
  await b.call("download", film);
  assert.deepEqual(
    (await fs.readdir(path.join(b.dir, "jobs", filmId))).sort(),
    ["cover.jpg", "final.mp4"],
  );
  assert.ok((await b.call("estimate")) >= audio.length);
  await b.call("evict");
  await assert.rejects(fs.stat(path.join(b.dir, "music", track.id)), {
    code: "ENOENT",
  });
  await b.call("download", key);
  await b.call("delete", key);
  assert.equal(
    (await b.call("list")).items.find((i) => i.kind === "music").deleted,
    true,
  );
  await b.call("restore", key);
  assert.equal(
    (await b.call("list")).items.find((i) => i.kind === "music").deleted,
    false,
  );
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
