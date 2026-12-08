import { it, expect } from "vitest";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const {
  buildClipOverlayPlan,
  buildCoverOverlayPlan,
} = require("./overlay-spec.cjs");
const exec = promisify(execFile);
const native = it.skipIf(!process.env.FFMPEG_PATH || !process.env.FFPROBE_PATH);
const hotel = fileURLToPath(
  new URL("../../public/media/panoramas/hotel_room.jpg", import.meta.url),
);

it("shares template text wrapping, safe margins, colors and cue times with the ASS presentation", () => {
  const size = { width: 1080, height: 1920 };
  const card = {
    title: "一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十",
    facts: "南北通透",
    brandColor: "#123456",
  };
  const base = {
    ...size,
    segment: {
      duration: 5,
      captions: [{ start: 1, end: 2, text: "欢迎看房" }],
    },
    label: "客厅 · 独立测试场景，非在售房源",
    offset: 0.08,
  };
  const plain = buildClipOverlayPlan(base);
  expect(plain.items).toMatchObject([
    { lines: [base.label], y: 45, baseline: "top" },
    { lines: ["欢迎看房"], baseline: "bottom", start: 1.08, end: 2.08 },
  ]);
  const listing = buildClipOverlayPlan({
    ...base,
    subtitlesEnabled: false,
    label: "",
    coverCard: {
      design: "listing-frame",
      rows: ["小区", "实景看房", "三室"],
      end: "0:00:02.00",
    },
  });
  expect(listing.items).toMatchObject(
    [0, 1, 2].map((i) => ({
      kind: "text",
      bold: true,
      x: 540,
      y: 336 + i * 138,
      color: i < 2 ? "#FFD700" : "#FFFFFF",
      outlineColor: "#000000",
      start: 0,
      end: 2,
    })),
  );
  for (const item of listing.items)
    expect(item.outlineWidth).toBe(
      Math.max(2, Math.round(item.fontSize * 0.11)),
    );
  const tour = buildClipOverlayPlan({
    ...base,
    card: {
      ...card,
      design: "short-tour",
      hook: "采光好",
      avatarOpening: true,
      subtitleSize: "large",
    },
  });
  expect(tour.items).toMatchObject([
    {},
    { fontSize: 78, outlineWidth: 7.5, y: 1440, bold: true },
    { lines: ["一二三四五六七八九十一…"], y: 77, color: "#123456" },
    { lines: ["采光好"] },
    { lines: ["南北通透"], color: "#FFFFFF" },
  ]);
  const classic = buildCoverOverlayPlan({
    ...size,
    card: { ...card, design: "classic" },
  });
  expect(classic.items).toMatchObject([
    { kind: "rect", x: 76, color: "#FFFFFF" },
    { kind: "rect", height: 4, color: "#123456" },
    {
      color: "#20252B",
      lines: [expect.any(String), expect.stringMatching(/…$/)],
    },
    { color: "#20252B" },
  ]);
  const standard = buildCoverOverlayPlan({ ...size, card });
  expect(standard.items).toMatchObject([
    { kind: "rect", color: "#123456", x: 76, y: 366 },
    { kind: "text", bold: true, y: 384 },
    { kind: "text", lines: ["南北通透"] },
  ]);
  expect(
    buildClipOverlayPlan({ ...base, label: "", subtitlesEnabled: false }),
  ).toEqual({ hasOverlay: false, items: [] });
  expect(JSON.parse(JSON.stringify(tour))).toEqual(tour);
});

async function electronTest(body: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "keagent-gpu-video-"));
  try {
    const runner = path.join(dir, "test.cjs");
    const modulePath = (name: string) => JSON.stringify(require.resolve(name));
    await fs.writeFile(
      runner,
      String.raw`
      const { app, BrowserWindow } = require("electron");
      const fs = require("node:fs/promises");
      const path = require("node:path");
      const assert = require("node:assert/strict");
      const exec = require("node:util").promisify(require("node:child_process").execFile);
      const gpu = require(${modulePath("./gpu-renderer.cjs")});
      const media = require(${modulePath("./media.cjs")});
      const station = require(${modulePath("../production/station-projection.cjs")});
      const hotel = ${JSON.stringify(hotel)};
      const dir = __dirname;
      const signal = new AbortController().signal;
      const ff = (...args) => exec(process.env.FFMPEG_PATH, ["-hide_banner","-nostdin","-y",...args],
        {cwd:dir, windowsHide:true, maxBuffer:4194304});
      const decode = file => ff("-v","error","-xerror","-i",file,"-f","null","-");
      app.on("window-all-closed", () => {});
      process.on("uncaughtException", error => { console.error(error); app.exit(1); });
      app.whenReady().then(async () => {
        console.log("Runtime", process.versions.electron, (await ff("-version")).stdout.split(/\r?\n/,1)[0]);
        const main = new BrowserWindow({ show:false });
        const popup = new BrowserWindow({parent:main, x:-10000, y:-10000, width:100, height:100, show:false});
        popup.show();
        popup.focus();
        assert.equal(BrowserWindow.getFocusedWindow(), popup);
        const info = await gpu.probe();
        console.log("GPU",JSON.stringify(info));
        const hidden = BrowserWindow.getAllWindows().find(w => w !== main && w !== popup);
        popup.destroy();
        const late = new BrowserWindow({ show:false });
        late.destroy();
        await new Promise(resolve => setImmediate(resolve));
        assert.ok(!hidden.isDestroyed());
        assert.equal(await gpu.probe(), info);
        try {
          ${body}
        } finally {
          main.destroy();
          await new Promise(resolve => setImmediate(resolve));
          assert.equal(BrowserWindow.getAllWindows().length,0);
          gpu.dispose();
        }
      }).then(() => app.exit(0), error => {console.error(error,error.cause); gpu.dispose(); app.exit(1);});
    `,
    );
    const env = { ...process.env, KEAGENT_GPU_RENDER: "1" };
    delete (env as NodeJS.ProcessEnv).ELECTRON_RUN_AS_NODE;
    const child = exec(
      require("electron"),
      [runner, "--user-data-dir=" + path.join(dir, "profile")],
      { env, cwd: dir, windowsHide: true, timeout: 360000 },
    );
    child.child.stdout?.on("data", (d) => process.stdout.write(d));
    await child;
  } finally {
    await fs.rm(dir, {
      force: true,
      recursive: true,
      maxRetries: 20,
      retryDelay: 100,
    });
  }
}

native(
  "calibrates 60 moving hotel frames against libx264 CRF 19",
  async () => {
    await electronTest(QUALITY);
  },
  390000,
);

const QUALITY = String.raw`
const results = [];
for (const [width, height, shortTour] of [
  [1080, 1920, true],
  [720, 1280, true],
  [1080, 1920, false],
  [720, 1280, false],
]) {
  const frames = 60,
    fps = shortTour ? 30 : 25,
    hFov = 76;
  const camera = { start: -24, sweep: 48, angularSpeed: 9.6, pitch: 0 };
  const options = {
    source: { kind: "equirect", files: [hotel] },
    width,
    height,
    hFov,
    frames,
    fps,
    camera,
    shortTour,
  };
  await fs.writeFile(
    path.join(dir, "pan.commands"),
    media.cameraCommands(camera, frames, fps, camera.angularSpeed),
  );
  const filter =
    "loop=loop=-1:size=1:start=0,settb=AVTB,setpts=N/(" +
    fps +
    "*TB),sendcmd=f=pan.commands," +
    station.projection("e", width, height, hFov, camera.start, 0, "v360@camera") +
    ",setsar=1";
  const baseline = (preset,crf,file) => ff("-i",hotel,"-vf",filter,"-frames:v",String(frames),
    "-r",String(fps),"-an","-c:v","libx264","-preset",preset,"-crf",crf,"-pix_fmt","yuv420p",file);
  const start = performance.now();
  await baseline(shortTour ? "fast" : "veryfast", shortTour ? "19" : "21", "baseline.mp4");
  const baseMs = performance.now() - start,
    baseBytes = (await fs.stat(path.join(dir, "baseline.mp4"))).size;
  console.log(
    "FFmpeg baseline",
    JSON.stringify({
      width,
      height,
      fps,
      baseMs,
      baseBytes,
      stream: (await media.probe("baseline.mp4", dir)).streams.map(
        ({ profile, level, pix_fmt, nb_frames, duration }) => ({
          profile,
          level,
          pix_fmt,
          nb_frames,
          duration,
        }),
      ),
    }),
  );
  let crf19Bytes = baseBytes;
  if (!shortTour) {
    await baseline("fast","19","size-reference.mp4");
    crf19Bytes = (await fs.stat(path.join(dir, "size-reference.mp4"))).size;
  }
  for (const encoderMode of ["prefer-hardware", "prefer-software"]) {
    const output = path.join(dir, encoderMode + ".mp4");
    const start = performance.now();
    await gpu.renderClip({ ...options, output, encoderMode });
    const ms = performance.now() - start;
    await decode(output);
    const stream = (await media.probe(output, dir)).streams[0];
    assert.equal(stream.time_base,"1/"+fps*512);
    const packets = await exec(process.env.FFPROBE_PATH,["-v","error","-select_streams","V:0","-show_packets","-show_entries","packet=flags","-of","json",output],{windowsHide:true});
    const flags = JSON.parse(packets.stdout).packets;
    for (let i=0;i<frames;i+=fps*2) assert.ok(flags[i].flags.includes("K"));
    const { stderr } = await ff(
      "-i",
      output,
      "-i",
      "baseline.mp4",
      "-lavfi",
      "[0:v]split[a][b];[1:v]split[c][d];[a][c]ssim[out];[b][d]psnr",
      "-map",
      "[out]",
      "-f",
      "null",
      "-",
    );
    const bytes = (await fs.stat(output)).size;
    const result = {
      width,
      height,
      fps,
      encoderMode,
      ssim: Number(stderr.match(/All:([\d.]+)/)?.[1]),
      psnr: Number(stderr.match(/average:([\d.]+)/)?.[1]),
      codec: stream.codec_name,
      profile: stream.profile,
      level: stream.level,
      pix_fmt: stream.pix_fmt,
      frames: Number(stream.nb_frames),
      duration: Number(stream.duration),
      bytes,
      ratio: bytes / baseBytes,
      crf19Ratio: bytes / crf19Bytes,
      ms,
      speedup: baseMs / ms,
    };
    console.log("Hotel quality", JSON.stringify(result));
    results.push(result);
  }
}
for (const r of results) {
  assert.equal(r.codec, "h264");
  assert.equal(r.pix_fmt, "yuv420p");
  assert.equal(r.profile, "High");
  assert.equal(r.frames, 60);
  assert.equal(r.duration, 60 / r.fps);
  assert.ok(r.ssim >= 0.985, JSON.stringify(r));
  assert.ok(r.crf19Ratio <= 1.25, JSON.stringify(r));
}
`;

native(
  "renders four hotel shots with each encoder, preserves template pixels and retries a crashed second shot",
  async () => {
    await electronTest(END_TO_END);
  },
  390000,
);

const END_TO_END = String.raw`
for (const folder of ["assets", "cache"]) await fs.mkdir(path.join(dir, folder));
const hotelAsset = "a".repeat(64) + ".jpg",
  blueAsset = "b".repeat(64) + ".jpg";
await fs.copyFile(hotel, path.join(dir, "assets", hotelAsset));
await ff(
  "-f",
  "lavfi",
  "-i",
  "color=blue:s=2048x1024",
  "-frames:v",
  "1",
  "assets/" + blueAsset,
);
for (const seconds of [3, 20])
  await ff(
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=" + seconds,
    "-ar",
    "24000",
    "cache/test-" + seconds + ".wav",
  );
function job(asset, design, cover, speed = 20) {
  return {
    scenes: Array.from({ length: 4 }, (_, i) => ({
      id: "room" + i,
      kind: "panorama",
      asset,
      room: "客厅",
      yaw: i * 32,
      direction: i % 2 ? -1 : 1,
    })),
    coverReason: "三居实景带看",
    templateSnapshot: {
      cover: { ...cover, brandColor: "#FFD447", titleSource: "opening", showFacts: true },
      production: { config: { coverTitleSeconds: 2 } },
    },
    property: {
      community: "测试小区",
      title: "明亮三居",
      layout: "三室",
      areaSqm: 100,
      sellingPoints: ["朝南采光"],
    },
    config: {
      aspectRatio: "9:16",
      resolution: asset === hotelAsset ? "1080p" : "720p",
      design,
      speed,
      maxSweep: 48,
      direction: 1,
      subtitles: true,
      brandColor: "#FFD447",
    },
  };
}
const outputs = new Map();
const original = gpu.renderClip;
gpu.renderClip = async (options) => {
  await original(options);
  outputs.set(options.output.replaceAll("\\", "/"), options.encoderMode);
};
async function render(name, job, seconds, mode, onProgress = () => {}) {
  const out = path.join(dir, name);
  await fs.mkdir(out);
  const audio = [
    {
      id: "narration",
      kind: "narration",
      sceneId: "room0",
      audio: "test-" + seconds + ".wav",
      duration: seconds,
      captions: [{ start: 0.1, end: seconds - 0.2, text: "欢迎实地看房" }],
    },
  ];
  const start = performance.now();
  await media.render(job, audio, dir, out, signal, onProgress, undefined, undefined, {
    encoderMode: mode,
  });
  const ms = performance.now() - start;
  const clips = (await fs.readFile(path.join(out, "clips.ffconcat"), "utf8"))
    .split("\n")
    .map((line) => line.slice(6, -1));
  await decode(path.join(out, "final.mp4"));
  const { streams } = await media.probe("final.mp4", out);
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition.attached_pic);
  assert.ok(Math.abs(Number(video.duration) - seconds) < 0.05);
  assert.equal(
    Number(video.nb_frames),
    seconds * (job.config.design === "short-tour" ? 30 : 25),
  );
  return { ms, out, clips };
}
const listing = { imageSource: "listing-frame" };
const long = job(hotelAsset, "short-tour", listing);
const hw = "prefer-hardware",
  sw = "prefer-software";
assert.deepEqual(await gpu.batchPlan(), info.tier === "discrete" ? [hw, hw] : [hw, sw]);
const fast = await render("hotel-hw", long, 20, hw);
const baseline = await render("hotel-baseline", long, 20, "ffmpeg");
assert.equal(fast.clips.length, 4);
assert.ok(fast.clips.every((file) => outputs.get(file) === hw));
assert.ok(baseline.clips.every((file) => !outputs.has(file)));
console.log(
  "Hotel 20s four shots",
  JSON.stringify({ gpuMs: fast.ms, ffmpegMs: baseline.ms, speedup: baseline.ms / fast.ms }),
);
const blue = job(blueAsset, "short-tour", listing, 100);
// A two-second first shot retains the whole listing title interval.
blue.config.speed = 50;
let preview,
  inFlight = false,
  overlapping = false;
const concurrent = new Set();
gpu.renderClip = async (options) => {
  concurrent.add(options.encoderMode);
  if (concurrent.size === 2) overlapping = true;
  try {
    const progress = options.onProgress;
    await original({
      ...options,
      onProgress(i) {
        progress(i);
        if (!preview)
          preview = gpu
            .renderFrame({ source: options.source, width: 180, height: 320, hFov: 76 })
            .then((bytes) => {
              assert.ok(bytes.length);
              inFlight = concurrent.size > 0;
            });
      },
    });
    outputs.set(options.output.replaceAll("\\", "/"), options.encoderMode);
  } finally {
    concurrent.delete(options.encoderMode);
  }
};
const [a, b] = await Promise.all([
  render("batch-hw", blue, 3, hw),
  render("batch-sw", blue, 3, sw),
]);
await preview;
assert.ok(inFlight && overlapping);
for (const [result, mode] of [
  [a, hw],
  [b, sw],
]) {
  assert.equal(result.clips.length, 2);
  assert.ok(result.clips.every((file) => outputs.get(file) === mode));
}
assert.ok(!a.clips.some((file) => b.clips.includes(file)));
async function pixels(folder, file, time = 0) {
  return media.run(
    process.env.FFMPEG_PATH,
    [
      "-v",
      "error",
      ...(time ? ["-ss", String(time)] : []),
      "-i",
      file,
      "-vf",
      "scale=180:320",
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    folder,
    signal,
    undefined,
    "buffer",
  );
}
function count(rgb, y1, y2, predicate) {
  let n = 0;
  assert.equal(rgb.length, 180 * 320 * 3);
  for (let i = 180 * y1 * 3; i < 180 * y2 * 3; i += 3)
    if (predicate(rgb[i], rgb[i + 1], rgb[i + 2])) n++;
  return n;
}
const yellow = (r, g, b) => r > 140 && g > 110 && b < 95,
  white = (r, g, b) => Math.min(r, g, b) > 165;
const first = await pixels(a.out, "final.mp4"),
  cover = await pixels(a.out, "cover.jpg");
const gold = count(first, 0, 120, yellow);
assert.ok(gold > 30 && Math.abs(count(cover, 0, 120, yellow) - gold) < 50);
assert.ok(count(await pixels(b.out,"final.mp4"),0,120,yellow)>30);
assert.ok(count(await pixels(b.out,"final.mp4",2.3),210,241,white)>20);
const late = await pixels(a.out, "final.mp4", 2.3);
assert.equal(count(late, 0, 120, yellow), 0);
assert.ok(count(late, 210, 241, white) > 20);
assert.equal(count(late, 241, 320, white), 0);
assert.equal(count(late, 0, 210, white), 0);
const embedded = await media.run(
  process.env.FFMPEG_PATH,
  [
    "-v",
    "error",
    "-i",
    "final.mp4",
    "-map",
    "0:v:1",
    "-c",
    "copy",
    "-f",
    "image2pipe",
    "pipe:1",
  ],
  a.out,
  signal,
  undefined,
  "buffer",
);
assert.deepEqual(embedded, await fs.readFile(path.join(a.out, "cover.jpg")));
let coverFrames = 0;
const renderFrame = gpu.renderFrame;
gpu.renderFrame = async (options) => {
  assert.ok(options.overlayPlan.hasOverlay);
  coverFrames++;
  return renderFrame(options);
};
for (const design of ["short-tour", "classic", "standard"]) {
  const preset = job(
    blueAsset,
    design === "classic" ? "standard" : design,
    { design, imageSource: "first" },
    50,
  );
  const result = await render("template-" + design, preset, 3, hw);
  assert.ok(result.clips.every((file) => outputs.get(file) === hw));
  for (const file of ["final.mp4", "cover.jpg"]) {
    const image = await pixels(result.out, file);
    if (design === "classic") assert.ok(count(image, 245, 293, white) > 600);
    else if (design === "standard") {
      assert.ok(count(image, 46, 122, white) > 25, design + " " + file + " title");
      assert.ok(count(image, 56, 68, yellow) > 5, design + " " + file + " accent");
    } else
      assert.ok(
        count(image, 28, 126, yellow) > 20,
        design + " " + file + " gold=" + count(image, 28, 126, yellow),
      );
  }
}
assert.equal(coverFrames, 3);
gpu.renderFrame = async () => {
  throw new gpu.GpuFallbackError("unsupported");
};
const coverFallback = await render(
  "cover-fallback",
  job(blueAsset, "short-tour", { design: "classic", imageSource: "first" }, 50),
  3,
  hw,
);
assert.ok(count(await pixels(coverFallback.out, "cover.jpg"), 245, 293, white) > 600);
gpu.renderFrame = renderFrame;
const controller = new AbortController();
const cancelled = path.join(dir, "cancelled.mp4");
await assert.rejects(
  original({
    source: { kind: "equirect", files: [hotel] },
    output: cancelled,
    width: 720,
    height: 1280,
    hFov: 76,
    frames: 150,
    fps: 30,
    shortTour: true,
    camera: { start: 0, sweep: 48, angularSpeed: 10 },
    encoderMode: hw,
    signal: controller.signal,
    onProgress: (i) => {
      if (i >= 12) controller.abort();
    },
  }),
  { name: "AbortError" },
);
assert.ok(!(await fs.readdir(dir)).some((name) => name.startsWith("cancelled")));
assert.equal(await gpu.probe(), info);
const crashJob = job(blueAsset, "short-tour", listing, 100);
crashJob.scenes.forEach((s) => (s.pitch = 7));
let crashed = false,
  attempts = 0,
  completed = 0;
gpu.renderClip = async (options) => {
  attempts++;
  const target = attempts === 2;
  const progress = options.onProgress;
  await original({
    ...options,
    onProgress(i) {
      progress(i);
      if (target && i >= 12 && !crashed) {
        crashed = true;
        hidden.webContents.forcefullyCrashRenderer();
      }
    },
  });
  outputs.set(options.output.replaceAll("\\", "/"), options.encoderMode);
  completed++;
};
const recovered = await render("crash", crashJob, 3, hw);
const control = await render("control", crashJob, 3, "ffmpeg");
assert.ok(crashed);
assert.equal(attempts, 2);
assert.equal(completed, 1);
assert.equal(recovered.clips.length, 3);
assert.deepEqual(recovered.clips, control.clips);
assert.ok(recovered.clips.every((file) => !outputs.has(file)));
assert.ok(
  !(await fs.readdir(path.join(dir, "cache"))).some((name) => name.endsWith(".part.mp4")),
);
console.log(
  "Crash recovery",
  JSON.stringify({ attempts, completed, ffmpegClips: recovered.clips.length, decoded: true }),
);
`;
