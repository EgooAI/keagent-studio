const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { hash, ensure } = require("../panorama/domain.cjs");
const { lenses } = require("./shot-framing.mjs");
const faces = ["right", "left", "up", "down", "front", "back"];
const assetName = /^[a-f0-9]{64}\.(jpg|png)$/;
function projection(input, width, height, hFov, yaw, pitch, name = "v360") {
  const vFov =
    (2 * Math.atan((Math.tan((hFov * Math.PI) / 360) * height) / width) * 180) /
    Math.PI;
  return `${name}=input=${input}:output=flat:w=${width}:h=${height}:h_fov=${hFov}:v_fov=${vFov}:yaw=${yaw}:pitch=${pitch}:reset_rot=1`;
}
async function cachedImage(dir, name, args, signal) {
  const { exists, run } = require("../panorama/media.cjs");
  const folder = path.join(dir, "cache");
  const file = path.join(folder, name + ".jpg");
  if (await exists(file)) return file;
  await fs.mkdir(folder, { recursive: true });
  const tmp = path.join(folder, randomUUID() + ".jpg");
  try {
    await run(
      process.env.FFMPEG_PATH || "ffmpeg",
      ["-v", "error", ...args, "-frames:v", "1", "-q:v", "2", tmp],
      folder,
      signal,
    );
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
  return file;
}
async function ensureCubeStrip(dir, cubeFaces, size, signal) {
  const inputs = faces.map((f) => cubeFaces[f]);
  ensure(
    inputs.every((n) => assetName.test(n)),
    "六面图素材无效",
  );
  const scales = inputs.map(
    (_, i) => `[${i}:v]scale=${size}:${size},setsar=1[c${i}]`,
  );
  const filter = [
    ...scales,
    inputs.map((_, i) => `[c${i}]`).join("") + "hstack=inputs=6",
  ].join(";");
  return cachedImage(
    dir,
    "cubestrip-" + hash([size, inputs]),
    [
      ...inputs.flatMap((n) => ["-i", path.join(dir, "assets", n)]),
      "-filter_complex",
      filter,
    ],
    signal,
  );
}
async function source(dir, scene, size, signal) {
  // Older selected-shot snapshots retained the spatial work reference but no cube face names.
  const cube =
    scene.cubeFaces ||
    (scene.viewAsset &&
      scene.spatial &&
      (await require("./station-views.cjs").readCubeFaces(
        dir,
        scene,
        () => signal?.throwIfAborted(),
        signal,
      )));
  if (cube)
    return {
      file: await ensureCubeStrip(dir, cube, size, signal),
      input: "c6x1:in_forder=rludfb",
    };
  ensure(assetName.test(scene.asset), "机位素材无效");
  return { file: path.join(dir, "assets", scene.asset), input: "e" };
}
async function renderShotFrame(dir, scene, ratio, signal) {
  const lens = lenses[ratio];
  ensure(lens, "取景比例无效");
  const { file, input } = await source(
    dir,
    scene,
    ratio === "thumb" ? 1024 : 2048,
    signal,
  );
  const filter = projection(
    input,
    lens.width,
    lens.height,
    lens.hFov,
    scene.yaw,
    scene.pitch ?? 0,
  );
  return cachedImage(
    dir,
    "frame-" + hash([path.basename(file), filter]),
    ["-i", file, "-vf", filter],
    signal,
  );
}
module.exports = {
  faces,
  assetName,
  ensureCubeStrip,
  source,
  projection,
  renderShotFrame,
};
