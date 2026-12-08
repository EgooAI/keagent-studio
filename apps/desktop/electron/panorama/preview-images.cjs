const fs = require("node:fs/promises");
const path = require("node:path");
const { crc32, inflateSync } = require("node:zlib");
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

const stampOf = (stat) =>
  [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/");

function remember(file, stamp) {
  decoded.delete(file);
  decoded.set(file, stamp);
  if (decoded.size > 4096) decoded.delete(decoded.keys().next().value);
}

async function verifyImage(file, signal, execute = run) {
  signal?.throwIfAborted();
  const stamp = stampOf(await fs.stat(file, { bigint: true }));
  if (decoded.get(file) === stamp) {
    remember(file, stamp);
    return;
  }
  const key = file + "\0" + stamp;
  if (!signal && checking.has(key)) return checking.get(key);
  const check = verifyContents(file, signal, execute).then(() =>
    remember(file, stamp),
  );
  if (signal) return check;
  const job = check.finally(() => checking.delete(key));
  checking.set(key, job);
  return job;
}

function invalidImage() {
  return Object.assign(
    new Error("这张图片已损坏或格式不支持，请换用其他清晰原图"),
    {
      code: "IMAGE_DECODE_FAILED",
      diagnosticDetail: "codec_error",
      technicalDetail: "图片数据损坏或无法完整解码",
      status: 422,
    },
  );
}

const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");
const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const depths = {
  0: [1, 2, 4, 8, 16],
  2: [8, 16],
  3: [1, 2, 4, 8],
  4: [8, 16],
  6: [8, 16],
};
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

function pngLayout(bytes, start) {
  const width = bytes.readUInt32BE(start);
  const height = bytes.readUInt32BE(start + 4);
  const depth = bytes[start + 8];
  const color = bytes[start + 9];
  const interlace = bytes[start + 12];
  if (
    !width ||
    !height ||
    !depths[color]?.includes(depth) ||
    bytes[start + 10] ||
    bytes[start + 11] ||
    interlace > 1
  )
    throw invalidImage();
  const rows = [];
  let expected = 0;
  for (const [x, y, dx, dy] of interlace ? adam7 : [[0, 0, 1, 1]]) {
    const w = Math.ceil((width - x) / dx);
    const h = Math.ceil((height - y) / dy);
    if (w <= 0 || h <= 0) continue;
    const stride = 1 + Math.ceil((w * channels[color] * depth) / 8);
    rows.push({ stride, count: h });
    expected += stride * h;
  }
  if (expected > 256 * 1024 * 1024) throw invalidImage();
  return { color, depth, rows, expected };
}

function verifyScanlines(compressed, { rows, expected }) {
  let result;
  try {
    result = inflateSync(compressed, { maxOutputLength: expected, info: true });
  } catch {
    throw invalidImage();
  }
  if (
    result.buffer.length !== expected ||
    result.engine.bytesWritten !== compressed.length
  )
    throw invalidImage();
  let row = 0;
  for (const { stride, count } of rows)
    for (let i = 0; i < count; i++, row += stride)
      if (result.buffer[row] > 4) throw invalidImage();
}

function pngData(bytes, first, total) {
  const start = first + 8;
  if (bytes.readUInt32BE(first) === total)
    return bytes.subarray(start, start + total);
  // IDATs are consecutive. Copy their payloads without retaining an object per chunk.
  const data = Buffer.allocUnsafe(total);
  for (let pos = first, written = 0; written < total;) {
    const length = bytes.readUInt32BE(pos);
    bytes.copy(data, written, pos + 8, pos + 8 + length);
    written += length;
    pos += 12 + length;
  }
  return data;
}

function verifyPng(bytes) {
  let layout,
    palette = false,
    firstData,
    nextData,
    compressedSize = 0;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const start = offset + 8;
    const end = start + length;
    if (
      end + 4 > bytes.length ||
      crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)
    )
      throw invalidImage();
    const type = bytes.toString("latin1", offset + 4, start);
    if (offset === 8 && type !== "IHDR") throw invalidImage();
    offset = end + 4;
    switch (type) {
      case "IHDR":
        if (layout || length !== 13) throw invalidImage();
        layout = pngLayout(bytes, start);
        break;
      case "PLTE":
        if (
          palette ||
          firstData !== undefined ||
          layout.color === 0 ||
          layout.color === 4 ||
          !length ||
          length % 3 ||
          length > 768 ||
          (layout.color === 3 && length / 3 > 2 ** layout.depth)
        )
          throw invalidImage();
        palette = true;
        break;
      case "IDAT":
        if (
          (nextData !== undefined && nextData !== start - 8) ||
          (layout.color === 3 && !palette)
        )
          throw invalidImage();
        firstData ??= start - 8;
        nextData = offset;
        compressedSize += length;
        break;
      case "IEND": {
        if (length || !compressedSize || offset !== bytes.length)
          throw invalidImage();
        return verifyScanlines(
          pngData(bytes, firstData, compressedSize),
          layout,
        );
      }
      default:
        if (!/^[a-z][A-Za-z][A-Z][A-Za-z]$/.test(type)) throw invalidImage();
    }
  }
  throw invalidImage();
}

// Dimension probing stops at SOF. Verification also walks each scan's entropy
// data, where stuffed bytes and restart markers do not end the scan.
function jpegDimensions(bytes, complete = false) {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let dimensions,
    scanned = false,
    entropy = false,
    hasScanData = false;
  for (let pos = 2; pos < bytes.length;) {
    if (entropy) {
      const next = bytes.indexOf(0xff, pos);
      if (next < 0) return null;
      if (next > pos) hasScanData = true;
      pos = next;
    }
    if (bytes[pos++] !== 0xff) return null;
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (entropy) {
      if (marker === 0) {
        hasScanData = true;
        continue;
      }
      if (marker >= 0xd0 && marker <= 0xd7) continue;
      if (!hasScanData) return null;
    }
    entropy = false;
    if (marker === 0xd9) return scanned ? dimensions : null;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (!marker || marker === 0xd8 || pos + 2 > bytes.length) return null;
    const length = bytes.readUInt16BE(pos);
    if (length < 2 || pos + length > bytes.length) return null;
    if (
      marker >= 0xc0 &&
      marker <= 0xcf &&
      ![0xc4, 0xc8, 0xcc].includes(marker)
    ) {
      if (length < 11 || length !== 8 + 3 * bytes[pos + 7]) return null;
      const height = bytes.readUInt16BE(pos + 3);
      const width = bytes.readUInt16BE(pos + 5);
      if (!height || !width) return null;
      dimensions = { width, height };
      if (!complete) return dimensions;
    }
    if (marker === 0xda) {
      if (!dimensions || length < 8 || length !== 6 + 2 * bytes[pos + 2])
        return null;
      scanned = true;
      entropy = true;
      hasScanData = false;
    }
    pos += length;
  }
  return null;
}

function nativeDecoder() {
  try {
    const { nativeImage } = require("electron");
    if (typeof nativeImage?.createFromBuffer === "function") return nativeImage;
  } catch {}
}

async function verifyContents(file, signal, execute) {
  const bytes = await fs.readFile(file, { signal });
  if (bytes.subarray(0, 8).equals(pngSignature)) return verifyPng(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    const dimensions = jpegDimensions(bytes, true);
    if (!dimensions) throw invalidImage();
    const image = nativeDecoder()?.createFromBuffer(bytes);
    if (image && !image.isEmpty()) {
      const size = image.getSize();
      if (size.width === dimensions.width && size.height === dimensions.height)
        return;
    }
  } else if (
    (bytes.toString("latin1", 12, 16) === "IHDR" &&
      bytes.readUInt32BE(8) === 13) ||
    bytes.every((byte) => byte === bytes[0])
  ) {
    throw invalidImage();
  }
  return decodeImage(file, signal, execute);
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
    throw invalidImage();
  }
}

// Only replace derived files after the replacement has been fully decoded.
function buildImage(target, signal, generate) {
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
      await generate(temp, dir);
      await verifyImage(temp, signal);
      const before = await fs.stat(temp, { bigint: true });
      signal?.throwIfAborted();
      await fs.rename(temp, target);
      const after = await fs.stat(target, { bigint: true });
      if (
        decoded.get(temp) === stampOf(before) &&
        before.ino === after.ino &&
        before.size === after.size &&
        before.mtimeNs === after.mtimeNs
      )
        remember(target, stampOf(after));
      return target;
    } finally {
      decoded.delete(temp);
      await fs.rm(temp, { force: true });
    }
  };
  if (signal) return build();
  const job = build().finally(() => pending.delete(target));
  pending.set(target, job);
  return job;
}

function cachedImage(target, args, signal) {
  return buildImage(target, signal, (temp, dir) =>
    imageCommand(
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
    ),
  );
}

function thumbnailImage(sourceFile, target, maxEdge = 640, signal) {
  const decoder = nativeDecoder();
  if (
    !decoder ||
    !/\.(?:jpe?g|png)$/i.test(sourceFile) ||
    !/\.(?:jpe?g|png)$/i.test(target)
  )
    return cachedImage(
      target,
      [
        "-i",
        sourceFile,
        "-vf",
        `scale='min(${maxEdge},iw)':'min(${maxEdge},ih)':force_original_aspect_ratio=decrease`,
      ],
      signal,
    );
  return buildImage(target, signal, async (temp) => {
    await verifyImage(sourceFile, signal);
    let image = decoder.createFromBuffer(
      await fs.readFile(sourceFile, { signal }),
    );
    if (image.isEmpty()) throw invalidImage();
    const { width, height } = image.getSize();
    if (Math.max(width, height) > maxEdge)
      image = image.resize({
        ...(width >= height ? { width: maxEdge } : { height: maxEdge }),
        quality: "good",
      });
    const bytes = /\.png$/i.test(target) ? image.toPNG() : image.toJPEG(90);
    await fs.writeFile(temp, bytes, { signal });
  });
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

module.exports = {
  verifyImage,
  cachedImage,
  videoPoster,
  thumbnailImage,
  jpegDimensions,
};
