import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const spatial = require("./spatial-source.cjs");
const sources = require("./sources.cjs");
const factory = require("./factory.cjs");
const { verifyWorks } = require("./spatial-render.cjs");
const { PanoramaWorkflow } = require("../panorama/workflow.cjs");
const domain = require("../panorama/domain.cjs");
const media = require("../panorama/media.cjs");
const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    if (
      !root.startsWith(path.resolve("output/spatial-source-tests") + path.sep)
    )
      throw new Error("Unsafe test cleanup");
    fs.rmSync(root, { recursive: true, force: true });
  }
});
const pageURL = "https://open.realsee.com/ke/example/";
const baseURL = "https://vr-public.realsee-cdn.cn/example/";
function rawWork(count = 2) {
  const indices = Array.from({ length: count }, (_, index) => index);
  return {
    code: "example-work",
    initial: { pano_index: 0 },
    model: {
      type: 0,
      file_url: baseURL + "model.at3d",
      material_base_url: baseURL,
      material_textures: [baseURL + "texture_0.jpg"],
    },
    observers: indices.map((index) => ({
      index,
      position: [0, 0, -index],
      quaternion: { w: 1, x: 0, y: 0, z: 0 },
      accessible_nodes: [index - 1, index + 1].filter((i) =>
        indices.includes(i),
      ),
      visible_nodes: [index - 1, index + 1].filter((i) => indices.includes(i)),
    })),
    panorama: {
      type: 0,
      base_url: baseURL,
      list: indices.map((index) => ({
        index,
        ...Object.fromEntries(
          ["right", "left", "up", "down", "front", "back"].map((face) => [
            face,
            `${index}-${face}.avif`,
          ]),
        ),
      })),
    },
  };
}
function fixture(work = rawWork()) {
  const parent = path.resolve("output/spatial-source-tests");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "case-"));
  roots.push(root);
  const workflow = new PanoramaWorkflow(root, "", {});
  const owner = workflow.owner("owner-a");
  const property = {
    id: "p",
    title: "空间导入测试",
    details: { vrUrl: pageURL },
  };
  const previous = { property, scenes: [{ id: "old", asset: "old.jpg" }] };
  workflow.store(owner).imports.p = previous;
  const bytes = Buffer.concat([
    Buffer.from([255, 216, 255]),
    Buffer.alloc(100),
  ]);
  vi.spyOn(media, "probe").mockImplementation(async (file: unknown) => ({
    streams: [
      {
        codec_type: "video",
        codec_name: "mjpeg",
        width:
          String(file).startsWith("pano-") ||
          String(file).startsWith("texture_")
            ? 512
            : 4096,
        height:
          String(file).startsWith("pano-") ||
          String(file).startsWith("texture_")
            ? 512
            : 2048,
      },
    ],
  }));
  vi.spyOn(media, "run").mockImplementation(async (...input: unknown[]) => {
    const args = input[1] as string[];
    expect(args).not.toContain("-filter_complex");
    return Buffer.concat([
      bytes,
      Buffer.from(path.basename(args[args.indexOf("-i") + 1])),
    ]);
  });
  vi.spyOn(spatial, "download").mockImplementation(async (url: unknown) =>
    url === pageURL
      ? Buffer.from(
          `<script type="application/json">${JSON.stringify({ firstscreen: { defaultWork: work } })}</script>`,
        )
      : Buffer.concat([bytes, Buffer.from(String(url))]),
  );
  return { workflow, owner, property, previous };
}

describe("Realsee spatial import", () => {
  it("parses only JSON and normalizes all network references into safe local assets", () => {
    expect(spatial.sourceURL(pageURL + "#lianjia").href).toBe(pageURL);
    const html = `<script>throw new Error('must not execute')</script><script type="application/json"><!--${JSON.stringify({ firstscreen: { defaultWork: rawWork() } })}--></script>`;
    const { work, assets } = spatial.normalizeWork(
      spatial.parseWork(html),
      pageURL,
    );
    expect(work.observers[0].quaternion).toEqual({ w: 1, x: 0, y: 0, z: 0 });
    expect(work.model.file_url).toBe("model.at3d");
    expect(work.model.material_textures).toEqual(["texture_0.jpg"]);
    expect(work.panorama.list[1].front).toBe("pano-1-front.avif");
    expect(JSON.stringify(work)).not.toContain("https:");
    expect(assets).toHaveLength(14);
    expect(spatial.targetsFor(work.observers, 0)).toEqual([
      { index: 1, label: "点位 2" },
    ]);
    expect(() =>
      spatial.parseWork("<script>globalThis.work = {}</script>"),
    ).toThrow("公开空间模型");
  });
  it("preserves every model texture for a 27-station listing with 19 textures", () => {
    const raw = rawWork(27);
    raw.model.material_textures = Array.from(
      { length: 19 },
      (_, i) => `map-${i}.jpg`,
    );
    const { work, assets } = spatial.normalizeWork(raw, pageURL);
    expect(work.panorama.list).toHaveLength(27);
    expect(work.model.material_textures).toHaveLength(19);
    expect(assets).toHaveLength(182);
    expect(assets[19]).toMatchObject({
      source: baseURL + "map-18.jpg",
      file: "texture_18.jpg",
    });

    raw.model.material_textures = Array(65).fill("map.jpg");
    expect(
      spatial.normalizeWork(raw, pageURL).work.model.material_textures,
    ).toHaveLength(65);
    raw.model.material_textures = Array(spatial.maxSpatialAssets).fill(
      "map.jpg",
    );
    expect(() => spatial.normalizeWork(raw, pageURL)).toThrow("个文件");
  });
  it("rejects unsupported hosts, invalid poses and nonexistent or duplicate positions", () => {
    for (const url of [
      "http://open.realsee.com/x",
      "https://open.realsee.com.evil.test/x",
      "https://u:p@open.realsee.com/x",
      "https://open.realsee.com:444/x",
    ])
      expect(() => spatial.sourceURL(url)).toThrow();
    for (const mutate of [
      (work: any) => {
        work.observers[0].position[0] = NaN;
      },
      (work: any) => {
        work.observers[0].quaternion.w = 0;
      },
      (work: any) => {
        work.observers[0].accessible_nodes = [99];
      },
      (work: any) => {
        work.observers[1].position = [0, 0, 0];
      },
      (work: any) => {
        work.panorama.list[1].index = 0;
      },
      (work: any) => {
        work.model.file_url = "https://127.0.0.1/model.at3d";
      },
    ]) {
      const work = rawWork();
      mutate(work);
      expect(() => spatial.normalizeWork(work, pageURL)).toThrow();
    }
  });
  it("requests the original VR host and CDN through the network stack", async () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("example"));
    const budget = { bytes: 0 };
    const signal = new AbortController().signal;
    for (const [url, asset] of [
      [pageURL, false],
      [baseURL, true],
    ] as const) {
      expect(
        (await spatial.download(url, signal, budget, 100, asset)).toString(),
      ).toBe("example");
      expect(request).toHaveBeenLastCalledWith(
        url,
        expect.objectContaining({ redirect: "manual", credentials: "omit" }),
      );
    }
    expect(budget.bytes).toBe(14);
    await expect(
      spatial.download("https://other.example/", signal, budget, 100),
    ).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(2);
  });
  it("rejects redirects and enforces per-file and shared download limits", async () => {
    const request = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response("example"));
    const signal = new AbortController().signal;
    await expect(
      spatial.download(pageURL, signal, { bytes: 0 }, 2),
    ).rejects.toThrow("大小限制");
    await expect(
      spatial.download(
        pageURL,
        signal,
        { bytes: spatial.maxSpatialBytes },
        100,
      ),
    ).rejects.toThrow("大小限制");
    request.mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://other.example/" },
      }),
    );
    await expect(
      spatial.download(pageURL, signal, { bytes: 0 }, 100),
    ).rejects.toThrow("HTTP 302");
  });
  it("follows public redirects, remembers the canonical URL and retries only temporary failures", async () => {
    const fetcher = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { Location: "/ke/canonical" },
        }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          new ReadableStream({
            start(c) {
              c.error(new Error("connection reset"));
            },
          }),
        ),
      )
      .mockResolvedValueOnce(new Response("ok"));
    const budget = { bytes: 0, pageURL: "" };
    await expect(
      spatial.download(pageURL, new AbortController().signal, budget, 100),
    ).resolves.toEqual(Buffer.from("ok"));
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(budget.pageURL).toBe("https://open.realsee.com/ke/canonical");
    fetcher.mockClear().mockResolvedValue(new Response(null, { status: 403 }));
    await expect(
      spatial.download(pageURL, new AbortController().signal, budget, 100),
    ).rejects.toThrow("访问受限");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("resolves nested CDN bases, stringified Work and stale extra neighbour references", () => {
    const raw = Object.assign(rawWork(), {
      base_url: "//vr-image-2.realsee-cdn.cn/home/",
    });
    raw.model.file_url = "model.at3d";
    raw.model.material_base_url = "textures/";
    raw.model.material_textures = ["a.jpg"];
    raw.panorama.base_url = "panos/";
    raw.observers[0].accessible_nodes.push(99);
    const parsed = spatial.parseWork(
      "<script>" +
        JSON.stringify({ defaultWork: JSON.stringify(raw) }) +
        "</script>",
    );
    const { assets, work } = spatial.normalizeWork(parsed, pageURL);
    expect(assets[1].source).toBe(
      "https://vr-image-2.realsee-cdn.cn/home/textures/a.jpg",
    );
    expect(assets[2].source).toBe(
      "https://vr-image-2.realsee-cdn.cn/home/panos/0-right.avif",
    );
    expect(spatial.targetsFor(work.observers, 0)).toHaveLength(1);
  });
  it("keeps intact cubemaps and partial directions when the model or individual faces fail, then upgrades on retry", async () => {
    const { workflow, owner, property } = fixture(rawWork(3));
    const download = vi.mocked(spatial.download);
    const original = download.getMockImplementation()!;
    download.mockImplementation(async (...args: unknown[]) => {
      if (
        String(args[0]).endsWith("model.at3d") ||
        String(args[0]).endsWith("/1-down.avif")
      )
        throw new Error("HTTP 404");
      return original(...args);
    });
    const run = () =>
      workflow.handle(
        "owner-a",
        "property-vr-import",
        { propertyId: "p" },
        property,
      );
    const partial = await run();
    expect(partial.count).toBe(2);
    expect(partial.notice).toContain("5 张单方向原图");
    expect(Object.keys(partial.scenes[0].cubeFaces)).toHaveLength(6);
    const saved = await sources.handle(workflow, owner, "source-restore", {
      propertyId: "p",
    });
    expect(saved.vrFragments).toHaveLength(5);
    expect(
      await factory.load(
        workflow,
        owner,
        { ...property, panoramas: ["https://example.org/stale"] },
        () => {},
      ),
    ).toHaveLength(2);
    workflow.vrImports.clear();
    expect(
      (
        await workflow.handle("owner-a", "property-vr-status", {
          propertyId: "p",
        })
      ).notice,
    ).toBe(partial.notice);
    download.mockImplementation(original);
    const complete = await run();
    expect(complete.count).toBe(3);
    expect(complete.workId).toBeTruthy();
    expect(complete.notice).toBeUndefined();
    expect(workflow.store(owner).imports.p.vrGallery).toBeUndefined();
  });
  it("saves the available direction even when no complete station or model is published", async () => {
    const { workflow, owner, property, previous } = fixture();
    const raw = {
      panorama: {
        base_url: baseURL,
        list: [{ index: 7, left: "image?id=left" }],
      },
    };
    vi.mocked(spatial.download).mockResolvedValueOnce(
      Buffer.from("<script>" + JSON.stringify(raw) + "</script>"),
    );
    const result = await workflow.handle(
      "owner-a",
      "property-vr-import",
      { propertyId: "p" },
      property,
    );
    expect(result.count).toBe(0);
    expect(result.notice).toContain("1 张单方向原图");
    expect(workflow.store(owner).imports.p.scenes).toEqual(previous.scenes);
    const saved = await sources.handle(workflow, owner, "source-restore", {
      propertyId: "p",
    });
    expect(saved.vrFragments).toMatchObject([{ index: 7, face: "left" }]);
    const { catalog } = require("../panorama/cloud-library.cjs");
    const imported = workflow.store(owner).imports.p;
    const rows = catalog({
      imports: { p: { ...imported, scenes: [] } },
      jobs: [],
    });
    expect(rows[0].data.vrGallery.fragments).toMatchObject([
      { index: 7, face: "left" },
    ]);
  });
  it("uses the public viewer if the HTML contains no work and imports a single station", async () => {
    const { workflow, owner, property } = fixture();
    const reader = vi
      .spyOn(require("./spatial-gallery-viewer.cjs"), "readViewerGallery")
      .mockResolvedValue({ panorama: rawWork(1).panorama });
    vi.mocked(spatial.download).mockResolvedValueOnce(
      Buffer.from("<html><div id='viewer'></div></html>"),
    );
    const r = await spatial.importProperty(
      workflow,
      owner,
      property,
      { propertyId: "p" },
      () => {},
    );
    expect(reader).toHaveBeenCalledTimes(1);
    expect(r.count).toBe(1);
    expect(Object.values(r.scenes[0].cubeFaces)).toHaveLength(6);
  });
  it("atomically replaces the gallery, keeps stable scene IDs and preserves source metadata", async () => {
    const { workflow, owner, property } = fixture();
    const result = await spatial.importProperty(
      workflow,
      owner,
      property,
      { propertyId: "p" },
      () => {},
    );
    expect(result.count).toBe(2);
    expect(result.scenes[0]).toMatchObject({
      yaw: 0,
      spatial: { panoIndex: 0, targetPanoIndex: 1 },
    });
    const workFile = path.join(
      workflow.directory(owner),
      "spatial",
      result.workId,
      "work.json",
    );
    expect(domain.hash(fs.readFileSync(workFile))).toBe(result.workId);
    const saved = JSON.parse(fs.readFileSync(workFile, "utf8"));
    for (const asset of saved._keagent.assets)
      expect(
        domain.hash(
          fs.readFileSync(path.join(path.dirname(workFile), asset.file)),
        ),
      ).toBe(asset.sha256);
    expect(saved._keagent.panoramas).toEqual(
      result.scenes.map((scene: any) => ({
        index: scene.spatial.panoIndex,
        asset: scene.asset,
      })),
    );
    const first = result.scenes[0];
    expect(
      spatial.validateSpatialScene(workflow.directory(owner), {
        ...first,
        spatial: {
          ...first.spatial,
          targets: [{ index: 999, label: "forged" }],
        },
      }),
    ).toEqual(first.spatial);
    expect(() =>
      spatial.validateSpatialScene(workflow.directory(owner), {
        ...first,
        asset: result.scenes[1].asset,
      }),
    ).toThrow("不匹配");
    expect(() =>
      spatial.validateSpatialScene(workflow.directory(owner), {
        ...first,
        spatial: { ...first.spatial, targetPanoIndex: 0 },
      }),
    ).toThrow("不可达");
    expect(() =>
      spatial.validateSpatialScene(workflow.directory(owner), {
        ...first,
        spatial: { ...first.spatial, workId: "../x" },
      }),
    ).toThrow("标识无效");
    fs.appendFileSync(workFile, " ");
    expect(() =>
      spatial.validateSpatialScene(workflow.directory(owner), first),
    ).toThrow("校验失败");
    fs.writeFileSync(workFile, JSON.stringify(saved, null, 2) + "\n");
    const repeated = await spatial.importProperty(
      workflow,
      owner,
      property,
      { propertyId: "p" },
      () => {},
    );
    expect(repeated.scenes.map((scene: any) => scene.id)).toEqual(
      result.scenes.map((scene: any) => scene.id),
    );
    const restored = await sources.handle(
      workflow,
      owner,
      "source-restore",
      { propertyId: "p" },
      () => {},
    );
    expect(restored.scenes[0].spatial).toEqual(result.scenes[0].spatial);
    expect(restored.spatial.workId).toBe(result.workId);
    await expect(
      spatial.importProperty(
        workflow,
        owner,
        undefined,
        { propertyId: "p", property },
        () => {},
      ),
    ).rejects.toThrow("房源不存在");
  });
  it("joins duplicate imports, scopes progress to the owner, and retries failed downloads", async () => {
    const { workflow, property } = fixture();
    const input = { propertyId: property.id, background: true };
    const start = () =>
      workflow.handle("owner-a", "property-vr-import", input, property);
    const status = (user = "owner-a") =>
      workflow.handle(user, "property-vr-status", input);
    const download = vi.mocked(spatial.download);
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    download.mockImplementationOnce(async () => {
      await blocked;
      throw Error("network interruption");
    });
    expect((await start()).phase).toBe("downloading");
    expect(await start()).toEqual(await status());
    expect(await status("owner-b")).toBeNull();
    release();
    await vi.waitFor(async () =>
      expect(await status()).toMatchObject({
        phase: "failed",
        error: "network interruption",
      }),
    );
    expect(download).toHaveBeenCalledTimes(1);
    await start();
    const result = await workflow.handle(
      "owner-a",
      "property-vr-import",
      { propertyId: property.id },
      property,
    );
    expect(result.count).toBe(2);
    expect(await status()).toMatchObject({
      phase: "succeeded",
      completed: 2,
      total: 2,
    });
    const calls = download.mock.calls.length;
    workflow
      .store(workflow.owner("owner-a"))
      .imports.p.scenes.push({ id: "local-photo" });
    expect(await start()).toMatchObject({ phase: "succeeded", completed: 2 });
    expect(download).toHaveBeenCalledTimes(calls);
  });
  it("keeps existing local panoramas when supplementing a browser listing", async () => {
    const { workflow, property, owner, previous } = fixture();
    const input = {
      propertyId: property.id,
      background: true,
      onlyIfMissing: true,
    };
    const status = await workflow.handle(
      "owner-a",
      "property-vr-import",
      input,
      property,
    );
    expect(status).toEqual({ phase: "succeeded", completed: 1, total: 1 });
    expect(workflow.store(owner).imports.p).toBe(previous);
    expect(spatial.download).not.toHaveBeenCalled();
  });
  it("reuses a restored gallery before downloading a browser listing's VR tour", async () => {
    const { workflow, owner, property, previous } = fixture();
    delete workflow.store(owner).imports.p;
    workflow.cloudProperties = () => [property.id];
    workflow.ensureCloudProperty = vi.fn(async () => {
      workflow.store(owner).imports.p = previous;
    });
    const input = {
      propertyId: property.id,
      onlyIfMissing: true,
      background: true,
    };
    await workflow.handle("owner-a", "property-vr-import", input, property);
    await vi.waitFor(async () =>
      expect(
        await workflow.handle("owner-a", "property-vr-status", input),
      ).toEqual({ phase: "succeeded", completed: 1, total: 1 }),
    );
    expect(workflow.ensureCloudProperty).toHaveBeenCalledWith(
      owner,
      property.id,
    );
    expect(spatial.download).not.toHaveBeenCalled();
  });
  it("retains the prior gallery when the final checkpoint cannot be saved", async () => {
    const { workflow, owner, property, previous } = fixture();
    const persist = workflow.persist.bind(workflow);
    vi.spyOn(workflow, "persist").mockImplementation((value: unknown) => {
      if (workflow.store(owner).imports.p !== previous)
        throw new Error("disk full");
      persist(String(value));
    });
    await expect(
      spatial.importProperty(
        workflow,
        owner,
        property,
        { propertyId: "p" },
        () => {},
      ),
    ).rejects.toThrow("disk full");
    expect(workflow.store(owner).imports.p).toBe(previous);
  });
  it("rejects more than 200 panorama points", () => {
    expect(() => spatial.normalizeWork(rawWork(201), pageURL)).toThrow(
      "该 VR 有 201 个全景点位，最多支持导入 200 个",
    );
  });
  it("saves four independent direction images without building a merged panorama", async () => {
    const { workflow, owner, property } = fixture();
    const { scenes, workId } = await spatial.importProperty(
      workflow,
      owner,
      property,
      { propertyId: "p" },
      () => {},
    );
    expect(Object.keys(scenes[0].views).sort()).toEqual([
      "back",
      "front",
      "left",
      "right",
    ]);
    expect(scenes[0].asset).toBe(scenes[0].views.front);
    const dir = workflow.directory(owner);
    expect(
      fs.existsSync(path.join(dir, "spatial", workId, "panorama-0.jpg")),
    ).toBe(false);
    const { selectViews, options } = require("./station-views.cjs");
    const ids = scenes
      .flatMap((s: any) => options(s).map((v: any) => v.id))
      .slice(1, 7)
      .reverse();
    const select = (ids: string[]) =>
      selectViews(workflow, owner, scenes, ids, () => {});
    const selected = await select(ids);
    expect(
      workflow.scenes(owner, selected).map((s: any) => s.viewAsset),
    ).toEqual(selected.map((s: any) => s.viewAsset));
    expect(selected[0].viewAsset).toBe(scenes[1].views.back);
    await expect(select(ids.slice(1))).rejects.toThrow("6 张");
    await expect(select([...ids, ids[0]])).rejects.toThrow("6 张");
  });
  it("imports all 200 gallery points and verifies the last point for spatial production", async () => {
    const { workflow, owner, property } = fixture(rawWork(200));
    const result = await workflow.handle(
      "owner-a",
      "property-vr-import",
      { propertyId: property.id },
      property,
    );
    const restored = await sources.handle(workflow, owner, "source-restore", {
      propertyId: property.id,
    });
    expect(result.count).toBe(200);
    expect(restored.scenes).toHaveLength(200);
    const last = restored.scenes.at(-1);
    expect(last.spatial).toMatchObject({
      panoIndex: 199,
      targetPanoIndex: 198,
    });
    const works = await verifyWorks([last], workflow.directory(owner));
    expect(works.get(result.workId).assetsByFile.size).toBe(1202);
    const available = await factory.load(workflow, owner, property, () => {});
    expect(available).toHaveLength(200);
    vi.spyOn(workflow, "importFile").mockResolvedValue({ id: "floor-plan" });
    workflow.dialogs.open = async () => ["floor-plan.jpg"];
    await expect(
      factory.importProperty(
        workflow,
        owner,
        property,
        { kind: "reference" },
        () => {},
      ),
    ).resolves.toEqual({ count: 201 });
  }, 60000);
});
