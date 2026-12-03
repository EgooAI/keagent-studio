const fs = require("node:fs/promises");
const path = require("node:path");
const { run } = require("./media-command.cjs");
const { ensure, hash } = require("./domain.cjs");

// This is the source asset that travels with the opening library. Its video
// packets are copied from the camera file. Only the reviewed audio is retained.
const tag = "keagent-opening-v1 ";
async function packOpening(
  source,
  preview,
  duration,
  videoEnd,
  edited,
  scratch,
  signal,
) {
  const format =
    path.extname(source).toLowerCase() === ".mkv" ? "matroska" : "mov";
  const file = path.join(scratch, "opening-master");
  const recipe = { duration, videoEnd: Math.min(videoEnd, duration), edited };
  const args = [
    "-v",
    "error",
    "-y",
    "-fflags",
    "+discardcorrupt",
    "-f",
    format,
    ...(edited ? ["-t", String(recipe.videoEnd)] : []),
    "-i",
    source,
    "-f",
    "mov",
    "-i",
    preview,
    "-map",
    "0:V:0",
    "-map",
    "1:a:0?",
    "-c",
    "copy",
    "-map_metadata",
    "-1",
    "-map_chapters",
    "-1",
    "-metadata",
    "comment=" + tag + JSON.stringify(recipe),
  ];
  const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
  try {
    await run(
      ffmpeg,
      [...args, "-movflags", "+faststart+use_metadata_tags", "-f", "mp4", file],
      scratch,
      signal,
    );
  } catch {
    signal.throwIfAborted();
    // Preserve codecs such as ProRes in their native container if MP4 cannot mux them.
    const options =
      format === "mov"
        ? ["-movflags", "+faststart+use_metadata_tags"]
        : ["-fflags", "+bitexact"];
    await run(
      ffmpeg,
      [...args, ...options, "-f", format, file],
      scratch,
      signal,
    );
  }
  return file;
}

async function openingFormat(file) {
  const handle = await fs.open(file, "r");
  try {
    const header = Buffer.alloc(4);
    await handle.read(header, 0, 4, 0);
    return header.readUInt32BE() === 0x1a45dfa3 ? "matroska" : "mov";
  } finally {
    await handle.close();
  }
}

async function sourceRecipe(file, info) {
  const tags = info.format?.tags;
  const comment = tags?.comment ?? tags?.COMMENT;
  if (!comment?.startsWith(tag)) return;
  const recipe = JSON.parse(comment.slice(tag.length));
  ensure(
    Number.isFinite(recipe.duration) &&
      recipe.duration >= 2 &&
      recipe.duration <= 30 &&
      Number.isFinite(recipe.videoEnd) &&
      recipe.videoEnd > 0 &&
      recipe.videoEnd <= recipe.duration &&
      typeof recipe.edited === "boolean" &&
      path.basename(file, ".mp4") === hash(await fs.readFile(file)),
    "开场原片校验失败，请重新取回或导入",
  );
  return recipe;
}

function frameRate(value) {
  const [numerator, denominator] = String(value).split("/").map(Number);
  return numerator / denominator;
}

// Average fps alone can also describe unevenly spaced phone footage. Check
// presentation timestamps before putting a copied stream on the CFR timeline.
async function canCopyOpening(file, check, width, height, fps, frames, signal) {
  const video = check.info.streams.find(
    (s) => s.codec_type === "video" && !s.disposition?.attached_pic,
  );
  if (
    check.master?.edited ||
    check.issue ||
    !video ||
    video.codec_name !== "h264" ||
    video.pix_fmt !== "yuv420p" ||
    video.width !== width ||
    video.height !== height ||
    ![undefined, "1:1", "N/A"].includes(video.sample_aspect_ratio) ||
    ![undefined, "progressive", "unknown"].includes(video.field_order) ||
    video.side_data_list?.some(
      (side) => side.side_data_type === "Display Matrix",
    ) ||
    Math.abs(Number(video.start_time || 0)) > 0.001 ||
    Math.abs(frameRate(video.avg_frame_rate) - fps) > 0.01
  )
    return false;
  const output = await run(
    process.env.FFPROBE_PATH || "ffprobe",
    [
      "-v",
      "error",
      "-f",
      check.format,
      "-select_streams",
      "V:0",
      "-show_packets",
      "-show_entries",
      "packet=pts_time,duration_time,flags",
      "-of",
      "json",
      file,
    ],
    path.dirname(file),
    signal,
  );
  const packets = JSON.parse(output).packets || [];
  if (
    packets.length !== frames ||
    !packets[0]?.flags.includes("K") ||
    packets.some((p) => p.flags.includes("D") || p.flags.includes("C"))
  )
    return false;
  packets.sort((a, b) => Number(a.pts_time) - Number(b.pts_time));
  return packets.every(
    (p, i) =>
      Math.abs(Number(p.pts_time) - i / fps) < 0.0011 &&
      Math.abs(Number(p.duration_time) - 1 / fps) < 0.0011,
  );
}

async function copyOpening(
  file,
  check,
  width,
  height,
  fps,
  frames,
  output,
  signal,
) {
  try {
    if (
      !(await canCopyOpening(file, check, width, height, fps, frames, signal))
    )
      return false;
    await run(
      process.env.FFMPEG_PATH || "ffmpeg",
      [
        "-v",
        "error",
        "-y",
        "-f",
        check.format,
        "-i",
        file,
        "-map",
        "0:V:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:v",
        "copy",
        // Match the timescale of the other 25/30 fps libx264 clips before concat.
        "-video_track_timescale",
        String(fps * 512),
        output,
      ],
      path.dirname(output),
      signal,
    );
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

module.exports = { packOpening, openingFormat, sourceRecipe, copyOpening };
