import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Hash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const render = require("./spatial-render.cjs");
const { cachedRouteClips, verifyWorks, shotOptions, assertFrameVisible } =
  render;
const { normalizeWork } = require("./spatial-source.cjs");
const { hash } = require("../panorama/domain.cjs");
const roots: string[] = [];
const source = "https://open.realsee.com/ke/example/";
const cdn = "https://vr-public.realsee-cdn.cn/example/";
const faces = ["right", "left", "up", "down", "front", "back"];
const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

afterEach(() => {
  render.disposeSpatialPool();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
  for (const root of roots.splice(0)) {
    if (
      !root.startsWith(path.resolve("output/spatial-render-tests") + path.sep)
    )
      throw new Error("Unsafe test cleanup");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function importedWork(code = "example-work", existingOwner?: string) {
  const parent = path.resolve("output/spatial-render-tests");
  fs.mkdirSync(parent, { recursive: true });
  const ownerDir = existingOwner ?? fs.mkdtempSync(path.join(parent, "case-"));
  if (!existingOwner) roots.push(ownerDir);
  const { work, assets } = normalizeWork(
    {
      code,
      model: {
        type: 0,
        file_url: cdn + "model.at3d",
        material_textures: [cdn + "texture.jpg"],
      },
      observers: [0, 1].map((index) => ({
        index,
        position: [0, 0, -index || 0],
        quaternion: { w: 1, x: 0, y: 0, z: 0 },
        accessible_nodes: [1 - index],
      })),
      panorama: {
        type: 0,
        base_url: cdn,
        list: [0, 1].map((index) => ({
          index,
          ...Object.fromEntries(
            faces.map((face) => [face, `${index}-${face}.avif`]),
          ),
        })),
      },
    },
    source,
  );
  for (const asset of assets) {
    const content = Buffer.from(asset.file);
    Object.assign(asset, { sha256: hash(content), bytes: content.length });
  }
  const panoramas = [0, 1].map((index) => ({
    index,
    asset: `${hash(String(index))}.jpg`,
  }));
  work._keagent = {
    schemaVersion: 1,
    assets: assets.map(
      ({
        file,
        sha256,
        bytes,
      }: {
        file: string;
        sha256: string;
        bytes: number;
      }) => ({ file, sha256, bytes }),
    ),
    panoramas,
  };
  const workId = hash(json(work));
  const directory = path.join(ownerDir, "spatial", workId);
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, "work.json"), json(work));
  for (const asset of assets)
    fs.writeFileSync(path.join(directory, asset.file), asset.file);
  const provenance = {
    schemaVersion: 1,
    workId,
    workCode: work.code,
    source,
    assets,
  };
  fs.writeFileSync(path.join(directory, "source.json"), json(provenance));
  const scene = {
    asset: panoramas[0].asset,
    yaw: 35,
    spatial: { workId, panoIndex: 0, targetPanoIndex: 1 },
  };
  return { ownerDir, directory, work, provenance, scene };
}

describe("spatial capture preflight", () => {
  it("offers only locally rendered takes for the requested scene, target and aspect", async () => {
    const { ownerDir, scene } = importedWork();
    const selection = {
      ...scene,
      spatial: { ...scene.spatial, targets: [{ index: 1, label: "餐厅" }] },
    };
    const cache = path.join(ownerDir, "cache");
    expect(await cachedRouteClips(ownerDir, selection, "9:16")).toEqual([]);
    fs.mkdirSync(cache);
    const shot = shotOptions(
      { scene, frames: 100, fps: 25 },
      { aspectRatio: "9:16", resolution: "720p" },
    );
    const name =
      "spatial-" + hash(["spatial-fly-v4-model-geometry", shot]) + ".mp4";
    fs.writeFileSync(
      path.join(cache, name + ".json"),
      JSON.stringify({ shot }),
    );
    expect(await cachedRouteClips(ownerDir, selection, "9:16")).toEqual([]);
    fs.writeFileSync(path.join(cache, name), Buffer.alloc(64));
    expect(await cachedRouteClips(ownerDir, selection, "9:16")).toEqual([
      { target: 1, yaw: 35, file: name },
    ]);
    expect(await cachedRouteClips(ownerDir, selection, "16:9")).toEqual([]);
  });

  it("rejects unloaded black frames even with opaque alpha or a stray bright pixel", () => {
    const black = Buffer.alloc(128 * 128 * 4);
    const nearBlack = Buffer.alloc(black.length, 8);
    for (let offset = 3; offset < black.length; offset += 4) {
      black[offset] = 255;
      nearBlack[offset] = 255;
    }
    for (const pixels of [Buffer.alloc(0), black, nearBlack])
      expect(() => assertFrameVisible(pixels)).toThrow("空白画面");
    black[0] = 255;
    expect(() => assertFrameVisible(black)).toThrow("空白画面");
  });

  it("accepts a textured room and a uniformly bright wall without requiring image variance", () => {
    const wall = Buffer.alloc(128 * 128 * 4, 210);
    const room = Buffer.alloc(wall.length);
    for (let offset = 0; offset < wall.length; offset += 4) {
      wall[offset + 3] = 255;
      const value = 30 + (Math.floor(offset / 512) % 200);
      room[offset] = value;
      room[offset + 1] = Math.floor(value * 0.8);
      room[offset + 2] = Math.floor(value * 0.6);
      room[offset + 3] = 255;
    }
    expect(() => assertFrameVisible(room)).not.toThrow();
    expect(() => assertFrameVisible(wall)).not.toThrow();
  });

  it("preserves frame timing and converts horizontal field of view for portrait and landscape", () => {
    const scene = {
      yaw: 35,
      spatial: { workId: "a".repeat(64), panoIndex: 2, targetPanoIndex: 3 },
    };
    const portrait = shotOptions(
      { scene, frames: 90, fps: 30 },
      { aspectRatio: "9:16", resolution: "720p" },
    );
    expect(portrait).toMatchObject({
      width: 720,
      height: 1280,
      frames: 90,
      fps: 30,
      yaw: 35,
      from: 2,
      to: 3,
    });
    expect(portrait.vFov).toBeCloseTo(116.0123, 3);
    const landscape = shotOptions(
      { scene, frames: 48, fps: 24 },
      { aspectRatio: "16:9", resolution: "1080p" },
    );
    expect(landscape).toMatchObject({
      width: 1920,
      height: 1080,
      frames: 48,
      fps: 24,
    });
    expect(landscape.vFov).toBeCloseTo(67.6727, 3);
    const config = { aspectRatio: "9:16", resolution: "720p" };
    expect(() =>
      shotOptions({ scene, frames: 3600, fps: 60 }, config),
    ).not.toThrow();
    for (const [frames, fps] of [
      [1, 30],
      [90.5, 30],
      [90, 0],
      [90, 61],
      [90, 29.97],
      [3601, 60],
      [NaN, 30],
      [90, Infinity],
    ])
      expect(() => shotOptions({ scene, frames, fps }, config)).toThrow(
        "时长或帧率无效",
      );
  });

  it("loads the frozen import and returns the original viewer and asset references", async () => {
    const { ownerDir, scene, work, provenance } = importedWork();
    const works = await verifyWorks([{ scene }, { scene }], ownerDir);
    expect(works.size).toBe(1);
    const saved = works.get(scene.spatial.workId);
    expect(saved.source).toBe(source);
    expect(saved.expected).toMatchObject({
      code: work.code,
      observers: work.observers,
      modelURL: cdn + "model.at3d",
      textureURLs: [cdn + "texture.jpg"],
    });
    expect(saved.expected.panoramas[1].front).toBe(cdn + "1-front.avif");
    expect(saved.files.size).toBe(provenance.assets.length + 1);
  });

  it("rejects a changed frozen model, source asset, or node image association", async () => {
    const { ownerDir, directory, scene, work } = importedWork();
    fs.appendFileSync(path.join(directory, "work.json"), " ");
    await expect(verifyWorks([{ scene }], ownerDir)).rejects.toThrow(
      "校验失败",
    );
    fs.writeFileSync(path.join(directory, "work.json"), json(work));
    await expect(
      verifyWorks(
        [{ scene: { ...scene, asset: "b".repeat(64) + ".jpg" } }],
        ownerDir,
      ),
    ).rejects.toThrow("点位不匹配");
    fs.writeFileSync(path.join(directory, "model.at3d"), "changed");
    await expect(verifyWorks([{ scene }], ownerDir)).rejects.toThrow(
      "素材已变更",
    );
  });

  it("rejects mismatched provenance and unapproved viewer or asset URLs before capture", async () => {
    const { ownerDir, directory, scene, provenance } = importedWork();
    const invalid = [
      { ...provenance, workId: "b".repeat(64) },
      { ...provenance, workCode: "another-work" },
      { ...provenance, assets: provenance.assets.slice(1) },
      { ...provenance, source: "https://127.0.0.1/viewer" },
      {
        ...provenance,
        assets: provenance.assets.map((asset: object, index: number) =>
          index ? asset : { ...asset, sha256: "b".repeat(64) },
        ),
      },
      {
        ...provenance,
        assets: provenance.assets.map((asset: object, index: number) =>
          index
            ? asset
            : {
                ...asset,
                source: "https://vr-public.realsee-cdn.cn.evil.test/model.at3d",
              },
        ),
      },
    ];
    for (const record of invalid) {
      fs.writeFileSync(path.join(directory, "source.json"), json(record));
      await expect(verifyWorks([{ scene }], ownerDir)).rejects.toThrow(
        /来源|仅支持|域名/,
      );
    }
  });
});

it("reads and hashes each frozen asset once until its stamp changes or the pool is disposed", async () => {
  const { ownerDir, scene, directory, provenance } = importedWork();
  const open = vi.spyOn(fs.promises, "open");
  const update = vi.spyOn(Hash.prototype, "update");
  const model = path.join(directory, "model.at3d");
  const verify = () => verifyWorks([{ scene }], ownerDir);
  const modelHashes = () =>
    update.mock.calls.filter(
      ([arg]) => Buffer.isBuffer(arg) && arg.equals(Buffer.from("model.at3d")),
    ).length;
  await verify();
  const fileCount = provenance.assets.length + 2;
  expect(open).toHaveBeenCalledTimes(fileCount);
  expect(update).toHaveBeenCalledTimes(fileCount);
  expect(modelHashes()).toBe(1);
  open.mockClear();
  await verify();
  expect(open.mock.calls.map(([file]) => path.basename(String(file)))).toEqual([
    "work.json",
    "source.json",
  ]);
  expect(update).toHaveBeenCalledTimes(fileCount);
  expect(modelHashes()).toBe(1);
  render.disposeSpatialPool();
  open.mockClear();
  await verify();
  expect(open).toHaveBeenCalledTimes(fileCount);
  expect(update).toHaveBeenCalledTimes(fileCount * 2);
  expect(modelHashes()).toBe(2);
  const original = fs.readFileSync(model);
  fs.writeFileSync(model, Buffer.alloc(original.length, 42));
  await expect(verify()).rejects.toThrow("素材已变更");
  fs.writeFileSync(model, original);
  await verify();
  fs.appendFileSync(model, "!");
  await expect(verify()).rejects.toThrow("素材已变更");
});

it("enables the page capability probe by default and respects explicit off values", () => {
  expect(render.isSpatialWebCodecsEnabled({})).toBe(true);
  for (const value of ["0", "false", " OFF ", "No"])
    expect(
      render.isSpatialWebCodecsEnabled({ KEAGENT_SPATIAL_WEBCODECS: value }),
    ).toBe(false);
  expect(
    render.isSpatialWebCodecsEnabled({ KEAGENT_SPATIAL_WEBCODECS: "1" }),
  ).toBe(true);
});

const config = { aspectRatio: "9:16", resolution: "720p" };
type Fixture = ReturnType<typeof importedWork>;

function viewerHarness(fixture: Fixture) {
  vi.stubEnv("KEAGENT_SPATIAL_WEBCODECS", "1");
  const app = new EventEmitter();
  const main = Object.assign(new EventEmitter(), { isDestroyed: () => false });
  const gpuWorker = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: {
      getLastWebPreferences: () => ({
        preload: require.resolve("../panorama/gpu-preload.cjs"),
      }),
    },
  });
  const windows: BrowserWindow[] = [];
  const protocol = () => ({
    handle:
      vi.fn<
        (
          scheme: string,
          replay: (req: { url: string }) => Promise<Response>,
        ) => void
      >(),
    unhandle: vi.fn(),
  });
  const partition = () => ({
    protocol: protocol(),
    webRequest: { onBeforeRequest: vi.fn() },
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
  });
  const sessions: ReturnType<typeof partition>[] = [];
  const session = {
    fromPartition() {
      const s = partition();
      sessions.push(s);
      return s;
    },
  };
  const shot = shotOptions(
    { scene: fixture.scene, frames: 30, fps: 30 },
    config,
  );
  const prepare = vi.fn(async () => ({ fov: shot.vFov }));
  const start = vi.fn(async () => ({ supported: false }));
  class BrowserWindow extends EventEmitter {
    static getAllWindows() {
      return [main, gpuWorker, ...windows.filter((w) => !w.destroyed)];
    }
    destroyed = false;
    isolated = sessions.at(-1)!;
    constructor(readonly options: object) {
      super();
      windows.push(this);
      app.emit("browser-window-created", null, this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.emit("closed");
    }
    setContentSize = vi.fn();
    loadURL = vi.fn(async () => {
      const replay = this.isolated.protocol.handle.mock.calls[0][1];
      for (const asset of fixture.provenance.assets)
        expect((await replay({ url: asset.source })).status).toBe(200);
    });
    webContents = Object.assign(new EventEmitter(), {
      isCrashed: () => false,
      setWindowOpenHandler: vi.fn(),
      executeJavaScript: vi.fn(async (script: string) => {
        if (script.startsWith("(async function prepareViewer"))
          return prepare();
        if (script.startsWith("(async function startWebCodecsCapture"))
          return start();
        if (script.startsWith("(function cleanupWebCodecsCapture")) return;
        throw Error("Unexpected page script");
      }),
    });
  }
  const legacy = vi
    .spyOn(render, "encode")
    .mockImplementation(async (...args) => {
      fs.writeFileSync(String(args[1]), Buffer.alloc(64));
      return [
        [0, 0, 0],
        [0, 0, -0.5],
        [0, 0, -1],
      ];
    });
  vi.spyOn(require("../panorama/media.cjs"), "probe").mockResolvedValue({
    streams: [
      { codec_type: "video", width: 720, height: 1280, nb_frames: "30" },
    ],
    format: { duration: "1.0" },
  });
  let yaw = 30;
  const runMany = (works: Fixture[], signal = new AbortController().signal) =>
    render.renderRuns(
      works.map((work) => ({
        scene: { ...work.scene, yaw: yaw++ },
        frames: 30,
        fps: 30,
      })),
      works[0].ownerDir,
      config,
      signal,
      undefined,
      { electron: { app, session, BrowserWindow } },
    );
  const destroyed = (i: number) => {
    expect(windows[i].destroyed).toBe(true);
    expect(sessions[i].protocol.unhandle.mock.calls).toEqual([["https"]]);
  };
  return {
    run: (work = fixture, signal?: AbortSignal) => runMany([work], signal),
    runMany,
    app,
    main,
    windows,
    sessions,
    legacy,
    prepare,
    start,
    destroyed,
  };
}

describe("sandbox viewer lifetime and encoder fallback", () => {
  it("never parks a multi-work render in the pool", async () => {
    const first = importedWork(),
      second = importedWork("second", first.ownerDir);
    const h = viewerHarness(first);
    await h.run();
    await h.runMany([first, second]);
    h.destroyed(0);
    h.destroyed(1);
    await h.run();
    expect(h.windows).toHaveLength(3);
  });
  it("reuses a loaded verified viewer, revalidates the work and expires exactly at three idle minutes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const h = viewerHarness(importedWork());
    await h.run();
    await vi.advanceTimersByTimeAsync(120000);
    await h.run();
    expect(h.windows).toHaveLength(1);
    expect(h.windows[0].loadURL).toHaveBeenCalledTimes(1);
    expect(h.windows[0].options).toMatchObject({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    expect(h.windows[0].options).not.toHaveProperty("webPreferences.preload");
    expect(h.prepare).toHaveBeenCalledTimes(2);
    expect(h.legacy).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(179999);
    expect(h.windows[0].destroyed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    h.destroyed(0);
  });

  it("evicts on work, owner, source or asset changes and disposes an idle partition", async () => {
    const first = importedWork(),
      second = importedWork("another", first.ownerDir);
    const otherOwner = importedWork("another");
    const h = viewerHarness(first);
    await h.run();
    await h.run(second);
    h.destroyed(0);
    await h.run(otherOwner);
    h.destroyed(1);
    fs.writeFileSync(
      path.join(otherOwner.directory, "source.json"),
      json({ ...otherOwner.provenance, source: source + "changed/" }),
    );
    await h.run(otherOwner);
    h.destroyed(2);
    fs.utimesSync(
      path.join(otherOwner.directory, "model.at3d"),
      new Date(100000),
      new Date(100000),
    );
    await h.run(otherOwner);
    h.destroyed(3);
    render.disposeSpatialPool();
    h.destroyed(4);
  });

  it("hashes replay bytes again on a stamp change and evicts a viewer that failed preflight", async () => {
    const fixture = importedWork();
    const h = viewerHarness(fixture);
    const update = vi.spyOn(Hash.prototype, "update");
    await h.run();
    const model = Buffer.from("model.at3d");
    expect(
      update.mock.calls.filter(
        ([arg]) => Buffer.isBuffer(arg) && arg.equals(model),
      ),
    ).toHaveLength(1);
    const replay = h.sessions[0].protocol.handle.mock.calls[0][1];
    const open = fs.promises.open.bind(fs.promises);
    vi.spyOn(fs.promises, "open").mockImplementationOnce(async (...args) => {
      // Rewrite after the path stat hit, before the replay reads the bytes.
      fs.writeFileSync(
        path.join(fixture.directory, "model.at3d"),
        Buffer.alloc(model.length, 42),
      );
      return open(...args);
    });
    await expect(replay({ url: cdn + "model.at3d" })).rejects.toThrow(
      "素材已变更",
    );
    await expect(h.run()).rejects.toThrow("素材已变更");
    h.destroyed(0);
  });

  it("re-prepares after an encoder error and propagates blank frames, abort and ENOSPC", async () => {
    const h = viewerHarness(importedWork());
    h.start.mockRejectedValueOnce(new Error("Encoder initialization failed"));
    await h.run();
    expect(h.prepare).toHaveBeenCalledTimes(2);
    expect(h.legacy).toHaveBeenCalledTimes(1);
    for (const [i, error] of [
      new Error("空间模型输出了空白画面，请检查模型加载后重试"),
      new DOMException("cancelled", "AbortError"),
      Object.assign(new Error("disk full"), { code: "ENOSPC" }),
    ].entries()) {
      h.start.mockRejectedValueOnce(error);
      await expect(h.run()).rejects.toBe(error);
      h.destroyed(i);
    }
    expect(h.legacy).toHaveBeenCalledTimes(1);
  });

  it("releases a borrowed window on cancellation and disposal", async () => {
    const h = viewerHarness(importedWork());
    for (const [index, stop] of ["cancel", "dispose"].entries()) {
      await h.run();
      const controller = new AbortController();
      h.start.mockImplementationOnce(async () => {
        if (stop === "cancel") controller.abort();
        else render.disposeSpatialPool();
        return { supported: false };
      });
      await expect(h.run(undefined, controller.signal)).rejects.toMatchObject({
        name: "AbortError",
      });
      h.destroyed(index);
    }
  });

  it.each([
    "before-quit",
    "render-process-gone",
    "unresponsive",
    "closed",
    "last-window",
  ])("releases on %s", async (event) => {
    const h = viewerHarness(importedWork());
    await h.run();
    if (event === "before-quit") h.app.emit(event);
    else if (event === "render-process-gone")
      h.windows[0].webContents.emit(event);
    else if (event === "last-window") h.main.emit("closed");
    else if (event === "closed") h.windows[0].destroy();
    else h.windows[0].emit(event);
    h.destroyed(0);
    expect(h.app.listenerCount("browser-window-created")).toBe(0);
  });
});

const ffmpeg = process.env.FFMPEG_PATH;
const ffprobe = process.env.FFPROBE_PATH;
const exec = promisify(execFile);

it.skipIf(!fs.existsSync(ffmpeg ?? "") || !fs.existsSync(ffprobe ?? ""))(
  "remuxes real Electron WebCodecs batches, decodes every frame, and rejects black samples",
  async () => {
    const fixture = importedWork();
    const { ownerDir: dir, scene } = fixture;
    const shot = shotOptions({ scene, frames: 30, fps: 30 }, config);
    const { expected } = (await verifyWorks([{ scene }], dir)).get(
      scene.spatial.workId,
    );
    // Only the viewer's SDK surface is synthetic. The camera clock, frame stepping,
    // sampled positions, WebCodecs, IPC serialization and muxer are the production path.
    const localPage = path.join(dir, "viewer.html");
    fs.writeFileSync(
      localPage,
      `<!doctype html><meta charset="utf-8"><script>
      const expected = ${JSON.stringify(expected)}, shot = ${JSON.stringify(shot)};
      let index, elapsed, position;
      let replay;
      const pixels = new Uint8Array(shot.width * shot.height * 4);
      const five = {
        work: {
          workCode:expected.code, getURL: url => url,
          model: {file:expected.modelURL, textures:expected.textureURLs},
          observers:expected.observers.map((o,i) => ({
            panoIndex:o.index, position:{toArray:() => o.position},
            quaternion:{toArray:() => [0,0,0,1]}, accessibleNodes:o.accessible_nodes,
            images:expected.panoramas[i],
          })),
        },
        async ready() {
          if (location.protocol === "https:") {
            replay ??= Promise.all(${JSON.stringify(fixture.provenance.assets.map((asset: { source: string }) => asset.source))}.map(async url => {
              const response = await fetch(url);
              if (!response.ok) throw Error("local replay failed");
              await response.arrayBuffer();
            }));
            await replay;
          }
        },
        play() {}, pause() {}, preloadPano:async () => {},
        updateConfiguration() {}, model:{loaded:true, show(){}, parameter:{set(){}}},
        camera: {position:{toArray:() => [0,0,position]}},
        getCurrentState:() => ({fov:shot.vFov}),
        async moveToPano(pano,opts) {
          if(opts.effect === "instant") {index = -1; elapsed = 0; position = 0;}
          else opts.moveStartCallback();
        },
        updateTime(clock,delta) {index++; elapsed += delta; position = -elapsed / 1000;},
        getPixels() {
          if(window.blackAt === index) return pixels.fill(0);
          let i = 0;
          for(let y = 0; y < shot.height; y++)
            for(let x = 0; x < shot.width; x++) {
              const light = ((x + 3 * index >> 5) ^ (y >> 5)) & 1;
              pixels[i++] = 175 + light * 50;
              pixels[i++] = 35 + ((x + index) & 63);
              pixels[i++] = 20 + ((y + index) & 31);
              pixels[i++] = 255;
            }
          return pixels;
        },
      };
      window.__FIVE_DEBUG__ = {instances:{local:five}};
      if (location.protocol === "https:") {
        const encode = VideoEncoder.prototype.encode;
        VideoEncoder.prototype.encode = function(frame, options) {
          if (index === 24) throw Error("injected encoder failure on frame 24");
          return encode.call(this,frame,options);
        };
      }
    </script>`,
    );
    const script = path.join(dir, "electron-test.cjs");
    fs.writeFileSync(
      script,
      `
      const {app,BrowserWindow,session} = require("electron");
      const fs = require("node:fs"), path = require("node:path");
      const assert = require("node:assert/strict");
      const cp = require("node:child_process"), spawn = cp.spawn;
      const active = new Set(), children = [], inputs = [];
      cp.spawn = (...args) => {
        if(args[0] === process.env.FFMPEG_PATH) inputs.push(args[1][args[1].indexOf("-f") + 1]);
        const child = spawn(...args);
        active.add(child); children.push(child.pid);
        child.once("close", () => active.delete(child));
        return child;
      };
      const { encodeWithWebCodecs, validClip, renderRuns, disposeSpatialPool } = require(${JSON.stringify(require.resolve("./spatial-render.cjs"))});
      const { prepareViewer } = require(${JSON.stringify(require.resolve("./spatial-viewer.cjs"))});
      const shot = ${JSON.stringify(shot)}, expected = ${JSON.stringify(expected)};
      const signal = new AbortController().signal;
      const results = [];
      app.on("window-all-closed", () => {});
      app.whenReady().then(async () => {
        const win = new BrowserWindow({show:false, webPreferences:{
          sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false,
        }});
        try {
          await win.loadFile(${JSON.stringify(localPage)});
          const js = script => win.webContents.executeJavaScript(script);
          const prepare = () => js("(" + prepareViewer + ")(" + JSON.stringify(shot) + "," + JSON.stringify(expected) + ")");
          for (const [label,options] of [["default",{}],["software",{encoderModes:["prefer-software"]}]]) {
            await prepare();
            const output = path.join(__dirname,label+".mp4");
            let bytes = 0, mode;
            const watchedWindow = { isDestroyed: () => win.isDestroyed(), webContents:{
              async executeJavaScript(script) {
                const value = await js(script);
                if(value?.supported) mode = value;
                if(value?.bytes) {
                  assert.ok(value.bytes instanceof Uint8Array);
                  bytes += value.bytes.byteLength;
                }
                return value;
              },
            }};
            const progress = [];
            const positions = await encodeWithWebCodecs(watchedWindow,output,shot,signal,n => progress.push(n),options);
            assert.ok(positions, label+" encoder unavailable");
            assert.deepEqual(progress,[24,30]);
            for(const [i,frame] of [0,15,29].entries())
              assert.ok(Math.abs(positions[i][2] + frame/29) < 0.000001);
            assert.ok(await validClip(output,shot,signal));
            assert.ok(bytes > 0 && bytes < shot.width*shot.height*4*shot.frames*0.05);
            results.push({label, mode, bytes, output});
          }
          await js("window.blackAt = 15");
          await prepare();
          await assert.rejects(encodeWithWebCodecs(win,path.join(__dirname,"black.mp4"),shot,signal,() => {}),/空白画面/);
          assert.equal(await js("!!window.__keagentSpatial.capture"),false);

          // Serve the mock viewer locally inside the production partition. All
          // asset requests still go through the real frozen HTTPS replay handler.
          const offline = {app,BrowserWindow,session:{fromPartition(name,opts) {
            const isolated = session.fromPartition(name,opts);
            isolated.fetch = async req => {
              if (req.url !== ${JSON.stringify(source)}) return new Response(null,{status:404});
              return new Response(fs.readFileSync(${JSON.stringify(localPage)}),{headers:{"Content-Type":"text/html; charset=utf-8"}});
            };
            return isolated;
          }}};
          const progress = [];
          const [take] = await renderRuns([{scene:${JSON.stringify(scene)},frames:30,fps:30}],__dirname,
            ${JSON.stringify(config)},signal,n => progress.push(n),{electron:offline});
          assert.deepEqual(inputs.slice(-2),["h264","rawvideo"]);
          assert.ok(await validClip(take.file,shot,signal));
          assert.deepEqual(progress,[...progress].sort((a,b) => a-b));
          assert.equal(progress[0],24/30);
          assert.equal(progress.at(-1),1);
        } finally { disposeSpatialPool(); win.destroy(); }
        assert.equal(active.size,0);
        assert.equal(BrowserWindow.getAllWindows().length,0);
        fs.writeFileSync(path.join(__dirname,"results.json"),JSON.stringify({results,children,electron:process.versions.electron}));
      }).then(() => app.exit(0), error => {console.error(error);app.exit(1);});
    `,
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      KEAGENT_SPATIAL_WEBCODECS: "1",
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = exec(
      require("electron"),
      [script, "--user-data-dir=" + path.join(dir, "profile")],
      {
        env,
        cwd: dir,
        windowsHide: true,
        timeout: 75000,
      },
    );
    await child;
    const result = JSON.parse(
      fs.readFileSync(path.join(dir, "results.json"), "utf8"),
    );
    for (const pid of [child.child.pid, ...result.children]) {
      expect(() => process.kill(pid, 0)).toThrow();
    }
    const version = (
      await exec(ffmpeg!, ["-version"], { windowsHide: true })
    ).stdout.split(/\r?\n/)[0];
    for (const item of result.results) {
      const { stdout } = await exec(
        ffprobe!,
        [
          "-v",
          "error",
          "-show_streams",
          "-show_format",
          "-of",
          "json",
          item.output,
        ],
        { windowsHide: true },
      );
      const info = JSON.parse(stdout);
      expect(info.streams[0]).toMatchObject({
        width: 720,
        height: 1280,
        codec_name: "h264",
        nb_frames: "30",
        time_base: "1/15360",
      });
      expect(Number(info.format.duration)).toBe(1);
      expect(["yuv420p", "yuvj420p"]).toContain(info.streams[0].pix_fmt);
      const decode = await exec(
        ffmpeg!,
        ["-v", "error", "-xerror", "-i", item.output, "-f", "null", "-"],
        { windowsHide: true },
      );
      expect(decode.stderr).toBe("");
      // A valid bitstream alone would not detect a black or channel-swapped RGBA conversion.
      const rgb = await exec(
        ffmpeg!,
        [
          "-v",
          "error",
          "-i",
          item.output,
          "-frames:v",
          "1",
          "-vf",
          "scale=1:1",
          "-pix_fmt",
          "rgb24",
          "-f",
          "rawvideo",
          "-",
        ],
        { encoding: "buffer", windowsHide: true },
      );
      expect(rgb.stdout[0]).toBeGreaterThan(155);
      expect(rgb.stdout[1]).toBeGreaterThan(35);
      expect(rgb.stdout[2]).toBeLessThan(75);
      const raw = shot.width * shot.height * 4 * shot.frames;
      process.stdout.write(
        "Spatial WebCodecs " +
          JSON.stringify({
            electron: result.electron,
            ffmpeg: version,
            label: item.label,
            ...item.mode,
            ipcBytes: item.bytes,
            rawBytes: raw,
            percent: (100 * item.bytes) / raw,
            mp4Bytes: fs.statSync(item.output).size,
            frames: info.streams[0].nb_frames,
            duration: info.format.duration,
            pixelFormat: info.streams[0].pix_fmt,
            timeBase: info.streams[0].time_base,
            meanRGB: [...rgb.stdout],
          }) +
          "\n",
      );
    }
  },
  100000,
);
