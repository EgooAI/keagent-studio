const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const execute = promisify(execFile);
const tolerance = 0.15;
const maxSeconds = 30;

function trackEnd(stream, origin) {
  const length = Number(stream?.duration);
  return Number.isFinite(length)
    ? length + (Number(stream.start_time) || 0) - origin
    : 0;
}

// framecrc emits the presentation timestamp and duration of every decoded packet.
// Scaling the decoded video keeps the report small. A strict decoder failure still
// leaves the timestamps of the successfully decoded prefix on stdout.
async function inspectOpening(file, info, signal, format = "mov", seconds) {
  const picture = info?.streams?.find(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  if (!picture) throw Error("开场视频缺少可读取的画面轨，请重新选择完整原片");
  const sound = info.streams.find((s) => s.codec_type === "audio");
  const limit = seconds ?? maxSeconds + 0.5;
  const origin = Number(info.format?.start_time) || 0;
  const pictureEnd = trackEnd(picture, origin);
  const soundEnd = trackEnd(sound, origin);
  const container = Number(info.format?.duration) || 0;
  let stdout,
    failed = false;
  try {
    ({ stdout } = await execute(
      process.env.FFMPEG_PATH || "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-xerror",
        "-err_detect",
        "explode",
        "-f",
        format,
        "-i",
        file,
        "-t",
        String(limit),
        "-map",
        "0:V:0",
        "-map",
        "0:a:0?",
        "-vf",
        "scale=2:2",
        "-fps_mode:v",
        "passthrough",
        "-enc_time_base:v",
        "demux",
        // Keep the audio sample clock so closely spaced source timestamps stay ordered.
        "-ac",
        "1",
        "-f",
        "framecrc",
        "pipe:1",
      ],
      { signal, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
    ));
  } catch (error) {
    signal.throwIfAborted();
    if (typeof error.code !== "number" || error.killed)
      throw Error("本机开场视频校验未能完成，请稍后重试");
    stdout = error.stdout || "";
    failed = true;
  }
  const units = [],
    ends = [0, 0];
  for (const line of stdout.split(/\r?\n/)) {
    const unit = /^#tb (\d+): (\d+)\/(\d+)/.exec(line);
    if (unit) units[Number(unit[1])] = Number(unit[2]) / Number(unit[3]);
    else if (/^[01],/.test(line)) {
      const [stream, , pts, duration] = line.split(",", 4).map(Number);
      ends[stream] = Math.max(ends[stream], (pts + duration) * units[stream]);
    }
  }
  const [video, audio] = ends.map((end) => Math.min(limit, end));
  const short = (declared, actual) =>
    Math.min(limit, declared) - actual > tolerance;
  const incomplete =
    short(pictureEnd, video) ||
    short(soundEnd, audio) ||
    short(container, Math.max(video, audio));
  const damaged = failed || incomplete || video <= 0 || (!!sound && audio <= 0);
  // An explicit extraction can finish before the demuxer encounters a bad packet
  // read ahead of its requested endpoint.
  const requestedComplete =
    seconds !== undefined &&
    video >= seconds - 0.001 &&
    (!sound || audio >= Math.min(seconds, soundEnd || seconds) - 0.025);
  let issue;
  if (damaged && !requestedComplete) {
    const usable =
      sound && audio < video && (!soundEnd || short(soundEnd, audio))
        ? Math.min(video, audio)
        : video;
    issue = { kind: "damaged", usable: Math.floor(usable * 1000) / 1000 };
  } else if (audio - video > tolerance) {
    const audioEnd = seconds === undefined ? Math.max(soundEnd, audio) : audio;
    issue = {
      kind: "tail",
      video,
      audio: audioEnd,
      canKeep: audioEnd <= maxSeconds + 0.001,
    };
  }
  return { video, audio, container, issue };
}

function damageMessage(usable) {
  return usable >= 2
    ? `视频在约 ${usable.toFixed(1)} 秒处中断。可在开场视频中检查并保留可播放片段，或重新选择完整原片。`
    : `仅能连续播放约 ${usable.toFixed(1)} 秒，开场至少需要 2 秒，请重新选择完整原片。`;
}

module.exports = { inspectOpening, damageMessage, maxSeconds, tolerance };
