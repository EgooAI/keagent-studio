const { spawn } = require("node:child_process");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createInterface } = require("node:readline");
const domain = require("../panorama/domain.cjs");
const media = require("../panorama/media.cjs");

const REPO_ROOT = path.resolve(__dirname, "../../../..");
const SIDECAR_NAME =
  process.platform === "win32" ? "framecraft-engine.exe" : "framecraft-engine";
const FFMPEG_BIN = process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg";
const FFPROBE_BIN = process.platform === "win32" ? "ffprobe.exe" : "ffprobe";

function isFile(target) {
  if (!target || typeof target !== "string") return false;
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function electronResourcesPath() {
  try {
    const electron = require("electron");
    if (electron?.app?.isPackaged && process.resourcesPath) {
      return process.resourcesPath;
    }
  } catch {
    // Running inside plain Node / Vitest without Electron app context.
  }
  return null;
}

function resolveMediaTools(env = process.env) {
  const resources = electronResourcesPath();
  const candidates = (envKey, binary) => {
    const list = [];
    if (env[envKey]) list.push(env[envKey]);
    if (resources) list.push(path.join(resources, "media-tools", binary));
    list.push(
      path.join(REPO_ROOT, "output", "desktop-media-tools", binary),
      path.join(REPO_ROOT, "output", "desktop-app", "media-tools", binary),
      path.resolve(
        REPO_ROOT,
        "..",
        "wendujia-template-engine",
        "tools",
        binary,
      ),
    );
    return list;
  };
  const ffmpeg =
    candidates("FFMPEG_PATH", FFMPEG_BIN).find(isFile) || env.FFMPEG_PATH || "";
  const ffprobe =
    candidates("FFPROBE_PATH", FFPROBE_BIN).find(isFile) ||
    env.FFPROBE_PATH ||
    "";
  return { ffmpeg, ffprobe };
}

function resolveRuntime(env = process.env) {
  if (isFile(env.FRAMECRAFT_ENGINE_PATH)) {
    return {
      mode: "sidecar",
      command: path.resolve(env.FRAMECRAFT_ENGINE_PATH),
      prefixArgs: [],
      label: "独立 Sidecar（环境变量指定）",
    };
  }
  if (isFile(env.FRAMECRAFT_PYTHON_PATH) && isFile(env.FRAMECRAFT_APP_PATH)) {
    return {
      mode: "python",
      command: path.resolve(env.FRAMECRAFT_PYTHON_PATH),
      prefixArgs: [path.resolve(env.FRAMECRAFT_APP_PATH)],
      label: "Python 源码运行（环境变量指定）",
    };
  }
  const resources = electronResourcesPath();
  if (resources) {
    const packagedSidecar = path.join(
      resources,
      "framecraft-engine",
      SIDECAR_NAME,
    );
    if (isFile(packagedSidecar)) {
      return {
        mode: "sidecar",
        command: packagedSidecar,
        prefixArgs: [],
        label: "内置 FrameCraft Sidecar",
      };
    }
  }
  const stagedSidecar = path.join(
    REPO_ROOT,
    "output",
    "framecraft-engine",
    SIDECAR_NAME,
  );
  if (isFile(stagedSidecar)) {
    return {
      mode: "sidecar",
      command: stagedSidecar,
      prefixArgs: [],
      label: "本机预置 FrameCraft Sidecar",
    };
  }
  const siblingRoot = path.resolve(REPO_ROOT, "..", "wendujia-template-engine");
  const siblingSidecar = path.join(
    siblingRoot,
    "outputs",
    "sidecar",
    "dist",
    "framecraft-engine",
    SIDECAR_NAME,
  );
  if (isFile(siblingSidecar)) {
    return {
      mode: "sidecar",
      command: siblingSidecar,
      prefixArgs: [],
      label: "开发目录 FrameCraft Sidecar",
    };
  }
  const siblingPython =
    process.platform === "win32"
      ? path.join(siblingRoot, "runtime", "python.exe")
      : path.join(siblingRoot, "runtime", "bin", "python3");
  const siblingApp = path.join(siblingRoot, "app.py");
  if (isFile(siblingPython) && isFile(siblingApp)) {
    return {
      mode: "python",
      command: siblingPython,
      prefixArgs: [siblingApp],
      label: "开发目录 Python 运行时",
    };
  }
  return null;
}

function runtimeInfo(env = process.env) {
  const runtime = resolveRuntime(env);
  const tools = resolveMediaTools(env);
  return {
    available: Boolean(runtime),
    mode: runtime?.mode || null,
    command: runtime?.command || null,
    label: runtime?.label || "未找到 FrameCraft 引擎",
    ffmpeg: tools.ffmpeg || null,
    ffprobe: tools.ffprobe || null,
    encoder: env.FRAMECRAFT_VIDEO_ENCODER || "libx264",
  };
}

function defaultTemplateDirs(env = process.env) {
  const dirs = [];
  if (env.FRAMECRAFT_TEMPLATES_DIR) {
    dirs.push(path.resolve(env.FRAMECRAFT_TEMPLATES_DIR));
  }
  const resources = electronResourcesPath();
  if (resources) {
    dirs.push(path.join(resources, "framecraft-templates"));
  }
  dirs.push(
    path.join(REPO_ROOT, "output", "framecraft-templates"),
    path.resolve(
      REPO_ROOT,
      "..",
      "wendujia-template-engine",
      "examples",
      "rules-v01",
      "timeline-cover",
    ),
  );
  return dirs;
}

function appendPartsArgs(args, parts) {
  if (!parts || typeof parts !== "object") return;
  for (const [role, ref] of Object.entries(parts)) {
    if (typeof ref === "string" && ref.trim()) {
      args.push("--parts", `${role}=${ref.trim()}`);
    }
  }
}

function runCommand(args, options = {}) {
  const {
    cwd = REPO_ROOT,
    signal,
    onProgress,
    enableCancelStdin = false,
    encoderMode,
    env: extraEnv = {},
    timeoutMs,
  } = options;

  const runtime = resolveRuntime();
  domain.ensure(
    runtime,
    "未找到 FrameCraft 渲染引擎，请先执行打包或配置 FRAMECRAFT_ENGINE_PATH",
  );
  signal?.throwIfAborted();

  const tools = resolveMediaTools();
  const childEnv = {
    ...process.env,
    ...(tools.ffmpeg ? { FFMPEG_PATH: tools.ffmpeg } : {}),
    ...(tools.ffprobe ? { FFPROBE_PATH: tools.ffprobe } : {}),
    ...(encoderMode === "ffmpeg"
      ? { FRAMECRAFT_VIDEO_ENCODER: "libx264" }
      : encoderMode === "prefer-hardware"
        ? {
            FRAMECRAFT_VIDEO_ENCODER:
              process.env.FRAMECRAFT_VIDEO_ENCODER || "auto",
          }
        : {}),
    ...extraEnv,
  };

  const fullArgs = [...runtime.prefixArgs, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(runtime.command, fullArgs, {
      cwd,
      env: childEnv,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let lastError = "";
    let settled = false;
    let killTimer;
    let timeoutTimer;
    let aborted = false;

    const cleanup = () => {
      if (killTimer) clearTimeout(killTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      signal?.removeEventListener("abort", handleAbort);
    };

    const requestCancel = () => {
      if (settled) return;
      aborted = true;
      if (enableCancelStdin && child.stdin && child.stdin.writable) {
        try {
          child.stdin.end("cancel\n");
        } catch {
          // Fallback to signal kill below.
        }
      } else if (process.platform !== "win32") {
        try {
          child.kill("SIGTERM");
        } catch {}
      }
      killTimer = setTimeout(() => {
        if (!settled && child.exitCode === null) {
          try {
            child.kill("SIGKILL");
          } catch {}
        }
      }, 5000);
      killTimer.unref?.();
    };

    const handleAbort = () => {
      requestCancel();
    };

    if (signal) {
      if (signal.aborted) {
        requestCancel();
      } else {
        signal.addEventListener("abort", handleAbort, { once: true });
      }
    }

    let timedOut = false;
    if (timeoutMs && timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        if (!settled) {
          timedOut = true;
          lastError = "FrameCraft 引擎执行超时";
          requestCancel();
        }
      }, timeoutMs);
      timeoutTimer.unref?.();
    }

    child.stdin?.on("error", (err) => {
      if (err && err.code !== "EPIPE" && err.code !== "EOF") {
        lastError ||= err.message;
      }
    });
    if (!enableCancelStdin && child.stdin?.writable) {
      child.stdin.end();
    }

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });

    const stderrLines = createInterface({
      input: child.stderr,
      crlfDelay: Infinity,
    });
    stderrLines.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const event = JSON.parse(trimmed);
        if (
          event &&
          event.event === "progress" &&
          typeof event.progress === "number" &&
          Number.isFinite(event.progress)
        ) {
          onProgress?.(Math.max(0, Math.min(1, event.progress)));
          return;
        }
        if (event && typeof event.error === "string" && event.error.trim()) {
          lastError = event.error.trim();
          return;
        }
      } catch {
        // Non-JSON diagnostic line; keep as fallback error message.
      }
      lastError = trimmed;
    });

    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    child.once("close", (code, termSignal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (timedOut) {
        const err = Object.assign(new Error("FrameCraft 引擎执行超时"), {
          code: "FRAMECRAFT_TIMEOUT",
        });
        globalThis.__keagentSentry?.captureDesktopException?.(
          Object.assign(new Error("FrameCraft engine timed out"), {
            code: "FRAMECRAFT_TIMEOUT",
          }),
          {
            component: "framecraft-engine",
            stage: "render",
            code: "FRAMECRAFT_TIMEOUT",
            extra: { timeoutMs },
          },
        );
        err.__sentryCaptured = true;
        reject(err);
        return;
      }
      if (aborted || signal?.aborted) {
        const reason =
          signal?.reason instanceof Error
            ? signal.reason
            : Object.assign(new Error("任务已取消"), { name: "AbortError" });
        reject(reason);
        return;
      }
      if (code !== 0) {
        const err = new Error(
          lastError ||
            `FrameCraft 渲染失败（退出码 ${code ?? termSignal ?? "unknown"}）`,
        );
        err.code = code;
        globalThis.__keagentSentry?.captureDesktopException?.(
          Object.assign(
            new Error(
              `FrameCraft engine failed (exit=${code ?? termSignal ?? "unknown"})`,
            ),
            { code: "FRAMECRAFT_FAILED" },
          ),
          {
            component: "framecraft-engine",
            stage: "render",
            code: "FRAMECRAFT_FAILED",
            exitCode: code,
          },
        );
        err.__sentryCaptured = true;
        reject(err);
        return;
      }
      try {
        const parsed = JSON.parse(stdout);
        resolve(parsed);
      } catch (err) {
        reject(
          new Error(`FrameCraft 返回结果格式异常：${err.message || stdout}`),
        );
      }
    });
  });
}

async function inspectPackage(packagePath, options = {}) {
  domain.ensure(
    isFile(packagePath),
    `找不到模板包文件：${path.basename(String(packagePath || ""))}`,
  );
  const args = ["schema"];
  if (options.key) args.push(options.key);
  args.push("--package", path.resolve(packagePath));
  appendPartsArgs(args, options.parts);
  return runCommand(args, {
    cwd: path.dirname(path.resolve(packagePath)),
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? 30_000,
  });
}

async function withTempPayload(payload, baseDir, fn) {
  const scratch = await fsp.mkdtemp(
    path.join(baseDir || os.tmpdir(), "framecraft-task-"),
  );
  const payloadFile = path.join(scratch, "payload.json");
  try {
    await fsp.writeFile(payloadFile, JSON.stringify(payload), "utf8");
    return await fn(payloadFile, scratch);
  } finally {
    await fsp
      .rm(scratch, {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 120,
      })
      .catch(() => {});
  }
}

async function validatePackage(packagePath, payload, options = {}) {
  domain.ensure(isFile(packagePath), "找不到模板包文件");
  return withTempPayload(payload, options.workDir, async (payloadFile) => {
    const args = ["validate"];
    if (options.key) args.push(options.key);
    args.push("--package", path.resolve(packagePath), "--payload", payloadFile);
    appendPartsArgs(args, options.parts);
    return runCommand(args, {
      cwd: path.dirname(payloadFile),
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 30_000,
    });
  });
}

async function previewCoverLayout(pkg, imageFile, property, copy, signal) {
  const payload = buildFrameCraftPayload({ property, copy });
  // The native renderer cannot open a sample stored inside Electron's app.asar.
  payload.input.cover_image = "background.jpg";
  return withTempPayload(payload, undefined, async (payloadFile, scratch) => {
    await fsp.copyFile(
      imageFile,
      path.join(scratch, payload.input.cover_image),
    );
    const output = path.join(scratch, "cover.jpg");
    const result = await runCommand(
      [
        "preview-template",
        "--cover-layout",
        "--package",
        pkg.packagePath,
        "--payload",
        payloadFile,
        "--out-cover",
        output,
      ],
      { cwd: scratch, signal, timeoutMs: 90_000 },
    );
    domain.ensure(result.cover_path, "当前模板没有可预览的封面");
    const jpeg = await fsp.readFile(output);
    return {
      coverUrl: "data:image/jpeg;base64," + jpeg.toString("base64"),
      coverCanvas: result.cover_canvas,
      frames: 0,
      fps: result.fps,
    };
  });
}

function extractPackagePreviews(packagePath, folder, signal) {
  return runCommand(
    [
      "extract-previews",
      "--package",
      path.resolve(packagePath),
      "--out-dir",
      folder,
    ],
    { cwd: folder, signal, timeoutMs: 90_000 },
  );
}

async function previewPackage(packagePath, payload, options = {}) {
  domain.ensure(isFile(packagePath), "找不到模板包文件");
  return withTempPayload(payload, options.workDir, async (payloadFile) => {
    const args = ["preview-template"];
    if (options.key) args.push(options.key);
    args.push(
      "--package",
      path.resolve(packagePath),
      "--payload",
      payloadFile,
      "--frame",
      String(Number.isInteger(options.frame) ? Math.max(0, options.frame) : 0),
    );
    if (options.outCover)
      args.push("--out-cover", path.resolve(options.outCover));
    if (options.outFrame)
      args.push("--out-frame", path.resolve(options.outFrame));
    if (options.autoVoice) args.push("--auto-voice");
    if (options.autoCopy) args.push("--auto-copy");
    appendPartsArgs(args, options.parts);
    return runCommand(args, {
      cwd: path.dirname(payloadFile),
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? 90_000,
    });
  });
}

async function renderPackage(packagePath, payload, options = {}) {
  domain.ensure(isFile(packagePath), "找不到模板包文件");
  return withTempPayload(payload, options.workDir, async (payloadFile) => {
    const args = ["render-template"];
    if (options.key) args.push(options.key);
    args.push(
      "--package",
      path.resolve(packagePath),
      "--payload",
      payloadFile,
      "--progress",
      "--cancel-stdin",
    );
    if (options.audioContinues) args.push("--audio-continues");
    if (options.outAudio)
      args.push("--out-audio", path.resolve(options.outAudio));
    if (options.outVideo) args.push("--out", path.resolve(options.outVideo));
    if (options.outCaptionFrame)
      args.push("--out-caption-frame", path.resolve(options.outCaptionFrame));
    if (options.outCover) args.push("--cover", path.resolve(options.outCover));
    if (options.outManifest)
      args.push("--manifest", path.resolve(options.outManifest));
    if (options.autoCopy) args.push("--auto-copy");
    if (options.autoVoice) args.push("--auto-voice");
    if (options.requireEnabled) args.push("--require-enabled");
    appendPartsArgs(args, options.parts);
    return runCommand(args, {
      cwd: path.dirname(payloadFile),
      signal: options.signal,
      onProgress: options.onProgress,
      enableCancelStdin: true,
      encoderMode: options.encoderMode,
    });
  });
}

function buildVerifiedFacts(property = {}) {
  const facts = [];
  if (property.community) facts.push(String(property.community).trim());
  if (property.areaSqm > 0) facts.push(`建面${property.areaSqm}㎡`);
  if (property.layout) facts.push(String(property.layout).trim());
  if (Array.isArray(property.sellingPoints)) {
    for (const point of property.sellingPoints) {
      if (typeof point === "string" && point.trim()) facts.push(point.trim());
    }
  }
  if (typeof property.description === "string" && property.description.trim()) {
    facts.push(property.description.trim());
  }
  return Array.from(new Set(facts.filter(Boolean)));
}

function buildCoverSubtitle(property = {}) {
  return [
    property.areaSqm > 0 ? `建面${property.areaSqm}㎡` : "",
    property.layout ? String(property.layout).trim() : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

function computeAdaptiveShotDurationMs({
  shotCount,
  narrationDurationSec,
  videoMode,
  minMs = 1800,
  maxMs = 4000,
}) {
  if (
    !(Number.isInteger(shotCount) && shotCount > 6) ||
    !(narrationDurationSec > 0)
  )
    return undefined;
  const bodyRate = videoMode === "avatar" ? 1.4 : 1.1;
  const effectiveSec = narrationDurationSec / bodyRate;
  const rawMs = Math.round((effectiveSec * 1000) / shotCount / 100) * 100;
  return Math.max(minMs, Math.min(maxMs, rawMs));
}

function buildPanoramaShots(scenes, ownerDir) {
  return scenes
    .filter((scene) => scene && (!scene.kind || scene.kind === "panorama"))
    .map((scene, idx) => ({
      id: scene.id || `shot-${idx + 1}`,
      name: scene.room || `镜头 ${idx + 1}`,
      panorama: scene.asset
        ? path.join(ownerDir, "assets", scene.asset)
        : scene.panorama,
      yaw_deg: Number.isFinite(scene.yaw) ? scene.yaw : 0,
      pitch_deg: Number.isFinite(scene.pitch) ? scene.pitch : 0,
    }))
    .filter((shot) => Boolean(shot.panorama));
}

function buildFrameCraftPayload({
  property = {},
  scenes = [],
  ownerDir,
  shots = buildPanoramaShots(scenes, ownerDir),
  shotDurationMs,
  coverImagePath,
  openingVideoPath,
  openingCaptions = [],
  voiceTrack,
  musicFile,
  spatialClips,
  copy = {},
  inputs,
  params,
  coverFields,
  voiceName = "云端配音",
}) {
  const mediaItems =
    Array.isArray(spatialClips) && spatialClips.length
      ? spatialClips
          .filter((clip) => clip && clip.file)
          .map((clip, idx) => ({
            id: `spatial-${idx + 1}`,
            name: clip.room || `空间镜头 ${idx + 1}`,
            kind: "video",
            source: path.resolve(clip.file),
          }))
      : undefined;

  const cleanOpeningCues = (openingCaptions || [])
    .filter(
      (cue) =>
        cue &&
        typeof cue.text === "string" &&
        cue.text.trim() &&
        Number.isFinite(cue.start) &&
        Number.isFinite(cue.end) &&
        cue.end > cue.start,
    )
    .map((cue) => ({
      start: Number(cue.start),
      end: Number(cue.end),
      text: cue.text.trim(),
    }));

  const input = {
    property: {
      community: String(property.community || property.title || "").trim(),
      verified_facts: buildVerifiedFacts(property),
    },
    voice: voiceName,
    shots:
      shotDurationMs === undefined
        ? shots
        : shots.map((shot) => ({ ...shot, duration_ms: shotDurationMs })),
    ...(coverImagePath ? { cover_image: path.resolve(coverImagePath) } : {}),
    ...(coverFields && Object.keys(coverFields).length
      ? { cover_fields: coverFields }
      : {}),
    ...(openingVideoPath
      ? { opening_video: path.resolve(openingVideoPath) }
      : {}),
    ...(cleanOpeningCues.length
      ? {
          opening_cues: cleanOpeningCues,
          opening_transcript: cleanOpeningCues.map((c) => c.text).join(""),
        }
      : {}),
    ...(musicFile ? { music: path.resolve(musicFile) } : {}),
    ...(mediaItems ? { media_items: mediaItems } : {}),
  };

  const mergedCopy = {
    ...(copy.cover_title !== undefined
      ? { cover_title: String(copy.cover_title) }
      : {}),
    ...(copy.cover_subtitle !== undefined
      ? { cover_subtitle: String(copy.cover_subtitle) }
      : buildCoverSubtitle(property)
        ? { cover_subtitle: buildCoverSubtitle(property) }
        : {}),
    ...(copy.body !== undefined ? { body: String(copy.body) } : {}),
    ...(copy.cta !== undefined ? { cta: String(copy.cta) } : {}),
  };
  for (const [k, v] of Object.entries(copy || {})) {
    if (typeof v === "string" && !(k in mergedCopy)) {
      mergedCopy[k] = v;
    }
  }

  const payload = {
    input,
    copy: mergedCopy,
    ...(voiceTrack && {
      voice: {
        file: voiceTrack.file,
        text: voiceTrack.text,
        rate: voiceTrack.rate,
        cues: voiceTrack.cues,
      },
    }),
    ...(inputs && Object.keys(inputs).length ? { inputs } : {}),
    ...(params && Object.keys(params).length ? { params } : {}),
  };
  return payload;
}

function scaleJobAudio(input, output, filter, jobDir, signal) {
  return media.run(
    resolveMediaTools().ffmpeg || media.ffmpeg(),
    ["-v", "error", "-y", "-i", input, "-vn", "-af", filter, output],
    jobDir,
    signal,
  );
}

async function resolveNarrationVoice(
  audio,
  ownerDir,
  jobDir,
  signal,
  voiceVolume,
) {
  const narrationSegments = (audio || []).filter(
    (seg) => seg && seg.kind !== "opening",
  );
  if (!narrationSegments.length) return undefined;

  const narrationWav = path.join(jobDir, "narration.wav");
  const files = narrationSegments.map((seg) => {
    if (seg.audio) {
      domain.ensure(
        /^[a-z0-9-]+\.wav$/.test(seg.audio),
        "正文配音缓存文件名无效",
      );
      return path.join(ownerDir, "cache", seg.audio);
    }
    domain.ensure(seg.file, "正文配音缺少音频文件，请重试任务");
    return path.resolve(seg.file);
  });
  if (files.length === 1) {
    await fsp.copyFile(files[0], narrationWav);
  } else {
    // concatAudio accepts local WAV basenames. Stage each job separately so
    // simultaneous renders cannot overwrite each other's FFmpeg concat list.
    const scratch = await fsp.mkdtemp(path.join(jobDir, "narration-"));
    try {
      const names = [];
      for (const [index, file] of files.entries()) {
        signal?.throwIfAborted();
        const name = `part-${index}.wav`;
        await fsp.copyFile(file, path.join(scratch, name));
        names.push(name);
      }
      await media.concatAudio(names, narrationWav, scratch, signal);
    } finally {
      await fsp.rm(scratch, { recursive: true, force: true });
    }
  }

  if (Number.isInteger(voiceVolume) && voiceVolume !== 100) {
    const scaled = path.join(jobDir, "narration-scaled.wav");
    try {
      await scaleJobAudio(
        narrationWav,
        scaled,
        media.voiceGainFilter(voiceVolume / 100),
        jobDir,
        signal,
      );
      await fsp.rename(scaled, narrationWav);
    } finally {
      await fsp.rm(scaled, { force: true });
    }
  }

  let offset = 0;
  const cues = [];
  const texts = [];
  for (const seg of narrationSegments) {
    const segText = String(seg.text || "").trim();
    if (segText) texts.push(segText);
    const segDur = Number(seg.duration) || 0;
    if (Array.isArray(seg.captions) && seg.captions.length) {
      for (const cue of seg.captions) {
        if (!cue?.text?.trim()) continue;
        const start = offset + Math.max(0, Number(cue.start) || 0);
        const end =
          offset + Math.max(start - offset + 0.05, Number(cue.end) || segDur);
        cues.push({ start, end, text: cue.text.trim() });
      }
    } else if (segText && segDur > 0) {
      cues.push({ start: offset, end: offset + segDur, text: segText });
    }
    offset += segDur;
  }

  return {
    file: narrationWav,
    text: texts.join(""),
    rate: 1,
    cues,
    durationSec: offset,
  };
}

async function ownedCoverFile(ownerDir, rawCover) {
  if (typeof rawCover !== "string" || !rawCover.trim()) return;
  const covers = path.resolve(ownerDir, "framecraft", "covers") + path.sep;
  const file = path.resolve(rawCover);
  if (!file.startsWith(covers)) return;
  try {
    const realFile = await fsp.realpath(file);
    const realOwner = await fsp.realpath(ownerDir);
    const realCovers = path.join(realOwner, "framecraft", "covers") + path.sep;
    if (realFile.startsWith(realCovers) && (await fsp.stat(realFile)).isFile())
      return file;
  } catch {
    // A missing or inaccessible selection must be picked again.
  }
}

function usesTimelineCover(schema) {
  return schema?.cover_source?.mode === "timeline_frame";
}

async function resolveExplicitCoverImage(job, ownerDir, jobDir, signal) {
  if (usesTimelineCover(job.templateSnapshot?.schema)) return;
  const configured = job.config?.framecraftCoverImage;
  if (configured || job.templateSnapshot?.framecraftHasCover) {
    const file = await ownedCoverFile(ownerDir, configured);
    domain.ensure(file, "封面底图已失效，请重新选择封面底图");
    return file;
  }
  if (job.templateSnapshot?.framecraftHasCover === false) return;

  const chosenScene =
    job.scenes?.find((s) => s.id === job.config?.coverSceneId) ||
    job.scenes?.find((s) => s.kind === "photo") ||
    job.scenes?.[0];

  if (chosenScene?.viewAsset) {
    const viewFile = path.join(ownerDir, "assets", chosenScene.viewAsset);
    if (isFile(viewFile)) return viewFile;
  }
  if (chosenScene?.kind === "photo" && chosenScene?.asset) {
    const photoFile = path.join(ownerDir, "assets", chosenScene.asset);
    if (isFile(photoFile)) return photoFile;
  }
  if (chosenScene?.asset) {
    // If only a 2:1 VR panorama is present and the user didn't pick a standalone photo,
    // project that chosen panorama into an explicit 2D JPEG photo before passing to FrameCraft cover.
    const panoFile = path.join(ownerDir, "assets", chosenScene.asset);
    if (isFile(panoFile)) {
      const dataUrl = await media.previewCoverImage(
        ownerDir,
        chosenScene,
        job.config?.aspectRatio !== "16:9",
        job.config?.design === "short-tour",
        signal,
      );
      const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
      const outPath = path.join(jobDir, "cover-source.jpg");
      await fsp.writeFile(outPath, Buffer.from(base64, "base64"));
      return outPath;
    }
  }
  return undefined;
}

async function renderJobWithFrameCraft({
  packagePath,
  key,
  parts,
  job,
  audio,
  ownerDir,
  jobDir,
  signal,
  onProgress,
  spatialClips,
  musicFile,
  openingVideoPath,
  encoderMode,
  previewAudio,
  audioContinues,
}) {
  const voiceTrack = await resolveNarrationVoice(
    audio,
    ownerDir,
    jobDir,
    signal,
    job.config?.voiceVolume,
  );
  const coverImagePath = await resolveExplicitCoverImage(
    job,
    ownerDir,
    jobDir,
    signal,
  );

  const bodyText = (job.segments || [])
    .filter((seg) => seg.kind !== "opening")
    .map((seg) => String(seg.text || "").trim())
    .filter(Boolean)
    .join("");
  const coverTitle =
    job.coverReason ||
    job.config?.coverTitle ||
    job.config?.framecraftCopy?.cover_title ||
    job.property?.sellingPoints?.[0] ||
    job.property?.title ||
    "";

  const musicVolume = job.config?.backgroundMusic?.volume;
  const scaledMusic =
    musicFile &&
    musicVolume !== undefined &&
    musicVolume !== 0 &&
    musicVolume !== 15
      ? path.join(jobDir, "bgm-scaled.wav")
      : undefined;
  const shots = buildPanoramaShots(job.scenes || [], ownerDir);
  const adaptiveMs = computeAdaptiveShotDurationMs({
    shotCount: shots.length,
    narrationDurationSec: voiceTrack?.durationSec,
    videoMode: job.config?.videoMode,
  });
  let params = job.config?.framecraftParams;
  let shotDurationMs;
  if (adaptiveMs !== undefined) {
    const schema = job.templateSnapshot?.schema;
    const durationParam = Object.entries(schema?.params || {}).find(
      ([, spec]) => spec?.semantic === "video.render.item_duration_ms",
    );
    if (durationParam) {
      const [key, spec] = durationParam;
      if (params?.[key] === undefined) {
        params = {
          ...params,
          [key]: Math.max(
            spec.min ?? 1500,
            Math.min(spec.max ?? 6000, adaptiveMs),
          ),
        };
      }
    } else if (schema?.copy_plan?.body?.mode !== "per_shot") {
      shotDurationMs = adaptiveMs;
    }
  }
  const payload = buildFrameCraftPayload({
    property: job.property,
    shots,
    shotDurationMs,
    coverImagePath,
    openingVideoPath,
    openingCaptions: job.config?.openingCaptions || [],
    voiceTrack,
    musicFile: musicVolume === 0 ? undefined : scaledMusic ?? musicFile,
    spatialClips,
    copy: {
      ...(job.config?.framecraftCopy || {}),
      cover_title: coverTitle,
      cover_subtitle:
        job.config?.framecraftCopy?.cover_subtitle ||
        buildCoverSubtitle(job.property),
      body: bodyText || job.config?.framecraftCopy?.body || "",
    },
    inputs: job.config?.framecraftInputs,
    params,
    coverFields: job.config?.framecraftCoverFields,
  });

  const outVideo = path.join(jobDir, "final.mp4");
  const outCover = path.join(jobDir, "cover.jpg");
  const outManifest = path.join(jobDir, "timeline.json");

  let result;
  try {
    if (scaledMusic)
      await scaleJobAudio(
        musicFile,
        scaledMusic,
        `volume=${(musicVolume / 15).toFixed(4)},alimiter=limit=0.98:level=0:latency=1`,
        jobDir,
        signal,
      );
    result = await renderPackage(packagePath, payload, {
      key,
      parts,
      ...(previewAudio
        ? { outAudio: path.join(jobDir, "soundtrack.wav"), audioContinues }
        : { outVideo, outCover, outManifest }),
      workDir: jobDir,
      signal,
      encoderMode,
      onProgress: (fraction) => onProgress?.(0, fraction, 1),
    });
  } finally {
    if (scaledMusic) await fsp.rm(scaledMusic, { force: true });
  }

  if (previewAudio) {
    const wav = path.join(jobDir, "soundtrack.wav");
    domain.ensure(
      result.audio_path && path.resolve(result.audio_path) === wav,
      "模板未生成试听音频",
    );
    const ranges = result.body_narration_ranges || [];
    domain.ensure(ranges.length > 0, "当前模板没有可试听的正文配音");
    const boundary = ranges[0].start;
    const start = openingVideoPath ? Math.max(0, boundary - 3) : 0;
    const end = ranges.at(-1).end;
    await media.run(
      resolveMediaTools().ffmpeg || media.ffmpeg(),
      [
        "-v",
        "error",
        "-y",
        "-ss",
        String(start),
        "-i",
        wav,
        "-t",
        String(end - start),
        "-c:a",
        "pcm_s16le",
        previewAudio,
      ],
      jobDir,
      signal,
    );
    return boundary - start;
  }

  const video =
    result.video_path &&
    path.resolve(result.video_path) === path.resolve(outVideo)
      ? await fsp.stat(outVideo).catch(() => null)
      : null;
  domain.ensure(
    video?.isFile() && video.size > 0,
    "模板未生成视频文件，请选择可生成视频的模板",
  );
  const duration =
    result.fps > 0 ? Number((result.frames / result.fps).toFixed(2)) : 0;
  return {
    duration,
    timeline: result.layout || [],
    engine: "framecraft",
    framecraftDigest: result.digest,
  };
}

module.exports = {
  REPO_ROOT,
  SIDECAR_NAME,
  resolveRuntime,
  resolveMediaTools,
  runtimeInfo,
  defaultTemplateDirs,
  inspectPackage,
  validatePackage,
  previewPackage,
  previewCoverLayout,
  extractPackagePreviews,
  renderPackage,
  buildFrameCraftPayload,
  computeAdaptiveShotDurationMs,
  buildVerifiedFacts,
  buildCoverSubtitle,
  ownedCoverFile,
  usesTimelineCover,
  renderJobWithFrameCraft,
};
