import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { PanoramaWorkflow } = require("../panorama/workflow.cjs");
const domain = require("../panorama/domain.cjs");
const media = require("../panorama/media.cjs");
const providers = require("../panorama/providers.cjs");
const catalog = require("../../../../services/cloud/video_templates_legacy.json");
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await require("../panorama/local-store.cjs").closeAllSync();
  for (const root of roots.splice(0)) {
    if (!root.startsWith(path.resolve("output/factory-tests") + path.sep))
      throw new Error("Unsafe cleanup path");
    fs.rmSync(root, { recursive: true, force: true });
  }
});
function selectedIds(workflow: any, propertyId: string): string[] {
  return (workflow.store(workflow.owner("a")).imports[propertyId]?.scenes || [])
    .filter(
      (scene: { kind?: string }) => !scene.kind || scene.kind === "panorama",
    )
    .flatMap((scene: { id: string }) =>
      ["front", "back", "left", "right"].map((face) => scene.id + ":" + face),
    )
    .slice(0, 6);
}
async function fixture() {
  const parent = path.resolve("output/factory-tests");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "case-"));
  roots.push(root);
  const workflow = new PanoramaWorkflow(root, "", {
    open: async () => [],
    save: async () => null,
  });
  const owner = workflow.owner("a");
  const property = {
    id: "house-a",
    title: "测试房源",
    description: "",
    areaSqm: 0,
    priceCents: 0,
    layout: "",
    sellingPoints: [],
    images: [],
  };
  const panorama = fs.readFileSync(
    new URL("../../public/media/panoramas/lebombo.jpg", import.meta.url),
  );
  // A one-byte JPEG comment gives each imported asset a distinct content hash.
  const bytes = (value: number) =>
    Buffer.concat([
      panorama.subarray(0, 2),
      Buffer.from([0xff, 0xfe, 0, 3, value]),
      panorama.subarray(2),
    ]);
  vi.spyOn(media, "run").mockImplementation(async (_bin: unknown, args: any) =>
    fs.readFileSync(args[args.indexOf("-i") + 1]),
  );
  vi.spyOn(media, "probe").mockResolvedValue({
    streams: [{ codec_name: "mjpeg", width: 8192, height: 4096 }],
  });
  const scenes = [];
  for (const [index, room] of ["卧室", "客厅"].entries())
    scenes.push({
      ...(await workflow.importBytes(
        owner,
        bytes(index + 1),
        room,
        "panorama",
      )),
      description: "已核实的原图说明",
    });
  workflow.store(owner).imports[property.id] = {
    property,
    scenes,
    materialMode: "panorama",
  };
  workflow.persist(owner);
  vi.spyOn(workflow, "capabilities").mockResolvedValue({
    ffmpeg: true,
    ffprobe: true,
    voices: [{ name: "test", language: "zh-CN" }],
  });
  vi.spyOn(providers, "downloadImage").mockResolvedValue(bytes(8));
  vi.spyOn(media, "scriptImage").mockImplementation(async (file: unknown) =>
    fs.readFileSync(String(file)).toString("base64"),
  );
  const synthesize = vi
    .spyOn(media, "synthesize")
    .mockImplementation(async (...args: unknown[]) => ({
      ...(args[0] as object),
      audio: "test.wav",
      duration: 1,
      captions: [],
    }));
  const render = vi
    .spyOn(media, "render")
    .mockResolvedValue({ duration: 4, timeline: [] });
  workflow.remote = vi.fn(
    async (method: string, input: Record<string, unknown>) => {
      if (method === "template") {
        const template = catalog.find((t: { id: string }) => t.id === input.id);
        if (!template || (input.version && input.version !== template.version))
          throw new Error("模板已下架或版本变化");
        return structuredClone(template);
      }
      if (method === "script-vision")
        return [
          "opening",
          ...(input.images as { id: string; kind: string }[])
            .filter((image) => image.kind !== "reference")
            .map((image) => image.id),
          "closing",
        ].map((id) => ({ id, text: `生成的${id}介绍` }));
      throw new Error("Unexpected remote operation " + method);
    },
  );
  const config = {
    ...domain.defaultConfig,
    voice: "test",
    scriptProvider: "ai",
  };
  return {
    workflow,
    owner,
    property,
    scenes,
    config,
    synthesize,
    render,
    bytes,
  };
}
describe("simple video factory", () => {
  it("imports classified references and restores legacy room names without changing archived photos", async () => {
    const { workflow, owner, property, scenes, bytes } = await fixture();
    const saved = workflow.store(owner).imports[property.id];
    const archived = { ...scenes[0], id: "archived", kind: "photo" };
    saved.scenes.push(archived);
    saved.references = ["户型图1", "花园外景", "阳台 Floor Plan", "参考图"].map(
      (room, i) => ({ ...scenes[0], id: String(i), kind: "reference", room }),
    );
    const file = path.join(workflow.root, ".jpg");
    fs.writeFileSync(file, bytes(5));
    workflow.dialogs.open = async () => [file];
    for (const [i, input] of [
      { kind: "floorplan" },
      { kind: "still" },
      { kind: "reference", category: "photo" },
      { kind: "reference" },
      {},
    ].entries()) {
      await expect(
        workflow.handle("a", "property-import", input, property),
      ).resolves.toEqual({ count: 7 + i });
    }
    const restored = await workflow.handle("a", "source-restore", {
      propertyId: property.id,
    });
    expect(restored.references.map((s: any) => s.category)).toEqual([
      "floorplan",
      "photo",
      "floorplan",
      "floorplan",
      "floorplan",
      "photo",
      "photo",
      "floorplan",
    ]);
    expect(restored.references.slice(4, 6).map((s: any) => s.room)).toEqual([
      "户型图 5",
      "实拍图 6",
    ]);
    for (const s of restored.references) {
      expect(s.kind).toBe("reference");
      expect(s.url).toBe(workflow.url(owner, "assets/" + s.asset));
    }
    expect(restored.scenes).toHaveLength(3);
    for (const s of restored.scenes) {
      expect(s.category).toBe("panorama");
      expect(s.url).toBe(workflow.url(owner, "assets/" + s.asset));
    }
    expect(workflow.store(owner).imports[property.id].scenes).toContain(
      archived,
    );
  });

  it("edits a single material and validates Unicode names, notes and category changes atomically", async () => {
    const { workflow, owner, scenes, property } = await fixture();
    const reference = {
      ...scenes[0],
      id: "reference",
      room: "户型图",
      kind: "reference",
    };
    workflow.store(owner).imports[property.id].references = [reference];
    const edit = (changes: Record<string, unknown>) =>
      workflow.handle(
        "a",
        "property-material-update",
        { propertyId: property.id, id: reference.id, ...changes },
        property,
      );
    const room = "🏡".repeat(80);
    const description = "🌳".repeat(300);
    const { item } = await edit({
      room: " " + room,
      description: description + " ",
      category: "photo",
    });
    expect(item).toMatchObject({
      room,
      description,
      category: "photo",
      kind: "reference",
      url: workflow.url(owner, "assets/" + reference.asset),
    });
    expect(reference.room).toBe("户型图");
    expect(
      (await edit({ category: "floorplan", description: " " })).item,
    ).toMatchObject({ room, description: "", category: "floorplan" });
    const before = workflow.store(owner).imports[property.id];
    for (const name of [" ", room + "字"])
      await expect(edit({ room: name })).rejects.toThrow(
        "素材名称需为 1–80 个字",
      );
    await expect(
      edit({ room: "新名称", description: description + "字" }),
    ).rejects.toThrow("素材备注不能超过 300 个字");
    await expect(edit({ category: "panorama" })).rejects.toThrow(
      "素材分类无效",
    );
    await expect(edit({ id: scenes[0].id, category: "photo" })).rejects.toThrow(
      "VR 全景图不可切换",
    );
    await expect(edit({ id: "missing" })).rejects.toThrow("未找到该房源素材");
    expect(workflow.store(owner).imports[property.id]).toBe(before);
    expect(
      (await edit({ id: scenes[0].id, room: " 新客厅 " })).item,
    ).toMatchObject({ room: "新客厅", category: "panorama" });
  });

  it("protects sample materials and blocks material changes throughout VR import", async () => {
    const { workflow, owner, scenes, property } = await fixture();
    const input = { propertyId: property.id, id: scenes[0].id };
    const methods = ["property-material-update", "property-material-remove"];
    for (const method of methods) {
      await expect(
        workflow.handle("a", method, {
          ...input,
          propertyId: "panorama-cc0-sample",
        }),
      ).rejects.toThrow("内置测试素材不可修改");
      await expect(
        workflow.handle("a", method, input, { ...property, sample: true }),
      ).rejects.toThrow("内置测试素材不可修改");
    }
    const dialog = vi.spyOn(workflow.dialogs, "open");
    for (const phase of ["downloading", "converting", "saving"]) {
      workflow.vrImports.set(owner + ":" + property.id, { status: { phase } });
      for (const method of [...methods, "property-import"])
        await expect(
          workflow.handle("a", method, input, property),
        ).rejects.toThrow("该房源的 VR 全景图正在获取中，请稍后再操作素材");
    }
    expect(dialog).not.toHaveBeenCalled();
  });

  it("removes individual materials, keeps archived photos and cleans the last spatial station", async () => {
    const { workflow, owner, property, scenes } = await fixture();
    const state = workflow.store(owner);
    const workId = "work-1";
    const archived = { ...scenes[0], kind: "photo", id: "archived" };
    const references = ["floorplan", "photo"].map((category) => ({
      ...scenes[0],
      category,
      id: category,
      kind: "reference",
    }));
    Object.assign(state.imports[property.id], {
      references,
      scenes: [...scenes.map((s) => ({ ...s, spatial: { workId } })), archived],
      spatial: { workId },
      vrGallery: { count: 2, fragments: [] },
      remoteSceneIds: scenes.map((s) => s.id),
    });
    const remove = (id: string) =>
      workflow.handle(
        "a",
        "property-material-remove",
        { propertyId: property.id, id },
        property,
      );
    await expect(remove(archived.id)).rejects.toThrow("未找到该房源素材");
    for (const id of ["floorplan", "photo", scenes[0].id])
      await expect(remove(id)).resolves.toEqual({
        removedId: id,
        empty: false,
      });
    expect(state.imports[property.id]).toMatchObject({
      references: [],
      remoteSceneIds: [scenes[1].id],
      spatial: { workId },
      vrGallery: { count: 1 },
    });
    await expect(remove(scenes[1].id)).resolves.toEqual({
      removedId: scenes[1].id,
      empty: true,
    });
    expect(state.imports[property.id]).toMatchObject({
      scenes: [archived],
      references: [],
      remoteSceneIds: [],
      spatial: undefined,
      vrGallery: undefined,
    });
    await expect(remove(scenes[1].id)).rejects.toThrow("未找到该房源素材");
    const fragments = [{ index: 0, face: "front", asset: scenes[0].asset }];
    Object.assign(state.imports[property.id], {
      scenes: [scenes[0]],
      vrGallery: { count: 1, fragments },
    });
    await expect(remove(scenes[0].id)).resolves.toEqual({
      removedId: scenes[0].id,
      empty: false,
    });
    expect(state.imports[property.id].vrGallery).toEqual({
      count: 0,
      fragments,
    });
  });

  it("applies separate panorama and reference capacities", async () => {
    const { workflow, owner, property, scenes } = await fixture();
    const saved = workflow.store(owner).imports[property.id];
    saved.scenes = Array.from({ length: 29 }, (_, i) => ({
      ...scenes[0],
      id: "s" + i,
    }));
    saved.references = Array.from({ length: 39 }, (_, i) => ({
      ...scenes[0],
      kind: "reference",
      id: "r" + i,
    }));
    workflow.dialogs.open = async () => ["image.jpg"];
    vi.spyOn(workflow, "importFile").mockResolvedValue(scenes[0]);
    const add = (kind: string) =>
      workflow.handle("a", "property-import", { kind }, property);
    await expect(add("panorama")).resolves.toEqual({ count: 69 });
    await expect(add("panorama")).rejects.toThrow("30");
    await expect(add("still")).resolves.toEqual({ count: 70 });
    await expect(add("floorplan")).rejects.toThrow("40");
  });

  it("keeps the last deleted remote panorama out of preparation until the listing images change", async () => {
    const { workflow, owner, property } = await fixture();
    const state = workflow.store(owner);
    delete state.imports[property.id];
    const remote = { ...property, panoramas: ["https://p.ljcdn.com/old.jpg"] };
    const load = (listing: typeof remote) =>
      require("./factory.cjs").load(workflow, owner, listing, () => {});
    const [scene] = await load(remote);
    await expect(
      workflow.handle(
        "a",
        "property-material-remove",
        { propertyId: remote.id, id: scene.id },
        remote,
      ),
    ).resolves.toEqual({ removedId: scene.id, empty: true });
    expect(workflow.withPropertyCovers("a", [remote])[0].importStatus).toBe(
      "incomplete",
    );
    await expect(load(remote)).rejects.toThrow("还没有 VR 全景图");
    expect(providers.downloadImage).toHaveBeenCalledTimes(1);
    await expect(
      load({ ...remote, panoramas: ["https://p.ljcdn.com/new.jpg"] }),
    ).resolves.toHaveLength(1);
  });

  it("loads a large gallery and sends six selected views and floorplan-first references within the vision limit", async () => {
    const { workflow, owner, property, scenes, config } = await fixture();
    const references = Array.from({ length: 18 }, (_, i) => ({
      ...scenes[0],
      id: "r" + i,
      kind: "reference",
      room: i < 12 ? "花园实拍" : "户型图",
    }));
    workflow.store(owner).imports[property.id].references = references;
    const remote = {
      ...property,
      panoramas: ["https://p.ljcdn.com/another.jpg"],
    };
    await require("./factory.cjs").load(workflow, owner, remote, () => {});
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      remote,
    );
    expect(draft.scenes).toHaveLength(6);
    const call = workflow.remote.mock.calls.find(
      ([method]: [string]) => method === "script-vision",
    );
    expect(call[1].images.map((s: any) => s.id)).toEqual([
      ...draft.scenes.map((s: any) => s.id),
      ...references.slice(12).map((s) => s.id),
      ...references.slice(0, 8).map((s) => s.id),
    ]);
    expect(workflow.store(owner).imports[property.id].references).toEqual(
      references,
    );
  });
  it("requires six owned views and sends only the selection in the selected playback order", async () => {
    const { workflow, owner, property, config, scenes, bytes } =
      await fixture();
    for (let i = 3; i <= 9; i++)
      scenes.push(
        await workflow.importBytes(owner, bytes(i), `空间 ${i}`, "panorama"),
      );
    const ids = scenes.map((scene) => scene.id);
    for (const sceneIds of [
      undefined,
      [],
      ids.slice(0, 1),
      ids.slice(0, 8),
      [ids[0], ids[0]],
      [ids[0], "other-property-scene"],
    ]) {
      await expect(
        workflow.handle(
          "a",
          "prepare",
          { propertyId: property.id, config, sceneIds },
          property,
        ),
      ).rejects.toThrow(/6 张|失效/);
    }
    expect(
      workflow.remote.mock.calls.some(
        (c: unknown[]) => c[0] === "script-vision",
      ),
    ).toBe(false);
    for (const sceneIds of [
      ids
        .slice(0, 6)
        .map((id) => id + ":front")
        .reverse(),
    ]) {
      const draft = await workflow.handle(
        "a",
        "prepare",
        { propertyId: property.id, config, sceneIds },
        property,
      );
      const expected = (
        await require("./station-views.cjs").selectViews(
          workflow,
          owner,
          scenes,
          sceneIds,
          () => {},
        )
      ).map((s: any) => s.id);
      expect(draft.scenes.map((scene: { id: string }) => scene.id)).toEqual(
        expected,
      );
      const vision = workflow.remote.mock.calls
        .filter((c: unknown[]) => c[0] === "script-vision")
        .at(-1);
      expect(vision[1].images.map((image: { id: string }) => image.id)).toEqual(
        expected,
      );
    }
    expect(workflow.store(owner).imports[property.id].scenes).toHaveLength(9);
  });
  it("downloads only remote VR originals and reuses them when ordinary photos change", async () => {
    const { workflow, owner, property, config, bytes } = await fixture();
    delete workflow.store(owner).imports[property.id];
    const remote = {
      ...property,
      panoramas: [
        "https://p.ljcdn.com/pano.jpg",
        "https://p.ljcdn.com/pano2.jpg",
      ],
      images: ["https://p.ljcdn.com/photo.jpg"],
    };
    providers.downloadImage.mockImplementation(async (url: string) =>
      bytes(url.endsWith("pano2.jpg") ? 10 : 9),
    );
    await require("./factory.cjs").load(workflow, owner, remote, () => {});
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      remote,
    );
    expect(draft.scenes).toHaveLength(6);
    expect(draft.scenes[0].kind).toBe("panorama");
    expect(providers.downloadImage).toHaveBeenCalledWith(
      remote.panoramas[0],
      expect.any(AbortSignal),
    );
    await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      { ...remote, images: ["https://p.ljcdn.com/new-photo.jpg"] },
    );
    expect(providers.downloadImage).toHaveBeenCalledTimes(2);
  });
  it("keeps a completed spatial gallery authoritative over stale cloud panoramas for its owner and property", async () => {
    const { workflow, owner, property, scenes, bytes } = await fixture();
    for (let index = 3; index <= 14; index++)
      scenes.push(
        await workflow.importBytes(
          owner,
          bytes(index),
          `点位 ${index}`,
          "panorama",
        ),
      );
    const saved = workflow.store(owner).imports[property.id];
    saved.spatial = {
      workId: "a".repeat(64),
      source: "https://open.realsee.com/ke/example/",
    };
    providers.downloadImage.mockRejectedValue(new Error("expired source"));
    const load = require("./factory.cjs").load;
    for (const count of [1, 8, 21]) {
      const current = {
        ...property,
        panoramas: Array.from(
          { length: count },
          (_, i) => `https://p.ljcdn.com/expired-${i}.jpg`,
        ),
      };
      const loaded = await load(workflow, owner, current, () => {});
      expect(loaded).toEqual(scenes);
      expect(loaded).toHaveLength(14);
      expect(workflow.store(owner).imports[property.id]).toBe(saved);
    }
    expect(providers.downloadImage).not.toHaveBeenCalled();
    const remote = {
      ...property,
      panoramas: ["https://p.ljcdn.com/expired.jpg"],
    };
    await expect(
      load(workflow, workflow.owner("another-owner"), remote, () => {}),
    ).rejects.toThrow("无法读取");
    await expect(
      load(workflow, owner, { ...remote, id: "another-property" }, () => {}),
    ).rejects.toThrow("无法读取");
    // An explicit replacement removes the spatial marker and resumes normal cloud loading.
    workflow.store(owner).imports[property.id] = { property, scenes: [] };
    await expect(load(workflow, owner, remote, () => {})).rejects.toThrow(
      "无法读取",
    );
  });
  it("allows replacing a full legacy photo collection with VR materials without deleting history", async () => {
    const { workflow, owner, property, bytes } = await fixture();
    const photo = await workflow.importBytes(
      owner,
      bytes(6),
      "旧照片",
      "photo",
    );
    workflow.store(owner).imports[property.id].scenes = Array.from(
      { length: 20 },
      () => ({ ...photo }),
    );
    expect(workflow.withPropertyCovers("a", [property])[0].importStatus).toBe(
      "incomplete",
    );
    const file = path.join(workflow.root, "全景.jpg");
    fs.writeFileSync(file, bytes(5));
    workflow.dialogs.open = async () => [file];
    await expect(
      workflow.handle("a", "property-import", { kind: "photo" }, property),
    ).rejects.toThrow("VR 全景图");
    expect(
      await workflow.handle(
        "a",
        "property-import",
        { kind: "panorama" },
        property,
      ),
    ).toEqual({ count: 1 });
    expect(workflow.store(owner).imports[property.id].scenes).toHaveLength(21);
    expect(
      (
        await workflow.handle("a", "source-restore", {
          propertyId: property.id,
        })
      ).scenes,
    ).toHaveLength(1);
    expect(workflow.withPropertyCovers("a", [property])[0].importStatus).toBe(
      "ready",
    );
  });
  it("cancels a pending script on logout without saving a draft", async () => {
    const { workflow, owner, property, config } = await fixture();
    workflow.remote = vi.fn(
      (_method: unknown, _input: unknown, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          }),
        ),
    );
    const pending = workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      property,
    );
    await vi.waitFor(() => expect(workflow.remote).toHaveBeenCalledTimes(1));
    workflow.stop();
    await expect(pending).rejects.toThrow("aborted");
    expect(workflow.store(owner).drafts).toHaveLength(0);
    expect(workflow.previews.size).toBe(0);
  });
  it("prepares one caption per original image in order, without expanding or rendering before a single confirmation", async () => {
    const { workflow, property, config, synthesize, render } = await fixture();
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      property,
    );
    expect(draft.confirmation).toBe("whole");
    expect(draft.scenes.map((s: { room: string }) => s.room)).toEqual([
      "卧室 · 前方",
      "卧室 · 后方",
      "卧室 · 左侧",
      "卧室 · 右侧",
      "客厅 · 前方",
      "客厅 · 后方",
    ]);
    expect(
      draft.segments
        .filter((s: { kind: string }) => s.kind === "scene")
        .map((s: { sceneId: string }) => s.sceneId),
    ).toEqual(draft.scenes.map((s: { id: string }) => s.id));
    expect(workflow.remote.mock.calls.map((c: unknown[]) => c[0])).toEqual([
      "template",
      "script-vision",
    ]);
    expect(synthesize).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();
    await expect(
      workflow.handle("a", "start", { id: draft.id, revision: 1 }),
    ).rejects.toThrow("确认整条");
    const job = await workflow.handle("a", "start", {
      id: draft.id,
      revision: 1,
      confirmed: true,
    });
    await workflow.active.get(job.id)?.promise;
    expect(job.status).toBe("succeeded");
    expect(job.confirmedAt).toBeTruthy();
    expect(
      job.scenes.every(
        (s: { kind: string; approved: boolean }) => s.kind === "panorama",
      ),
    ).toBe(true);
    expect(job.scenes.map((s: { room: string }) => s.room)).toEqual([
      "卧室 · 前方",
      "卧室 · 后方",
      "卧室 · 左侧",
      "卧室 · 右侧",
      "客厅 · 前方",
      "客厅 · 后方",
    ]);
    expect(render).toHaveBeenCalledTimes(1);
    const count = workflow.remote.mock.calls.filter(
      (c: unknown[]) => c[0] === "image-submit",
    ).length;
    expect(count).toBe(0);
    expect(
      (
        await workflow.handle("a", "start", {
          id: draft.id,
          revision: 1,
          confirmed: true,
        })
      ).id,
    ).toBe(job.id);
    expect(
      workflow.remote.mock.calls.filter(
        (c: unknown[]) => c[0] === "image-submit",
      ),
    ).toHaveLength(count);
  });
  it("sends original VR images and references, then renders without image generation", async () => {
    const { workflow, owner, property, config, bytes, scenes } =
      await fixture();
    const pano = await workflow.importBytes(
      owner,
      bytes(9),
      "客厅全景",
      "panorama",
    );
    workflow.store(owner).imports[property.id].scenes.push(pano);
    const planFile = path.join(workflow.root, "户型图.jpg");
    fs.writeFileSync(planFile, bytes(10));
    workflow.dialogs.open = async () => [planFile];
    await workflow.handle(
      "a",
      "property-import",
      { kind: "reference" },
      property,
    );
    const [plan] = workflow.store(owner).imports[property.id].references;
    const selected = scenes.flatMap((s) =>
      ["front", "right"].map((face) => s.id + ":" + face),
    );
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selected,
        config: {
          ...config,
          templateId: "standard-tour-vision",
          scriptProvider: "template",
        },
        templateVersion: "2.0.0",
      },
      property,
    );
    expect(draft.config.materialMode).toBe("panorama");
    expect(draft.templateSnapshot.production.schemaVersion).toBe(2);
    const ids: string[] = (
      await require("./station-views.cjs").selectViews(
        workflow,
        owner,
        scenes,
        selected,
        () => {},
      )
    ).map((s: any) => s.id);
    expect(draft.scenes.map((scene: { id: string }) => scene.id)).toEqual(ids);
    expect(draft.segments.map((segment: { id: string }) => segment.id)).toEqual(
      ["opening", ...ids, "closing"],
    );
    expect(workflow.remote.mock.calls[1]).toEqual([
      "script-vision",
      expect.objectContaining({
        property: expect.objectContaining({ title: property.title }),
        images: [...ids, plan.id].map((id, index) =>
          expect.objectContaining({
            id,
            kind: index === 6 ? "reference" : "panorama",
            jpeg: bytes([1, 1, 2, 2, 9, 9, 10][index]).toString("base64"),
          }),
        ),
      }),
      expect.any(AbortSignal),
    ]);
    const job = await workflow.handle("a", "start", {
      id: draft.id,
      revision: 1,
      confirmed: true,
    });
    await workflow.active.get(job.id)?.promise;
    expect(job.status).toBe("succeeded");
    expect(
      job.scenes.map((scene: { id: string; kind: string }) => [
        scene.id,
        scene.kind,
      ]),
    ).toEqual(ids.map((id) => [id, "panorama"]));
    expect(
      workflow.remote.mock.calls.filter(
        (c: unknown[]) => c[0] === "image-submit",
      ),
    ).toHaveLength(0);
  });
  it("rejects photo-only properties and excludes legacy photos from mixed materials", async () => {
    const { workflow, owner, property, config, bytes, scenes, synthesize } =
      await fixture();
    const photo = await workflow.importBytes(
      owner,
      bytes(7),
      "普通照片",
      "photo",
    );
    workflow.store(owner).imports[property.id].scenes = [photo];
    await expect(
      workflow.handle(
        "a",
        "prepare",
        {
          propertyId: property.id,
          sceneIds: selectedIds(workflow, property.id),
          config,
        },
        property,
      ),
    ).rejects.toThrow("VR 全景图");
    expect(synthesize).not.toHaveBeenCalled();
    workflow.store(owner).imports[property.id].scenes = [photo, ...scenes];
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      property,
    );
    expect(draft.scenes.map((s: { asset: string }) => s.asset)).toEqual(
      [0, 0, 0, 0, 1, 1].map((i) => scenes[i].asset),
    );
    expect(workflow.store(owner).imports[property.id].scenes[0]).toEqual(photo);
  });
  it("rejects legacy photo drafts and retries before speech or rendering", async () => {
    const { workflow, owner, property, config, bytes, synthesize } =
      await fixture();
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      property,
    );
    const photo = await workflow.importBytes(
      owner,
      bytes(7),
      "普通照片",
      "photo",
    );
    const stored = workflow
      .store(owner)
      .drafts.find((d: { id: string }) => d.id === draft.id);
    stored.scenes = [photo];
    await expect(
      workflow.handle("a", "start", {
        id: draft.id,
        revision: 1,
        confirmed: true,
      }),
    ).rejects.toThrow("VR 全景图");
    workflow.store(owner).jobs.push({
      ...stored,
      id: "legacy-job",
      draftId: draft.id,
      status: "failed",
      confirmedAt: "2026-11-13",
    });
    await expect(
      workflow.handle("a", "retry", { id: "legacy-job" }),
    ).rejects.toThrow("VR 全景图");
    expect(synthesize).not.toHaveBeenCalled();
  });
  it("coalesces concurrent script preparation and keeps missing materials explicit", async () => {
    const { workflow, property, config } = await fixture();
    const [first, second] = await Promise.all([
      workflow.handle(
        "a",
        "prepare",
        {
          propertyId: property.id,
          sceneIds: selectedIds(workflow, property.id),
          config,
        },
        property,
      ),
      workflow.handle(
        "a",
        "prepare",
        {
          propertyId: property.id,
          sceneIds: selectedIds(workflow, property.id),
          config,
        },
        property,
      ),
    ]);
    expect(first.id).toBe(second.id);
    expect(workflow.remote).toHaveBeenCalledTimes(2);
    await expect(
      workflow.handle(
        "b",
        "prepare",
        {
          propertyId: property.id,
          sceneIds: selectedIds(workflow, property.id),
          config,
        },
        property,
      ),
    ).rejects.toThrow("还没有 VR 全景图");
  });
  it("attaches imported files to an owned property and makes them available to the two-choice flow", async () => {
    const { workflow, property, config, bytes } = await fixture();
    const another = { ...property, id: "new-property" };
    const file = path.join(workflow.root, "客厅.jpg");
    fs.writeFileSync(file, bytes(5));
    const secondFile = path.join(workflow.root, "卧室.jpg");
    fs.writeFileSync(secondFile, bytes(6));
    workflow.dialogs.open = async () => [file, secondFile];
    expect(
      await workflow.handle(
        "a",
        "property-import",
        { propertyId: another.id, kind: "panorama" },
        another,
      ),
    ).toEqual({ count: 2 });
    expect(workflow.withPropertyCovers("a", [another])[0].image).toBe(
      workflow.store(workflow.owner("a")).imports[another.id].scenes[0].url,
    );
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: another.id,
        sceneIds: selectedIds(workflow, another.id),
        config,
      },
      another,
    );
    expect(draft.scenes[0].room).toBe("客厅 · 前方");
    expect(draft.config.materialMode).toBe("panorama");
    await expect(
      workflow.handle("b", "source-restore", { propertyId: another.id }),
    ).rejects.toThrow("没有");
  });
  it("uses the first saved photo as the cover only for its owner", async () => {
    const { workflow, owner, property, bytes } = await fixture();
    const listing = {
      ...property,
      image: "/cover.jpg",
      images: ["/photo.jpg"],
    };
    const saved = workflow.store(owner).imports[property.id];
    saved.scenes.unshift(
      await workflow.importBytes(owner, bytes(5), "客厅", "photo"),
    );
    saved.references = [
      await workflow.importBytes(owner, bytes(6), "户型图", "reference"),
    ];
    expect(workflow.withPropertyCovers("a", [listing])[0].image).toBe(
      saved.scenes[0].url,
    );
    expect(workflow.withPropertyCovers("b", [listing])[0].image).toBe(
      "/photo.jpg",
    );
    expect(
      workflow.withPropertyCovers("b", [{ ...listing, images: [] }])[0].image,
    ).toBe("/cover.jpg");
  });
  it("resolves published rules instead of renderer overrides and retains a locked snapshot after unlisting", async () => {
    const { workflow, owner, property, config } = await fixture();
    workflow.store(owner).imports[property.id].scenes[0].direction = -1;
    const draft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        templateVersion: "1.0.0",
        config: {
          ...config,
          brandColor: "#FFFFFF",
          openingTemplate: "篡改的文案",
          speed: 12,
        },
      },
      property,
    );
    expect(draft.config.brandColor).toBe("#167D8D");
    expect(draft.config.speed).toBe(4);
    expect(
      draft.scenes.every(
        (scene: { direction: number }) => scene.direction === 1,
      ),
    ).toBe(true);
    expect(draft.config.openingTemplate).toContain("{title}");
    expect(draft.templateVersion).toBe("1.0.0");
    expect(draft.templateSnapshot.production.config).toMatchObject({
      brandColor: "#167D8D",
      speed: 4,
    });
    await expect(
      workflow.handle("a", "save", {
        id: draft.id,
        revision: 1,
        config: { ...draft.config, brandColor: "#FFFFFF" },
        segments: draft.segments,
      }),
    ).rejects.toThrow("制作规则不可修改");
    const resolve = workflow.remote;
    workflow.remote = vi.fn(
      async (method: string, input: Record<string, unknown>) => {
        if (method === "template") throw new Error("模板已下架");
        return resolve(method, input);
      },
    );
    const job = await workflow.handle("a", "start", {
      id: draft.id,
      revision: 1,
      confirmed: true,
    });
    await workflow.active.get(job.id)?.promise;
    expect(job.status).toBe("succeeded");
    expect(job.templateSnapshot.version).toBe("1.0.0");
    expect(
      workflow.remote.mock.calls.some(
        (call: unknown[]) => call[0] === "template",
      ),
    ).toBe(false);
    const count = workflow.store(owner).drafts.length;
    await expect(
      workflow.handle(
        "a",
        "prepare",
        {
          propertyId: property.id,
          sceneIds: selectedIds(workflow, property.id),
          config,
        },
        property,
      ),
    ).rejects.toThrow("模板已下架");
    expect(workflow.store(owner).drafts).toHaveLength(count);
  });
  it("applies explicit task pacing through prepare, review, confirmation and retry without changing its template", async () => {
    const { workflow, property, config, render } = await fixture();
    const input = {
      propertyId: property.id,
      sceneIds: selectedIds(workflow, property.id),
      config: { ...config, templateId: "short-tour-vision-v1-1" },
      templateVersion: "1.1.0",
    };
    const [draft, second] = await Promise.all([
      workflow.handle(
        "a",
        "prepare",
        { ...input, renderOverrides: { speed: 24, rate: 1.1, maxSweep: 150 } },
        property,
      ),
      workflow.handle(
        "a",
        "prepare",
        { ...input, renderOverrides: { speed: 30 } },
        property,
      ),
    ]);
    expect(second.id).not.toBe(draft.id);
    expect(second.config.speed).toBe(30);
    expect(draft.config).toMatchObject({ speed: 24, rate: 1.1, maxSweep: 150 });
    const snapshot = structuredClone(draft.templateSnapshot);
    expect(snapshot.production.config.speed).toBe(36);
    expect(snapshot.version).toBe("1.1.0");
    const pacing = { speed: 36, rate: 1.25, maxSweep: 180 };
    for (const invalid of [
      { speed: 46 },
      { rate: NaN },
      { maxSweep: 181 },
      { speed: null },
    ])
      await expect(
        workflow.handle("a", "save", {
          id: draft.id,
          revision: draft.revision,
          config: { ...draft.config, ...invalid },
          segments: draft.segments,
        }),
      ).rejects.toThrow("超出允许范围");
    const saved = await workflow.handle("a", "save", {
      id: draft.id,
      revision: draft.revision,
      config: { ...draft.config, ...pacing },
      segments: draft.segments,
    });
    expect(saved.config).toMatchObject(pacing);
    expect(saved.templateSnapshot).toEqual(snapshot);
    render.mockRejectedValueOnce(new Error("temporary renderer failure"));
    const job = await workflow.handle("a", "start", {
      id: saved.id,
      revision: saved.revision,
      confirmed: true,
    });
    await workflow.active.get(job.id)?.promise;
    expect(job.status).toBe("failed");
    expect(job.config).toMatchObject(pacing);
    expect(job.templateSnapshot).toEqual(snapshot);
    const restarted = new PanoramaWorkflow(workflow.root, "", {});
    restarted.capabilities = workflow.capabilities;
    restarted.remote = workflow.remote;
    const retried = await restarted.handle("a", "retry", { id: job.id });
    await restarted.active.get(retried.id)?.promise;
    expect(retried.status).toBe("succeeded");
    expect(retried.config).toMatchObject(pacing);
    expect(retried.templateSnapshot).toEqual(snapshot);
  });
  it("rejects a stale selected version before scripts or images are requested", async () => {
    const { workflow, owner, property, config, synthesize } = await fixture();
    await expect(
      workflow.handle(
        "a",
        "prepare",
        {
          propertyId: property.id,
          sceneIds: selectedIds(workflow, property.id),
          config,
          templateVersion: "9.0.0",
        },
        property,
      ),
    ).rejects.toThrow("版本变化");
    expect(workflow.store(owner).drafts).toHaveLength(0);
    expect(
      workflow.remote.mock.calls.map((call: unknown[]) => call[0]),
    ).toEqual(["template"]);
    expect(synthesize).not.toHaveBeenCalled();
  });
  it("regenerates narration script for a review task while preserving edited cover titles", async () => {
    const { workflow, owner, property, config } = await fixture();
    const initialDraft = await workflow.handle(
      "a",
      "prepare",
      {
        propertyId: property.id,
        sceneIds: selectedIds(workflow, property.id),
        config,
      },
      property,
    );
    const saved = await workflow.handle("a", "save", {
      id: initialDraft.id,
      revision: initialDraft.revision,
      config: {
        ...initialDraft.config,
        coverTitle: "定制小区\n建面120㎡，3室2厅",
      },
      segments: initialDraft.segments,
    });
    const data = workflow.queue.data(owner);
    const reviewItem = {
      id: "review-task-1",
      property,
      config: saved.config,
      templateName: "测试模板",
      templateVersion: initialDraft.templateVersion,
      templateSnapshot: initialDraft.templateSnapshot,
      createdAt: new Date().toISOString(),
      draftId: saved.id,
      phase: "review",
      scenes: saved.scenes,
    };
    data.items.unshift(reviewItem);
    workflow.persist(owner);
    const regenerated = await workflow.handle(
      "a",
      "factory-regenerate-script",
      {
        id: reviewItem.id,
      },
    );
    expect(regenerated.draft.id).not.toBe(saved.id);
    expect(regenerated.draft.config.coverTitle).toBe(
      "定制小区\n建面120㎡，3室2厅",
    );
    expect(reviewItem.draftId).toBe(regenerated.draft.id);
  });
  it("paginates the entire actionable and running queue before returning fifty rows", async () => {
    const { workflow, owner, property } = await fixture();
    const data = workflow.queue.data(owner);
    for (let i = 0; i < 120; i++)
      data.items.push({
        id: "t" + i,
        phase: i === 119 ? "failed" : "queued",
        createdAt: new Date(i).toISOString(),
        property,
      });
    for (const status of ["actionable", "active_running"]) {
      const pages = await Promise.all(
        [1, 2, 3].map((page) =>
          workflow.handle("a", "factory-list", { status, page }),
        ),
      );
      expect(pages[0].total).toBe(status === "actionable" ? 120 : 119);
      expect(
        new Set(pages.flatMap((p) => p.rows.map((r: { id: string }) => r.id)))
          .size,
      ).toBe(pages[0].total);
      if (status === "actionable") expect(pages[0].rows[0].id).toBe("t119");
    }
  });
  it("allows canceling failed and archiveFailed tasks to clear alerts while preserving errors", async () => {
    const { workflow, owner, property, config } = await fixture();
    const data = workflow.queue.data(owner);
    data.items.unshift(
      {
        id: "failed-task-1",
        property,
        config,
        templateName: "测试模板",
        createdAt: new Date().toISOString(),
        phase: "failed",
        error: "配音合成超时",
      },
      {
        id: "archive-failed-task-1",
        property,
        config,
        templateName: "测试模板",
        createdAt: new Date().toISOString(),
        phase: "archiveFailed",
        error: "上传云库失败",
      },
    );
    workflow.persist(owner);
    const before = await workflow.handle("a", "factory-list", { page: 1 });
    expect(before.counts.failed).toBe(2);

    const results = await workflow.handle("a", "factory-act", {
      action: "cancel",
      rows: [{ id: "failed-task-1" }, { id: "archive-failed-task-1" }],
    });
    expect(results).toEqual([
      { id: "failed-task-1", ok: true },
      { id: "archive-failed-task-1", ok: true },
    ]);

    const after = await workflow.handle("a", "factory-list", {
      status: "canceled",
      page: 1,
    });
    expect(after.counts.failed || 0).toBe(0);
    expect(after.counts.canceled).toBe(2);
    expect(after.rows.find((r: any) => r.id === "failed-task-1")?.error).toBe(
      "配音合成超时",
    );
    expect(
      after.rows.find((r: any) => r.id === "archive-failed-task-1")?.error,
    ).toBe("上传云库失败");
  });

  it("reports importing and import_failed VR status clearly instead of missing materials", async () => {
    const { workflow, property } = await fixture();
    const owner = workflow.owner("a");
    const unready = {
      ...property,
      panoramas: ["https://example.org/previous.jpg"],
    };
    workflow.vrImports.set(owner + ":" + unready.id, {
      pending: Promise.resolve(),
      status: { phase: "downloading", completed: 3, total: 8 },
    });

    const covered = workflow.withPropertyCovers("a", [unready])[0];
    expect(covered.importStatus).toBe("importing");
    expect(covered.vrImport).toEqual({
      phase: "downloading",
      completed: 3,
      total: 8,
    });

    workflow.factoryProperties = async () => ({
      rows: [{ ...unready, importStatus: "ready" }],
      total: 1,
      page: 1,
      districts: [],
    });
    const list = await workflow.handle("a", "factory-properties", { page: 1 });
    expect(list.rows[0].importStatus).toBe("importing");
    expect(list.rows[0].vrImport).toEqual({
      phase: "downloading",
      completed: 3,
      total: 8,
    });

    await expect(
      workflow.handle("a", "factory-materials", { propertyId: unready.id }),
    ).rejects.toMatchObject({
      code: "VR_IMPORT_IN_PROGRESS",
      message: expect.stringContaining("VR 全景图正在获取中"),
    });

    workflow.vrImports.set(owner + ":" + unready.id, {
      status: {
        phase: "failed",
        completed: 3,
        total: 8,
        error: "网络中断",
      },
    });
    expect(workflow.withPropertyCovers("a", [unready])[0].importStatus).toBe(
      "import_failed",
    );
    await expect(
      workflow.handle("a", "factory-materials", { propertyId: unready.id }),
    ).rejects.toMatchObject({
      code: "VR_IMPORT_FAILED",
      message: expect.stringContaining("上次获取失败"),
    });
    workflow.vrImports.clear();
    workflow.imageImports.set(
      owner,
      new Map([[property.id, { group: "interior", saved: 1, total: 4 }]]),
    );
    expect(workflow.withPropertyCovers("a", [property])[0].importStatus).toBe(
      "importing",
    );
    await expect(
      workflow.handle("a", "factory-materials", { propertyId: property.id }),
    ).rejects.toMatchObject({ code: "IMAGES_IN_PROGRESS" });
    workflow.imageImports.clear();
    expect(workflow.withPropertyCovers("a", [property])[0].importStatus).toBe(
      "ready",
    );
    delete workflow.store(owner).imports[property.id];
    workflow.factoryProperties = async () => ({
      rows: [{ ...property, importStatus: "ready", panoramas: [] }],
    });
    expect(workflow.withPropertyCovers("a", [property])[0].importStatus).toBe(
      "incomplete",
    );
    await expect(
      workflow.handle("a", "factory-materials", { propertyId: property.id }),
    ).rejects.toThrow("还没有 VR 全景图");
  });
});
