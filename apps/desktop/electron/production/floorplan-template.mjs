export function needsFloorplan(schema) {
  const spec = schema?.inputs?.floorplan;
  return spec?.type === "image" && !spec.optional && spec.default == null;
}

// The cloud catalog identifies published files by their hash; pair editions
// by the versioned template key from the package manifest.
export function standardTourKey(key) {
  return /^(wdj-tour-(?:agent|voice))-floorplan(@[^@]+)$/.exec(key || "")
    ?.slice(1).join("");
}

// Floorplan-only fixes can ship ahead of the ordinary edition's patch version.
export function publishedStandardTour(key, packages) {
  const getKey = pkg => pkg.key ?? pkg.templateKey ?? "";
  const exact = packages.find(pkg => getKey(pkg) === key);
  if (exact) return exact;
  const patch = /^(wdj-tour-(?:agent|voice)@\d+\.\d+\.)(\d+)$/.exec(key);
  if (!patch) return;
  return packages.filter(pkg => {
    const ref = getKey(pkg);
    return ref.startsWith(patch[1]) && /^\d+$/.test(ref.slice(patch[1].length));
  }).sort((a, b) => getKey(b).localeCompare(getKey(a), "en", { numeric: true }))[0];
}
