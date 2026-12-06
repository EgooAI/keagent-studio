const path = require("node:path");
const previewImages = require("../panorama/preview-images.cjs");
const { hash, ensure } = require("../panorama/domain.cjs");
const { lenses, headings } = require("./shot-framing.mjs");
const faces = ["right", "left", "up", "down", "front", "back"];
const assetName = /^[a-f0-9]{64}\.(jpg|png)$/;
function projection(input, width, height, hFov, yaw, pitch, name = "v360") {
  const vFov =
    (2 * Math.atan((Math.tan((hFov * Math.PI) / 360) * height) / width) * 180) /
    Math.PI;
  return `${name}=input=${input}:output=flat:w=${width}:h=${height}:h_fov=${hFov}:v_fov=${vFov}:yaw=${yaw}:pitch=${pitch}:reset_rot=1`;
}
async function cachedImage(dir, name, args, signal) {
  return previewImages.cachedImage(
    path.join(dir, "cache", name + ".jpg"),
    args,
    signal,
  );
}
async function ensureCubeStrip(dir, cubeFaces, size, signal) {
  const inputs = faces.map((f) => cubeFaces[f]);
  ensure(
    inputs.every((n) => assetName.test(n)),
    "该拍摄点的 VR 全景图不完整，请重新获取 VR 素材",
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
async function previewShot(dir, station, shot, prepare) {
  try {
    await prepare();
    return await renderShotFrame(
      dir,
      { ...station, yaw: shot.yaw, pitch: shot.pitch },
      "thumb",
    );
  } catch (error) {
    // A level cardinal shot can be reconstructed from its own cube face alone.
    const face = Object.keys(headings).find(
      (name) => headings[name] === shot.yaw,
    );
    const image = station.views?.[face] || station.cubeFaces?.[face];
    if (shot.pitch !== 0 || !face || !assetName.test(image)) throw error;
    const file = path.join(dir, "assets", image);
    await previewImages.verifyImage(file);
    const { width, height } = lenses.thumb;
    return cachedImage(dir, "frame-" + hash(["face", image, width, height]), [
      "-i",
      file,
      "-vf",
      `scale=${width}:${width},crop=${width}:${height}`,
    ]);
  }
}
module.exports = {
  faces,
  assetName,
  ensureCubeStrip,
  source,
  projection,
  renderShotFrame,
  previewShot,
};
