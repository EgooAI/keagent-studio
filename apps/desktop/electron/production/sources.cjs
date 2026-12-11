const domain = require("../panorama/domain.cjs");
const providers = require("../panorama/providers.cjs");
const { isPanorama, normalizeReferenceCategory } = require("./factory.cjs");

const { importFloorplans, importListingImages } = require("./floorplans.cjs");
const methods = new Set([
  "beike-import",
  "source-restore",
  "property-floorplans",
  "property-beike-images",
]);
async function handle(
  workflow,
  owner,
  method,
  input,
  assertCurrent,
  parentSignal,
  property,
) {
  const state = workflow.store(owner);
  if (method === "source-restore") {
    if (input.propertyId === "panorama-cc0-sample")
      await workflow.loadSample(owner, assertCurrent);
    const saved = state.imports[input.propertyId];
    domain.ensure(saved, "没有这套房源的本机素材记录");
    return {
      ...saved,
      vrFragments: (saved.vrGallery?.fragments || []).map(
        ({ index, face, asset }) => ({
          index,
          face,
          url: workflow.url(owner, `assets/${asset}`),
        }),
      ),
      references: (saved.references || []).map((scene) => ({
        ...scene,
        category: normalizeReferenceCategory(scene),
        url: workflow.url(owner, `assets/${scene.asset}`),
      })),
      materialMode: "panorama",
      scenes: (saved.scenes || []).filter(isPanorama).map((scene) => ({
        ...scene,
        category: "panorama",
        url: workflow.url(owner, `assets/${scene.asset}`),
      })),
    };
  }
  domain.ensure(workflow.remote, "未连接云端素材服务");
  const controller = new AbortController();
  workflow.previews.add(controller);
  const signal = parentSignal
    ? AbortSignal.any([controller.signal, parentSignal])
    : controller.signal;
  try {
    if (
      method === "property-beike-images" ||
      method === "property-floorplans"
    ) {
      const jobs = workflow.imageImports.get(owner) || new Map();
      workflow.imageImports.set(owner, jobs);
      const progress = (group, saved, total, failed = 0) => {
        jobs.set(input.propertyId, { group, saved, total, failed });
        workflow.notifyEvent?.("listing-images");
      };
      const download =
        method === "property-floorplans"
          ? importFloorplans
          : importListingImages;
      try {
        return await download(
          workflow,
          owner,
          property,
          input,
          assertCurrent,
          signal,
          progress,
        );
      } finally {
        jobs.delete(input.propertyId);
        if (!jobs.size) workflow.imageImports.delete(owner);
        workflow.notifyEvent?.("listing-images");
      }
    }
    if (method === "beike-import") {
      const result = await workflow.remote("beike-import", input, signal);
      assertCurrent();
      const scenes = [];
      const images = (result.panoramas || []).map((image) => ({
        ...image,
        kind: "panorama",
      }));
      const referenceImages = (result.referenceImages || []).map((image) => ({
        ...image,
        kind: "reference",
      }));
      const references = [];
      domain.ensure(
        images.length >= 1 && images.length + referenceImages.length <= 20,
        "房源需有 VR 全景图，请在房源详情补充；最多支持20张图片（含参考图）",
      );
      for (const image of [...images, ...referenceImages]) {
        const bytes = await providers.downloadImage(image.url, signal);
        signal.throwIfAborted();
        assertCurrent();
        const reference = image.kind === "reference";
        (reference ? references : scenes).push({
          ...(await workflow.importBytes(owner, bytes, image.room, image.kind)),
          category: reference ? "floorplan" : "panorama",
          description: image.description || "",
        });
      }
      assertCurrent();
      state.properties = [
        result.property,
        ...state.properties.filter((p) => p.id !== result.property.id),
      ];
      const saved = {
        property: result.property,
        scenes,
        references,
        materialMode: "panorama",
        panoramaAvailability: result.panoramaAvailability,
      };
      const archived = (state.imports[result.property.id]?.scenes || []).filter(
        (scene) => !isPanorama(scene),
      );
      state.imports[result.property.id] = {
        ...saved,
        scenes: [...archived, ...scenes],
      };
      workflow.persist(owner);
      return saved;
    }
  } finally {
    workflow.previews.delete(controller);
  }
}
module.exports = { methods, handle };
