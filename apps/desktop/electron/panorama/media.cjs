const {
  source,
  frameSource,
  projection,
} = require("../production/station-projection.cjs");
const gpuRenderer = require("./gpu-renderer.cjs");
const {
  videoLenses,
  panDuration,
  panYaw,
} = require("../production/shot-framing.mjs");
const { run } = require("./media-command.cjs");
const { openingStep, mediaEvidence } = require("../observability.cjs");
const {
  openingFormat,
  sourceRecipe,
  copyOpening,
} = require("./opening-source.cjs");
const fs = require("node:fs/promises");
const { linkOrCopy } = require("./cas-link.cjs");
const { createReadStream, existsSync } = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ensure, hash, sentences, motion, audioKey } = require("./domain.cjs");
const presentation = require("../production/presentation.cjs");
const {
  subtitles,
  openingSubtitles,
  escapeASS,
  assTime,
  buildClipAss,
  buildClipOverlayPlan,
  buildCoverOverlayPlan,
} = require("./overlay-spec.cjs");
const {
  inspectOpening,
  damageMessage,
  maxSeconds,
  tolerance,
} = require("./opening-integrity.cjs");
const ffmpeg = () => process.env.FFMPEG_PATH || "ffmpeg";
const ffprobe = () => process.env.FFPROBE_PATH || "ffprobe";
async function scriptImage(file, cwd, signal, scene, config = {}) {
  const panorama =
    scene && !scene.viewAsset && (scene.kind || "panorama") === "panorama";
  const yaw = config.cameraMode === "spatial" ? scene?.yaw : 0;
  const { vFov } = fieldOfView(576, 1024, true);
  if (panorama) {
    const src = scene.cubeFaces
      ? await frameSource(cwd, scene, signal)
      : { kind: "equirect", files: [path.resolve(cwd, file)] };
    try {
      const bytes = await gpuRenderer.renderFrame({
        source: src,
        width: 576,
        height: 1024,
        hFov: 75,
        vFov,
        yaw,
        quality: 0.82,
        signal,
      });
      if (bytes.length && bytes.length <= 512 * 1024)
        return bytes.toString("base64");
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof gpuRenderer.GpuFallbackError)) throw error;
    }
  }
  const jpeg = await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-i",
      file,
      "-frames:v",
      "1",
      "-vf",
      panorama
        ? coverProjection(576, 1024, 75, vFov, yaw)
        : "scale=1280:1280:force_original_aspect_ratio=decrease",
      "-c:v",
      "mjpeg",
      "-q:v",
      "8",
      "-f",
      "image2pipe",
      "pipe:1",
    ],
    cwd,
    signal,
    undefined,
    "buffer",
  );
  ensure(
    jpeg.length > 0 && jpeg.length <= 512 * 1024,
    "房源原图无法压缩到文案服务允许的大小",
  );
  return jpeg.toString("base64");
}
async function probe(file, cwd, signal, format) {
  return openingStep(
    "opening_probe",
    async () =>
      JSON.parse(
        await run(
          ffprobe(),
          [
            "-v",
            "error",
            ...(format ? ["-f", format] : []),
            "-show_streams",
            "-show_format",
            "-of",
            "json",
            file,
          ],
          cwd,
          signal,
        ),
      ),
    mediaEvidence,
  );
}
const maxPcmBytes = 0xffffffff - 36;
function isPureJsAudioEnabled(env = process.env) {
  return !/^(0|false|off|no)$/i.test(env.KEAGENT_PURE_JS_AUDIO?.trim());
}
function pcmWavHeader(size, sampleRate = 24000) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + size, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(size, 40);
  return header;
}
async function writePcmWav(file, pcm, signal) {
  ensure(
    Buffer.isBuffer(pcm) &&
      pcm.length >= 2 &&
      pcm.length % 2 === 0 &&
      pcm.length <= maxPcmBytes,
    "云端返回无效音频",
  );
  await fs.writeFile(file, [pcmWavHeader(pcm.length), pcm], { signal });
}
async function parseWavInfo(filePath, { readMonoPcm = false, signal } = {}) {
  let file;
  try {
    file = await fs.open(filePath, "r");
    const header = Buffer.alloc(16);
    const read = async (length, offset) =>
      (await file.read(header, 0, length, offset)).bytesRead === length;
    const id = (offset) => header.toString("latin1", offset, offset + 4);
    if (!(await read(12, 0)) || id(0) !== "RIFF" || id(8) !== "WAVE")
      return null;
    const end = 8 + header.readUInt32LE(4);
    if (end > (await file.stat()).size) return null;
    let format, data;
    for (let offset = 12; offset < end;) {
      if (offset + 8 > end || !(await read(8, offset))) return null;
      const chunk = id(0);
      const size = header.readUInt32LE(4);
      const payload = offset + 8;
      offset = payload + size + (size % 2);
      if (offset > end) return null;
      if (chunk === "fmt ") {
        if (format || size < 16 || !(await read(16, payload))) return null;
        const channels = header.readUInt16LE(2);
        const sampleRate = header.readUInt32LE(4);
        const byteRate = header.readUInt32LE(8);
        const blockAlign = header.readUInt16LE(12);
        const bitsPerSample = header.readUInt16LE(14);
        if (
          header.readUInt16LE(0) !== 1 ||
          channels < 1 ||
          channels > 8 ||
          sampleRate < 8000 ||
          sampleRate > 192000 ||
          ![8, 16, 24, 32].includes(bitsPerSample) ||
          blockAlign !== channels * (bitsPerSample / 8) ||
          byteRate !== sampleRate * blockAlign
        )
          return null;
        format = { sampleRate, channels, bitsPerSample, blockAlign, byteRate };
      } else if (chunk === "data") {
        if (data) return null;
        data = { dataOffset: payload, dataSize: size };
      }
    }
    if (!format || !data || data.dataSize % format.blockAlign) return null;
    const duration = data.dataSize / format.byteRate;
    const info = { ...format, ...data, duration };
    if (!readMonoPcm) return info;
    if (
      format.bitsPerSample !== 16 ||
      format.channels !== 1 ||
      duration <= 0 ||
      duration > 600
    )
      return null;
    const pcm = Buffer.allocUnsafe(data.dataSize);
    let offset = 0;
    while (offset < pcm.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(
        pcm,
        offset,
        pcm.length - offset,
        data.dataOffset + offset,
      );
      if (!bytesRead) return null;
      offset += bytesRead;
    }
    signal?.throwIfAborted();
    return { ...info, pcm };
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    await file?.close();
  }
}
async function duration(file, cwd, signal) {
  signal?.throwIfAborted();
  const wav = await parseWavInfo(
    path.isAbsolute(file) ? file : path.join(cwd, file),
  );
  signal?.throwIfAborted();
  if (wav) {
    ensure(wav.duration > 0 && wav.duration <= 600, "配音为空或超过10分钟");
    return wav.duration;
  }
  const info = await probe(file, cwd, signal);
  const value = Number(info.format.duration);
  ensure(
    info.streams.some((s) => s.codec_type === "audio") &&
      value > 0 &&
      value <= 600,
    "配音为空或超过10分钟",
  );
  return value;
}
// Earlier listing-frame jobs kept their approved first frame only in cover.jpg.
async function exportVideo(jobDir, output, listingFrame) {
  const source = path.join(jobDir, "final.mp4");
  if (
    !listingFrame ||
    (await probe(source, jobDir)).streams.some(
      (s) => s.disposition?.attached_pic,
    )
  ) {
    await fs.copyFile(source, output);
    return;
  }
  const temp = path.join(
    path.dirname(output),
    require("node:crypto").randomUUID() + ".part.mp4",
  );
  try {
    await run(
      ffmpeg(),
      [
        "-v",
        "error",
        "-i",
        source,
        "-i",
        "cover.jpg",
        "-map",
        "0:V:0",
        "-map",
        "0:a:0",
        "-map",
        "1:v:0",
        "-c",
        "copy",
        "-disposition:v:1",
        "attached_pic",
        "-movflags",
        "+faststart",
        temp,
      ],
      jobDir,
    );
    await fs.rename(temp, output);
  } finally {
    await fs.rm(temp, { force: true });
  }
}
function speechScriptPath() {
  if (process.resourcesPath) {
    const unpacked = path.join(
      process.resourcesPath,
      "media-tools",
      "speech.ps1",
    );
    if (existsSync(unpacked)) return unpacked;
  }
  return path.join(__dirname, "speech.ps1");
}
async function speech(input, cwd, signal) {
  const file = path.join(cwd, `speech-${hash(input)}.json`);
  await fs.writeFile(file, JSON.stringify(input));
  try {
    return await run(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-File",
        speechScriptPath(),
        "-InputPath",
        file,
      ],
      cwd,
      signal,
    );
  } finally {
    await fs.unlink(file).catch(() => {});
  }
}
async function capabilities(cwd) {
  await fs.mkdir(cwd, { recursive: true });
  const checks = await Promise.allSettled([
    run(ffmpeg(), ["-version"], cwd),
    run(ffprobe(), ["-version"], cwd),
    process.platform === "win32"
      ? speech({ list: true }, cwd)
      : Promise.resolve("[]"),
  ]);
  return {
    ffmpeg: checks[0].status === "fulfilled",
    ffprobe: checks[1].status === "fulfilled",
    voices:
      checks[2].status === "fulfilled"
        ? JSON.parse(checks[2].value.replace(/^\uFEFF/, ""))
        : [],
  };
}
async function exists(file) {
  return fs
    .stat(file)
    .then((s) => s.size > 44)
    .catch(() => false);
}
async function writeAudioAtomically(file, signal, write) {
  const temp = `${file}.${randomUUID()}.part.wav`;
  try {
    signal?.throwIfAborted();
    const result = await write(temp);
    signal?.throwIfAborted();
    await fs.rename(temp, file);
    return result;
  } finally {
    await fs.rm(temp, { force: true });
  }
}
function voiceGainFilter(gain) {
  return `volume=${gain}${gain > 1 ? ",alimiter=limit=0.98:level=0:latency=1" : ""}`;
}
async function concatAudio(files, output, cwd, signal) {
  ensure(
    files.every((f) => /^[a-z0-9-]+\.wav$/.test(f)),
    "音频缓存文件名无效",
  );
  if (await concatPcmWavs(files, output, cwd, signal)) return;
  const list = `${path.basename(output)}.ffconcat`;
  await fs.writeFile(
    path.join(cwd, list),
    files.map((f) => `file '${f}'`).join("\n"),
  );
  await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-y",
      "-f",
      "concat",
      "-safe",
      "1",
      "-i",
      list,
      "-c:a",
      "pcm_s16le",
      "-ar",
      "24000",
      "-ac",
      "1",
      output,
    ],
    cwd,
    signal,
  );
}
async function concatPcmWavs(files, output, cwd, signal) {
  const inputs = [];
  let total = 0;
  for (const name of files) {
    signal?.throwIfAborted();
    const file = path.resolve(cwd, name);
    const info = await parseWavInfo(file);
    if (
      info?.sampleRate !== 24000 ||
      info.bitsPerSample !== 16 ||
      info.channels !== 1
    )
      return false;
    inputs.push({ file, ...info });
    total += info.dataSize;
  }
  signal?.throwIfAborted();
  if (total > 0 && total <= maxPcmBytes) {
    async function* chunks() {
      yield pcmWavHeader(total);
      for (const { file, dataOffset, dataSize } of inputs) {
        if (!dataSize) continue;
        const stream = createReadStream(file, {
          start: dataOffset,
          end: dataOffset + dataSize - 1,
          signal,
        });
        yield* stream;
        ensure(stream.bytesRead === dataSize, "音频缓存文件不完整");
      }
    }
    await writeAudioAtomically(path.resolve(cwd, output), signal, (temp) =>
      fs.writeFile(temp, chunks(), { signal }),
    );
    return true;
  }
  return false;
}
function openingDuration(info) {
  const video = info?.streams?.find(
    (stream) =>
      stream.codec_type === "video" && !stream.disposition?.attached_pic,
  );
  if (!video) return NaN;
  return Number(video.duration) || Number(info.format?.duration);
}
function hdrVideo(info) {
  const v = info?.streams?.find(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  return v &&
    (["arib-std-b67", "smpte2084"].includes(v.color_transfer) ||
      [v.color_primaries, v.color_space].some((x) => x?.startsWith("bt2020")))
    ? v
    : undefined;
}
const hdrFilters = new Map();
async function openingColor(info, cwd, signal) {
  const v = hdrVideo(info);
  if (!v) return "";
  const bin = ffmpeg();
  let probe = hdrFilters.get(bin);
  if (!probe) {
    probe = run(
      bin,
      ["-hide_banner", "-filters"],
      cwd,
      AbortSignal.timeout(5000),
    )
      .then((out) => /\bzscale\s/.test(out) && /\btonemap\s/.test(out))
      .catch(() => {
        if (hdrFilters.get(bin) === probe) hdrFilters.delete(bin);
        return false;
      });
    hdrFilters.set(bin, probe);
  }
  const supported = await probe;
  signal?.throwIfAborted();
  if (!supported)
    return "scale=in_color_matrix=bt2020:out_color_matrix=bt709,format=yuv420p,";
  const transfer =
    v.color_transfer === "smpte2084"
      ? "smpte2084"
      : v.color_transfer === "arib-std-b67"
        ? "arib-std-b67"
        : "bt709";
  return `zscale=pin=bt2020:p=bt709:min=bt2020nc:m=gbr:tin=${transfer}:t=linear:npl=100,format=gbrpf32le,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=limited,format=yuv420p,`;
}
function compatibleIntro(info) {
  const video = info?.streams?.filter(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  const audio = info?.streams?.filter((s) => s.codec_type === "audio");
  return (
    video?.length === 1 &&
    !hdrVideo(info) &&
    video[0].codec_name === "h264" &&
    video[0].pix_fmt === "yuv420p" &&
    audio.length <= 1 &&
    audio.every((s) => s.codec_name === "aac") &&
    info.format?.format_name?.split(",").includes("mp4")
  );
}
async function verifyIntroFrame(file, cwd, signal) {
  const frame = await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-xerror",
      "-f",
      "mov",
      "-i",
      file,
      "-map",
      "0:V:0",
      "-frames:v",
      "1",
      "-vf",
      "scale=2:2",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    cwd,
    signal,
    undefined,
    "buffer",
  );
  ensure(frame.length === 12, "开场视频无法解出有效画面");
}
async function cropIntro(
  file,
  seconds,
  cwd,
  signal,
  format = "mov",
  options = {},
) {
  // With fractional frame rates, keeping the final frame can push a requested
  // 30 s cut to 30.03 s (or round a 2 s cut down). Align these boundaries.
  const alignFrames =
    options.holdFrame ||
    seconds >= maxSeconds - tolerance ||
    (seconds != null && seconds <= 2 + tolerance);
  const color = await openingColor(options.info, cwd, signal);
  await openingStep("opening_transcode", () =>
    run(
      ffmpeg(),
      [
        "-v",
        "error",
        ...(options.recover ? ["-fflags", "+discardcorrupt"] : ["-xerror"]),
        "-f",
        format,
        "-i",
        file,
        ...(seconds == null ? [] : ["-t", String(seconds)]),
        "-map",
        "0:V:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "-1",
        "-vf",
        color +
          (options.videoEnd ? `trim=duration=${options.videoEnd},` : "") +
          "pad=ceil(iw/2)*2:ceil(ih/2)*2" +
          (alignFrames ? ",fps=30" : "") +
          (options.holdFrame ? ",tpad=stop_mode=clone:stop=-1" : ""),
        ...(color
          ? [
              "-color_primaries",
              "bt709",
              "-color_trc",
              "bt709",
              "-colorspace",
              "bt709",
            ]
          : []),
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "18",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        options.output || "intro.mp4",
      ],
      cwd,
      signal,
    ),
  );
}
async function readOpening(file, signal, format = "mov", seconds) {
  const info = await probe(file, path.dirname(file), signal, format).catch(
    () => {
      signal.throwIfAborted();
      throw Error("开场视频无法读取，请重新选择完整原片");
    },
  );
  const scan = await inspectOpening(file, info, signal, format, seconds);
  return { info, ...scan };
}

function checkedOpeningDuration(check, expected) {
  if (check.issue?.kind === "damaged")
    throw Object.assign(Error(damageMessage(check.issue.usable)), {
      code: "opening_damaged",
    });
  const duration = check.container;
  if (!compatibleIntro(check.info))
    throw Object.assign(Error("开场视频的编码格式不兼容"), {
      code: "unsupported_source",
    });
  const validTiming =
    !check.issue &&
    duration >= 2 &&
    duration <= maxSeconds &&
    Math.abs(check.video - duration) <= tolerance &&
    (expected === undefined || Math.abs(duration - expected) <= tolerance);
  if (!validTiming)
    throw Object.assign(Error("开场视频的可播放时长校验失败，请选择完整原片"), {
      code: "opening_duration_mismatch",
    });
  return duration;
}

function validatePreparedOpening(file, signal, expected) {
  return openingStep("opening_validate", async () =>
    checkedOpeningDuration(await readOpening(file, signal), expected),
  );
}

async function prepareOpening(file, scratch, signal, seconds) {
  const ext = path.extname(file).toLowerCase();
  const format = ext === ".mkv" ? "matroska" : "mov";
  const check = await readOpening(file, signal, format, seconds);
  const { issue } = check;
  if (issue?.kind === "damaged" && issue.usable < 2)
    throw Error(damageMessage(issue.usable));
  if (seconds !== undefined && issue?.kind !== "damaged")
    ensure(
      Math.max(check.video, check.audio) + 0.05 >= seconds,
      "截取时长超过原视频长度",
    );
  ensure(
    check.video <= maxSeconds + 0.001,
    "开场最长 30 秒，较长的视频请使用「从视频截取开头」",
  );
  let trimmed;
  if (issue?.kind === "tail" && issue.video >= 2) {
    await cropIntro(file, issue.video, scratch, signal, format, {
      info: check.info,
      output: "trimmed.mp4",
      recover: seconds !== undefined,
    });
    const video = path.join(scratch, "trimmed.mp4");
    trimmed = {
      file: video,
      duration: await validatePreparedOpening(video, signal, issue.video),
    };
    if (!issue.canKeep)
      return { ...trimmed, trimmed, issue, videoEnd: issue.video };
  }
  if (issue?.kind === "tail" && !issue.canKeep)
    throw Error(
      "画面不足 2 秒，原声超过 30 秒，请使用「从视频截取开头」选择所需时长",
    );
  const target =
    issue?.kind === "damaged"
      ? issue.usable
      : issue?.kind === "tail"
        ? Math.min(maxSeconds, issue.audio)
        : (seconds ?? Math.min(maxSeconds, Math.max(check.video, check.audio)));
  ensure(target >= 2, "开场需为 2–30 秒，请选择更长的片段");
  if (
    !issue &&
    seconds === undefined &&
    ext === ".mp4" &&
    compatibleIntro(check.info) &&
    check.container >= 2 &&
    check.container <= maxSeconds &&
    Math.abs(check.video - check.container) <= tolerance
  )
    return { file, duration: checkedOpeningDuration(check) };
  await cropIntro(file, target, scratch, signal, format, {
    info: check.info,
    holdFrame: issue?.kind === "tail",
    recover: issue?.kind === "damaged" || seconds !== undefined,
  });
  const prepared = path.join(scratch, "intro.mp4");
  const duration = await validatePreparedOpening(prepared, signal, target);
  return {
    file: prepared,
    duration,
    issue,
    trimmed,
    videoEnd: Math.min(check.video, target),
  };
}

// A cloud restore or external replacement at the same path invalidates the old verdict.
const inspectedIntros = new Map();
async function storedOpening(file) {
  const stat = await fs.stat(file);
  const stamp = [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join("/");
  const cached = inspectedIntros.get(file);
  if (cached?.stamp === stamp) return cached.check;
  const check = (async () => {
    const signal = AbortSignal.timeout(120000);
    const format = await openingFormat(file);
    const info = await probe(file, path.dirname(file), signal, format);
    const master = await sourceRecipe(file, info);
    if (master)
      return {
        info,
        format,
        master,
        container: master.duration,
        video: master.videoEnd,
      };
    return {
      info,
      format,
      ...(await inspectOpening(file, info, signal, format)),
    };
  })();
  inspectedIntros.set(file, { stamp, check });
  try {
    return await check;
  } catch (e) {
    if (inspectedIntros.get(file)?.check === check)
      inspectedIntros.delete(file);
    throw e;
  }
}

// Keep historical content hashes and the duration used by existing productions.
const pendingIntros = new Map();
async function playableIntro(file) {
  const check = await storedOpening(file);
  if (check.issue?.kind === "damaged")
    throw Error(damageMessage(check.issue.usable));
  if (
    !check.master &&
    !check.issue &&
    compatibleIntro(check.info) &&
    check.container <= maxSeconds &&
    Math.abs(check.container - check.video) <= tolerance
  ) {
    checkedOpeningDuration(check);
    return file;
  }
  if (pendingIntros.has(file)) return pendingIntros.get(file);
  const operation = (async () => {
    const folder = path.join(
      path.dirname(path.dirname(file)),
      "cache",
      hdrVideo(check.info) ? "opening-video-hdr-v3" : "opening-video-v2",
    );
    const target = path.join(folder, path.basename(file));
    const duration =
      check.master?.duration ?? Math.min(check.video, maxSeconds);
    ensure(duration >= 2, "开场画面不足 2 秒，请重新选择视频");
    if (await exists(target)) {
      try {
        checkedOpeningDuration(await storedOpening(target), duration);
        return target;
      } catch {
        /* Rebuild a damaged local derivative from its source. */
      }
    }
    const signal = AbortSignal.timeout(120000);
    await fs.mkdir(folder, { recursive: true });
    const scratch = await fs.mkdtemp(path.join(folder, "convert-"));
    try {
      await cropIntro(file, duration, scratch, signal, check.format, {
        info: check.info,
        videoEnd: check.master?.videoEnd,
        holdFrame: check.master && check.master.videoEnd < duration - 0.001,
        recover: check.master?.edited,
      });
      const converted = path.join(scratch, "intro.mp4");
      await validatePreparedOpening(converted, signal, duration);
      await fs.rename(converted, target);
      return target;
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  })();
  pendingIntros.set(file, operation);
  try {
    return await operation;
  } finally {
    pendingIntros.delete(file);
  }
}
async function openingAudio(file, id, cwd, signal) {
  const info = await probe(file, cwd, signal, "mov");
  const duration = Number(info.format?.duration) || openingDuration(info);
  ensure(duration >= 2 && duration <= 30, "本机开场视频的画面或时长无效");
  const audio = `opening-${id}.wav`;
  const target = path.join(cwd, audio);
  if (!(await exists(target))) {
    const temp =
      target + "." + require("node:crypto").randomUUID() + ".part.wav";
    const hasAudio = info.streams.some(
      (stream) => stream.codec_type === "audio",
    );
    try {
      await run(
        ffmpeg(),
        [
          "-v",
          "error",
          "-y",
          ...(hasAudio
            ? ["-f", "mov", "-i", file]
            : ["-f", "lavfi", "-i", "anullsrc=r=24000:cl=mono"]),
          "-map",
          "0:a:0",
          "-af",
          "aresample=24000:async=1:first_pts=0,apad",
          "-ac",
          "1",
          "-c:a",
          "pcm_s16le",
          "-t",
          String(duration),
          temp,
        ],
        cwd,
        signal,
      );
      signal.throwIfAborted();
      await fs.rename(temp, target);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  return { duration, audio };
}
function readMonoPcm(file, cwd, signal) {
  signal?.throwIfAborted();
  if (!isPureJsAudioEnabled()) return null;
  return parseWavInfo(path.resolve(cwd, file), { readMonoPcm: true, signal });
}

function detectPcmSilences(
  pcmBytes,
  sampleRate,
  thresholdDb,
  minDetectSec,
  { padSec = 0 } = {},
) {
  return scanPcmSilences(
    pcmBytes,
    sampleRate,
    [thresholdDb],
    minDetectSec,
    padSec,
  )[0];
}

function scanPcmSilences(
  pcmBytes,
  sampleRate,
  thresholds,
  minDetectSec,
  padSec,
) {
  // silencedetect quantizes its amplitude threshold to s16, then compares strictly.
  const detectors = thresholds.map((db) => ({
    limit: Math.trunc(32767 * 10 ** (db / 20)),
    start: 0,
    silences: [],
  }));
  const samples = pcmBytes.length / 2;
  // FFmpeg parses duration options in whole microseconds before rescaling to frames.
  const frames = (seconds) =>
    Math.round((Math.trunc(seconds * 1e6) * sampleRate) / 1e6);
  const minimum = Math.max(1, frames(minDetectSec));
  function finish({ start, silences }, end) {
    if (end - start >= minimum)
      silences.push({ start: start / sampleRate, end: end / sampleRate });
  }
  for (let i = 0; i < samples; i++) {
    const magnitude = Math.abs(pcmBytes.readInt16LE(i * 2));
    for (const detector of detectors) {
      if (magnitude < detector.limit) continue;
      if (i > detector.start) finish(detector, i);
      detector.start = i + 1;
    }
  }
  // Account for apad's zero samples without allocating or scanning them.
  return detectors.map((detector) => {
    finish(detector, samples + (detector.limit > 0 ? frames(padSec) : 0));
    return detector.silences;
  });
}

function metadataSilences(data, eof) {
  const silences = [];
  let start;
  for (const [, mark, value] of data.matchAll(
    /lavfi\.silence_(start|end)=([\d.]+)/g,
  )) {
    if (mark === "start") start = Number(value);
    else if (start !== undefined) {
      silences.push({ start, end: Number(value) });
      start = undefined;
    }
  }
  if (start !== undefined && eof !== undefined)
    silences.push({ start, end: eof });
  return silences;
}

function speechGaps(length, detected, gap) {
  const silences = [];
  for (const { start, end: detectedEnd } of detected) {
    const end = Math.min(length, detectedEnd);
    if (
      end > start &&
      (start < 0.001 || end >= length - 0.001 || end - start >= gap)
    )
      silences.push({ start, end });
  }
  return {
    duration: length,
    silences,
    voicedSeconds: Math.max(
      0,
      length - silences.reduce((s, g) => s + g.end - g.start, 0),
    ),
  };
}

function pcmSpeechTiming(wav, detected, gap) {
  // endGap historically compares printed FFmpeg timestamps to the exact WAV
  // duration. Its rounding matters for exact-length gaps and sub-sample EOF gaps.
  const printed = (t) => Number(t < 1 ? t.toPrecision(6) : t.toFixed(6));
  return speechGaps(
    wav.duration,
    detected.map(({ start, end }) => ({
      start: printed(start),
      end: printed(end),
    })),
    gap,
  );
}
async function speechTiming(file, cwd, signal, threshold = -30, gap = 0.25) {
  const wav = await readMonoPcm(file, cwd, signal);
  if (wav) {
    const detected = detectPcmSilences(
      wav.pcm,
      wav.sampleRate,
      threshold,
      0.05,
      { padSec: 0.35 },
    );
    return pcmSpeechTiming(wav, detected, gap);
  }
  return ffmpegSpeechTiming(file, cwd, signal, threshold, gap);
}
async function ffmpegSpeechTiming(file, cwd, signal, threshold, gap) {
  const length = await duration(file, cwd, signal);
  const data = await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-i",
      file,
      "-af",
      `apad=pad_dur=0.35,silencedetect=n=${threshold}dB:d=0.05,ametadata=mode=print:file=-,atrim=end=${length + 0.35}`,
      "-f",
      "null",
      "-",
    ],
    cwd,
    signal,
  );
  return speechGaps(length, metadataSilences(data, length), gap);
}

async function trimBreaths(
  input,
  output,
  cwd,
  signal,
  { immutable = false } = {},
) {
  // Only cut the quiet core. A low-energy consonant below -32 dB must survive.
  const wav = await readMonoPcm(input, cwd, signal);
  let timing, quiet;
  if (wav) {
    const [coarse, core] = scanPcmSilences(
      wav.pcm,
      wav.sampleRate,
      [-32, -46],
      0.05,
      0.35,
    );
    timing = pcmSpeechTiming(wav, coarse, 0.24);
    quiet = pcmSpeechTiming(wav, core, 0.05);
  } else {
    [timing, quiet] = await Promise.all([
      ffmpegSpeechTiming(input, cwd, signal, -32, 0.24),
      ffmpegSpeechTiming(input, cwd, signal, -46, 0.05),
    ]);
  }
  const pieces = [];
  let from = 0;
  for (const g of quiet.silences) {
    if (
      !timing.voicedSeconds ||
      !timing.silences.some(
        (gap) => g.start >= gap.start - 0.001 && g.end <= gap.end + 0.001,
      )
    )
      continue;
    const head = g.start < 0.001,
      tail = g.end >= timing.duration - 0.001;
    if (!head && !tail && g.end - g.start < 0.24) continue;
    const left = head ? 0 : g.start + (tail ? 0.12 : 0.07);
    const right = tail ? timing.duration : g.end - (head ? 0.03 : 0.07);
    if (right <= left) continue;
    if (left > from) pieces.push([from, left]);
    from = right;
  }
  if (from === 0) {
    await writeAudioAtomically(path.resolve(cwd, output), signal, (temp) =>
      linkOrCopy(path.resolve(cwd, input), temp, { immutable }),
    );
    return timing.duration;
  }
  if (from < timing.duration) pieces.push([from, timing.duration]);
  if (wav) {
    const fadeSamples = Math.round(0.003 * wav.sampleRate);
    const slices = pieces.map(([start, end]) => {
      const first = Math.round(start * wav.sampleRate);
      const last = Math.round(end * wav.sampleRate);
      const slice = wav.pcm.subarray(first * 2, last * 2);
      const frames = last - first;
      for (let i = 0; i < Math.min(frames, fadeSamples); i++) {
        if (start > 0)
          slice.writeInt16LE(
            Math.trunc((slice.readInt16LE(2 * i) * i) / fadeSamples),
            2 * i,
          );
        if (end < wav.duration) {
          const offset = 2 * (frames - 1 - i);
          slice.writeInt16LE(
            Math.trunc((slice.readInt16LE(offset) * (i + 1)) / fadeSamples),
            offset,
          );
        }
      }
      return slice;
    });
    const size = slices.reduce((sum, slice) => sum + slice.length, 0);
    ensure(size > 0, "配音为空或超过10分钟");
    await writeAudioAtomically(path.resolve(cwd, output), signal, (temp) =>
      fs.writeFile(temp, [pcmWavHeader(size, wav.sampleRate), ...slices], {
        signal,
      }),
    );
    return size / wav.byteRate;
  }
  const filters = pieces.map(([start, end], i) => {
    const fadeIn = start > 0 ? ",afade=t=in:d=0.003" : "";
    const fadeOut =
      end < timing.duration
        ? `,afade=t=out:st=${Math.max(0, end - start - 0.003)}:d=0.003`
        : "";
    return `[0:a]atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS${fadeIn}${fadeOut}[p${i}]`;
  });
  filters.push(
    pieces.map((_, i) => `[p${i}]`).join("") +
      `concat=n=${pieces.length}:v=0:a=1[out]`,
  );
  await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-y",
      "-i",
      input,
      "-filter_complex",
      filters.join(";"),
      "-map",
      "[out]",
      output,
    ],
    cwd,
    signal,
  );
  return duration(output, cwd, signal);
}
// Drain all writers before the caller removes its staging directory.
async function mapAudio(items, signal, task, limit = 4) {
  const controller = new AbortController();
  const batch = signal
    ? AbortSignal.any([signal, controller.signal])
    : controller.signal;
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    try {
      while (!batch.aborted && next < items.length) {
        const i = next++;
        results[i] = await task(items[i], i, batch);
      }
    } catch (error) {
      controller.abort(error);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(items.length, limit) }, worker),
  );
  batch.throwIfAborted();
  return results;
}
const paceFlights = new Map();
async function synthesize(segment, c, cwd, signal, remote, billingContext) {
  if (!c.pace)
    return synthesizeRaw(segment, c, cwd, signal, remote, billingContext);
  const slot = path.join(cwd, audioKey(segment, c));
  // Recheck the durable manifest after a concurrent writer finishes, even if it was cancelled.
  while (paceFlights.has(slot)) {
    await paceFlights.get(slot).catch(() => {});
    signal.throwIfAborted();
  }
  const flight = synthesizePaced(
    segment,
    c,
    cwd,
    signal,
    remote,
    billingContext,
  ).finally(() => paceFlights.delete(slot));
  paceFlights.set(slot, flight);
  return flight;
}
async function synthesizePaced(
  segment,
  c,
  cwd,
  signal,
  remote,
  billingContext,
) {
  const key = audioKey(segment, c),
    audio = `segment-${key}.wav`,
    manifest = path.join(cwd, `segment-${key}.json`);
  if (await exists(path.join(cwd, audio))) {
    const cached = await fs.readFile(manifest, "utf8").catch((e) => {
      if (e.code !== "ENOENT") throw e;
    });
    if (cached) return { ...segment, ...JSON.parse(cached) };
  }
  // Stage the wave and timings together. Concurrent preview/render callers may share this cache.
  const stage = await fs.mkdtemp(path.join(cwd, "pace-"));
  try {
    const rawDir = path.join(
      cwd,
      "native-" +
        hash([
          segment.text,
          segment.kind,
          c.voice,
          c.pace.speaker,
          c.rate,
          c.language,
          c.ttsProvider,
        ]),
    );
    await fs.mkdir(rawDir, { recursive: true });
    const slot = rawDir;
    while (paceFlights.has(slot)) {
      await paceFlights.get(slot).catch(() => {});
      signal.throwIfAborted();
    }
    const rawConfig = { ...c, pace: undefined };
    const nativeFlight = synthesizeRaw(
      segment,
      rawConfig,
      rawDir,
      signal,
      remote,
      billingContext,
    ).finally(() => paceFlights.delete(slot));
    paceFlights.set(slot, nativeFlight);
    const native = await nativeFlight;
    for (const name of new Set(native.captions.map((cue) => cue.file)))
      await linkOrCopy(path.join(rawDir, name), path.join(stage, name));
    const lengths = await mapAudio(native.captions, signal, (cue, i, batch) =>
      trimBreaths(cue.file, `breath-${i}.wav`, stage, batch, {
        immutable: true,
      }),
    );
    const trimmed = lengths.reduce((sum, length) => sum + length, 0);
    const {
      residualTempo,
      speechCharacters,
    } = require("../production/opening-rate.mjs");
    const tempo = residualTempo(
      speechCharacters(segment.text) / trimmed,
      c.pace.targetCps,
    );
    let seconds = 0;
    const files = [],
      captions = [];
    const adjusted = await mapAudio(
      lengths,
      signal,
      async (length, i, batch) => {
        const input = `breath-${i}.wav`;
        if (tempo === 1) return { name: input, length };
        const name = `adjusted-${i}.wav`;
        await run(
          ffmpeg(),
          ["-v", "error", "-y", "-i", input, "-af", `atempo=${tempo}`, name],
          stage,
          batch,
        );
        return { name, length: await duration(name, stage, batch) };
      },
    );
    for (const [i, { name, length }] of adjusted.entries()) {
      const start = seconds;
      seconds += length;
      captions.push({ text: native.captions[i].text, start, end: seconds });
      files.push(name);
    }
    await concatAudio(files, "paced.wav", stage, signal);
    const total = await duration("paced.wav", stage, signal);
    captions.at(-1).end = total;
    const meta = {
      audio,
      audioKey: key,
      duration: total,
      captions,
      paceMetrics: {
        nativeSeconds: native.duration,
        trimmedSeconds: trimmed,
        tempo,
      },
    };
    await fs.writeFile(path.join(stage, "meta.json"), JSON.stringify(meta));
    signal.throwIfAborted();
    await fs.rename(path.join(stage, "paced.wav"), path.join(cwd, audio));
    await fs.rename(path.join(stage, "meta.json"), manifest);
    return { ...segment, ...meta };
  } finally {
    await fs.rm(stage, { recursive: true, force: true });
  }
}
async function synthesizeRaw(segment, c, cwd, signal, remote, billingContext) {
  const key = audioKey(segment, c);
  const parts = sentences(segment.text, segment.kind === "narration");
  ensure(parts.length, "文案没有可朗读的内容");
  function sentenceLength({ part, file, cached }, batch) {
    if (cached) return duration(file, cwd, batch);
    return writeAudioAtomically(file, batch, async (temp) => {
      if (c.ttsProvider === "system") {
        ensure(
          process.platform === "win32",
          "当前系统不支持 Windows 配音，请选择百炼配音",
        );
        await speech(
          {
            text: part,
            voice: c.voice,
            rate: Math.round(Math.log2(c.rate) * 5),
            output: temp,
          },
          cwd,
          batch,
        );
      } else {
        ensure(remote, "未连接云端配音服务");
        const response = await remote(
          "tts",
          {
            ...(billingContext ? { billingContext } : {}),
            text: part,
            voice: c.voice,
            rate: c.rate,
            language: c.language,
            kind: c.ttsProvider === "personal" ? "personal" : "builtin",
          },
          batch,
        );
        ensure(
          typeof response?.pcm === "string" &&
            response.pcm.length > 0 &&
            response.pcm.length < 16000000,
          "云端返回无效音频",
        );
        await writePcmWav(temp, Buffer.from(response.pcm, "base64"), batch);
      }
      return duration(temp, cwd, batch);
    });
  }
  const names = parts.map((text) => `audio-${audioKey({ text }, c)}.wav`);
  // Schedule each cache file once so repeated cues never occupy extra workers.
  const sentencesByFile = new Map(names.map((name, i) => [name, parts[i]]));
  // Finish cache checks before dispatch so stat completion cannot reorder TTS calls.
  signal?.throwIfAborted();
  const uniqueSentences = await Promise.all(
    [...sentencesByFile].map(async ([name, part]) => {
      const file = path.resolve(cwd, name);
      return { name, part, file, cached: await exists(file) };
    }),
  );
  signal?.throwIfAborted();
  const lengths = new Map(
    await mapAudio(
      uniqueSentences,
      signal,
      async (sentence, _, batch) => [
        sentence.name,
        await sentenceLength(sentence, batch),
      ],
      1,
    ),
  );
  let seconds = 0;
  const captions = names.map((file, i) => {
    const start = seconds;
    seconds += lengths.get(file);
    return { text: parts[i], start, end: seconds, file };
  });
  const audio = `segment-${key}.wav`;
  if (!(await exists(path.join(cwd, audio))))
    await concatAudio(
      captions.map((s) => s.file),
      audio,
      cwd,
      signal,
    );
  signal?.throwIfAborted();
  return { ...segment, audio, audioKey: key, duration: seconds, captions };
}

async function joinTransition(opening, narration, out, cwd, signal) {
  const inputs = [opening.audio, narration.audio].map((file) =>
    path.resolve(cwd, file),
  );
  for (const file of inputs) {
    const relative = path.relative(cwd, file);
    ensure(
      relative &&
        !path.isAbsolute(relative) &&
        relative !== ".." &&
        !relative.startsWith(".." + path.sep),
      "音频缓存文件名无效",
    );
  }
  if (isPureJsAudioEnabled() && (await concatPcmWavs(inputs, out, cwd, signal)))
    return;
  await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-y",
      "-i",
      inputs[0],
      "-i",
      inputs[1],
      "-filter_complex",
      "[0:a]asetpts=N/SR/TB[a];[1:a]asetpts=N/SR/TB[b];[a][b]concat=n=2:v=0:a=1[out]",
      "-map",
      "[out]",
      "-c:a",
      "pcm_s16le",
      out,
    ],
    cwd,
    signal,
  );
}
async function shortTourCaptions(narration, cwd, signal) {
  const captions = presentation.shortCaptions(narration.captions);
  if (captions.length === narration.captions.length) return captions;

  try {
    const wav = await readMonoPcm(narration.audio, cwd, signal);
    if (wav)
      return presentation.shortCaptions(
        narration.captions,
        detectPcmSilences(wav.pcm, wav.sampleRate, -35, 0.08),
      );
    const metadata = await run(
      ffmpeg(),
      [
        "-v",
        "error",
        "-i",
        narration.audio,
        "-af",
        "silencedetect=n=-35dB:d=0.08,ametadata=mode=print:file=-",
        "-f",
        "null",
        "-",
      ],
      cwd,
      signal,
    );
    return presentation.shortCaptions(
      narration.captions,
      metadataSilences(metadata),
    );
  } catch {
    signal?.throwIfAborted();
    // The existing audio timing is still usable if pause detection is unavailable.
    return captions;
  }
}

// The panorama clock advances across narration segments and restarts on each image.
function panoramaShots(scenes, audio, config, matchScenes = false) {
  const shotDuration = panDuration(config.speed);
  const { sweep } = videoLenses[config.aspectRatio || "9:16"];
  const angularSpeed = sweep / shotDuration;
  ensure(
    scenes.length && Number.isFinite(shotDuration) && shotDuration > 0,
    "全景运镜参数无效",
  );
  const shots = [];
  let elapsed = 0;
  let visit = 0;
  for (const segment of audio) {
    if (
      segment.kind === "opening" &&
      (config.openingVideo || config.openingClip)
    ) {
      shots.push(segment);
      continue;
    }
    const end = elapsed + segment.duration;
    for (let start = elapsed; start < end;) {
      const cut = (visit + 1) * shotDuration;
      const stop = Math.min(end, cut);
      const offset = start - elapsed;
      const duration = stop - start;
      const scene = matchScenes
        ? scenes.find((s) => s.id === segment.sceneId)
        : scenes[visit % scenes.length];
      ensure(scene, "文案段落关联的镜头不存在");
      const panStart = (start - visit * shotDuration) / shotDuration;
      const direction = scene.direction ?? 1;
      const startYaw = panYaw(scene.yaw, sweep, direction, panStart);
      shots.push({
        ...segment,
        sceneId: scene.id,
        duration,
        panStart,
        camera: {
          ...motion(startYaw, duration, {
            speed: angularSpeed,
            maxSweep: sweep,
            direction,
          }),
          angularSpeed,
          pitch: scene.pitch ?? 0,
        },
        captions: segment.captions
          .filter((cue) => cue.start < offset + duration && cue.end > offset)
          .map((cue) => ({
            text: cue.text,
            start: Math.max(0, cue.start - offset),
            end: Math.min(duration, cue.end - offset),
          })),
      });
      start = stop;
      if (stop === cut) visit++;
    }
    elapsed = end;
  }
  return shots;
}
const wrapYaw = (angle) => ((((angle + 180) % 360) + 360) % 360) - 180;
function cameraCommands(camera, frames, fps, speed) {
  return (
    Array.from({ length: Math.max(1, frames - 1) }, (_, i) => {
      const t = (i + 1) / fps;
      // Schedule between frames so microsecond rounding cannot delay this update.
      const trigger = (i + 0.5) / fps;
      // FFmpeg rejects out-of-range yaw commands, even during a continuous turn.
      const angle = wrapYaw(
        camera.start +
          Math.min(t * speed, Math.abs(camera.sweep)) * Math.sign(camera.sweep),
      );
      return `${trigger.toFixed(6)} v360@camera yaw ${angle.toFixed(6)};`;
    }).join("\n") + "\n"
  );
}
function shotsForJob(job, audio) {
  const spatial = job.config.cameraMode === "spatial";
  const whole = audio.some((segment) => segment.kind === "narration");
  if (spatial && !whole) return audio;
  return panoramaShots(
    job.scenes,
    audio,
    job.config,
    !!job.templateSnapshot?.parts && !whole,
  );
}
function spatialRuns(job, audio, hasOpeningVideo) {
  if (audio.some((segment) => segment.kind === "narration"))
    audio = shotsForJob(job, audio);
  const fps = job.config.design === "short-tour" ? 30 : 25;
  const runs = [];
  let elapsed = 0;
  let frame = 0;
  let current;
  for (const [index, segment] of audio.entries()) {
    const nextFrame = Math.round((elapsed + segment.duration) * fps);
    const frames = nextFrame - frame;
    if (frames <= 0) {
      elapsed += segment.duration;
      continue;
    }
    if (hasOpeningVideo && segment.kind === "opening") current = undefined;
    else {
      const scene = job.scenes.find((s) => s.id === segment.sceneId);
      ensure(scene?.spatial, "镜头缺少 VR 空间与拍摄点信息");
      if (!current || current.scene.id !== scene.id) {
        current = { scene, frames: 0, fps, duration: 0, segments: [] };
        runs.push(current);
      }
      current.segments.push({ index, offsetFrames: current.frames, frames });
      current.frames += frames;
      current.duration += segment.duration;
    }
    frame = nextFrame;
    elapsed += segment.duration;
  }
  return runs;
}
function fieldOfView(width, height, shortTour) {
  const hFov = width < height ? (shortTour ? 75 : 70) : 100;
  const vFov =
    shortTour && width < height
      ? (2 *
          Math.atan((Math.tan((hFov * Math.PI) / 360) * height) / width) *
          180) /
        Math.PI
      : width < height
        ? 103
        : 62;
  return { hFov, vFov };
}
function coverProjection(width, height, hFov, vFov, yaw) {
  return `v360=input=e:output=flat:w=${width}:h=${height}:h_fov=${hFov}:v_fov=${vFov}:yaw=${yaw}`;
}
async function previewCoverImage(
  ownerDir,
  scene,
  portrait,
  shortTour,
  cancellation,
) {
  const timeout = AbortSignal.timeout(12000);
  const signal = cancellation
    ? AbortSignal.any([timeout, cancellation])
    : timeout;
  const [w, h] = portrait ? [360, 640] : [640, 360];
  const { hFov } = videoLenses[portrait ? "9:16" : "16:9"];
  const resolved = await frameSource(ownerDir, scene, signal);
  try {
    const bytes = await gpuRenderer.renderFrame({
      source: resolved,
      width: w,
      height: h,
      hFov,
      yaw: scene.yaw,
      pitch: scene.pitch ?? 0,
      signal,
      // Leave part of the cover deadline for FFmpeg if the GPU hangs.
      timeoutMs: 8000,
    });
    return "data:image/jpeg;base64," + bytes.toString("base64");
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof gpuRenderer.GpuFallbackError)) throw error;
  }
  const src = await source(ownerDir, scene, 1024, signal, resolved);
  const jpeg = await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-i",
      src.file,
      "-vf",
      projection(src.input, w, h, hFov, scene.yaw, scene.pitch ?? 0),
      "-frames:v",
      "1",
      "-f",
      "image2pipe",
      "-c:v",
      "mjpeg",
      "pipe:1",
    ],
    ownerDir,
    signal,
    undefined,
    "buffer",
  );
  return "data:image/jpeg;base64," + jpeg.toString("base64");
}
function narrationFilters(audio, shortTour, voiceGain) {
  return audio.map((segment, i) => {
    const chain = [];
    if (shortTour)
      chain.push("loudnorm=I=-16:TP=-1.5:LRA=11", "aresample=24000");
    if (voiceGain !== 1 && segment.kind !== "opening")
      chain.push(voiceGainFilter(voiceGain));
    if (shortTour) chain.push("apad", `atrim=duration=${segment.duration}`);
    return `[${i}:a]${chain.join(",") || "anull"}[a${i}]`;
  });
}

function musicMixFilter(
  music,
  voice,
  track,
  shortTour,
  musicOffset,
  musicDuration,
  audioContinues = false,
  previewStems = false,
) {
  const fade = Math.min(shortTour ? 0.5 : 0.4, musicDuration / 2);
  const speechBus = track.ducking ? "narrator" : "voice";
  const musicBus = track.ducking ? "bed" : "music";
  return (
    [
      `[${music}]aformat=sample_rates=48000:channel_layouts=stereo,atrim=duration=${musicDuration}`,
      `afade=t=in:d=${fade}`,
      ...(audioContinues
        ? []
        : [`afade=t=out:st=${musicDuration - fade}:d=${fade}`]),
      shortTour
        ? `volume='${track.volume / 100}*${musicOffset ? `(0.35+0.65*clip((t-${musicOffset})/0.5,0,1))` : 1}':eval=frame[music]`
        : `volume=${track.volume / 100},adelay=${Math.round(musicOffset * 1000)}:all=1[music]`,
    ].join(",") +
    `;[${voice}]aformat=sample_rates=48000:channel_layouts=stereo[voice];` +
    (track.ducking
      ? "[voice]asplit=2[narrator][key];[music][key]sidechaincompress=threshold=0.025:ratio=8:attack=20:release=450[bed];"
      : "") +
    (previewStems
      ? previewSpeechChannels(speechBus, musicOffset, true) +
        `[speech_stems];[${musicBus}]pan=5.1|c4=c0|c5=c1[music_stems];` +
        "[speech_stems][music_stems]amix=inputs=2:duration=first:normalize=0[final_audio]"
      : `[${speechBus}][${musicBus}]amix=inputs=2:duration=first:normalize=0,alimiter=limit=1:level=0:latency=1[final_audio]`)
  );
}

// Three stereo pairs share one sample clock (original, AI narration, music).
function previewSpeechChannels(source, openingSeconds, stereo) {
  const opening = `lt(n,${Math.round(openingSeconds * 48000)})`;
  const left = "val(0)",
    right = stereo ? "val(1)" : left;
  const channels = [
    `if(${opening},${left},0)`,
    `if(${opening},${right},0)`,
    `if(${opening},0,${left})`,
    `if(${opening},0,${right})`,
    "0", "0",
  ];
  return `[${source}]aeval=exprs='${channels.join("|")}':c=5.1`;
}

async function mixTransitionPreview(
  opening,
  narration,
  config,
  musicFile,
  out,
  cwd,
  signal,
  audioContinues = false,
  previewStems = false,
) {
  const segments = opening
    ? [{ ...opening, kind: "opening" }, narration]
    : [narration];
  const offset = opening?.duration || 0;
  const shortTour = config.design === "short-tour";
  const inputs = segments.flatMap((seg) => [
    "-i",
    path.resolve(cwd, seg.audio),
  ]);
  const filters = narrationFilters(
    segments,
    shortTour,
    (config.voiceVolume ?? 100) / 100,
  );
  filters.push(
    segments.map((_, i) => `[a${i}]`).join("") +
      `concat=n=${segments.length}:v=0:a=1[speech]`,
  );
  let output = "speech";
  if (musicFile && config.backgroundMusic.volume > 0) {
    inputs.push("-stream_loop", "-1", "-i", musicFile);
    const duration = narration.duration + (shortTour ? offset : 0);
    filters.push(
      musicMixFilter(
        `${segments.length}:a:0`,
        "speech",
        config.backgroundMusic,
        shortTour,
        offset,
        duration,
        audioContinues,
        previewStems,
      ),
    );
    output = "final_audio";
  } else if (previewStems) {
    filters.push(
      "[speech]aresample=48000[mono]",
      previewSpeechChannels("mono", offset, false) + "[final_audio]",
    );
    output = "final_audio";
  }
  await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-y",
      ...inputs,
      "-filter_complex",
      filters.join(";"),
      "-map",
      `[${output}]`,
      "-c:a",
      previewStems ? "pcm_f32le" : "pcm_s16le",
      out,
    ],
    cwd,
    signal,
  );
  return offset;
}

async function render(
  job,
  audio,
  ownerDir,
  jobDir,
  signal,
  onProgress,
  spatialClips,
  musicFile,
  options = {},
) {
  const c = job.config;
  const spatial = c.cameraMode === "spatial";
  const shortTour = c.design === "short-tour";
  const listingFrame =
    job.templateSnapshot?.cover?.imageSource === "listing-frame";
  if (listingFrame) {
    const issue = presentation.listingCoverError(job.property);
    ensure(!issue, issue);
  }
  const fps = shortTour ? 30 : 25;
  const [width, height] =
    c.aspectRatio === "9:16"
      ? c.resolution === "720p"
        ? [720, 1280]
        : [1080, 1920]
      : c.resolution === "720p"
        ? [1280, 720]
        : [1920, 1080];
  const { hFov, sweep } = videoLenses[c.aspectRatio];
  const cache = path.join(ownerDir, "cache");
  const roomTail = shortTour && spatial ? 0.5 : 0;
  const segments = [];
  for (const segment of audio) {
    if (
      shortTour &&
      c.subtitles &&
      !(segment.kind === "opening" && c.openingVideo)
    ) {
      segments.push({
        ...segment,
        captions: await shortTourCaptions(segment, cache, signal),
      });
    } else {
      segments.push(segment);
    }
  }
  const shots = shotsForJob(job, segments);
  const purePanorama = shots.every(
    (segment, index) =>
      !(segment.kind === "opening" && (c.openingVideo || c.openingClip)) &&
      !(spatial && spatialClips?.[index]),
  );
  let encoderMode = "ffmpeg";
  if (
    purePanorama &&
    gpuRenderer.isGpuRenderEnabled() &&
    options.encoderMode !== "ffmpeg"
  ) {
    try {
      const { tier } = await gpuRenderer.probe(signal);
      if (tier === "discrete" || tier === "integrated")
        encoderMode = options.encoderMode ?? "prefer-hardware";
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof gpuRenderer.GpuFallbackError)) throw error;
    }
  }
  async function renderShots(mode) {
    const clips = [];
    const timeline = [];
    let elapsed = 0;
    let frame = 0;
    for (const [index, segment] of shots.entries()) {
      const uploadedOpening = segment.kind === "opening" && c.openingVideo;
      const scene = job.scenes.find((s) => s.id === segment.sceneId);
      ensure(scene, "素材与文案关联丢失");
      ensure(
        !scene.kind || scene.kind === "panorama",
        "视频制作仅支持原始 VR 全景图",
      );
      const tail = index === shots.length - 1 ? roomTail : 0;
      const clipDuration = segment.duration + tail;
      const cover = job.templateSnapshot?.cover;
      const title =
        index === 0 && (cover || uploadedOpening)
          ? presentation.card(job, "cover")
          : undefined;
      const coverCard =
        title && (title.rows || title.title)
          ? {
              ...title,
              titleOnly: true,
              end: assTime(
                Math.min(
                  segment.duration,
                  job.templateSnapshot?.production?.config?.coverTitleSeconds ??
                    2.5,
                ),
              ),
            }
          : null;
      const nextFrame = Math.round((elapsed + clipDuration) * fps);
      const frames = nextFrame - frame;
      if (frames <= 0) {
        elapsed += clipDuration;
        continue;
      }
      const camera = segment.camera;
      const start = wrapYaw(camera?.start ?? scene.yaw);
      const localOpening =
        uploadedOpening || (segment.kind === "opening" && c.openingClip);
      const openingVideo =
        localOpening && path.join(ownerDir, "opening", `${localOpening}.mp4`);
      const original = openingVideo && (await storedOpening(openingVideo));
      if (original?.issue?.kind === "damaged")
        throw Error(damageMessage(original.issue.usable));
      const openingFit =
        (uploadedOpening && c.aspectRatio === "9:16" && c.openingFit) ||
        (shortTour ? "cover" : "contain");
      const spatialClip =
        !openingVideo && spatial ? spatialClips?.[index] : undefined;
      ensure(
        !spatial || openingVideo || spatialClip,
        "空间走动镜头未完成，无法合成",
      );
      const label = shortTour
        ? job.sample
          ? "独立测试场景，非在售房源"
          : ""
        : `${scene.room}${job.sample ? " · 独立测试场景，非在售房源" : ""}`;
      const key = hash([
        "render-v9-cover-title",
        ...(mode === "ffmpeg" ? [] : ["gpu-render-v1", mode]),
        ...(original && hdrVideo(original.info) ? ["hdr-sdr-v1"] : []),
        ...(listingFrame && coverCard && width < height
          ? ["portrait-cover-safe-zone-v2"]
          : []),
        ...(!openingVideo && !spatialClip ? ["panorama-frame-timing-v2"] : []),
        scene.asset,
        scene.cubeFaces,
        scene.pitch,
        hFov,
        sweep,
        elapsed - frame / fps,
        frames,
        clipDuration,
        c.subtitleSize,
        !!cover,
        coverCard,
        scene.kind || "panorama",
        scene.viewAsset || scene.asset,
        segment,
        start,
        c.speed,
        c.maxSweep,
        width,
        height,
        c.subtitles,
        label,
        localOpening || null,
        ...(openingVideo
          ? ["original-opening-crf17-v1", openingFit, fps, shortTour]
          : []),

        presentation.card(job, segment.kind),
        camera,
        ...(spatialClip
          ? [
              "spatial-v1",
              path.basename(spatialClip.file),
              spatialClip.offsetFrames,
              frames,
            ]
          : []),
      ]);
      const name = `clip-${key}.mp4`;
      if (!(await exists(path.join(cache, name)))) {
        const card = presentation.card(job, segment.kind);
        const overlayOptions = {
          width,
          height,
          segment,
          label,
          offset: elapsed - frame / fps,
          subtitlesEnabled: !!c.subtitles,
          subtitleSize: c.subtitleSize,
          card:
            cover && segment.kind === "opening"
              ? { ...card, title: "", hook: "", facts: "" }
              : card,
          coverCard,
          uploadedOpening,
        };
        const overlayRequired = uploadedOpening
          ? coverCard || (c.subtitles && segment.captions.length > 0)
          : coverCard ||
            c.subtitles ||
            job.sample ||
            c.design === "standard" ||
            shortTour;
        if (mode !== "ffmpeg") {
          await gpuRenderer.renderClip({
            source: await frameSource(ownerDir, scene, signal),
            output: path.join(cache, name),
            width,
            height,
            hFov,
            frames,
            fps,
            shortTour,
            camera: camera ?? {
              start,
              pitch: scene.pitch ?? 0,
              angularSpeed: 0,
              sweep: 0,
            },
            overlayPlan: overlayRequired
              ? buildClipOverlayPlan(overlayOptions)
              : undefined,
            encoderMode: mode,
            signal,
            onProgress: (i) => onProgress(index, i / frames, shots.length),
          });
        } else {
          const cmd = `camera-${key}.commands`;
          const ass = `caption-${key}.ass`;
          await fs.writeFile(
            path.join(cache, cmd),
            camera
              ? cameraCommands(camera, frames, fps, camera.angularSpeed)
              : "",
          );
          await fs.writeFile(
            path.join(cache, ass),
            buildClipAss(overlayOptions),
          );
          const src =
            openingVideo || spatialClip
              ? null
              : await source(
                  ownerDir,
                  scene,
                  c.resolution === "720p" ? 1024 : 1536,
                  signal,
                );
          const openingScale =
            openingFit === "cover"
              ? `increase:force_divisible_by=2:reset_sar=1,crop=${width}:${height}`
              : `decrease:force_divisible_by=2:reset_sar=1,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2`;
          const color = openingVideo
            ? await openingColor(original.info, cache, signal)
            : "";
          const base = spatialClip
            ? `trim=start_frame=${spatialClip.offsetFrames}:end_frame=${spatialClip.offsetFrames + frames},setpts=PTS-STARTPTS,scale=${width}:${height},setsar=1`
            : openingVideo
              ? color +
                (original.master
                  ? `trim=duration=${original.master.videoEnd},`
                  : "") +
                `scale=${width}:${height}:force_original_aspect_ratio=${openingScale},setsar=1,tpad=stop_mode=clone:stop=-1`
              : `loop=loop=-1:size=1:start=0,settb=AVTB,setpts=N/(${fps}*TB),sendcmd=f=${cmd},${projection(src.input, width, height, hFov, start, scene.pitch ?? 0, "v360@camera")},setsar=1`;
          const temp = `clip-${key}-${require("node:crypto").randomUUID()}.part.mp4`;
          try {
            const copied =
              uploadedOpening &&
              !color &&
              !overlayRequired &&
              !tail &&
              (await copyOpening(
                openingVideo,
                original,
                width,
                height,
                fps,
                frames,
                path.join(cache, temp),
                signal,
              ));
            if (!copied)
              await run(
                ffmpeg(),
                [
                  "-v",
                  "error",
                  "-y",
                  ...(localOpening ? ["-f", original.format] : []),
                  "-i",
                  openingVideo || spatialClip?.file || src.file,
                  ...(localOpening ? ["-map", "0:V:0"] : []),
                  "-vf",
                  base +
                    (spatialClip && tail
                      ? ",tpad=stop_mode=clone:stop_duration=0.5"
                      : "") +
                    (overlayRequired ? `,ass=${ass}` : ""),
                  ...(openingVideo ? ["-map_metadata", "-1"] : []),
                  ...(color
                    ? [
                        "-color_primaries",
                        "bt709",
                        "-color_trc",
                        "bt709",
                        "-colorspace",
                        "bt709",
                      ]
                    : []),
                  "-an",
                  "-frames:v",
                  String(frames),
                  "-r",
                  String(fps),
                  "-c:v",
                  "libx264",
                  "-preset",
                  shortTour ? "fast" : "veryfast",
                  "-crf",
                  openingVideo ? "17" : shortTour ? "19" : "21",
                  "-pix_fmt",
                  "yuv420p",
                  "-progress",
                  "pipe:1",
                  temp,
                ],
                cache,
                signal,
                (time) => {
                  if (!Number.isFinite(time) || time < 0) return;
                  const fraction =
                    segment.duration > 0
                      ? Math.min(time / segment.duration, 1)
                      : 1;
                  onProgress(index, fraction, shots.length);
                },
              );
            signal.throwIfAborted();
            await fs.rename(path.join(cache, temp), path.join(cache, name));
          } finally {
            await fs.rm(path.join(cache, temp), { force: true });
          }
        }
      }
      clips.push(name);
      timeline.push({
        id: segment.id,
        sceneId: scene.id,
        start: elapsed,
        duration: clipDuration,
        audio: segment.audio,
        camera: openingVideo ? null : camera,
        ...(segment.panStart !== undefined
          ? { panStart: segment.panStart }
          : {}),
        ...(spatialClip
          ? {
              spatial: {
                ...spatialClip.spatial,
                offsetFrames: spatialClip.offsetFrames,
                frames,
              },
            }
          : {}),
        captions: segment.captions.map(({ text, start, end }) => ({
          text,
          start: elapsed + start,
          end: elapsed + end,
        })),
      });
      elapsed += clipDuration;
      frame = nextFrame;
      onProgress(index + 1, 0, shots.length);
    }
    return { clips, timeline, elapsed };
  }
  let rendered;
  try {
    rendered = await renderShots(encoderMode);
  } catch (error) {
    signal.throwIfAborted();
    if (
      encoderMode === "ffmpeg" ||
      !(error instanceof gpuRenderer.GpuFallbackError)
    )
      throw error;
    encoderMode = "ffmpeg";
    rendered = await renderShots(encoderMode);
  }
  const { clips, timeline, elapsed } = rendered;
  const narrationFile = path.join(jobDir, "narration.wav");
  const voiceGain = (c.voiceVolume ?? 100) / 100;
  if (shortTour || voiceGain !== 1) {
    const filters = narrationFilters(audio, shortTour, voiceGain);
    filters.push(
      audio.map((_, i) => `[a${i}]`).join("") +
        `concat=n=${audio.length}:v=0:a=1${roomTail ? ",apad=pad_dur=" + roomTail : ""}[voice]`,
    );
    await run(
      ffmpeg(),
      [
        "-v",
        "error",
        "-y",
        ...audio.flatMap((s) => ["-i", s.audio]),
        "-filter_complex",
        filters.join(";"),
        "-map",
        "[voice]",
        "-ac",
        "1",
        "-ar",
        "24000",
        narrationFile,
      ],
      cache,
      signal,
    );
  } else
    await concatAudio(
      audio.map((s) => s.audio),
      narrationFile,
      cache,
      signal,
    );
  const list = path.join(jobDir, "clips.ffconcat");
  await fs.writeFile(
    list,
    clips
      .map(
        (name) =>
          `file '${path.join(cache, name).replaceAll("\\", "/").replaceAll("'", "'\\''")}'`,
      )
      .join("\n"),
  );
  ensure(!c.backgroundMusic || musicFile, "本机背景音乐不可用");
  const musicOffset =
    (c.openingVideo || c.openingClip) && audio[0]?.kind === "opening"
      ? audio[0].duration
      : 0;
  const musicDuration = shortTour ? elapsed : elapsed - musicOffset;
  const mixMusic = !!musicFile && musicDuration > 0;
  if (listingFrame) {
    // The rendered first clip already contains the agent and the title overlay.
    await run(
      ffmpeg(),
      [
        "-v",
        "error",
        "-y",
        "-i",
        path.join(cache, clips[0]),
        "-map",
        "0:V:0",
        "-frames:v",
        "1",
        "-q:v",
        "2",
        "cover.jpg",
      ],
      jobDir,
      signal,
    );
  }
  await run(
    ffmpeg(),
    [
      "-v",
      "error",
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      list,
      "-i",
      path.join(jobDir, "narration.wav"),
      ...(mixMusic
        ? [
            "-stream_loop",
            "-1",
            "-i",
            musicFile,
            "-filter_complex",
            musicMixFilter("2:a:0", "1:a:0", c.backgroundMusic, shortTour, musicOffset, musicDuration),
          ]
        : []),
      ...(listingFrame ? ["-i", "cover.jpg"] : []),
      "-map",
      "0:v:0",
      "-map",
      mixMusic ? "[final_audio]" : "1:a:0",
      ...(listingFrame
        ? [
            "-map",
            mixMusic ? "3:v:0" : "2:v:0",
            "-disposition:v:1",
            "attached_pic",
          ]
        : []),
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-ar",
      mixMusic ? "48000" : "24000",
      "-b:a",
      "128k",
      "-t",
      String(elapsed),
      "-movflags",
      "+faststart",
      "final.part.mp4",
    ],
    jobDir,
    signal,
  );
  const info = await probe("final.part.mp4", jobDir, signal);
  ensure(
    info.streams.some((s) => s.codec_type === "audio") &&
      (!listingFrame ||
        info.streams.some((s) => s.disposition?.attached_pic)) &&
      info.streams.some(
        (s) =>
          s.codec_type === "video" &&
          !s.disposition?.attached_pic &&
          s.width === width &&
          s.height === height,
      ) &&
      Math.abs(Number(info.format.duration) - elapsed) < 0.15,
    "成片音画或时长校验失败",
  );
  await fs.rename(
    path.join(jobDir, "final.part.mp4"),
    path.join(jobDir, "final.mp4"),
  );
  const cover = job.templateSnapshot?.cover;
  if (
    !listingFrame &&
    (cover
      ? cover.imageSource !== "frame"
      : c.design === "standard" || shortTour)
  ) {
    const scene = cover
      ? cover.imageSource === "last"
        ? job.scenes.at(-1)
        : job.scenes[0]
      : job.scenes.find((s) => s.id === (c.coverSceneId || c.leadSceneId)) ||
        job.scenes[0];
    const caption = "cover.ass";
    const label = job.sample ? "独立测试场景，非在售房源" : "";
    const spatialCover =
      spatialClips?.[
        audio.findIndex(
          (segment) =>
            segment.sceneId === scene.id && segment.kind !== "opening",
        )
      ];
    let covered = false;
    if (encoderMode !== "ffmpeg" && !spatialCover) {
      try {
        const bytes = await gpuRenderer.renderFrame({
          source: await frameSource(ownerDir, scene, signal),
          width,
          height,
          hFov,
          yaw: scene.yaw,
          pitch: scene.pitch ?? 0,
          overlayPlan: buildCoverOverlayPlan({
            width,
            height,
            label,
            card: presentation.card(job, "cover"),
          }),
          signal,
        });
        await fs.writeFile(path.join(jobDir, "cover.jpg"), bytes, { signal });
        covered = true;
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof gpuRenderer.GpuFallbackError)) throw error;
      }
    }
    if (!covered) {
      await fs.writeFile(
        path.join(jobDir, caption),
        presentation.decorate(
          subtitles({ duration: 1, captions: [] }, width, height, label, 0),
          null,
          width,
          height,
          presentation.card(job, "cover"),
        ),
      );
      const coverSource = spatialCover
        ? null
        : await source(
            ownerDir,
            scene,
            c.resolution === "720p" ? 1024 : 1536,
            signal,
          );
      const base = spatialCover
        ? `select=eq(n\\,0),scale=${width}:${height},setsar=1`
        : projection(
            coverSource.input,
            width,
            height,
            hFov,
            scene.yaw,
            scene.pitch ?? 0,
          );
      await run(
        ffmpeg(),
        [
          "-v",
          "error",
          "-y",
          "-i",
          spatialCover?.file || coverSource.file,
          "-map",
          "0:V:0",
          "-vf",
          [base, `ass=${caption}`].join(","),
          "-frames:v",
          "1",
          "cover.jpg",
        ],
        jobDir,
        signal,
      );
    }
  } else if (!listingFrame)
    await run(
      ffmpeg(),
      [
        "-v",
        "error",
        "-y",
        "-ss",
        String(Math.min(1, elapsed / 2)),
        "-i",
        "final.mp4",
        "-frames:v",
        "1",
        "cover.jpg",
      ],
      jobDir,
      signal,
    );
  await fs.writeFile(
    path.join(jobDir, "timeline.json"),
    JSON.stringify(
      { duration: elapsed, width, height, segments: timeline },
      null,
      2,
    ),
  );
  return { duration: elapsed, timeline };
}
module.exports = {
  exportVideo,
  previewCoverImage,
  run,
  ffmpeg,
  voiceGainFilter,
  scriptImage,
  probe,
  writePcmWav,
  parseWavInfo,
  concatAudio,
  duration,
  capabilities,
  synthesize,
  isPureJsAudioEnabled,
  detectPcmSilences,
  shortTourCaptions,
  speechTiming,
  trimBreaths,
  joinTransition,
  mixTransitionPreview,
  openingDuration,
  prepareOpening,
  storedOpening,
  readOpening,
  checkedOpeningDuration,
  cropIntro,
  compatibleIntro,
  playableIntro,
  verifyIntroFrame,
  openingAudio,
  render,
  panoramaShots,
  cameraCommands,
  spatialRuns,
  exists,
  subtitles,
  openingSubtitles,
  escapeASS,
};
