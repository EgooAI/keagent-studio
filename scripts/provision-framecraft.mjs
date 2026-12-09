import { access, copyFile, cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const siblingEngine = path.resolve(root, "..", "wendujia-template-engine");
const exeName =
  process.platform === "win32" ? "framecraft-engine.exe" : "framecraft-engine";

const sourceSidecar = process.env.FRAMECRAFT_SIDECAR_DIR
  ? path.resolve(process.env.FRAMECRAFT_SIDECAR_DIR)
  : path.join(siblingEngine, "outputs", "sidecar", "dist", "framecraft-engine");

const sourceTemplatesDir = process.env.FRAMECRAFT_TEMPLATES_SOURCE_DIR
  ? path.resolve(process.env.FRAMECRAFT_TEMPLATES_SOURCE_DIR)
  : path.join(siblingEngine, "examples", "rules-v01");

const targetSidecar = path.join(root, "output", "framecraft-engine");
const targetTemplates = path.join(root, "output", "framecraft-templates");
const defaultTemplates = [
  "wendujia-short-tour.zip",
  "wendujia-agent-opening.zip",
];

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

if (!(await exists(path.join(sourceSidecar, exeName)))) {
  throw new Error(
    `Missing FrameCraft sidecar executable at ${path.join(sourceSidecar, exeName)}. Build it first with: python tools/build_sidecar.py`,
  );
}

await rm(targetSidecar, { recursive: true, force: true });
await mkdir(targetSidecar, { recursive: true });
await cp(sourceSidecar, targetSidecar, { recursive: true });

await rm(targetTemplates, { recursive: true, force: true });
await mkdir(targetTemplates, { recursive: true });
const copiedTemplates = [];
for (const filename of defaultTemplates) {
  const src = path.join(sourceTemplatesDir, filename);
  if (await exists(src)) {
    await copyFile(src, path.join(targetTemplates, filename));
    copiedTemplates.push(filename);
  }
}

console.log(
  `Provisioned FrameCraft sidecar (${targetSidecar}) and ${copiedTemplates.length} default templates: ${copiedTemplates.join(", ")}`,
);
