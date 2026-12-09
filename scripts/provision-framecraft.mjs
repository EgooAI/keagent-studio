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
  : path.join(siblingEngine, "examples", "rules-v01", "timeline-cover");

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

async function hasAllTemplates(dir) {
  for (const filename of defaultTemplates) {
    if (!(await exists(path.join(dir, filename)))) return false;
  }
  return true;
}

const sourceHasSidecar = await exists(path.join(sourceSidecar, exeName));
const targetReady =
  (await exists(path.join(targetSidecar, exeName))) &&
  (await hasAllTemplates(targetTemplates));

if (!sourceHasSidecar) {
  if (
    targetReady &&
    !process.env.FRAMECRAFT_SIDECAR_DIR &&
    !process.env.FRAMECRAFT_TEMPLATES_SOURCE_DIR
  ) {
    console.log(
      `Using already provisioned FrameCraft sidecar (${targetSidecar}) and ${defaultTemplates.length} default templates.`,
    );
    process.exit(0);
  }
  throw new Error(
    `Missing FrameCraft sidecar executable at ${path.join(sourceSidecar, exeName)}. Build it first with: python tools/build_sidecar.py`,
  );
}

for (const filename of defaultTemplates) {
  const src = path.join(sourceTemplatesDir, filename);
  if (!(await exists(src))) {
    throw new Error(`Missing required FrameCraft default template at ${src}`);
  }
}

await rm(targetSidecar, { recursive: true, force: true });
await mkdir(targetSidecar, { recursive: true });
await cp(sourceSidecar, targetSidecar, {
  recursive: true,
  verbatimSymlinks: true,
});

await rm(targetTemplates, { recursive: true, force: true });
await mkdir(targetTemplates, { recursive: true });
for (const filename of defaultTemplates) {
  await copyFile(
    path.join(sourceTemplatesDir, filename),
    path.join(targetTemplates, filename),
  );
}

console.log(
  `Provisioned FrameCraft sidecar (${targetSidecar}) and ${defaultTemplates.length} default templates: ${defaultTemplates.join(", ")}`,
);
