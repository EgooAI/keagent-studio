const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { run } = require("./media-command.cjs");

const decoded = new Map();
const pending = new Map();
const checking = new Map();
const waiting = [];
let active = 0;
const ffmpeg = () => process.env.FFMPEG_PATH || "ffmpeg";
const strict = ["-nostdin", "-v", "error", "-xerror", "-err_detect", "explode"];

async function imageCommand(execute, args, dir, signal) {
  if (active >= 3) await new Promise((resolve) => waiting.push(resolve));
  else active++;
  try {
    signal?.throwIfAborted();
    return await execute(ffmpeg(), args, dir, signal);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else active--;
  }
}

async function verifyImage(file, signal, execute = run) {
  const stat = await fs.stat(file, { bigint: true });
  const stamp = [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");
  if (decoded.get(file) === stamp) return;
  const key = file + "\0" + stamp;
  if (!signal && checking.has(key)) return checking.get(key);
  const check = decodeImage(file, signal, execute).then(() => {
    if (decoded.size >= 256) decoded.delete(decoded.keys().next().value);
    decoded.set(file, stamp);
  });
  if (signal) return check;
  const job = check.finally(() => checking.delete(key));
  checking.set(key, job);
  return job;
}

async function decodeImage(file, signal, execute) {
  try {
    await imageCommand(
      execute,
      [
        ...strict,
        "-abort_on",
        "empty_output",
        "-i",
        file,
        "-map",
        "0:v:0",
        "-frames:v",
        "1",
        "-f",
        "null",
        "-",
      ],
      path.dirname(file),
      signal,
    );
  } catch (error) {
    if (error.code === "ENOENT")
      throw Object.assign(new Error("本机图片解码工具暂不可用"), {
        status: 503,
      });
    if (signal?.aborted || typeof error.code !== "number") throw error;
    throw Object.assign(
      new Error("这张图片已损坏或格式不支持，请换用其他清晰原图"),
      {
        code: "IMAGE_DECODE_FAILED",
        diagnosticDetail: "codec_error",
        technicalDetail: "图片数据损坏或无法完整解码",
        status: 422,
      },
    );
  }
}

// Only replace derived files after the replacement has been fully decoded.
function cachedImage(target, args, signal) {
  if (!signal && pending.has(target)) return pending.get(target);
  const build = async () => {
    try {
      await verifyImage(target, signal);
      return target;
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "IMAGE_DECODE_FAILED")
        throw error;
    }
    const dir = path.dirname(target);
    await fs.mkdir(dir, { recursive: true });
    const temp = path.join(dir, randomUUID() + path.extname(target));
    try {
      await imageCommand(
        run,
        [
          ...strict,
          "-abort_on",
          "empty_output",
          ...args,
          "-frames:v",
          "1",
          ...(target.endsWith(".jpg") ? ["-q:v", "2"] : []),
          temp,
        ],
        dir,
        signal,
      );
      await verifyImage(temp, signal);
      signal?.throwIfAborted();
      await fs.rename(temp, target);
      return target;
    } finally {
      await fs.rm(temp, { force: true });
    }
  };
  if (signal) return build();
  const job = build().finally(() => pending.delete(target));
  pending.set(target, job);
  return job;
}

async function videoPoster(video, folder) {
  const stat = await fs.stat(video, { bigint: true });
  const key = createHash("sha256")
    .update([video, stat.size, stat.mtimeNs, stat.ctimeNs].join("/"))
    .digest("hex");
  return cachedImage(path.join(folder, "poster-" + key + ".jpg"), [
    "-i",
    video,
    "-map",
    "0:V:0",
    "-vf",
    "scale=960:960:force_original_aspect_ratio=decrease:force_divisible_by=2",
  ]);
}

module.exports = { verifyImage, cachedImage, videoPoster };
