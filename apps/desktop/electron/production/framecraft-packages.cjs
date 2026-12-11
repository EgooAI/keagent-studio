const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const domain = require("../panorama/domain.cjs");
const framecraft = require("./framecraft.cjs");

const MAX_PACKAGE_BYTES = 100 * 1024 * 1024;
const MAX_COVER_BYTES = 50 * 1024 * 1024;
const BUILTIN_FILENAMES = [
  "wendujia-short-tour.zip",
  "wendujia-agent-opening.zip",
];
const SAFE_ID = /^[a-zA-Z0-9._:-]{1,120}$/;

function sha256Hex(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

function ownerFrameCraftDir(ownerDir) {
  return path.join(ownerDir, "framecraft");
}

function indexFile(ownerDir) {
  return path.join(ownerFrameCraftDir(ownerDir), "packages.json");
}

async function readUserIndex(ownerDir) {
  const file = indexFile(ownerDir);
  try {
    const raw = JSON.parse(await fsp.readFile(file, "utf8"));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

async function writeUserIndex(ownerDir, records) {
  const dir = ownerFrameCraftDir(ownerDir);
  await fsp.mkdir(dir, { recursive: true });
  const file = indexFile(ownerDir);
  const tmp = file + "." + crypto.randomUUID() + ".tmp";
  await fsp.writeFile(tmp, JSON.stringify(records, null, 2) + "\n", "utf8");
  await fsp.rename(tmp, file);
}

let builtinCache = null;

async function discoverBuiltins(signal) {
  const files = [];
  const seen = new Set();
  for (const dir of framecraft.defaultTemplateDirs()) {
    for (const filename of BUILTIN_FILENAMES) {
      if (seen.has(filename)) continue;
      const candidate = path.join(dir, filename);
      try {
        const stat = fs.statSync(candidate);
        if (stat.isFile()) {
          seen.add(filename);
          files.push({ filename, filePath: candidate, mtimeMs: stat.mtimeMs });
        }
      } catch {
        // Ignore absent candidate directory.
      }
    }
  }
  const cacheKey = files.map((f) => `${f.filePath}:${f.mtimeMs}`).join("|");
  if (builtinCache && builtinCache.cacheKey === cacheKey) {
    return builtinCache.items;
  }

  const runtime = framecraft.resolveRuntime();
  const items = [];
  let hadFailure = false;
  for (const entry of files) {
    const id = `builtin:${path.basename(entry.filename, path.extname(entry.filename))}`;
    if (!runtime) {
      hadFailure = true;
      items.push({
        id,
        builtin: true,
        filename: entry.filename,
        packagePath: entry.filePath,
        key: id,
        kind: "pack",
        name: entry.filename.replace(/\.zip$/i, ""),
        schema: null,
      });
      continue;
    }
    try {
      const schema = await framecraft.inspectPackage(entry.filePath, {
        signal,
      });
      items.push({
        id,
        builtin: true,
        filename: entry.filename,
        packagePath: entry.filePath,
        key: schema.key,
        kind: schema.kind,
        name: schema.name,
        schema,
      });
    } catch {
      hadFailure = true;
    }
  }
  if (!hadFailure && items.length === files.length && items.length > 0) {
    builtinCache = { cacheKey, items };
  }
  return items;
}

async function listPackages(ownerDir, signal) {
  const builtins = await discoverBuiltins(signal);
  const userRecords = await readUserIndex(ownerDir);
  const validUsers = [];
  for (const rec of userRecords) {
    const file = path.join(
      ownerFrameCraftDir(ownerDir),
      "packages",
      rec.storedName || "",
    );
    if (rec.kind === "pack" && rec.storedName && fs.existsSync(file)) {
      validUsers.push({
        ...rec,
        builtin: false,
        packagePath: file,
      });
    }
  }
  return [...builtins.filter((row) => row.kind === "pack"), ...validUsers];
}

async function resolvePackage(ownerDir, id, signal) {
  domain.ensure(typeof id === "string" && SAFE_ID.test(id), "无效的模板包编号");
  const all = await listPackages(ownerDir, signal);
  const found = all.find((item) => item.id === id || item.key === id);
  domain.ensure(found, "找不到对应的 FrameCraft 模板包，请重新导入");
  if (!found.builtin && (found.schema?.panorama_sequence === undefined ||
      found.schema?.recommended_items === undefined)) {
    return {
      ...found,
      schema: await framecraft.inspectPackage(found.packagePath, { signal }),
    };
  }
  return found;
}

async function importPackage(ownerDir, sourcePath, signal) {
  domain.ensure(
    typeof sourcePath === "string" && sourcePath.trim(),
    "请选择要导入的成套全流程模板包（.zip）",
  );
  const resolved = path.resolve(sourcePath);
  const ext = path.extname(resolved).toLowerCase();
  domain.ensure(ext === ".zip", "仅支持导入成套全流程模板包（.zip）");
  const stat = await fsp.stat(resolved);
  domain.ensure(
    stat.isFile() && stat.size > 0 && stat.size <= MAX_PACKAGE_BYTES,
    "模板包大小须在 100 MB 以内",
  );

  // Validate with FrameCraft CLI before storing.
  const schema = await framecraft.inspectPackage(resolved, { signal });
  domain.ensure(schema.kind === "pack", "仅支持导入成套全流程模板包（.zip）");
  const bytes = await fsp.readFile(resolved);
  const hash = sha256Hex(bytes);
  const id = `pkg:${hash.slice(0, 16)}`;
  const storedName = `${hash.slice(0, 24)}${ext}`;
  const packagesDir = path.join(ownerFrameCraftDir(ownerDir), "packages");
  await fsp.mkdir(packagesDir, { recursive: true });
  const dest = path.join(packagesDir, storedName);
  await fsp.writeFile(dest, bytes);

  const record = {
    id,
    builtin: false,
    filename: path.basename(resolved),
    storedName,
    key: schema.key,
    kind: schema.kind,
    name: schema.name || path.basename(resolved, ext),
    schema,
    importedAt: new Date().toISOString(),
  };

  const existing = await readUserIndex(ownerDir);
  const next = [record, ...existing.filter((item) => item.id !== id)];
  await writeUserIndex(ownerDir, next);
  return { ...record, packagePath: dest };
}

async function removePackage(ownerDir, id) {
  domain.ensure(
    typeof id === "string" && id.startsWith("pkg:") && SAFE_ID.test(id),
    "只能删除用户手动导入的模板包",
  );
  const existing = await readUserIndex(ownerDir);
  const target = existing.find((item) => item.id === id);
  domain.ensure(target, "模板包不存在或已删除");
  const next = existing.filter((item) => item.id !== id);
  await writeUserIndex(ownerDir, next);
  if (target.storedName) {
    const file = path.join(
      ownerFrameCraftDir(ownerDir),
      "packages",
      target.storedName,
    );
    await fsp.rm(file, { force: true }).catch(() => {});
  }
  return { removed: id };
}

async function importCoverImage(ownerDir, sourcePath) {
  domain.ensure(
    typeof sourcePath === "string" && sourcePath.trim(),
    "请选择封面底图文件",
  );
  const resolved = path.resolve(sourcePath);
  const ext = path.extname(resolved).toLowerCase();
  domain.ensure(
    [".jpg", ".jpeg", ".png", ".webp"].includes(ext),
    "封面底图仅支持 JPG、PNG 或 WebP 图片",
  );
  const stat = await fsp.stat(resolved);
  domain.ensure(
    stat.isFile() && stat.size > 0 && stat.size <= MAX_COVER_BYTES,
    "封面底图大小须在 50 MB 以内",
  );
  const bytes = await fsp.readFile(resolved);
  const hash = sha256Hex(bytes);
  const filename = `${hash.slice(0, 24)}${ext}`;
  const coversDir = path.join(ownerFrameCraftDir(ownerDir), "covers");
  await fsp.mkdir(coversDir, { recursive: true });
  const dest = path.join(coversDir, filename);
  await fsp.writeFile(dest, bytes);
  return {
    path: dest,
    relative: `framecraft/covers/${filename}`,
    name: path.basename(resolved),
  };
}

module.exports = {
  ownerFrameCraftDir,
  listPackages,
  resolvePackage,
  importPackage,
  removePackage,
  importCoverImage,
};
