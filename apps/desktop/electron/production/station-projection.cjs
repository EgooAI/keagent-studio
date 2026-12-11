const path = require("node:path");
const fs = require("node:fs/promises");
const { randomUUID } = require("node:crypto");
const gpuRenderer = require("../panorama/gpu-renderer.cjs");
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
function cubeNames(cubeFaces) {
  const inputs = faces.map((f) => cubeFaces[f]);
  ensure(
    inputs.every((n) => assetName.test(n)),
    "该拍摄点的 VR 全景图不完整，请重新获取 VR 素材",
  );
  return inputs;
}
async function ensureCubeStrip(dir, cubeFaces, size, signal) {
  const inputs = cubeNames(cubeFaces);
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
async function frameSource(dir, scene, signal) {
  signal?.throwIfAborted();
  // Older selected-shot snapshots retained the spatial work reference but no cube face names.
  const cube =
    scene.cubeFaces ||
    (scene.views?.front === scene.asset &&
      faces.every((face) => scene.views?.[face]) &&
      scene.views) ||
    (scene.spatial &&
      (scene.viewAsset || scene.views?.front === scene.asset) &&
      (await require("./station-views.cjs").readCubeFaces(
        dir,
        scene,
        () => signal?.throwIfAborted(),
        signal,
      )));
  if (cube)
    return {
      cube,
      kind: "cubemap",
      files: cubeNames(cube).map((name) => path.join(dir, "assets", name)),
      input: "c6x1:in_forder=rludfb",
    };
  ensure(assetName.test(scene.asset), "机位素材无效");
  return {
    kind: "equirect",
    files: [path.join(dir, "assets", scene.asset)],
    input: "e",
  };
}
function prepareTaskPanoramas(dir, draft, signal) {
  const template = draft.templateSnapshot;
  if (
    draft.config?.framecraftPackageId ||
    template?.engine === "framecraft" ||
    template?.framecraftPackageId ||
    template?.framecraftPackagePath
  ) {
    return preparePanoramaShots(dir, draft.scenes, signal);
  }
}
async function source(dir, scene, size, signal, resolved) {
  const src = resolved || (await frameSource(dir, scene, signal));
  return {
    file: src.cube
      ? await ensureCubeStrip(dir, src.cube, size, signal)
      : src.files[0],
    input: src.input,
  };
}
// FrameCraft consumes equirectangular panoramas. Direction thumbnails are only for the picker.
async function preparePanoramaShots(
  dir,
  scenes,
  signal,
  allowLocalFiles = false,
) {
  const shots = [];
  const prepared = new Map();
  for (const scene of scenes || []) {
    if (!scene || (scene.kind && scene.kind !== "panorama")) continue;
    const label = scene.room || `镜头 ${shots.length + 1}`;
    try {
      signal?.throwIfAborted();
      const direct = allowLocalFiles && !scene.asset && scene.panorama;
      const src = direct
        ? { files: [direct] }
        : await frameSource(dir, scene, signal);
      const key = JSON.stringify(src.files);
      let panorama = prepared.get(key);
      if (!panorama) {
        let faceSize;
        for (const file of src.files) {
          const bytes = await fs.readFile(file);
          if (!direct)
            ensure(
              hash(bytes) === path.parse(file).name,
              "原图内容已改变，请重新获取房源素材",
            );
          const size = require("./spatial-source.cjs").probeImageDimensions(
            bytes,
          );
          ensure(size, "图片无法读取，请重新获取房源素材");
          if (src.cube) {
            faceSize ??= size.width;
            ensure(
              size.width === faceSize && size.height === faceSize,
              "六个方向的图片须为同尺寸方图",
            );
          } else {
            ensure(
              Math.abs(size.width / size.height - 2) < 0.04,
              "缺少完整全景图，请重新获取房源素材",
            );
          }
          await previewImages.verifyImage(file, signal);
        }
        panorama = src.cube
          ? await cachedImage(
              dir,
              "equirect-v1-" + hash(key),
              [
                ...src.files.flatMap((file) => ["-i", file]),
                "-filter_complex",
                "hstack=inputs=6,v360=input=c6x1:in_forder=rludfb:output=e:w=4096:h=2048",
              ],
              signal,
            )
          : src.files[0];
        prepared.set(key, panorama);
      }
      shots.push({
        id: scene.id || `shot-${shots.length + 1}`,
        name: label,
        panorama,
        yaw_deg: scene.yaw ?? 0,
        pitch_deg: scene.pitch ?? 0,
      });
    } catch (err) {
      signal?.throwIfAborted();
      if (err.code === "ENOSPC" || err.code === "EACCES") throw err;
      throw new Error(
        `${label}：${err.code === "ENOENT" ? "缺少全景素材，请重新获取" : err.message}`,
        { cause: err },
      );
    }
  }
  return shots;
}
async function renderShotFrame(dir, scene, ratio, signal) {
  const lens = lenses[ratio];
  ensure(lens, "取景比例无效");
  const src = await frameSource(dir, scene, signal);
  const size = ratio === "thumb" ? 1024 : 2048;
  // Reuse frame files created before GPU projection without building the strip.
  const basename = src.cube
    ? "cubestrip-" + hash([size, cubeNames(src.cube)]) + ".jpg"
    : scene.asset;
  const filter = projection(
    src.input,
    lens.width,
    lens.height,
    lens.hFov,
    scene.yaw,
    scene.pitch ?? 0,
  );
  const name = "frame-" + hash([basename, filter]);
  const cache = path.join(dir, "cache");
  const target = path.join(cache, name + ".jpg");
  let cached = true;
  try {
    await previewImages.verifyImage(target, signal);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "IMAGE_DECODE_FAILED")
      throw error;
    cached = false;
  }
  if (cached) {
    await Promise.all(
      src.files.map((file) => previewImages.verifyImage(file, signal)),
    );
    signal?.throwIfAborted();
    return target;
  }
  let bytes;
  try {
    bytes = await gpuRenderer.renderFrame({
      source: src,
      ...lens,
      yaw: scene.yaw,
      pitch: scene.pitch ?? 0,
      signal,
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof gpuRenderer.GpuFallbackError)) throw error;
    const { file } = await source(dir, scene, size, signal, src);
    return cachedImage(dir, name, ["-i", file, "-vf", filter], signal);
  }
  await fs.mkdir(cache, { recursive: true });
  const temp = path.join(cache, randomUUID() + ".jpg");
  try {
    await fs.writeFile(temp, bytes, { signal });
    await previewImages.verifyImage(temp, signal);
    signal?.throwIfAborted();
    await fs.rename(temp, target);
    return target;
  } finally {
    await fs.rm(temp, { force: true });
  }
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
    if (error.name === "AbortError" || error.code === "IMAGE_DECODE_FAILED")
      throw error;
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
  prepareTaskPanoramas,
  preparePanoramaShots,
  faces,
  assetName,
  ensureCubeStrip,
  source,
  frameSource,
  projection,
  renderShotFrame,
  previewShot,
};
