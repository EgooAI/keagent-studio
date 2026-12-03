const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ensure, hash } = require("./domain.cjs");
const media = require("./media.cjs");
const { publicID, publicFile } = require("./public-music.cjs");

const builtIns = [
  {
    id: "warm-v1",
    name: "暖意",
    style: "温暖舒缓",
    scene: "温馨住宅",
    duration: 45.2,
  },
  {
    id: "bright-v1",
    name: "晴日",
    style: "轻快明亮",
    scene: "社区探访",
    duration: 34.3,
  },
  {
    id: "calm-v1",
    name: "静庭",
    style: "安静舒缓",
    scene: "景观展示",
    duration: 53.3,
  },
];
const localId = /^[a-f0-9]{64}\.(mp3|wav)$/;
const missingMusic =
  "本机背景音乐已丢失，请重新导入原曲后重试，或新建任务更换曲目";

function file(root, ownerDir, id) {
  if (typeof id === "string" && publicID.test(id))
    return publicFile(ownerDir, id);
  const builtIn = builtIns.some((track) => track.id === id);
  ensure(
    builtIn || (typeof id === "string" && localId.test(id)),
    "背景音乐引用无效",
  );
  return builtIn
    ? path.join(root, "builtin-music", id + ".mp3")
    : path.join(ownerDir, "music", id);
}

function categories(state) {
  return [
    ...new Set([
      ...(state.musicCategories ?? []),
      ...(state.musicTracks ?? []).map((t) => t.category).filter(Boolean),
    ]),
  ];
}

async function install(temp, target) {
  if (await media.exists(target)) return;
  try {
    await fs.rename(temp, target);
  } catch (error) {
    if (!(await media.exists(target))) throw error;
  }
}

async function resolve(root, ownerDir, id) {
  const target = file(root, ownerDir, id);
  if (
    builtIns.some((track) => track.id === id) &&
    !(await media.exists(target))
  ) {
    // FFmpeg needs a real path when the source is inside Electron's ASAR.
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temp = target + "." + randomUUID() + ".part";
    try {
      const bytes = await fs.readFile(
        path.join(__dirname, "music", id + ".mp3"),
      );
      await fs.writeFile(temp, bytes, { flag: "wx" });
      await install(temp, target);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  ensure(await media.exists(target), missingMusic);
  return target;
}

const audioFormats = {
  ".mp3": "mp3",
  ".wav": "wav",
  ".m4a": "mov",
  ".aac": "aac",
  ".flac": "flac",
  ".ogg": "ogg",
  ".webm": "matroska",
};

async function audioInput(source, maxMB) {
  const extension = path.extname(source).toLowerCase();
  const format = audioFormats[extension];
  const stat = await fs.stat(source);
  ensure(
    format &&
      stat.isFile() &&
      stat.size > 0 &&
      stat.size <= maxMB * 1024 * 1024,
    "请选择 " + maxMB + " MB 以内的常见音频文件",
  );
  const signal = AbortSignal.timeout(120000);
  const info = await media
    .probe(source, path.dirname(source), signal, format)
    .catch(() => null);
  const track = info?.streams.find((s) => s.codec_type === "audio");
  ensure(
    track &&
      !info.streams.some(
        (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
      ),
    "无法读取音频，请选择包含声音的音频文件",
  );
  return {
    extension,
    format,
    track,
    duration: Number(track.duration) || Number(info.format?.duration),
    signal,
  };
}
async function prepareVoice(source) {
  const { format, signal } = await audioInput(source, 10);
  const scratch = await fs.mkdtemp(
    path.join(require("node:os").tmpdir(), "keagent-voice-"),
  );
  try {
    const out = path.join(scratch, "sample.wav");
    await media.run(
      process.env.FFMPEG_PATH || "ffmpeg",
      [
        "-v",
        "error",
        "-xerror",
        "-f",
        format,
        "-i",
        source,
        "-map",
        "0:a:0",
        "-t",
        "30.1",
        "-ac",
        "1",
        "-ar",
        "24000",
        "-c:a",
        "pcm_s16le",
        out,
      ],
      scratch,
      signal,
    );
    const info = await media.probe(out, scratch, signal, "wav");
    const duration = Number(info.format.duration);
    ensure(
      duration >= 5 && duration <= 30,
      "录音需要 5–30 秒，建议录制 10–15 秒的清晰人声",
    );
    return (await fs.readFile(out)).toString("base64");
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}
async function importTrack(root, ownerDir, source, assertCurrent) {
  const {
    extension,
    format,
    track,
    signal,
    duration: sourceDuration,
  } = await audioInput(source, 50);
  const dir = path.join(ownerDir, "music");
  await fs.mkdir(dir, { recursive: true });
  const copy =
    extension === ".mp3" ||
    (extension === ".wav" &&
      ["pcm_s16le", "pcm_s24le", "pcm_f32le"].includes(track.codec_name));
  const suffix = copy ? extension : ".mp3";
  const temp = path.join(dir, randomUUID() + suffix);
  try {
    if (copy) await fs.copyFile(source, temp);
    else
      await media.run(
        process.env.FFMPEG_PATH || "ffmpeg",
        [
          "-v",
          "error",
          "-xerror",
          "-f",
          format,
          "-i",
          source,
          "-map",
          "0:a:0",
          "-vn",
          "-map_metadata",
          "-1",
          "-ac",
          "2",
          "-ar",
          "44100",
          "-c:a",
          "libmp3lame",
          "-q:a",
          "2",
          "-fs",
          "52428801",
          temp,
        ],
        dir,
        signal,
      );
    ensure(
      (await fs.stat(temp)).size <= 50 * 1024 * 1024,
      "转换后的音乐超过 50 MB",
    );
    const duration = copy
      ? sourceDuration
      : Number(
          (await media.probe(temp, dir, signal, suffix.slice(1))).format
            .duration,
        );
    ensure(Number.isFinite(duration) && duration > 0, "无法读取音频时长");
    const id = hash(await fs.readFile(temp)) + suffix;
    assertCurrent();
    await install(temp, file(root, ownerDir, id));
    return {
      id,
      name: path.basename(source, extension).trim().slice(0, 80) || "我的音乐",
      duration,
    };
  } finally {
    await fs.rm(temp, { force: true });
  }
}
module.exports = {
  prepareVoice,
  categories,
  builtIns,
  publicID,
  file,
  resolve,
  importTrack,
};
