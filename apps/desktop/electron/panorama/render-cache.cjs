const fs = require("node:fs/promises");
const path = require("node:path");

const day = 86400000;
const topFile =
  /^(?:clip|spatial|audio|segment|speech|opening|calibration|camera|caption|thumb|frame|poster)-[\w.-]+\.(?:mp4|wav|ass|commands|jpg|png|json|pcm)$/;
const openingFile = /^(?:[a-f0-9]{64}|[a-f0-9-]{36}\.part)\.mp4$/;
const paceFile =
  /^(?:audio-[\w.-]+|breath-\d+|adjusted-\d+|paced)\.wav$|^meta\.json$/;

function subdirKind(name) {
  if (/^opening-video-(?:hdr-)?v\d+$/.test(name)) return "opening";
  if (/^native-[a-f0-9]{64}$/.test(name)) return "native";
  if (/^pace-[\w-]+$/.test(name)) return "pace";
  return undefined;
}
function isManaged(kind, name) {
  if (kind === "opening") return openingFile.test(name);
  if (kind === "native") return topFile.test(name);
  if (kind === "pace") return paceFile.test(name);
  return topFile.test(name);
}
function isReferenced(file, references, pins) {
  if (pins?.has(file)) return true;
  const name = path.basename(file);
  if (references.includes(name)) return true;
  if (name.endsWith(".json")) {
    const base = name.slice(0, -5);
    const dir = path.dirname(file);
    const companions = base.includes(".")
      ? [base]
      : [base + ".wav", base + ".mp4"];
    if (
      companions.some(
        (target) =>
          references.includes(target) || pins?.has(path.join(dir, target)),
      )
    )
      return true;
  }
  return false;
}
function cacheBusy(w) {
  return Boolean(
    w.active?.size ||
    w.previews?.size ||
    w.sourceFlight?.size ||
    w.openingFlights?.size ||
    w.openingReviews?.size ||
    w.openingRestores?.size ||
    w.transitionFlights?.size ||
    w.calibrationFlights?.size ||
    w.queue.rendering ||
    w.queue.prefetching?.size ||
    w.queue.archiving ||
    w.queue.preparing.size,
  );
}
async function renderCache(c, workflow, mode) {
  const root = path.join(c.dir, "cache");
  const entries = [];
  const subdirs = [];
  async function scan(dir, kind) {
    const stat = await fs.lstat(dir).catch((err) => {
      if (err.code !== "ENOENT") throw err;
    });
    if (!stat?.isDirectory() || stat.isSymbolicLink()) return;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && dir === root) {
        const subKind = subdirKind(entry.name);
        if (subKind) {
          subdirs.push(file);
          await scan(file, subKind);
        }
      }
      if (!entry.isFile()) continue;
      const s = await fs.lstat(file).catch((err) => {
        if (err.code !== "ENOENT") throw err;
      });
      if (!s?.isFile()) continue;
      entries.push({
        file,
        size: s.size,
        time: Math.max(s.mtimeMs, s.atimeMs),
        mtime: s.mtimeMs,
        managed: isManaged(kind, entry.name),
      });
    }
  }
  await scan(root);
  const total = entries.reduce((sum, f) => sum + f.size, 0);
  let bytes = 0;
  const now = Date.now();
  workflow.pruneCachePins?.(now);
  const references = JSON.stringify([
    c.state.drafts,
    c.state.jobs.filter((j) => j.status !== "succeeded"),
    c.state.production?.items?.filter(
      (i) => !["archived", "canceled"].includes(i.phase),
    ),
  ]);
  for (const f of entries.sort((a, b) => a.time - b.time)) {
    c.assert();
    if (cacheBusy(workflow)) break;
    if (!f.managed || isReferenced(f.file, references, workflow.cachePins))
      continue;
    if (
      mode === "auto" &&
      (now - f.time < 10 * 60000 ||
        (now - f.time < 7 * day && total - bytes <= 2 * 1024 ** 3))
    )
      continue;
    if (mode !== "estimate") {
      const current = await fs.lstat(f.file).catch((err) => {
        if (err.code !== "ENOENT") throw err;
      });
      if (
        !current?.isFile() ||
        current.mtimeMs !== f.mtime ||
        current.size !== f.size ||
        cacheBusy(workflow) ||
        isReferenced(f.file, references, workflow.cachePins)
      )
        continue;
      c.assert();
      try {
        await fs.unlink(f.file);
      } catch (err) {
        if (["ENOENT", "EBUSY", "EPERM"].includes(err.code)) continue;
        throw err;
      }
    }
    bytes += f.size;
  }
  if (mode !== "estimate" && !cacheBusy(workflow)) {
    for (const dir of subdirs) {
      c.assert();
      if (cacheBusy(workflow)) break;
      await fs.rmdir(dir).catch((err) => {
        if (!["ENOENT", "ENOTEMPTY", "EBUSY", "EPERM"].includes(err.code))
          throw err;
      });
    }
  }
  return { total, bytes };
}
module.exports = { cacheBusy, renderCache };
