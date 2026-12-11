const { ensure } = require("../panorama/domain.cjs");
const providers = require("../panorama/providers.cjs");
const { appendPropertyMaterials } = require("./factory.cjs");

function cliFloorplans(reply, number) {
  // buy material appends an XML metadata section after the listing JSON.
  const listing = JSON.parse(reply.data.split(/^\s*<metadata>/m, 1)[0])[number];
  ensure(listing, "贝壳素材结果缺少当前房源，请重新查询");
  const pictures = listing["房源图片"]?.["户型图片"];
  return pictures == null || pictures === "" ? [] : [].concat(pictures);
}

function planKey(value) {
  const url = new URL(value);
  ensure(
    url.protocol === "https:" &&
      url.hostname.endsWith(".ljcdn.com") &&
      !url.username &&
      !url.password &&
      !url.port,
    "贝壳图片地址无效",
  );
  // CLI, main photo and card have distinct resize suffixes on the same original.
  const original =
    /^(\/hdic-frame\/[^/]+?\.(?:png|jpe?g|webp))(?=[.!]|$)/i.exec(url.pathname);
  return (
    original?.[1] ??
    url.origin +
      url.pathname
        .split("!")[0]
        .replace(/(\.(?:png|jpe?g))\.1440x1080\.jpg$/i, "$1")
  );
}

function largePicture(value, group) {
  const url = new URL(value);
  if (url.hostname !== "ke-image.ljcdn.com" || group === "community") return;
  if ([...url.searchParams.keys()].some((key) => key !== "from")) return;
  if (/\.1440x1080\.jpg$/i.test(url.pathname)) return value;
  // The mobile album serves cropped previews. Use the same large JPEG
  // rendition supplied by Beike's material API for this image.
  const image =
    /^(\/(?:hdic-frame|[\w-]+-inspection)\/[^/]+?\.(?:jpe?g|png))(?:!m_fill,w_(\d+),h_(\d+),[^/]+|\.750x\.jpg)$/i.exec(
      url.pathname,
    );
  if (!image || Number(image[2]) > 1440 || Number(image[3]) > 1080) return;
  url.pathname = image[1] + ".1440x1080.jpg";
  return url.href;
}

async function savePicture(
  workflow,
  owner,
  property,
  item,
  group,
  key,
  assertCurrent,
  signal,
) {
  const keyField = group === "floorplan" ? "beikePlanKey" : "beikePhotoKey";
  const find = () =>
    workflow
      .store(owner)
      .imports[property.id]?.references?.find(
        (ref) =>
          ref[keyField] === key &&
          (group === "floorplan" || ref.beikeGroup === group),
      );
  const old = find();
  const large = largePicture(item.url, group);
  if (
    old &&
    (!large || old.beikeLargePicture || old.width * old.height >= 1440 * 1080)
  )
    return "cached";
  let bytes,
    usedLarge = false;
  if (large) {
    try {
      const candidate = await providers.downloadImage(large, signal);
      // Some CDN misses return an HTML page with a successful HTTP status.
      ensure(
        candidate[0] === 0xff && candidate[1] === 0xd8 && candidate[2] === 0xff,
        "贝壳大图暂不可用",
      );
      bytes = candidate;
      usedLarge = true;
    } catch (error) {
      signal.throwIfAborted();
      assertCurrent();
      if (old) return "cached";
      if (large === item.url || error.status === 429) throw error;
    }
  }
  if (!bytes) bytes = await providers.downloadImage(item.url, signal);
  signal.throwIfAborted();
  assertCurrent();
  const scene = await workflow.importBytes(
    owner,
    bytes,
    String(item.label || "房源图片").slice(0, 80),
    "reference",
  );
  signal.throwIfAborted();
  assertCurrent();
  const existing = find();
  if (existing) {
    if (scene.width * scene.height < existing.width * existing.height)
      return "cached";
    // Keep the material ID and all user edits when upgrading its image.
    Object.assign(existing, {
      asset: scene.asset,
      url: scene.url,
      width: scene.width,
      height: scene.height,
      beikeLargePicture: usedLarge,
    });
    workflow.persist(owner);
    return "updated";
  }
  appendPropertyMaterials(workflow, owner, property, true, [
    {
      ...scene,
      category: group === "floorplan" ? "floorplan" : "photo",
      beikeGroup: group,
      [keyField]: key,
      ...(usedLarge && { beikeLargePicture: true }),
    },
  ]);
  return "added";
}

async function importFloorplans(
  workflow,
  owner,
  property,
  input,
  assertCurrent,
  signal,
  progress,
) {
  ensure(
    property && !property.sample && property.id === input.propertyId,
    "请选择真实房源",
  );
  const number = property.propertyNumber?.normalize("NFKC").trim();
  ensure(
    number && /^\d+$/.test(number) && property.city,
    "请先补全城市和贝壳房源编号",
  );
  ensure(
    input.number === number && input.city === property.city,
    "房源资料已变更，请重新查询",
  );
  progress("floorplan", 0, 0);
  const urls =
    input.source === "cli"
      ? cliFloorplans(
          await workflow.remote(
            "beike-floorplans",
            { city: property.city, number },
            signal,
          ),
          number,
        )
      : input.urls;
  ensure(
    ["cli", "browser"].includes(input.source) && Array.isArray(urls),
    "无效的户型图查询结果",
  );
  const plans = new Map();
  for (const url of urls) {
    const key = planKey(url);
    if (!plans.has(key)) plans.set(key, url);
  }
  let added = 0,
    updated = 0,
    index = 0;
  progress("floorplan", 0, plans.size);
  for (const [key, url] of plans) {
    const saved = await savePicture(
      workflow,
      owner,
      property,
      { url, label: "户型图 " + ++index },
      "floorplan",
      key,
      assertCurrent,
      signal,
    );
    if (saved === "added") added++;
    if (saved === "updated") updated++;
    progress("floorplan", index, plans.size);
  }
  return { found: plans.size, added, ...(updated && { updated }) };
}

async function importListingImages(
  workflow,
  owner,
  property,
  input,
  assertCurrent,
  signal,
  progress,
) {
  ensure(
    property &&
      !property.sample &&
      property.id === input.propertyId &&
      property.city === input.city &&
      /^\d+$/.test(input.number) &&
      property.propertyNumber.normalize("NFKC").trim() === input.number,
    "房源资料已变更，请重新查询",
  );
  const state = workflow.store(owner);
  const report = {};
  for (const group of ["floorplan", "interior", "community"]) {
    const summary = { found: 0, saved: 0, failed: 0 };
    report[group] = summary;
    if (!input.fromBrowser && group !== "floorplan") {
      summary.unavailable = true;
      continue;
    }
    const outcomes = new Map();
    const save = async (entries) => {
      const keys = new Set(outcomes.keys());
      for (const item of entries) {
        try {
          keys.add(planKey(item.url));
        } catch {
          keys.add(item?.url);
        }
      }
      function publish() {
        const saved = [...outcomes.values()].filter(
          (value) => value === true,
        ).length;
        progress(group, saved, keys.size, outcomes.size - saved);
      }
      if (keys.size || group === "floorplan") publish();
      for (const item of entries) {
        signal.throwIfAborted();
        assertCurrent();
        let key = item?.url;
        try {
          key = planKey(item.url);
          if (outcomes.get(key) === true) continue;
          await savePicture(
            workflow,
            owner,
            property,
            item,
            group,
            key,
            assertCurrent,
            signal,
          );
          outcomes.set(key, true);
        } catch (error) {
          signal.throwIfAborted();
          assertCurrent();
          outcomes.set(key, error.message);
        }
        publish();
      }
    };
    await save(input[group] || []);
    if (
      group === "floorplan" &&
      (!outcomes.size || [...outcomes.values()].some((value) => value !== true))
    ) {
      try {
        const urls = cliFloorplans(
          await workflow.remote(
            "beike-floorplans",
            { city: property.city, number: input.number },
            signal,
          ),
          input.number,
        );
        // CLI may provide a working rendition of an original whose browser URL expired.
        await save(urls.map((url, i) => ({ url, label: "户型图 " + (i + 1) })));
      } catch (error) {
        signal.throwIfAborted();
        assertCurrent();
        summary.error = error.message;
      }
    }
    summary.found = outcomes.size;
    for (const value of outcomes.values()) {
      if (value === true) summary.saved++;
      else {
        summary.failed++;
        summary.error ??= value;
      }
    }
  }
  assertCurrent();
  const saved = (state.imports[property.id] ??= {
    property,
    scenes: [],
    references: [],
    materialMode: "panorama",
  });
  saved.beikeImageReport = report;
  workflow.persist(owner);
  return report;
}

module.exports = { importFloorplans, importListingImages };
