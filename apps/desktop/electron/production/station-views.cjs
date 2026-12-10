const fs = require("node:fs/promises");
const { existsSync } = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ensure, hash, text, optionalText } = require("../panorama/domain.cjs");
const media = require("../panorama/media.cjs");

const { faces, renderShotFrame } = require("./station-projection.cjs");
const {
  parseShotId,
  formatCustomShotId,
  closeShots,
} = require("./shot-framing.mjs");
const directions = { front: "前方", right: "右侧", back: "后方", left: "左侧" };
const assetName = /^[a-f0-9]{64}\.(jpg|png)$/;

async function storeImage(dir, file, filter, signal) {
  const original = !filter && /\.jpe?g$|\.png$/i.test(file);
  const data = original
    ? await fs.readFile(file)
    : await media.run(
        process.env.FFMPEG_PATH || "ffmpeg",
        [
          "-v",
          "error",
          "-i",
          file,
          ...(filter ? ["-vf", filter] : []),
          "-frames:v",
          "1",
          "-q:v",
          "2",
          "-c:v",
          "mjpeg",
          "-f",
          "image2pipe",
          "pipe:1",
        ],
        dir,
        signal,
        undefined,
        "buffer",
      );
  const ext = data[0] === 0x89 ? "png" : "jpg";
  const asset = hash(data) + "." + ext;
  const target = path.join(dir, "assets", asset);
  if (!(await media.exists(target))) {
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temp = target + "." + randomUUID();
    try {
      await fs.writeFile(temp, data);
      await fs.rename(temp, target);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
  return asset;
}

function options(scene) {
  return Object.entries(directions).map(([face, label]) => ({
    id: scene.id + ":" + face,
    face,
    label,
  }));
}

async function stationSource(dir, scene) {
  let station, folder;
  if (scene.spatial && /^[a-f0-9]{64}$/.test(scene.spatial.workId)) {
    folder = path.join(dir, "spatial", scene.spatial.workId);
    try {
      const json = await fs.readFile(path.join(folder, "work.json"));
      ensure(hash(json) === scene.spatial.workId, "VR 素材索引校验失败");
      station = JSON.parse(json).panorama.list.find(
        (p) => p.index === scene.spatial.panoIndex,
      );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return { station, folder };
}
async function resolveCubeFaces(workflow, owner, scene, assertCurrent, signal) {
  if (scene.cubeFaces) return scene.cubeFaces;
  const cube = await readCubeFaces(
    workflow.directory(owner),
    scene,
    assertCurrent,
    signal,
  );
  if (cube) {
    assertCurrent();
    scene.cubeFaces = cube;
    workflow.persist(owner);
  }
  return cube;
}
async function readCubeFaces(dir, scene, assertCurrent, signal) {
  const { station, folder } = await stationSource(dir, scene);
  if (!station) {
    ensure(
      !scene.spatial || !scene.views || scene.views.front !== scene.asset,
      "该拍摄点的 VR 全景图不完整，请重新获取 VR 素材",
    );
    return null;
  }
  const cube = {};
  for (const face of faces) {
    assertCurrent();
    const name = station[face];
    if (
      !name ||
      path.basename(name) !== name ||
      !(await media.exists(path.join(folder, name)))
    ) {
      ensure(
        scene.asset !== scene.views?.front,
        "该拍摄点的 VR 全景图不完整，请重新获取 VR 素材",
      );
      return null;
    }
    cube[face] =
      scene.views?.[face] ||
      (await storeImage(dir, path.join(folder, name), null, signal));
  }
  return cube;
}
async function resolveViews(workflow, owner, scene, assertCurrent, signal) {
  if (scene.views) return scene.views;
  const dir = workflow.directory(owner);
  ensure(assetName.test(scene.asset), "机位素材无效");
  const { station, folder } = await stationSource(dir, scene);
  const views = {};
  for (const face of Object.keys(directions)) {
    assertCurrent();
    const original = station?.[face];
    if (
      original &&
      path.basename(original) === original &&
      (await media.exists(path.join(folder, original)))
    ) {
      views[face] = await storeImage(
        dir,
        path.join(folder, original),
        null,
        signal,
      );
    } else {
      // The cube layout matches the face order used by the original importer.
      const column = ["right", "left", "up", "down", "front", "back"].indexOf(
        face,
      );
      views[face] = await storeImage(
        dir,
        path.join(dir, "assets", scene.asset),
        `v360=input=e:output=c6x1:out_forder=rludfb:w=6144:h=1024,crop=1024:1024:${column * 1024}:0`,
        signal,
      );
    }
  }
  assertCurrent();
  scene.views = views;
  workflow.persist(owner);
  return views;
}

function selectedSceneId(shotId) {
  const uuid = hash(["station-view", shotId]);
  return `${uuid.slice(0, 8)}-${uuid.slice(8, 12)}-5${uuid.slice(13, 16)}-8${uuid.slice(17, 20)}-${uuid.slice(20, 32)}`;
}

function restoreShotIds(stations, selected) {
  return selected.flatMap((scene) => {
    for (const station of stations) {
      if (station.asset !== scene.asset) continue;
      const candidates = options(station).map((option) => option.id);
      if (Number.isFinite(scene.yaw))
        candidates.push(
          formatCustomShotId(station.id, scene.yaw, scene.pitch ?? 0),
        );
      const match = candidates.find(
        (shot) => selectedSceneId(shot) === scene.id,
      );
      if (match) return [match];
    }
    return [];
  });
}

// Snapshot selected station views after the template has validated the count.
function normalizeSelectedScenes(workflow, owner, selected) {
  const dir = workflow.directory(owner);
  const metadata = workflow.store(owner).assetMetadata;
  const isAsset = (name) =>
    assetName.test(name) && existsSync(path.join(dir, "assets", name));
  const seen = new Set();
  return selected.map((scene) => {
    ensure(
      /^[a-f0-9-]{36}$/.test(scene.id) && !seen.has(scene.id),
      "空间 ID 无效或重复",
    );
    seen.add(scene.id);
    const kind = scene.kind || "panorama";
    const source = metadata[scene.asset];
    ensure(
      kind !== "panorama" || !source?.kinds.includes("expanded"),
      "AI扩图结果不能作为真实全景图使用",
    );
    ensure(
      kind === "panorama" &&
        (!source || source.kinds.includes("panorama") || scene.spatial),
      "视频制作仅支持原始 VR 全景图，请到房源详情补充素材后重新生成文案",
    );
    ensure(isAsset(scene.asset), "全景原图不存在，请重新导入");
    ensure(
      Number.isFinite(scene.yaw) && Math.abs(scene.yaw) <= 180,
      "初始视角应为 -180° 到 180°",
    );
    if (scene.pitch !== undefined)
      ensure(
        Number.isFinite(scene.pitch) && Math.abs(scene.pitch) <= 18,
        "取景俯仰角无效",
      );
    if (scene.cubeFaces)
      ensure(
        faces.every((face) => isAsset(scene.cubeFaces[face])),
        "机位六面图已失效",
      );
    if (scene.viewAsset)
      ensure(isAsset(scene.viewAsset), "所选方向图不存在，请重新选图");
    if (scene.direction !== undefined)
      ensure([1, -1].includes(scene.direction), "空间镜头方向无效");
    return {
      kind,
      id: scene.id,
      asset: scene.asset,
      room: text(scene.room, "空间名称", 80),
      description: optionalText(scene.description, "空间说明", 1500),
      yaw: scene.yaw,
      direction: scene.direction,
      ...(scene.pitch !== undefined || scene.framing
        ? { pitch: scene.pitch ?? 0 }
        : {}),
      ...(scene.framing && { framing: scene.framing }),
      ...(scene.cubeFaces && { cubeFaces: scene.cubeFaces }),
      ...(scene.viewAsset && { viewAsset: scene.viewAsset }),
      ...(scene.spatial && {
        spatial: require("./spatial-source.cjs").validateSpatialScene(
          dir,
          scene,
        ),
      }),
    };
  });
}

async function selectViews(
  workflow,
  owner,
  scenes,
  ids,
  assertCurrent,
  signal,
  limits,
) {
  const minShots = Number.isInteger(limits?.minShots) ? limits.minShots : 6;
  const maxShots = Number.isInteger(limits?.maxShots) ? limits.maxShots : 6;
  ensure(
    Array.isArray(ids) &&
      ids.length >= minShots &&
      ids.length <= maxShots &&
      new Set(ids).size === ids.length,
    minShots === maxShots
      ? `每套房源必须选满 ${minShots} 张不同的方向图`
      : `每套房源请选择 ${minShots} 至 ${maxShots} 张不同的方向图`,
  );
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const selected = [];
  const shots = ids.map(parseShotId);
  for (const [index, shot] of shots.entries()) {
    ensure(
      !shots.slice(0, index).some((other) => closeShots(shot, other)),
      "同一机位的镜头角度过于接近",
    );
    const { stationId, face, yaw, pitch, framing } = shot;
    const scene = byId.get(stationId);
    ensure(scene, "机位画面已失效，请重新选图");
    await resolveCubeFaces(workflow, owner, scene, assertCurrent, signal);
    const dir = workflow.directory(owner);
    const viewAsset = face
      ? (await resolveViews(workflow, owner, scene, assertCurrent, signal))[
          face
        ]
      : await storeImage(
          dir,
          await renderShotFrame(dir, { ...scene, yaw, pitch }, "thumb", signal),
          null,
          signal,
        );
    assertCurrent();
    const spatial = scene.spatial;
    const hasModel =
      spatial &&
      /^[a-f0-9]{64}$/.test(spatial.workId) &&
      (await media.exists(
        path.join(
          workflow.directory(owner),
          "spatial",
          spatial.workId,
          "work.json",
        ),
      ));
    selected.push({
      ...scene,
      spatial: hasModel ? spatial : undefined,
      id: selectedSceneId(shot.id),
      room: `${scene.room.slice(0, 72)} · ${face ? directions[face] : yaw + "°"}`,
      viewAsset,
      yaw,
      pitch,
      framing,
    });
  }
  return selected;
}
module.exports = {
  normalizeSelectedScenes,
  readCubeFaces,
  parseShotId,
  formatCustomShotId,
  resolveCubeFaces,
  directions,
  options,
  resolveViews,
  selectViews,
  restoreShotIds,
  storeImage,
};
