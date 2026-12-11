import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { PanoramaWorkflow } = require("../panorama/workflow.cjs");
const media = require("../panorama/media.cjs");
const providers = require("../panorama/providers.cjs");
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await require("../panorama/local-store.cjs").closeAllSync();
  for (const root of roots.splice(0)) {
    if (
      !root.startsWith(
        path.resolve("output/production-source-tests") + path.sep,
      )
    )
      throw new Error("Unsafe cleanup path");
    fs.rmSync(root, { recursive: true, force: true });
  }
});
function fixture() {
  const parent = path.resolve("output/production-source-tests");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "case-"));
  roots.push(root);
  const workflow = new PanoramaWorkflow(root, "", {});
  const bytes = fs.readFileSync(
    new URL("../../public/media/panoramas/lebombo.jpg", import.meta.url),
  );
  vi.spyOn(media, "probe").mockResolvedValue({
    streams: [{ codec_name: "mjpeg", width: 8192, height: 4096 }],
  });
  vi.spyOn(media, "run").mockResolvedValue("");
  vi.spyOn(providers, "downloadImage").mockResolvedValue(bytes);
  const property = {
    id: "beike-test",
    title: "测试房屋",
    areaSqm: 0,
    priceCents: 0,
    layout: "",
    description: "",
    sellingPoints: [],
  };
  workflow.remote = vi.fn(async () => ({
    property,
    images: [
      {
        url: "https://p.ljcdn.com/photo.jpg",
        room: "客厅",
        description: "白色墙面",
      },
    ],
    panoramas: [],
  }));
  return { workflow, bytes, property };
}
describe("production sources", () => {
  it("imports the selected CLI listing's floorplans without VR and reuses them across browser variants", async () => {
    const { workflow, property } = fixture();
    Object.assign(property, { city: "北京", propertyNumber: "123" });
    const source = "https://p.ljcdn.com/hdic-frame/standard_abc.png";
    workflow.remote.mockResolvedValue({
      data:
        JSON.stringify({
          "999": { 房源图片: { 户型图片: "https://p.ljcdn.com/other.jpg" } },
          "123": { 房源图片: { 户型图片: source + ".1440x1080.jpg?x=1" } },
        }) + "\n\n<metadata>example</metadata>",
    });
    const input = { propertyId: property.id, city: "北京", number: "123" };
    const get = (extra: object) =>
      workflow.handle(
        "a",
        "property-floorplans",
        { ...input, ...extra },
        property,
      );
    expect(await get({ source: "cli" })).toEqual({ found: 1, added: 1 });
    const second = "https://p.ljcdn.com/hdic-frame/upstairs.jpg";
    expect(
      await get({
        source: "browser",
        urls: [source + "!m_fill", source + ".750x.jpg", second],
      }),
    ).toEqual({ found: 2, added: 1 });
    expect(
      providers.downloadImage.mock.calls.map(([url]: [string]) => url),
    ).toEqual([source + ".1440x1080.jpg?x=1", second]);
    const saved = await workflow.handle("a", "source-restore", {
      propertyId: property.id,
    });
    expect(saved.scenes).toHaveLength(0);
    expect(
      saved.references.map((r: { category: string }) => r.category),
    ).toEqual(["floorplan", "floorplan"]);
    await expect(
      get({ source: "browser", number: "999", urls: [] }),
    ).rejects.toThrow("房源资料已变更");
    expect(await get({ source: "browser", urls: [] })).toEqual({
      found: 0,
      added: 0,
    });
  });
  it("keeps successful groups, fills missing plans via CLI and retries only missing photos", async () => {
    const { workflow, property, bytes } = fixture();
    Object.assign(property, { city: "北京", propertyNumber: "123" });
    const url = (key: string) => "https://p.ljcdn.com/" + key + ".jpg";
    workflow.remote.mockResolvedValue({
      data: JSON.stringify({ "123": { 房源图片: { 户型图片: url("plan") } } }),
    });
    let first = true;
    providers.downloadImage.mockImplementation(async (src: string) => {
      if (first && src === url("garden")) throw Error("网络超时");
      return bytes;
    });
    const input = {
      propertyId: property.id,
      city: "北京",
      number: "123",
      fromBrowser: true,
      floorplan: [],
      interior: [{ url: url("room"), label: "卧室A" }],
      community: [{ url: url("garden"), label: "小区实景图" }],
    };
    const collect = () =>
      workflow.handle("a", "property-beike-images", input, property);
    expect(await collect()).toMatchObject({
      floorplan: { saved: 1 },
      interior: { saved: 1 },
      community: { saved: 0, failed: 1 },
    });
    first = false;
    providers.downloadImage.mockClear();
    expect(await collect()).toMatchObject({
      floorplan: { saved: 1 },
      interior: { saved: 1 },
      community: { saved: 1 },
    });
    expect(
      providers.downloadImage.mock.calls.map(([src]: [string]) => src),
    ).toEqual([url("garden")]);
    const result = await workflow.handle("a", "source-restore", {
      propertyId: property.id,
    });
    expect(
      result.references.map((ref: { beikeGroup: string }) => ref.beikeGroup),
    ).toEqual(["floorplan", "interior", "community"]);
    expect(result.beikeImageReport.community.failed).toBe(0);
  });
  it("reports per-property progress during a non-VR download and clears it on completion", async () => {
    const { workflow, property, bytes } = fixture();
    Object.assign(property, { city: "北京", propertyNumber: "123" });
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    const url = "https://p.ljcdn.com/";
    providers.downloadImage.mockImplementation(async (src: string) => {
      if (src.endsWith("room2.jpg")) await paused;
      return bytes;
    });
    const pending = workflow.handle(
      "a",
      "property-beike-images",
      {
        propertyId: property.id,
        city: "北京",
        number: "123",
        fromBrowser: true,
        floorplan: [{ url: url + "plan.jpg" }],
        interior: ["room1.jpg", "room1.jpg", "room2.jpg"].map((name) => ({
          url: url + name,
        })),
      },
      property,
    );
    const status = (user = "a") =>
      workflow.handle(user, "property-image-progress");
    try {
      await vi.waitFor(async () =>
        expect(await status()).toEqual({
          [property.id]: { group: "interior", saved: 1, total: 2, failed: 0 },
        }),
      );
      expect(await status("b")).toEqual({});
    } finally {
      release();
      await pending;
    }
    expect(await status()).toEqual({});
  });
  it("upgrades a cached mobile album without losing its IDs or edits, retaining available images when the large rendition fails", async () => {
    const { workflow, property, bytes } = fixture();
    Object.assign(property, { city: "北京", propertyNumber: "123" });
    const base = "https://ke-image.ljcdn.com";
    const plan = base + "/hdic-frame/plan.png";
    const room = base + "/110000-inspection/room.JPG";
    const preview = "!m_fill,w_1000,h_750,l_bk,f_jpg,ls_50?from=ke.com";
    const large = ".1440x1080.jpg?from=ke.com";
    const input = {
      propertyId: property.id,
      city: "北京",
      number: "123",
      fromBrowser: true,
      floorplan: [{ url: plan + preview, label: "户型" }],
      interior: [{ url: room + preview, label: "客厅" }],
      community: [],
    };
    const get = () =>
      workflow.handle("a", "property-beike-images", input, property);
    const refs = () =>
      workflow.store(workflow.owner("a")).imports[property.id].references;
    const download = vi.mocked(providers.downloadImage);
    download.mockImplementation(async (url: string) => {
      if (url.includes(large))
        throw Object.assign(Error("无大图"), { status: 404 });
      return bytes;
    });
    vi.mocked(media.probe).mockResolvedValue({
      streams: [{ codec_name: "mjpeg", width: 1000, height: 750 }],
    });
    await get();
    const ids = refs().map((ref: { id: string }) => ref.id);
    Object.assign(refs()[0], { room: "我的平面图", description: "保留备注" });
    download.mockClear();
    await get();
    expect(download.mock.calls.map(([url]: [string]) => url)).toEqual([
      plan + large,
      room + large,
    ]);
    vi.mocked(media.probe).mockResolvedValue({
      streams: [{ codec_name: "mjpeg", width: 1440, height: 1080 }],
    });
    download.mockReset().mockResolvedValue(bytes);
    await get();
    expect(refs()).toMatchObject([
      {
        id: ids[0],
        room: "我的平面图",
        description: "保留备注",
        width: 1440,
        height: 1080,
      },
      { id: ids[1], room: "客厅", width: 1440, height: 1080 },
    ]);
    expect(download.mock.calls.map(([url]: [string]) => url)).toEqual([
      plan + large,
      room + large,
    ]);
    download.mockClear();
    await get();
    expect(download).not.toHaveBeenCalled();
  });
  it("preserves reference categories and notes across a cloud manifest restore", async () => {
    const { workflow, property, bytes } = fixture();
    const owner = workflow.owner("a");
    const scene = await workflow.importBytes(owner, bytes, "全景", "panorama");
    const references = ["floorplan", "photo"].map((category) => ({
      id: category,
      asset: scene.asset,
      kind: "reference",
      room: "入口",
      description: "已编辑",
      category,
    }));
    const item = { kind: "property", id: property.id, revision: 1 };
    const manifest = {
      data: { scenes: [scene], references },
      files: [
        {
          path: "assets/" + scene.asset,
          hash: scene.asset.split(".")[0],
          bytes: bytes.length,
        },
      ],
    };
    const { CloudLibrary } = require("../panorama/cloud-library.cjs");
    const library = new CloudLibrary(
      workflow,
      async (route: string) => {
        if (route === "/v1/library/list")
          return { configured: true, items: [item] };
        if (route === "/v1/library/get") return { revision: 1, manifest };
        throw Error("Unexpected cloud operation " + route);
      },
      () => "a",
    );
    await library.ensureProperty("a", property.id);
    const restored = await workflow.handle("a", "source-restore", {
      propertyId: property.id,
    });
    expect(restored.references).toEqual(
      references.map((r) => ({
        ...r,
        url: workflow.url(owner, "assets/" + r.asset),
      })),
    );
  });
  it("keeps only panoramas and reference images in the owner's cache", async () => {
    const { workflow, property } = fixture();
    const state = workflow.store(workflow.owner("a"));
    const archived = { id: "old", kind: "photo", room: "旧照片" };
    state.imports[property.id] = { property, scenes: [archived] };
    workflow.remote.mockResolvedValue({
      property,
      images: [{ url: "https://p.ljcdn.com/photo.jpg", room: "照片" }],
      panoramas: [{ url: "https://p.ljcdn.com/pano.jpg", room: "全景" }],
      referenceImages: [
        { url: "https://p.ljcdn.com/plan.jpg", room: "户型图" },
      ],
    });
    const source = await workflow.handle("a", "beike-import", {});
    expect(source.materialMode).toBe("panorama");
    expect(state.imports[property.id].scenes).toContain(archived);
    expect(source.scenes.map((scene: { kind: string }) => scene.kind)).toEqual([
      "panorama",
    ]);
    expect(source.references).toEqual([
      expect.objectContaining({ kind: "reference", category: "floorplan" }),
    ]);
    expect(providers.downloadImage).toHaveBeenCalledTimes(2);
    expect(providers.downloadImage.mock.calls[0][0]).toContain("pano.jpg");
    expect(
      (
        await workflow.handle("a", "source-restore", {
          propertyId: property.id,
        })
      ).scenes,
    ).toHaveLength(1);
    await expect(
      workflow.handle("b", "source-restore", { propertyId: property.id }),
    ).rejects.toThrow("没有");
  });
  it("rejects a Beike result with no VR images before downloading photos", async () => {
    const { workflow } = fixture();
    await expect(workflow.handle("a", "beike-import", {})).rejects.toThrow(
      "VR 全景图",
    );
    expect(providers.downloadImage).not.toHaveBeenCalled();
  });
  it("rejects photos, approved legacy expansions and expansions relabeled as panoramas", async () => {
    const { workflow, bytes } = fixture();
    const owner = workflow.owner("a");
    const scene = await workflow.importBytes(owner, bytes, "客厅", "photo");
    expect(() => workflow.scenes(owner, [scene])).toThrow("VR 全景图");
    const metadata = workflow.store(owner).assetMetadata[scene.asset];
    metadata.kinds = ["expanded"];
    expect(() =>
      workflow.scenes(owner, [{ ...scene, kind: "expanded", approved: true }]),
    ).toThrow("VR 全景图");
    expect(() =>
      workflow.scenes(owner, [
        { ...scene, kind: "panorama" },
        { ...scene, id: "99999999-9999-4999-8999-999999999999" },
      ]),
    ).toThrow("真实全景");
  });
  it("does not expose image submission or polling to old clients", async () => {
    const { workflow } = fixture();
    for (const method of ["image-submit", "image-refresh"])
      await expect(workflow.handle("a", method, {})).rejects.toThrow();
    expect(workflow.remote).not.toHaveBeenCalled();
  });
});
