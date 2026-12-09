import { afterEach, describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const framecraft = require("./framecraft.cjs");
const framecraftPackages = require("./framecraft-packages.cjs");
const { PanoramaWorkflow } = require("../panorama/workflow.cjs");

const roots: string[] = [];

afterEach(async () => {
  await require("../panorama/local-store.cjs").closeAllSync();
  for (const root of roots.splice(0)) {
    if (!root.startsWith(path.resolve("output/framecraft-tests") + path.sep))
      throw new Error("Unsafe cleanup path");
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makeRoot() {
  const parent = path.resolve("output/framecraft-tests");
  fs.mkdirSync(parent, { recursive: true });
  const root = fs.mkdtempSync(path.join(parent, "case-"));
  roots.push(root);
  return root;
}

function writeSilentWav(filePath: string, durationSec = 0.6) {
  const sampleRate = 24000;
  const samples = Math.max(2400, Math.round(sampleRate * durationSec));
  const dataSize = samples * 2;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  fs.writeFileSync(filePath, Buffer.concat([header, Buffer.alloc(dataSize)]));
}

describe("FrameCraft desktop integration", () => {
  it("resolves sidecar runtime and inspects default Wendujia package", async () => {
    const info = framecraft.runtimeInfo();
    expect(info.available).toBe(true);
    expect(info.command).toBeTruthy();

    const pkgPath = path.resolve(
      "output/framecraft-templates/wendujia-short-tour.zip",
    );
    expect(fs.existsSync(pkgPath)).toBe(true);

    const schema = await framecraft.inspectPackage(pkgPath);
    expect(schema.key).toBe("wendujia-short-tour@1.0.0");
    expect(schema.kind).toBe("pack");
    expect(schema.parts.cover).toBe("wendujia-listing-cover@1.0.0");
    expect(schema.copy_plan.cover.bound_copy_keys).toContain("cover_title");
    expect(schema.copy_plan.cover.bound_copy_keys).toContain("cover_subtitle");
  }, 30_000);

  it("renders standalone cover and full pack with explicit cover image and progress events", async () => {
    const root = makeRoot();
    const pkgPath = path.resolve(
      "output/framecraft-templates/wendujia-short-tour.zip",
    );
    const samplePano = path.resolve(
      "apps/desktop/public/media/panoramas/lebombo.jpg",
    );
    const sampleCover = path.resolve(
      "apps/desktop/public/media/interior-1.jpg",
    );
    const wavPath = path.join(root, "narration.wav");
    writeSilentWav(wavPath, 0.5);

    const payload = framecraft.buildFrameCraftPayload({
      property: {
        community: "科技大学家属院",
        areaSqm: 53,
        layout: "两室一厅",
        sellingPoints: ["厨房带窗，连着阳台"],
      },
      scenes: [
        { id: "s1", room: "客厅", panorama: samplePano, yaw: 0, pitch: 0 },
      ],
      ownerDir: root,
      coverImagePath: sampleCover,
      voiceTrack: {
        file: wavPath,
        text: "带你看科技大学家属院这套建面53㎡的两室一厅。",
        rate: 1,
        cues: [
          {
            start: 0,
            end: 0.5,
            text: "带你看科技大学家属院这套建面53㎡的两室一厅。",
          },
        ],
      },
      copy: {
        cover_title: "厨房带窗，连着阳台",
        cover_subtitle: "建面53㎡ · 两室一厅",
        body: "带你看科技大学家属院这套建面53㎡的两室一厅。",
      },
    });

    // 1. Standalone cover render (explicit cover photo)
    const singleCoverOut = path.join(root, "standalone-cover.jpg");
    const coverResult = await framecraft.renderPackage(pkgPath, payload, {
      key: "wendujia-listing-cover@1.0.0",
      outCover: singleCoverOut,
      workDir: root,
    });
    expect(coverResult.cover_path).toBeTruthy();
    expect(coverResult.video_path).toBeNull();
    expect(fs.statSync(singleCoverOut).size).toBeGreaterThan(5000);

    // 2. Full pack render with real NDJSON progress stream
    const progressValues: number[] = [];
    const packVideoOut = path.join(root, "final.mp4");
    const packCoverOut = path.join(root, "cover.jpg");
    const packManifestOut = path.join(root, "timeline.json");
    const packResult = await framecraft.renderPackage(pkgPath, payload, {
      outVideo: packVideoOut,
      outCover: packCoverOut,
      outManifest: packManifestOut,
      workDir: root,
      onProgress: (p: number) => progressValues.push(p),
    });

    expect(packResult.frames).toBeGreaterThan(0);
    expect(fs.statSync(packVideoOut).size).toBeGreaterThan(5000);
    expect(fs.statSync(packCoverOut).size).toBeGreaterThan(5000);
    expect(fs.existsSync(packManifestOut)).toBe(true);
    expect(progressValues.length).toBeGreaterThan(0);
    expect(progressValues.at(-1)).toBe(1);
  }, 60_000);

  it("manages packages, explicit cover images, and workflow IPC handlers cleanly", async () => {
    const root = makeRoot();
    const pkgPath = path.resolve(
      "output/framecraft-templates/wendujia-short-tour.zip",
    );
    const sampleCover = path.resolve(
      "apps/desktop/public/media/interior-1.jpg",
    );
    const workflow = new PanoramaWorkflow(
      root,
      path.resolve("apps/desktop/public/media/panoramas"),
      {
        open: async () => [],
        save: async () => null,
        saveImage: async () => null,
        openFrameCraftPackage: async () => pkgPath,
        openCoverImage: async () => sampleCover,
      },
    );

    const status = await workflow.handle("user-1", "framecraft-status", {});
    expect(status.runtime.available).toBe(true);
    expect(status.packages.length).toBeGreaterThanOrEqual(2);

    const imported = await workflow.handle("user-1", "framecraft-import", {});
    expect(imported.id).toMatch(/^pkg:/);
    expect(imported.key).toBe("wendujia-short-tour@1.0.0");

    const cover = await workflow.handle("user-1", "framecraft-pick-cover", {});
    expect(cover.url).toMatch(/^keagent:\/\/media\/.+\/framecraft\/covers\//);

    const preview = await workflow.handle("user-1", "framecraft-preview", {
      packageId: imported.id,
      key: "wendujia-listing-cover@1.0.0",
      coverImagePath: cover.path,
      property: { community: "测试小区" },
      copy: { cover_title: "南北通透", cover_subtitle: "建面89㎡ · 三室两厅" },
    });
    expect(preview.coverUrl).toMatch(
      /^keagent:\/\/media\/.+\/framecraft\/previews\/.+\/cover\.jpg$/,
    );

    const removed = await workflow.handle("user-1", "framecraft-remove", {
      id: imported.id,
    });
    expect(removed.removed).toBe(imported.id);
    expect(
      (
        await framecraftPackages.listPackages(
          workflow.directory(workflow.owner("user-1")),
        )
      ).some((p: { id: string }) => p.id === imported.id),
    ).toBe(false);
  }, 45_000);

  it("syncs cloud FrameCraft packages with SHA-256 verification and invokes AI copy endpoint", async () => {
    const crypto = require("node:crypto");
    const { FrameCraftCloud } = require("./framecraft-cloud.cjs");
    const root = makeRoot();
    const pkgPath = path.resolve(
      "output/framecraft-templates/wendujia-short-tour.zip",
    );
    const pkgBytes = fs.readFileSync(pkgPath);
    const sha = crypto.createHash("sha256").update(pkgBytes).digest("hex");
    const cloudId = `fc-${sha}.zip`;

    const remoteCalls: Array<{ op: string; payload: any }> = [];
    const workflow = new PanoramaWorkflow(
      root,
      path.resolve("apps/desktop/public/media/panoramas"),
      { open: async () => [], save: async () => null },
      async (op: string, payload: any) => {
        remoteCalls.push({ op, payload });
        if (op === "framecraft-copy") {
          return {
            copy: {
              cover_title: "南北通透精装两居",
              cover_subtitle: "建面53㎡ · 两室一厅",
              body: "带你看科技大学家属院这套建面53㎡的两室一厅，厨房带窗连着阳台。",
            },
          };
        }
        return {};
      },
    );
    workflow.framecraftCloud = new FrameCraftCloud(
      workflow,
      async (route: string, binary: boolean) => {
        if (route === "/v1/framecraft/packages" && !binary) {
          return [
            {
              id: cloudId,
              templateKey: "wendujia-short-tour@1.0.0",
              kind: "pack",
              name: "云端 · 短视频带看",
              version: "1.0.0",
              description: "云端统一下发模板包",
              filename: "wendujia-short-tour.zip",
              bytes: pkgBytes.length,
              sha256: sha,
            },
          ];
        }
        if (route === `/v1/framecraft/file/${cloudId}` && binary) {
          return pkgBytes;
        }
        throw new Error("Unexpected route: " + route);
      },
      () => {},
    );

    const status = await workflow.handle("user-cloud", "framecraft-status", {
      refresh: true,
    });
    const cloudPkg = status.packages.find((p: any) => p.id === cloudId);
    expect(cloudPkg).toBeTruthy();
    expect(cloudPkg.source).toBe("cloud");
    expect(cloudPkg.name).toBe("云端 · 短视频带看");

    const aiCopy = await workflow.handle("user-cloud", "framecraft-ai-copy", {
      packageId: cloudId,
      property: {
        community: "科技大学家属院",
        areaSqm: 53,
        layout: "两室一厅",
      },
    });
    expect(aiCopy.copy.cover_title).toBe("南北通透精装两居");
    expect(remoteCalls[0].op).toBe("framecraft-copy");
    expect(remoteCalls[0].payload.copyPlan.cover.bound_copy_keys).toContain(
      "cover_title",
    );
  }, 45_000);
});
