const { createHash } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const framecraft = require("./framecraft.cjs");

const openingText = "一起看看这套房。";
const bodyText = "走进客厅，看看窗边的采光。";
const flights = new Map();

async function samplePayload(schema, mediaRoot, scratch) {
  // External tools need ordinary files even when Electron serves the kit from app.asar.
  const files = await Promise.all(
    [
      "interior-1.jpg",
      "panoramas/lebombo.jpg",
      "panoramas/hotel_room.jpg",
      "template-samples/opening.mp4",
      "template-samples/narration.wav",
    ].map(async (name) => {
      const target = path.join(scratch, path.basename(name));
      await fs.copyFile(path.join(mediaRoot, name), target);
      return target;
    }),
  );
  const [image, living, bedroom, video, audio] = files;
  const payload = framecraft.buildFrameCraftPayload({
    property: {
      community: "示例小区",
      areaSqm: 89,
      layout: "两室一厅",
      sellingPoints: ["客厅采光通透"],
    },
    scenes: [
      { panorama: living, room: "客厅" },
      { panorama: bedroom, room: "卧室" },
    ],
    coverImagePath: image,
    openingVideoPath: video,
    openingCaptions: [{ start: 0, end: 2.25, text: openingText }],
    copy: {
      cover_title: "看看窗边的采光",
      cover_subtitle: "建面89㎡ · 两室一厅",
      body: bodyText,
      cta: "一起看看这套房。",
    },
    voiceTrack: {
      file: audio,
      text: bodyText,
      rate: 1,
      cues: [
        { start: 0, end: 1.5, text: "走进客厅，" },
        { start: 1.5, end: 3.65, text: "看看窗边的采光。" },
      ],
    },
    voiceName: "示例配音",
  });
  payload.input.media_items = [
    { id: "room", kind: "image", source: image, name: "客厅" },
  ];
  const examples = {
    image,
    video,
    audio,
    text: bodyText,
    text_list: ["客厅采光通透"],
    panorama_list: payload.input.shots,
    media_list: payload.input.media_items,
  };
  const textBySemantic = {
    "realestate.community": "示例小区",
    "realestate.layout": "两室一厅",
    "realestate.area": "89㎡",
    "realestate.price": "120万元",
    "realestate.agent_opening": video,
    "realestate.opening_transcript": openingText,
    "media.opening_transcript": openingText,
  };
  payload.inputs = {};
  for (const [key, spec] of Object.entries(schema?.inputs || {})) {
    if (
      spec.default !== undefined ||
      (!spec.required && spec.semantic === "media.bgm")
    )
      continue;
    let value = textBySemantic[spec.semantic] ?? examples[spec.type];
    if (Array.isArray(value)) {
      const items = value;
      const count = Math.min(
        spec.max_items ?? Infinity,
        Math.max(items.length, spec.min_items ?? 0),
      );
      value = Array.from(
        { length: count },
        (_, index) => items[index % items.length],
      );
    }
    if (value !== undefined) payload.inputs[key] = value;
    if (spec.semantic === "realestate.vr_shots" && Array.isArray(value))
      payload.input.shots = value;
  }
  return payload;
}

async function renderSamples(dir, pkg, mediaRoot, signal) {
  const digest = createHash("sha256")
    .update("template-samples-v1\0")
    .update(await fs.readFile(pkg.packagePath))
    .digest("hex");
  const relative = `framecraft/samples/${digest}`;
  const dest = path.join(dir, relative);
  if (flights.has(dest)) return flights.get(dest);
  const flight = (async () => {
    const result = (caption) => ({
      video: relative + "/sample.mp4",
      caption: caption ? relative + "/caption.jpg" : null,
    });
    try {
      const cached = JSON.parse(
        await fs.readFile(path.join(dest, "index.json"), "utf8"),
      );
      await fs.access(path.join(dest, "sample.mp4"));
      if (cached.caption) await fs.access(path.join(dest, "caption.jpg"));
      return result(cached.caption);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const scratch = await fs.mkdtemp(
      path.join(os.tmpdir(), "framecraft-samples-"),
    );
    try {
      const payload = await samplePayload(pkg.schema, mediaRoot, scratch);
      const out = await framecraft.renderPackage(pkg.packagePath, payload, {
        signal,
        workDir: scratch,
        outVideo: path.join(scratch, "sample.mp4"),
        outCaptionFrame: path.join(scratch, "caption.jpg"),
      });
      signal.throwIfAborted();
      const caption = Boolean(out.caption_frame_path);
      await fs.mkdir(dest, { recursive: true });
      await fs.copyFile(
        path.join(scratch, "sample.mp4"),
        path.join(dest, "sample.mp4"),
      );
      if (caption)
        await fs.copyFile(
          path.join(scratch, "caption.jpg"),
          path.join(dest, "caption.jpg"),
        );
      const index = path.join(dest, "index.json");
      await fs.writeFile(index + ".tmp", JSON.stringify({ caption }));
      await fs.rename(index + ".tmp", index);
      return result(caption);
    } finally {
      await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 });
    }
  })();
  flights.set(dest, flight);
  try {
    return await flight;
  } finally {
    flights.delete(dest);
  }
}

async function attachedSamples(dir, pkg, signal) {
  if (path.extname(pkg.packagePath).toLowerCase() !== ".zip") return {};
  const digest = createHash("sha256")
    .update(await fs.readFile(pkg.packagePath))
    .digest("hex");
  const relative = `framecraft/attachments/${digest}`;
  const dest = path.join(dir, relative);
  const parent = path.dirname(dest);
  async function readIndex() {
    const names = JSON.parse(
      await fs.readFile(path.join(dest, "index.json"), "utf8"),
    );
    const entries = {};
    for (const [kind, file] of Object.entries({
      coverUrl: "cover.jpg",
      captionUrl: "caption.jpg",
      videoUrl: "sample.mp4",
    })) {
      if (names.includes(file)) entries[kind] = relative + "/" + file;
    }
    return entries;
  }
  try {
    return await readIndex();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  await fs.mkdir(parent, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(parent, ".extract-"));
  try {
    const { previews } = await framecraft.extractPackagePreviews(
      pkg.packagePath,
      scratch,
      signal,
    );
    await fs.writeFile(
      path.join(scratch, "index.json"),
      JSON.stringify(previews),
    );
    try {
      await fs.rename(scratch, dest);
    } catch (error) {
      if (!(await fs.stat(dest).catch(() => null))?.isDirectory()) throw error;
    }
    return await readIndex();
  } finally {
    await fs.rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { renderSamples, attachedSamples };
