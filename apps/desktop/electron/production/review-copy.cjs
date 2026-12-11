const { isDeepStrictEqual } = require("node:util");
const { ensure } = require("../panorama/domain.cjs");
const { listingCoverRows, usesListingCoverRows } = require("./listing-cover-rows.mjs");

function isFrameCraftItem(item) {
  return (
    item?.templateSnapshot?.engine === "framecraft" ||
    Boolean(
      item?.config?.framecraftPackageId ||
      item?.templateSnapshot?.framecraftPackageId,
    )
  );
}

function scriptIdentity(item) {
  if (isFrameCraftItem(item)) {
    const c = item.config || {};
    const schema = item.templateSnapshot?.schema || {};
    const copyPart = schema.parts?.copy ?? schema.templates?.copy ?? null;
    return [
      "framecraft",
      c.language,
      c.videoMode,
      c.openingVideo || "",
      copyPart,
      schema.copy_plan ?? null,
    ];
  }
  const ref = item.templateSnapshot?.parts?.script;
  if (ref) return [ref.id, ref.version];
  // Older published templates store the script inline alongside the edit recipe.
  const c = item.config;
  return [
    c.language,
    c.openingTemplate,
    c.sceneTemplate,
    c.closingTemplate,
    item.templateSnapshot?.production?.scriptRules,
  ];
}

function scriptChanged(previous, next) {
  return !isDeepStrictEqual(scriptIdentity(previous), scriptIdentity(next));
}

function coverLayout(item) {
  const cover = item.templateSnapshot?.cover;
  if (cover?.imageSource === "listing-frame" || usesListingCoverRows(item.templateSnapshot)) return "listing";
  if (cover?.design === "short-tour" || item.config.design === "short-tour")
    return "short-tour";
  return "standard";
}

function reviewCover(draft, next, edits) {
  const rows = usesListingCoverRows(draft.templateSnapshot) ? listingCoverRows(draft) : undefined;
  const title = edits.coverTitle ?? (rows ? rows[0] + "\n" + rows[2] : draft.config.coverTitle) ?? "";
  const reason = edits.coverReason ?? rows?.[1] ?? draft.coverReason;
  ensure(typeof title === "string" && title.length <= 2000, "封面标题无效");
  ensure(
    reason == null || (typeof reason === "string" && reason.length <= 2000),
    "封面短句无效",
  );
  const from = coverLayout(draft);
  const to = coverLayout(next);
  if (from === to && draft.property.id === next.property.id)
    return { title, reason };
  const p = draft.property;
  const lines = title.split(/\r?\n/);
  const headline = title ? lines[0] : p.community || p.title;
  const specs =
    from === "listing"
      ? (lines[1] ??
        [p.areaSqm > 0 && `建面${p.areaSqm}㎡`, p.layout]
          .filter(Boolean)
          .join("，"))
      : "";
  const subtitle =
    from === "listing"
      ? (reason ?? "")
      : title
        ? lines.slice(1).join(" ")
        : (p.sellingPoints?.[0] ?? "");
  if (to === "listing")
    return { title: headline + "\n" + specs, reason: subtitle };
  if (to === "short-tour")
    return { title: [headline, subtitle].filter(Boolean).join("\n") };
  return {
    title:
      from === to
        ? title || [headline, subtitle].filter(Boolean).join("\n")
        : headline,
  };
}

function reuseReview(workflow, owner, draft, source, next, edits) {
  const config = { ...next.config };
  if (
    draft.config?.voiceVolume !== undefined &&
    config.voiceVolume === undefined
  )
    config.voiceVolume = draft.config.voiceVolume;
  const cover = reviewCover(draft, next, edits);
  config.coverTitle = cover.title;
  const oldScenes = draft.scenes;
  const cameras = edits.cameras ?? [];
  ensure(
    Array.isArray(cameras) &&
      cameras.length <= oldScenes.length &&
      cameras.every(
        (camera) => camera && oldScenes.some((scene) => scene.id === camera.id),
      ),
    "核对稿镜头已变化，请重新打开",
  );
  const cameraById = new Map(cameras.map((camera) => [camera.id, camera]));
  const scenes = workflow.scenes(
    owner,
    next.scenes.map((scene) => {
      const old = oldScenes.find((s) => s.id === scene.id);
      if (!old || draft.property.id !== next.property.id) return scene;
      const camera = cameraById.get(scene.id) ?? old;
      const updated = {
        ...scene,
        yaw: camera.yaw,
        pitch: camera.pitch,
        direction: camera.direction,
      };
      if (scene.spatial && scene.spatial.workId === old.spatial?.workId) {
        updated.spatial = {
          ...scene.spatial,
          targetPanoIndex:
            camera.targetPanoIndex ?? old.spatial.targetPanoIndex,
        };
      }
      return updated;
    }),
  );
  for (const key of ["leadSceneId", "coverSceneId"]) {
    const id = draft.config[key];
    config[key] = scenes.some((s) => s.id === id) ? id : "";
  }
  if (
    config.voice === draft.config.voice &&
    config.ttsProvider === draft.config.ttsProvider &&
    config.openingVideo === draft.config.openingVideo &&
    next.templateSnapshot?.production?.config?.rate ===
      draft.templateSnapshot?.production?.config?.rate &&
    next.setup.manualRate === source.setup?.manualRate &&
    (next.setup.pacePreset ?? "match") === (source.setup?.pacePreset ?? "match")
  ) {
    Object.assign(
      config,
      edits.reviewRate === undefined
        ? { rate: draft.config.rate, pace: draft.config.pace }
        : workflow.reviewPacing(owner, draft, edits.reviewRate),
    );
  }
  const texts = edits.texts;
  ensure(
    texts === undefined ||
      (Array.isArray(texts) &&
        texts.length === draft.segments.length &&
        texts.every(
          (s, i) =>
            typeof s === "string" &&
            (draft.segments[i].kind === "narration"
              ? Array.from(s).length <= 4000
              : s.length <= 2000),
        )),
    "核对稿段落已变化，请重新打开",
  );
  const segments = draft.segments.map((segment, i) => {
    const position = oldScenes.findIndex(
      (scene) => scene.id === segment.sceneId,
    );
    const sceneId =
      scenes[Math.max(0, Math.min(position, scenes.length - 1))].id;
    return {
      ...segment,
      sceneId,
      id: segment.kind === "scene" ? sceneId : segment.id,
      text: texts?.[i] ?? segment.text,
    };
  });
  if (
    isFrameCraftItem(next) &&
    !config.framecraftCopy &&
    draft.config?.framecraftCopy
  ) {
    const nextBody = segments[0]?.text;
    config.framecraftCopy = {
      ...draft.config.framecraftCopy,
      ...(usesListingCoverRows(next.templateSnapshot)
        ? { cover_title: cover.reason, cover_subtitle: cover.title.split("\n")[1] }
        : config.coverTitle ? { cover_title: config.coverTitle } : {}),
      ...(typeof nextBody === "string" && nextBody.trim()
        ? { body: nextBody.trim() }
        : {}),
    };
  }
  return {
    config,
    coverReason: cover.reason,
    property: next.property,
    sample: next.property.sample === true,
    scenes,
    segments,
    templateSnapshot: next.templateSnapshot,
    templateVersion: next.templateVersion,
    revision: draft.revision + 1,
  };
}

module.exports = { scriptChanged, reuseReview, reviewCover };
