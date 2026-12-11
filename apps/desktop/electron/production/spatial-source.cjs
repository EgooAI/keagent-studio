const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const domain = require("../panorama/domain.cjs");
const media = require("../panorama/media.cjs");
const { isPanorama, partialGallery } = require("./factory.cjs");
const faces = ["right", "left", "up", "down", "front", "back"];
const maxSpatialPoints = 200;
const maxSpatialAssets = 1265; // One shared manifest budget for the model, textures and cubemap faces.
const maxSpatialAssetBytes = 32 * 1024 * 1024;
const {
  sourceURL,
  download,
  maxSpatialBytes,
} = require("./spatial-download.cjs");
const galleryViewer = require("./spatial-gallery-viewer.cjs");
const stationViews = require("./station-views.cjs");
const { jpegDimensions } = require("../panorama/preview-images.cjs");
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

function dimensions(width, height) {
  return width && height ? { width, height } : null;
}

function webpDimensions(bytes) {
  const limit = 8 + bytes.readUInt32LE(4);
  if (limit > bytes.length) return null;
  for (let pos = 12; pos + 8 <= limit;) {
    const type = bytes.toString("latin1", pos, pos + 4);
    const length = bytes.readUInt32LE(pos + 4);
    pos += 8;
    if (pos + length + (length % 2) > limit) return null;
    if (type === "VP8X" && length === 10)
      return dimensions(
        1 + bytes.readUIntLE(pos + 4, 3),
        1 + bytes.readUIntLE(pos + 7, 3),
      );
    if (type === "VP8L" && length >= 5 && bytes[pos] === 0x2f) {
      const bits = bytes.readUInt32LE(pos + 1);
      if (bits >>> 29) return null;
      return dimensions(1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff));
    }
    if (
      type === "VP8 " &&
      length >= 10 &&
      !(bytes[pos] & 1) &&
      bytes.readUIntBE(pos + 3, 3) === 0x9d012a
    )
      return dimensions(
        bytes.readUInt16LE(pos + 6) & 0x3fff,
        bytes.readUInt16LE(pos + 8) & 0x3fff,
      );
    pos += length + (length % 2);
  }
  return null;
}

function boxAt(bytes, pos, end) {
  if (pos + 8 > end) return null;
  let size = bytes.readUInt32BE(pos);
  const header = size === 1 ? 16 : 8;
  if (pos + header > end) return null;
  if (size === 1) size = Number(bytes.readBigUInt64BE(pos + 8));
  else if (!size) size = end - pos;
  if (size < header || size > end - pos) return null;
  return {
    type: bytes.toString("latin1", pos + 4, pos + 8),
    start: pos + header,
    end: pos + size,
  };
}

function* boxes(bytes, start, end) {
  for (let pos = start; pos < end;) {
    const box = boxAt(bytes, pos, end);
    if (!box) throw new RangeError();
    yield box;
    pos = box.end;
  }
}

function hasAvifBrand(bytes) {
  const ftyp = boxAt(bytes, 0, bytes.length);
  if (ftyp?.type !== "ftyp") return false;
  const { start, end } = ftyp;
  if (end - start < 8 || (end - start) % 4) return false;
  for (let pos = start; pos < end; pos += 4)
    if (
      pos !== start + 4 &&
      ["avif", "avis", "mif1", "msf1"].includes(
        bytes.toString("latin1", pos, pos + 4),
      )
    )
      return true;
  return false;
}

// A container may include thumbnails, alpha planes, or grid tiles. In that
// case only an ispe associated with the primary item describes its canvas.
function primaryProperties(bytes, box, primary) {
  if (box.end - box.start < 8) return null;
  const version = bytes[box.start];
  const flags = bytes.readUIntBE(box.start + 1, 3);
  if (version > 1 || flags > 1) return null;
  const idBytes = version ? 4 : 2;
  const indexBytes = flags ? 2 : 1;
  const items = bytes.readUInt32BE(box.start + 4);
  let indices;
  let pos = box.start + 8;
  for (let i = 0; i < items; i++) {
    if (pos + idBytes + 1 > box.end) return null;
    const id = bytes.readUIntBE(pos, idBytes);
    pos += idBytes;
    const count = bytes[pos++];
    if (pos + count * indexBytes > box.end) return null;
    if (id === primary) {
      if (indices) return null;
      indices = new Set();
      for (let j = 0; j < count; j++)
        indices.add(
          bytes.readUIntBE(pos + j * indexBytes, indexBytes) &
            (flags ? 0x7fff : 0x7f),
        );
    }
    pos += count * indexBytes;
  }
  return pos === box.end ? indices : null;
}

function avifDimensions(bytes) {
  try {
    let meta, primary, properties, associations;
    for (const box of boxes(bytes, 0, bytes.length)) {
      if (box.type === "meta") {
        if (meta) return null;
        meta = box;
      }
    }
    if (!meta || meta.end - meta.start < 4 || bytes.readUInt32BE(meta.start))
      return null;
    for (const box of boxes(bytes, meta.start + 4, meta.end)) {
      if (box.type === "pitm") {
        const version = bytes[box.start];
        const length = version ? 4 : 2;
        if (
          primary !== undefined ||
          version > 1 ||
          box.end - box.start !== 4 + length
        )
          return null;
        primary = bytes.readUIntBE(box.start + 4, length);
      }
      if (box.type !== "iprp") continue;
      for (const child of boxes(bytes, box.start, box.end)) {
        if (child.type === "ipco") {
          if (properties) return null;
          properties = child;
        }
        if (child.type === "ipma") {
          if (associations) return null;
          associations = child;
        }
      }
    }
    if (!properties) return null;
    const indices = associations
      ? primaryProperties(bytes, associations, primary)
      : undefined;
    if (associations && !indices?.size) return null;
    let index = 0,
      result = null;
    for (const box of boxes(bytes, properties.start, properties.end)) {
      index++;
      if (
        box.type === "irot" &&
        (box.end - box.start !== 1 || bytes[box.start] & 1)
      )
        return null;
      if (indices && !indices.has(index)) continue;
      if (box.type === "clap") return null;
      if (box.type !== "ispe") continue;
      if (result || box.end - box.start !== 12 || bytes.readUInt32BE(box.start))
        return null;
      result = dimensions(
        bytes.readUInt32BE(box.start + 4),
        bytes.readUInt32BE(box.start + 8),
      );
      if (!result) return null;
    }
    return indices && Math.max(...indices) > index ? null : result;
  } catch (error) {
    if (error instanceof RangeError) return null;
    throw error;
  }
}

function probeImageDimensions(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 4) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegDimensions(bytes);
  if (
    bytes.length >= 33 &&
    bytes.subarray(0, 8).equals(pngSignature) &&
    bytes.readUInt32BE(8) === 13 &&
    bytes.toString("latin1", 12, 16) === "IHDR"
  )
    return dimensions(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  if (
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  )
    return webpDimensions(bytes);
  if (hasAvifBrand(bytes)) return avifDimensions(bytes);
  return null;
}

function usableDimensions(size) {
  return (
    size &&
    size.width > 0 &&
    size.height > 0 &&
    size.width <= 8192 &&
    size.height <= 8192
  );
}
function parseWork(html) {
  let found, gallery;
  function visit(value, depth = 0) {
    if (!value || typeof value !== "object" || depth > 16 || found) return;
    if (
      !gallery &&
      value.panorama?.list?.length &&
      Array.isArray(value.panorama.list)
    )
      gallery = value;
    if (
      Array.isArray(value.observers) &&
      Array.isArray(value.panorama?.list) &&
      value.model
    ) {
      found = value;
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (
        (key === "defaultWork" || key === "work") &&
        typeof child === "string" &&
        child.trimStart().startsWith("{")
      ) {
        try {
          visit(JSON.parse(child), depth + 1);
        } catch {}
      } else {
        visit(child, depth + 1);
      }
    }
  }
  for (const match of html.matchAll(
    /<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi,
  )) {
    try {
      visit(
        JSON.parse(
          match[1]
            .trim()
            .replace(/^<!--\s*/, "")
            .replace(/\s*-->$/, ""),
        ),
      );
    } catch {}
    if (found) break;
  }
  domain.ensure(
    found || gallery,
    "该 VR 页面没有提供公开空间模型或全景原图，请确认房源链接仍可用于看房",
  );
  return found || gallery;
}

const vector = (value) =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every(
    (v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100000,
  );
const pointID = (value) =>
  Number.isSafeInteger(value) && value >= 0 && value <= 1000000;
function normalizeWork(raw, pageURL) {
  domain.ensure(
    raw?.model?.type === 0 &&
      raw?.panorama?.type === 0 &&
      Array.isArray(raw.observers) &&
      raw.observers.length >= 2 &&
      Array.isArray(raw.panorama.list) &&
      raw.panorama.list.length === raw.observers.length,
    "空间模型格式不受支持；需要至少 2 个带位置的原始全景点位",
  );
  domain.ensure(
    raw.observers.length <= maxSpatialPoints,
    `该 VR 有 ${raw.observers.length} 个全景点位，最多支持导入 ${maxSpatialPoints} 个`,
  );
  domain.ensure(
    typeof raw.code === "string" && /^[\w-]{1,160}$/.test(raw.code),
    "VR 空间标识无效",
  );
  const observers = raw.observers.map((o) => {
    const q = o.quaternion;
    domain.ensure(
      pointID(o.index) &&
        vector(o.position) &&
        q &&
        [q.w, q.x, q.y, q.z].every(
          (n) => typeof n === "number" && Number.isFinite(n),
        ) &&
        Math.abs(Math.hypot(q.w, q.x, q.y, q.z) - 1) < 0.01,
      "VR 点位坐标或旋转数据无效",
    );
    domain.ensure(
      Array.isArray(o.accessible_nodes) &&
        o.accessible_nodes.length <= maxSpatialPoints &&
        o.accessible_nodes.every(pointID),
      "VR 可达点位数据无效",
    );
    const room = [o.room_name, o.roomName, o.room?.name, o.room, o.name]
      .find((v) => typeof v === "string" && v.trim())
      ?.trim()
      .slice(0, 80);
    return {
      index: o.index,
      ...(room ? { room } : {}),
      position: [...o.position],
      quaternion: { w: q.w, x: q.x, y: q.y, z: q.z },
      accessible_nodes: [...new Set(o.accessible_nodes)],
      visible_nodes: Array.isArray(o.visible_nodes)
        ? o.visible_nodes.filter(pointID)
        : [],
      ...(vector(o.standing_position)
        ? { standing_position: [...o.standing_position] }
        : {}),
      floor_index: Number.isSafeInteger(o.floor_index) ? o.floor_index : 0,
    };
  });
  const indices = new Set(observers.map((o) => o.index));
  domain.ensure(indices.size === observers.length, "VR 点位编号重复");
  for (const o of observers) {
    o.visible_nodes = o.visible_nodes.filter((index) => indices.has(index));
  }
  const assets = [];
  function asset(value, name, base, model = false) {
    const url = sourceURL(value, true, base).href;
    const extension = model
      ? ".at3d"
      : path.extname(new URL(url).pathname).toLowerCase();
    domain.ensure(
      model
        ? /\.at3d$/i.test(new URL(url).pathname)
        : [".jpg", ".jpeg", ".png", ".webp", ".avif"].includes(extension),
      "VR 素材格式不受支持",
    );
    const file = name + extension;
    assets.push({ source: url, file, model });
    return file;
  }
  domain.ensure(
    Array.isArray(raw.model.material_textures) &&
      raw.model.material_textures.length >= 1,
    "VR 模型缺少纹理",
  );
  domain.ensure(
    1 +
      raw.model.material_textures.length +
      raw.panorama.list.length * faces.length <=
      maxSpatialAssets,
    `该 VR 有 ${raw.model.material_textures.length} 张模型纹理，模型和全景素材合计超过 ${maxSpatialAssets} 个文件`,
  );
  const workBase = new URL(raw.base_url || pageURL, pageURL);
  const materialBase = new URL(
    raw.model.material_base_url || workBase,
    workBase,
  );
  const panoramaBase = new URL(raw.panorama.base_url || workBase, workBase);
  const model = {
    type: 0,
    file_url: asset(raw.model.file_url, "model", workBase, true),
    material_base_url: "./",
    material_textures: raw.model.material_textures.map((url, i) =>
      asset(url, `texture_${i}`, materialBase),
    ),
  };
  const seen = new Set();
  const list = raw.panorama.list.map((p) => {
    domain.ensure(
      pointID(p.index) && indices.has(p.index) && !seen.has(p.index),
      "VR 全景与点位编号不匹配",
    );
    seen.add(p.index);
    const faceLabels = {
      front: "正面",
      back: "背面",
      left: "左侧",
      right: "右侧",
      up: "顶部",
      down: "地面",
    };
    return {
      index: p.index,
      ...Object.fromEntries(
        faces.map((face) => {
          domain.ensure(
            typeof p[face] === "string" && p[face],
            `VR 拍摄点 ${p.index + 1} 缺少${faceLabels[face] || "部分"}画面，请重新获取房源 VR 链接`,
          );
          return [
            face,
            asset(p[face], `pano-${p.index}-${face}`, panoramaBase),
          ];
        }),
      ),
      hdr: false,
      size_list: [2048],
    };
  });
  for (const observer of observers) {
    domain.ensure(
      targetsFor(observers, observer.index).length,
      `点位 ${observer.index} 没有可移动的相邻位置`,
    );
  }
  const first =
    observers.find((o) => o.index === raw.initial?.pano_index) || observers[0];
  return {
    work: {
      code: raw.code,
      model,
      observers,
      panorama: {
        type: 0,
        base_url: "./",
        count: list.length,
        work_code: raw.code,
        list,
      },
      initial: {
        mode: "Panorama",
        pano: first.index,
        panoIndex: first.index,
        pano_index: first.index,
        longitude: 0,
        latitude: 0,
        fov: 84,
        offset: {
          x: first.position[0],
          y: first.position[1],
          z: first.position[2],
        },
        distance: 0,
      },
    },
    assets,
  };
}

function targetsFor(observers, index) {
  const source = observers.find((o) => o.index === index);
  if (!source) return [];
  return observers
    .filter(
      (o) => o.index !== index && source.accessible_nodes.includes(o.index),
    )
    .map((o) => ({
      observer: o,
      distance: Math.hypot(...o.position.map((n, i) => n - source.position[i])),
    }))
    .filter(({ distance }) => distance > 0.05)
    .sort(
      (a, b) => a.distance - b.distance || a.observer.index - b.observer.index,
    )
    .map(({ observer }) => ({
      index: observer.index,
      label: `点位 ${observer.index + 1}`,
    }));
}

// Draft metadata is untrusted: derive its graph and image association from the
// immutable, content-addressed import instead of accepting the caller's targets.
function validateSpatialScene(ownerDir, scene) {
  if (!scene.spatial) return undefined;
  const { workId, panoIndex, targetPanoIndex } = scene.spatial;
  domain.ensure(
    typeof workId === "string" &&
      /^[a-f0-9]{64}$/.test(workId) &&
      pointID(panoIndex) &&
      pointID(targetPanoIndex),
    "空间模型或点位标识无效",
  );
  const file = path.join(ownerDir, "spatial", workId, "work.json");
  domain.ensure(fsSync.existsSync(file), "空间模型不存在，请重新导入 VR 链接");
  domain.ensure(
    fsSync.statSync(file).size <= 8 * 1024 * 1024,
    "空间模型数据过大",
  );
  const json = fsSync.readFileSync(file);
  domain.ensure(
    domain.hash(json) === workId,
    "空间模型校验失败，请重新导入 VR 链接",
  );
  const work = JSON.parse(json.toString("utf8"));
  domain.ensure(
    work._keagent?.schemaVersion === 1 &&
      Array.isArray(work.observers) &&
      Array.isArray(work._keagent.panoramas) &&
      work._keagent.panoramas.some(
        (p) => p.index === panoIndex && p.asset === scene.asset,
      ),
    "全景图片与空间点位不匹配，请重新选择素材",
  );
  const targets = targetsFor(work.observers, panoIndex);
  domain.ensure(
    targets.some((t) => t.index === targetPanoIndex),
    "目标点位不可达或位置相同",
  );
  return { workId, panoIndex, targetPanoIndex, targets };
}

function checkRecoverable(error, signal) {
  signal.throwIfAborted();
  if (
    ["ENOSPC", "ENOENT", "EACCES", "EPERM", "EROFS", "EIO"].includes(error.code)
  )
    throw error;
}

function sceneID(parts) {
  const uuid = domain.hash(parts);
  return `${uuid.slice(0, 8)}-${uuid.slice(8, 12)}-5${uuid.slice(13, 16)}-8${uuid.slice(17, 20)}-${uuid.slice(20, 32)}`;
}

// A complete cubemap remains usable for selecting and rotating shots even when
// the viewer publishes no geometry or its model and textures are unavailable.
function galleryPlan(raw, pageURL) {
  const list = [],
    assets = [],
    indices = new Set();
  const workBase = new URL(raw.base_url || pageURL, pageURL);
  const base = new URL(raw.panorama.base_url || workBase, workBase);
  let firstError;
  for (const [ordinal, p] of raw.panorama.list.entries()) {
    if (list.length === maxSpatialPoints) break;
    const index = pointID(p?.index) ? p.index : ordinal;
    if (indices.has(index)) continue;
    const station = { index };
    for (const face of faces) {
      try {
        domain.ensure(
          typeof p?.[face] === "string" && p[face],
          `点位 ${index + 1} 缺少 ${face} 面原图`,
        );
        const source = sourceURL(p[face], true, base);
        const ext = path.extname(source.pathname).toLowerCase();
        const suffix = [".jpg", ".jpeg", ".png", ".webp", ".avif"].includes(ext)
          ? ext
          : ".img";
        station[face] = `pano-${index}-${face}${suffix}`;
        assets.push({ file: station[face], source: source.href, model: false });
      } catch (error) {
        firstError ??= error;
      }
    }
    if (faces.some((face) => station[face])) {
      indices.add(index);
      list.push(station);
    }
  }
  return { work: { observers: [], panorama: { list } }, assets, firstError };
}

async function saveSpatialWork(
  workflow,
  owner,
  work,
  assets,
  stations,
  temp,
  base,
  source,
  assertCurrent,
) {
  work._keagent = {
    schemaVersion: 1,
    assets: assets.map(({ file, sha256, bytes }) => ({
      file,
      sha256,
      bytes,
    })),
    panoramas: stations.map(({ index, asset }) => ({ index, asset })),
  };
  const json = JSON.stringify(work, null, 2) + "\n";
  const workId = domain.hash(json);
  const destination = path.join(base, workId);
  const scenes = [];
  for (const pano of stations) {
    const scene = {
      asset: pano.asset,
      views: pano.views,
      kind: "panorama",
      category: "panorama",
      description: "",
      room:
        work.observers.find((o) => o.index === pano.index)?.room ||
        `点位 ${pano.index + 1}`,
      url: workflow.url(owner, "assets/" + pano.asset),
    };
    const targets = targetsFor(work.observers, pano.index);
    const from = work.observers.find((o) => o.index === pano.index).position;
    const to = work.observers.find(
      (o) => o.index === targets[0].index,
    ).position;

    scenes.push({
      ...scene,
      id: sceneID(["spatial-scene", workId, pano.index]),
      yaw:
        (Math.atan2(-(to[0] - from[0]), -(to[2] - from[2])) * 180) / Math.PI ||
        0,
      spatial: {
        workId,
        panoIndex: pano.index,
        targetPanoIndex: targets[0].index,
        targets,
      },
    });
    assertCurrent();
  }
  await fs.writeFile(path.join(temp, "work.json"), json);
  await fs.writeFile(
    path.join(temp, "source.json"),
    JSON.stringify(
      {
        schemaVersion: 1,
        source,
        workId,
        workCode: work.code,
        fetchedAt: new Date().toISOString(),
        assets,
      },
      null,
      2,
    ) + "\n",
  );
  try {
    const existing = await fs.readFile(path.join(destination, "work.json"));
    domain.ensure(
      domain.hash(existing) === workId,
      "已导入的空间模型已改变，请检查本机素材",
    );
    for (const asset of assets)
      domain.ensure(
        domain.hash(await fs.readFile(path.join(destination, asset.file))) ===
          asset.sha256,
        "已导入的空间素材已改变",
      );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fs.rename(temp, destination);
  }
  return { scenes, workId };
}

async function importProperty(
  workflow,
  owner,
  property,
  input,
  assertCurrent,
  onProgress = () => {},
  controller = new AbortController(),
) {
  function progress(phase, completed, total) {
    onProgress(phase, completed, total);
    workflow.notifyEvent?.("vr");
  }
  domain.ensure(
    property && property.id === input.propertyId && !property.sample,
    "房源不存在或不支持导入空间，请重新选择",
  );
  const source = sourceURL(property.details?.vrUrl).href;
  if (
    input.onlyIfMissing &&
    workflow.cloudProperties?.().includes(property.id)
  ) {
    assertCurrent();
    await workflow.ensureCloudProperty(owner, property.id);
    assertCurrent();
    const restored = workflow.store(owner).imports[property.id];
    const scenes = restored?.scenes?.filter(isPanorama);
    if (scenes?.length && !partialGallery(restored))
      return {
        count: scenes.length,
        scenes,
        workId: restored.spatial?.workId,
      };
  }
  controller.signal.throwIfAborted();
  workflow.previews.add(controller);
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(30 * 60 * 1000),
  ]);
  const base = path.resolve(workflow.directory(owner), "spatial");
  let temp;
  try {
    await fs.mkdir(base, { recursive: true });
    temp = await fs.mkdtemp(path.join(base, ".import-"));
    const budget = { bytes: 0 };
    const html = await module.exports.download(
      source,
      signal,
      budget,
      8 * 1024 * 1024,
    );
    const pageURL = budget.pageURL || source;
    let raw,
      readLive = false;
    try {
      raw = parseWork(html.toString("utf8"));
    } catch {
      raw = await galleryViewer.readViewerGallery(pageURL, signal);
      readLive = true;
    }
    let work, assets, fallbackReason, firstError;
    try {
      ({ work, assets } = normalizeWork(raw, pageURL));
    } catch (error) {
      fallbackReason = error.message;
      try {
        ({ work, assets, firstError } = galleryPlan(raw, pageURL));
      } catch (invalidBase) {
        assets = [];
        firstError = invalidBase;
      }
      if (!assets.length && !readLive) {
        raw = await galleryViewer.readViewerGallery(pageURL, signal);
        ({ work, assets, firstError } = galleryPlan(raw, pageURL));
      }
      if (!assets.length)
        throw firstError || new Error("该房源没有可读取的全景原图");
    }
    let next = 0;
    let downloaded = 0;
    progress("downloading", 0, assets.length);
    const downloads = Array.from({ length: 8 }, async () => {
      for (;;) {
        const index = next++;
        if (index >= assets.length) return;
        const asset = assets[index];
        try {
          if (budget.bytes >= maxSpatialBytes)
            throw new Error("VR 素材超过导入大小限制");
          const bytes = await module.exports
            .download(asset.source, signal, budget, maxSpatialAssetBytes, true)
            .catch((error) => {
              signal.throwIfAborted();
              throw Object.assign(
                new Error(
                  /[\u4e00-\u9fff]/.test(String(error.message || ""))
                    ? error.message
                    : "部分房间的 VR 图片下载失败，请检查网络后重试",
                ),
                {
                  cause: error,
                  technicalDetail: `${asset.file}: ${error.message}`,
                },
              );
            });
          domain.ensure(bytes.length > 32, "VR 素材为空或损坏");
          if (asset.file.endsWith(".img")) {
            const type = bytes.toString("ascii", 0, 12);
            domain.ensure(
              bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
                bytes.subarray(0, 8).equals(pngSignature) ||
                (type.startsWith("RIFF") && type.endsWith("WEBP")) ||
                hasAvifBrand(bytes),
              "素材未返回可识别的图片",
            );
          }
          await fs.writeFile(path.join(temp, asset.file), bytes);
          Object.assign(asset, {
            sha256: domain.hash(bytes),
            bytes: bytes.length,
          });
          if (!asset.model) {
            let stream = probeImageDimensions(bytes);
            if (!usableDimensions(stream)) {
              const info = await media.probe(asset.file, temp, signal);
              stream = info.streams.find((s) => s.codec_type === "video");
            }
            domain.ensure(
              usableDimensions(stream),
              "部分 VR 画面图片异常，无法识别尺寸",
            );
            asset.width = stream.width;
            asset.height = stream.height;
          }
        } catch (error) {
          checkRecoverable(error, signal);
          asset.failure = error;
          firstError ??= error;
          fallbackReason ??= error.message;
        }
        assertCurrent();
        progress("downloading", ++downloaded, assets.length);
      }
    });
    try {
      await Promise.all(downloads);
    } catch (error) {
      controller.abort();
      await Promise.allSettled(downloads);
      throw error;
    }
    const stations = [];
    progress("saving", 0, work.panorama.list.length);
    for (const pano of work.panorama.list) {
      const images = faces.map((face) =>
        assets.find((a) => a.file === pano[face]),
      );
      try {
        if (images.some((a) => !a || a.failure)) continue;
        domain.ensure(
          images.every(
            (a) => a.width === a.height && a.width === images[0].width,
          ),
          `拍摄点 ${pano.index + 1} 的 VR 全景图画面不完整`,
        );
        if (images[0].width < 256) fallbackReason ??= "全景图分辨率仅适合选景";
        pano.size_list = [images[0].width];
        const views = {};
        for (const face of Object.keys(stationViews.directions)) {
          views[face] = await stationViews.storeImage(
            workflow.directory(owner),
            path.join(temp, pano[face]),
            null,
            signal,
          );
        }
        stations.push({
          index: pano.index,
          asset: views.front,
          views,
          room:
            work.observers.find((o) => o.index === pano.index)?.room ||
            `点位 ${pano.index + 1}`,
        });
      } catch (error) {
        checkRecoverable(error, signal);
        firstError ??= error;
        fallbackReason ??= error.message;
      }
      assertCurrent();
      progress("saving", stations.length, work.panorama.list.length);
    }
    let scenes, workId, notice;
    const fragments = [];
    if (!fallbackReason && stations.length === work.panorama.list.length) {
      ({ scenes, workId } = await saveSpatialWork(
        workflow,
        owner,
        work,
        assets,
        stations,
        temp,
        base,
        pageURL,
        assertCurrent,
      ));
    } else {
      scenes = [];
      const byFile = new Map(assets.map((asset) => [asset.file, asset]));
      const byIndex = new Map(
        stations.map((station) => [station.index, station]),
      );
      for (const pano of work.panorama.list) {
        const station = byIndex.get(pano.index);
        const cubeFaces = { ...station?.views };
        for (const face of faces) {
          const asset = byFile.get(pano[face]);
          if (cubeFaces[face] || !asset || asset.failure) continue;
          try {
            cubeFaces[face] = await stationViews.storeImage(
              workflow.directory(owner),
              path.join(temp, asset.file),
              null,
              signal,
            );
          } catch (error) {
            checkRecoverable(error, signal);
            firstError ??= error;
          }
          assertCurrent();
        }
        if (station && faces.every((face) => cubeFaces[face])) {
          scenes.push({
            id: sceneID(["vr-gallery", source, pano.index, cubeFaces]),
            vrPoint: pano.index,
            kind: "panorama",
            category: "panorama",
            room: station.room,
            description: "",
            asset: station.asset,
            views: station.views,
            cubeFaces,
            yaw: 0,
            url: workflow.url(owner, "assets/" + station.asset),
          });
        } else {
          for (const [face, asset] of Object.entries(cubeFaces))
            fragments.push({ index: pano.index, face, asset });
        }
      }
      // On a same-link retry retain a previously verified complete station if
      // one of its images is temporarily unavailable this time.
      const previous = workflow.store(owner).imports[property.id];
      if (previous?.vrGallery?.source === source) {
        const current = new Set(scenes.map((scene) => scene.vrPoint));
        const listed = new Set(work.panorama.list.map((p) => p.index));
        if (previous.vrGallery.count > 0)
          scenes.push(
            ...previous.scenes.filter(
              (scene) =>
                listed.has(scene.vrPoint) && !current.has(scene.vrPoint),
            ),
          );
        const complete = new Set(scenes.map((scene) => scene.vrPoint));
        const collected = new Set(fragments.map((f) => f.index + ":" + f.face));
        for (const f of previous.vrGallery.fragments || []) {
          if (
            listed.has(f.index) &&
            !complete.has(f.index) &&
            !collected.has(f.index + ":" + f.face)
          )
            fragments.push(f);
        }
        for (let i = fragments.length - 1; i >= 0; i--)
          if (complete.has(fragments[i].index)) fragments.splice(i, 1);
      }
      if (!scenes.length && !fragments.length)
        throw (
          firstError || new Error(fallbackReason || "没有取得完整的全景点位")
        );
      notice = `已获取到 ${scenes.length}/${raw.panorama.list.length} 个完整拍摄点的 VR 画面${fragments.length ? `（另有 ${fragments.length} 张单视角画面已保留）` : ""}。${scenes.length === raw.panorama.list.length ? "所有拍摄点已就绪，可制作普通全景视频。" : "请重新获取，补全拍摄点后即可制作视频。"}`;
    }
    const state = workflow.store(owner);
    const previous = state.imports[property.id];
    const previousProperties = state.properties;
    signal.throwIfAborted();
    assertCurrent();
    const existing = previous?.scenes?.filter(isPanorama);
    if (input.onlyIfMissing && existing?.length && !partialGallery(previous))
      return {
        count: existing.length,
        scenes: existing,
        workId: previous.spatial?.workId,
      };
    state.imports[property.id] = {
      ...previous,
      property: structuredClone(property),
      scenes: scenes.length
        ? [
            ...(previous?.scenes || []).filter(
              (scene) =>
                !isPanorama(scene) ||
                (input.fromListing &&
                  !scene.spatial &&
                  !Number.isInteger(scene.vrPoint)),
            ),
            ...scenes,
          ]
        : previous?.scenes || [],
      materialMode: "panorama",
      spatial: workId
        ? { workId, source }
        : scenes.length
          ? undefined
          : previous?.spatial,
      vrGallery: notice
        ? {
            source,
            notice,
            count: scenes.length,
            expectedCount: raw.panorama.list.length,
            fragments,
          }
        : undefined,
      remoteFingerprint: undefined,
      remoteSceneIds: undefined,
    };
    state.properties = [
      property,
      ...state.properties.filter((p) => p.id !== property.id),
    ];
    try {
      workflow.persist(owner);
    } catch (error) {
      if (previous) state.imports[property.id] = previous;
      else delete state.imports[property.id];
      state.properties = previousProperties;
      throw error;
    }
    return {
      count: scenes.length,
      scenes,
      workId,
      ...(notice ? { notice } : {}),
    };
  } catch (error) {
    if (error.code === "ENOSPC")
      throw new Error("本地磁盘空间不足，请释放空间后重试", { cause: error });
    if (error.code === "EACCES" || error.code === "EPERM")
      throw new Error("无法写入本地 VR 素材目录，请检查目录权限后重试", {
        cause: error,
      });
    throw error;
  } finally {
    controller.abort();
    workflow.previews.delete(controller);
    if (temp) {
      domain.ensure(
        path.resolve(temp).startsWith(base + path.sep),
        "导入临时路径无效",
      );
      await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

module.exports = {
  probeImageDimensions,
  maxSpatialAssetBytes,
  maxSpatialAssets,
  maxSpatialBytes,
  sourceURL,
  download,
  parseWork,
  normalizeWork,
  targetsFor,
  validateSpatialScene,
  importProperty,
};
