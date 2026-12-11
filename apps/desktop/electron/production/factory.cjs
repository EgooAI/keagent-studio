const path = require("node:path");
const fs = require("node:fs/promises");
const domain = require("../panorama/domain.cjs");
const media = require("../panorama/media.cjs");
const providers = require("../panorama/providers.cjs");

function isPanorama(scene) {
  return !scene.kind || scene.kind === "panorama";
}

function normalizeReferenceCategory(item) {
  if (item?.category === "floorplan" || item?.category === "photo")
    return item.category;
  const room = item?.room || "";
  return /实拍|外景|小区|花园|园林|阳台|视野|外立面|环境|细节/.test(room) &&
    !/户型|平面|floor\s*plan/i.test(room)
    ? "photo"
    : "floorplan";
}

function clearedRemotePanoramas(saved, panoramas) {
  // Keep an explicitly cleared remote gallery empty until its source changes.
  return (
    panoramas?.length > 0 &&
    saved?.remoteSceneIds?.length === 0 &&
    saved.remoteFingerprint === domain.hash({ panoramas })
  );
}

async function propertyFloorplanAsset(dir, saved) {
  for (const ref of saved?.references || []) {
    if (normalizeReferenceCategory(ref) !== "floorplan" ||
        !/^[a-f0-9]{64}\.(jpg|png)$/.test(ref.asset)) continue;
    const file = await fs.stat(path.join(dir, "assets", ref.asset)).catch((err) => {
      if (err.code !== "ENOENT") throw err;
    });
    if (file?.isFile() && file.size > 0) return ref.asset;
  }
}

function partialGallery(saved) {
  const gallery = saved?.vrGallery;
  return gallery && gallery.count < gallery.expectedCount;
}

function materialBlocker(workflow, owner, id, saved) {
  const vr = workflow.vrImportStatus(owner, id);
  if (vr && ["downloading", "converting", "saving"].includes(vr.phase))
    return {
      importStatus: "importing",
      code: "VR_IMPORT_IN_PROGRESS",
      message: "该房源的 VR 全景图正在获取中，请等待获取完成后再制作视频",
    };
  if (workflow.imageImports.get(owner)?.has(id))
    return {
      importStatus: "importing",
      code: "IMAGES_IN_PROGRESS",
      message: "房源图片正在获取中，请等待获取完成后再制作视频",
    };
  if (vr?.phase === "failed")
    return {
      importStatus: "import_failed",
      code: "VR_IMPORT_FAILED",
      message: "该房源的 VR 全景图上次获取失败，请先到房源详情重新获取",
    };
  if (
    partialGallery(saved) ||
    Object.values(saved?.beikeImageReport || {}).some(
      (group) => group.failed > 0,
    )
  )
    return {
      importStatus: "import_failed",
      code: "MATERIALS_INCOMPLETE",
      message: "房源素材未获取完整，请到房源详情重新获取后再制作视频",
    };
}

async function load(
  workflow,
  owner,
  property,
  assertCurrent,
  preparationSignal,
) {
  if (property.id === "panorama-cc0-sample")
    return (await workflow.loadSample(owner, assertCurrent)).scenes;
  const state = workflow.store(owner);
  const ensureAvailable = () => {
    const blocked = materialBlocker(
      workflow,
      owner,
      property.id,
      state.imports[property.id],
    );
    if (blocked)
      throw Object.assign(new Error(blocked.message), {
        code: blocked.code,
        status: blocked.importStatus === "importing" ? 409 : 422,
      });
  };
  ensureAvailable();
  if (
    !state.imports[property.id] ||
    state.cloudLibrary?.["property:" + property.id]?.evicted
  )
    await workflow.ensureCloudProperty?.(owner, property.id);
  ensureAvailable();
  const saved = state.imports[property.id];
  const panoramas = Array.isArray(property.panoramas) ? property.panoramas : [];
  const images = clearedRemotePanoramas(saved, panoramas)
    ? []
    : panoramas.map((url) => ({ url, kind: "panorama" }));
  const fingerprint = domain.hash({ panoramas });
  const savedPanoramas = (saved?.scenes || []).filter(isPanorama);
  if (
    savedPanoramas.length &&
    // A completed VR import replaces this property's gallery. Cloud image URLs
    // may remain on the property, but cannot append to that explicit selection.
    (saved.spatial?.workId ||
      saved.vrGallery?.source ||
      (!images.length && !saved.remoteFingerprint) ||
      (saved.remoteFingerprint === fingerprint &&
        (saved.remoteSceneIds || saved.scenes.length === images.length)))
  )
    return savedPanoramas;
  const scenes = savedPanoramas.filter((scene) =>
    saved.remoteSceneIds
      ? !saved.remoteSceneIds.includes(scene.id)
      : !saved.remoteFingerprint,
  );
  domain.ensure(
    scenes.length + images.length > 0,
    "这套房源还没有 VR 全景图，请先到房源详情导入",
  );
  domain.ensure(images.length <= 20, "每套房源最多使用20张制作图片");
  const controller = new AbortController();
  workflow.previews.add(controller);
  const signal = preparationSignal
    ? AbortSignal.any([preparationSignal, controller.signal])
    : controller.signal;
  try {
    const remoteSceneIds = [];
    for (const [index, { url, kind }] of images.entries()) {
      domain.ensure(
        typeof url === "string",
        "房源图片地址无效，请在房源详情更新素材",
      );
      let bytes;
      try {
        bytes = await providers.downloadImage(url, signal);
      } catch (error) {
        if (signal.aborted) throw error;
        throw new Error(
          `无法读取第${index + 1}张房源图片，请在房源详情补充可用素材`,
        );
      }
      assertCurrent();
      signal.throwIfAborted();
      const scene = await workflow.importBytes(
        owner,
        bytes,
        `图片 ${index + 1}`,
        kind,
      );
      if (!scenes.some((s) => s.asset === scene.asset && s.kind === kind)) {
        scenes.push(scene);
        remoteSceneIds.push(scene.id);
      }
    }
    domain.ensure(
      state.imports[property.id] === saved,
      "房源素材已变更，请重试",
    );
    state.imports[property.id] = {
      ...saved,
      property,
      scenes: [
        ...(saved?.scenes || []).filter((s) => s.kind && s.kind !== "panorama"),
        ...scenes,
      ],
      materialMode: "panorama",
      remoteFingerprint: fingerprint,
      remoteSceneIds,
    };
    workflow.persist(owner);
    return scenes;
  } finally {
    workflow.previews.delete(controller);
  }
}
async function scriptImages(
  workflow,
  owner,
  scenes,
  references,
  signal,
  config,
) {
  const images = [];
  domain.ensure(scenes.length <= 20, "文案视觉模型最多支持20张出镜图片");
  const cwd = workflow.directory(owner);
  let selected = references;
  if (scenes.length + references.length > 20) {
    const plans = [];
    const photos = [];
    for (const reference of references) {
      if (normalizeReferenceCategory(reference) === "floorplan")
        plans.push(reference);
      else photos.push(reference);
    }
    selected = [...plans, ...photos].slice(0, Math.max(0, 20 - scenes.length));
  }
  for (const scene of [...scenes, ...selected]) {
    signal.throwIfAborted();
    const asset = scene.viewAsset || scene.asset;
    domain.ensure(
      /^[a-f0-9]{64}\.(jpg|png)$/.test(asset || ""),
      "找不到用于编写文案的原图，请重新导入素材",
    );
    const file = path.join(cwd, "assets", asset);
    domain.ensure(
      domain.hash(await fs.readFile(file)) === asset.split(".")[0],
      "房源原图已改变，请重新导入素材",
    );
    images.push({
      id: scene.id,
      room: scene.room,
      description: scene.description,
      kind:
        scene.kind === "panorama" || scene.kind === "reference"
          ? scene.kind
          : "photo",
      jpeg: await media.scriptImage(file, cwd, signal, scene, config),
    });
  }
  return images;
}
function ensureVrIdle(workflow, owner, propertyId) {
  const phase = workflow.vrImportStatus?.(owner, propertyId)?.phase;
  domain.ensure(
    !["downloading", "converting", "saving"].includes(phase),
    "该房源的 VR 全景图正在获取中，请稍后再操作素材",
  );
}

function checkImportCapacity(saved, referenceOnly, adding) {
  const panoramas = (saved?.scenes || []).filter(isPanorama);
  const references = saved?.references?.length || 0;
  if (referenceOnly) {
    domain.ensure(
      references + adding <= 40,
      "每套房源最多保存40张户型图和实拍图",
    );
  } else {
    const spatialPoints = panoramas.filter(
      (scene) => scene.spatial || Number.isInteger(scene.vrPoint),
    ).length;
    const limit = Math.max(spatialPoints, 30);
    domain.ensure(
      panoramas.length + adding <= limit,
      `每套房源最多保存${limit}张全景图`,
    );
  }
  return panoramas.length + references;
}

async function importProperty(workflow, owner, property, input, assertCurrent) {
  domain.ensure(property, "房源不存在，请重新选择");
  const { kind = "panorama" } = input;
  domain.ensure(
    ["panorama", "floorplan", "still", "reference"].includes(kind),
    "制作素材仅支持 VR 全景图、户型图或普通实拍图",
  );
  let category = kind;
  if (kind === "still") category = "photo";
  if (kind === "reference") {
    category = input.category === undefined ? "floorplan" : input.category;
    domain.ensure(["floorplan", "photo"].includes(category), "素材分类无效");
  }
  const referenceOnly = kind !== "panorama";
  const storedKind = referenceOnly ? "reference" : "panorama";
  ensureVrIdle(workflow, owner, property.id);
  const files = await workflow.dialogs.open();
  assertCurrent();
  ensureVrIdle(workflow, owner, property.id);
  const state = workflow.store(owner);
  const initial = state.imports[property.id];
  const initialCount = checkImportCapacity(
    initial,
    referenceOnly,
    files.length,
  );
  if (!files.length) return { count: initialCount };
  const label = { panorama: "图片", floorplan: "户型图", photo: "实拍图" }[
    category
  ];
  const offset =
    (referenceOnly ? initial?.references : initial?.scenes)?.length || 0;
  const added = [];
  for (const file of files) {
    const name = path
      .basename(file)
      .replace(/\.[^.]*$/, "")
      .trim();
    const scene = await workflow.importFile(
      owner,
      file,
      [...name].slice(0, 80).join("") ||
        `${label} ${offset + added.length + 1}`,
      storedKind,
    );
    assertCurrent();
    ensureVrIdle(workflow, owner, property.id);
    added.push({ ...scene, kind: storedKind, category });
  }
  // A second material operation may finish while the files are being decoded.
  return appendPropertyMaterials(
    workflow,
    owner,
    property,
    referenceOnly,
    added,
  );
}

function appendPropertyMaterials(
  workflow,
  owner,
  property,
  referenceOnly,
  added,
) {
  const state = workflow.store(owner);
  const saved = state.imports[property.id];
  // The picker limits manual selections; a verified listing can contain a larger album.
  const count =
    referenceOnly && added.every((scene) => scene.beikeGroup)
      ? (saved?.scenes || []).filter(isPanorama).length +
        (saved?.references?.length || 0)
      : checkImportCapacity(saved, referenceOnly, added.length);
  const previous = saved?.scenes || [];
  const references = saved?.references || [];
  state.imports[property.id] = {
    ...saved,
    property,
    scenes: referenceOnly ? previous : [...previous, ...added],
    references: referenceOnly ? [...references, ...added] : references,
    materialMode: "panorama",
  };
  state.properties = [
    property,
    ...state.properties.filter((p) => p.id !== property.id),
  ];
  workflow.persist(owner);
  return { count: count + added.length };
}

function propertyMaterial(workflow, owner, property, input) {
  const propertyId = input?.propertyId;
  const state = workflow.store(owner);
  const saved = state.imports[propertyId];
  domain.ensure(
    propertyId !== "panorama-cc0-sample" &&
      !property?.sample &&
      !saved?.property?.sample,
    "内置测试素材不可修改，请为真实房源管理素材",
  );
  ensureVrIdle(workflow, owner, propertyId);
  const panorama = saved?.scenes?.find(
    (s) => isPanorama(s) && s.id === input.id,
  );
  const item = panorama || saved?.references?.find((s) => s.id === input.id);
  domain.ensure(input?.id && item, "未找到该房源素材");
  return { state, saved, item, panorama };
}

function updatePropertyMaterial(
  workflow,
  owner,
  property,
  input,
  assertCurrent,
) {
  assertCurrent();
  const { state, saved, item, panorama } = propertyMaterial(
    workflow,
    owner,
    property,
    input,
  );
  const updated = {
    ...item,
    category: panorama ? "panorama" : normalizeReferenceCategory(item),
  };
  if (input.room !== undefined) {
    const room = typeof input.room === "string" && input.room.trim();
    domain.ensure(room && [...room].length <= 80, "素材名称需为 1–80 个字");
    updated.room = room;
  }
  if (input.description !== undefined) {
    domain.ensure(
      typeof input.description === "string",
      "素材备注不能超过 300 个字",
    );
    const description = input.description.trim();
    domain.ensure([...description].length <= 300, "素材备注不能超过 300 个字");
    updated.description = description;
  }
  if (input.category !== undefined) {
    if (panorama)
      domain.ensure(
        input.category === "panorama",
        "VR 全景图不可切换为其他素材分类",
      );
    else
      domain.ensure(
        ["floorplan", "photo"].includes(input.category),
        "素材分类无效",
      );
    updated.category = input.category;
  }
  const key = panorama ? "scenes" : "references";
  state.imports[input.propertyId] = {
    ...saved,
    [key]: saved[key].map((s) => (s === item ? updated : s)),
  };
  workflow.persist(owner);
  return {
    item: { ...updated, url: workflow.url(owner, "assets/" + updated.asset) },
  };
}

function removePropertyMaterial(
  workflow,
  owner,
  property,
  input,
  assertCurrent,
) {
  assertCurrent();
  const { state, saved, panorama } = propertyMaterial(
    workflow,
    owner,
    property,
    input,
  );
  const next = {
    ...saved,
    scenes: saved.scenes || [],
    references: saved.references || [],
  };
  if (panorama)
    next.scenes = next.scenes.filter(
      (s) => !isPanorama(s) || s.id !== input.id,
    );
  else next.references = next.references.filter((s) => s.id !== input.id);
  const remaining = next.scenes.filter(isPanorama);
  if (panorama) {
    if (Array.isArray(saved.remoteSceneIds))
      next.remoteSceneIds = saved.remoteSceneIds.filter(
        (id) => id !== input.id,
      );
    const panoramas = (property ?? saved.property)?.panoramas;
    if (!remaining.length && Array.isArray(panoramas) && panoramas.length) {
      next.remoteFingerprint = domain.hash({ panoramas });
      next.remoteSceneIds = [];
    }
    if (
      saved.spatial?.workId &&
      !remaining.some((s) => s.spatial?.workId === saved.spatial.workId)
    )
      next.spatial = undefined;
    if (saved.vrGallery) {
      const count = remaining.filter(
        (s) => s.spatial || Number.isInteger(s.vrPoint),
      ).length;
      next.vrGallery =
        remaining.length || saved.vrGallery.fragments?.length
          ? { ...saved.vrGallery, count }
          : undefined;
    }
  }
  state.imports[input.propertyId] = next;
  workflow.persist(owner);
  const empty =
    !remaining.length &&
    !next.references.length &&
    !next.vrGallery?.fragments?.length;
  return { removedId: input.id, empty };
}

module.exports = {
  propertyFloorplanAsset,
  isPanorama,
  partialGallery,
  materialBlocker,
  load,
  clearedRemotePanoramas,
  importProperty,
  appendPropertyMaterials,
  normalizeReferenceCategory,
  updatePropertyMaterial,
  removePropertyMaterial,
  scriptImages,
};
