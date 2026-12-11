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
afterEach(async () => {
  vi.restoreAllMocks();
  await require("../panorama/local-store.cjs").closeAllSync();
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

// Complete 16 × 12 frames encoded by FFmpeg (lossy, lossless, alpha and AV1).
const encodedFrames = {
  VP8: "UklGRjwAAABXRUJQVlA4IDAAAADQAQCdASoQAAwAAgA0JaACdLoB+AADsAD+8Oj3/yC5YXXI1/8gP+QH/ID/+PIAAAA=",
  VP8L: "UklGRhwAAABXRUJQVlA4TA8AAAAvD8ACAAcQ9Y/+ByKi/wEA",
  VP8X: "UklGRmAAAABXRUJQVlA4WAoAAAAQAAAADwAACwAAQUxQSAoAAAABB9C/iAhERP8DVlA4IDAAAADQAQCdASoQAAwAAgA0JaACdLoB+AADsAD+8MQL/yC5YXXI1/8gP+QH/ID/+PIAAAA=",
  AVIF: "AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAAD5bWV0YQAAAAAAAAAvaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAFBpY3R1cmVIYW5kbGVyAAAAAA5waXRtAAAAAAABAAAAHmlsb2MAAAAARAAAAQABAAAAAQAAASEAAAAiAAAAKGlpbmYAAAAAAAEAAAAaaW5mZQIAAAAAAQAAYXYwMUNvbG9yAAAAAGppcHJwAAAAS2lwY28AAAAUaXNwZQAAAAAAAAAQAAAADAAAABBwaXhpAAAAAAMICAgAAAAMYXYxQ4EADAAAAAATY29scm5jbHgAAgACAAIAAAAAF2lwbWEAAAAAAAAAAQABBAECgwQAAAAqbWRhdAoKAAAAAZ/ZtfIAgDIUEADAAAACgAAAAKmObLaqsca2hUA=",
};

describe("in-memory image dimensions", () => {
  it.each(Object.entries(encodedFrames))(
    "reads %s and rejects a truncated container",
    (_, encoded) => {
      const bytes = Buffer.from(encoded, "base64");
      expect(spatial.probeImageDimensions(bytes)).toEqual({
        width: 16,
        height: 12,
      });
      expect(spatial.probeImageDimensions(bytes.subarray(0, -1))).toBeNull();
    },
  );

  it("reads JPEG and PNG headers and rejects incomplete marker segments", () => {
    const jpeg = fs.readFileSync("apps/desktop/public/media/interior-1.jpg");
    const png = fs.readFileSync("apps/desktop/public/keagent-icon.png");
    expect(spatial.probeImageDimensions(jpeg)).toEqual({
      width: 1200,
      height: 900,
    });
    expect(spatial.probeImageDimensions(png)).toEqual({
      width: 128,
      height: 128,
    });
    for (const invalid of [
      Buffer.alloc(80),
      png.subarray(0, 20),
      jpeg.subarray(0, 16),
      Buffer.from("ffd8ffe10001", "hex"),
      Buffer.from("ffd8ffda0008", "hex"),
    ])
      expect(spatial.probeImageDimensions(invalid)).toBeNull();
  });

  it("defers rotated or ambiguous AVIF dimensions to the media probe", () => {
    function box(type: string, ...parts: Buffer[]) {
      const data = Buffer.concat([Buffer.alloc(8), ...parts]);
      data.writeUInt32BE(data.length);
      data.write(type, 4);
      return data;
    }
    const ispe = box("ispe", Buffer.from("000000000000000a0000000c", "hex"));
    const container = (...props: Buffer[]) =>
      Buffer.concat([
        box("ftyp", Buffer.from("mif1\0\0\0\0")),
        box("meta", Buffer.alloc(4), box("iprp", box("ipco", ispe, ...props))),
      ]);
    expect(spatial.probeImageDimensions(container())).toEqual({
      width: 10,
      height: 12,
    });
    for (const extra of [
      box("irot", Buffer.from([1])),
      box("irot", Buffer.from([3])),
      ispe,
    ])
      expect(spatial.probeImageDimensions(container(extra))).toBeNull();
    const primary = box("ispe", Buffer.from("000000000000001000000014", "hex"));
    const properties = box(
      "iprp",
      box("ipco", ispe, primary),
      box("ipma", Buffer.from("00000000000000020001010100020102", "hex")),
    );
    const meta = box(
      "meta",
      Buffer.alloc(4),
      box("pitm", Buffer.from("000000000002", "hex")),
      properties,
    );
    expect(
      spatial.probeImageDimensions(
        Buffer.concat([box("ftyp", Buffer.from("heic\0\0\0\0msf1")), meta]),
      ),
    ).toEqual({ width: 16, height: 20 });
  });
});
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
  it("imports real square images without spawning the dimension probe and falls back for oversized headers", async () => {
    const { workflow, owner, property } = fixture();
    const png = fs.readFileSync("build/icon.png");
    const download = vi.mocked(spatial.download);
    const original = download.getMockImplementation()!;
    download.mockImplementation(async (...args: unknown[]) =>
      args[0] === pageURL ? original(...args) : png,
    );
    const run = () =>
      spatial.importProperty(
        workflow,
        owner,
        property,
        { propertyId: "p" },
        () => {},
      );
    expect((await run()).workId).toBeTruthy();
    expect(media.probe).not.toHaveBeenCalled();
    png.writeUInt32BE(8193, 16);
    expect((await run()).workId).toBeTruthy();
    expect(media.probe).toHaveBeenCalledTimes(13);
  });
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
    ).rejects.toThrow("跳转异常");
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
    expect(partial.notice).toContain("5 张单视角画面");
    expect(Object.keys(partial.scenes[0].cubeFaces)).toHaveLength(6);
    const saved = await sources.handle(workflow, owner, "source-restore", {
      propertyId: "p",
    });
    expect(saved.vrFragments).toHaveLength(5);
    await expect(
      factory.load(
        workflow,
        owner,
        { ...property, panoramas: ["https://example.org/stale"] },
        () => {},
      ),
    ).rejects.toMatchObject({ code: "MATERIALS_INCOMPLETE" });
    workflow.vrImports.clear();
    expect(
      await workflow.handle("owner-a", "property-vr-status", {
        propertyId: "p",
      }),
    ).toMatchObject({ phase: "failed", completed: 2, total: 3 });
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
    expect(result.notice).toContain("1 张单视角画面");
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
        error: "VR 全景图获取失败，请稍后重试",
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
  it("downloads the listing tour alongside manual panoramas and reuses it on the next fetch", async () => {
    const { workflow, property, owner, previous } = fixture();
    const input = { propertyId: property.id, fromListing: true };
    const fetch = () =>
      workflow.handle("owner-a", "property-vr-import", input, property);
    const first = await fetch();
    expect(first.count).toBeGreaterThan(0);
    expect(workflow.store(owner).imports.p.scenes).toContainEqual(
      previous.scenes[0],
    );
    const download = vi.mocked(spatial.download);
    download.mockClear();
    expect((await fetch()).count).toBe(first.count);
    expect(download).not.toHaveBeenCalled();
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
    const archived = { id: "old-photo", kind: "photo" };
    workflow.store(owner).imports.p.scenes = [archived];
    const { scenes, workId } = await spatial.importProperty(
      workflow,
      owner,
      property,
      { propertyId: "p", onlyIfMissing: true },
      () => {},
    );
    expect(workflow.store(owner).imports.p.scenes).toContain(archived);
    expect(scenes[0]).toMatchObject({ kind: "panorama", category: "panorama" });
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
