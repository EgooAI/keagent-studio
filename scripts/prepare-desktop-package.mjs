import { access, cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stage = path.resolve(root, "output", "desktop-app");
const mediaTools = path.join(root, "output", "desktop-media-tools");
const framecraftSidecar = path.join(root, "output", "framecraft-engine");
const framecraftTemplates = path.join(root, "output", "framecraft-templates");
const installer = process.argv.includes("--installer");
let publicOrigin;
if (installer) {
  const url = URL.parse(process.env.KEAGENT_PUBLIC_ORIGIN ?? "");
  if (!url || url.protocol !== "https:" || url.href !== `${url.origin}/`)
    throw new Error("Set KEAGENT_PUBLIC_ORIGIN to an HTTPS origin");
  if (process.env.VITE_API_MODE !== "live")
    throw new Error("Set VITE_API_MODE=live to build a connected installer");
  publicOrigin = url.origin;
  const executableSuffix = process.platform === "win32" ? ".exe" : "";
  for (const name of ["ffmpeg", "ffprobe"]) {
    await access(path.join(mediaTools, name + executableSuffix));
  }
  await access(path.join(framecraftSidecar, "framecraft-engine" + executableSuffix));
  for (const template of [
    "wendujia-short-tour.zip",
    "wendujia-agent-opening.zip",
  ]) {
    await access(path.join(framecraftTemplates, template));
  }
}
// Only this generated app directory can be replaced; never traverse another worktree or user data.
if (
  path.dirname(stage) !== path.join(root, "output") ||
  !stage.startsWith(root + path.sep)
)
  throw new Error("Invalid packaging directory");
const files = [
  "apps/desktop/dist",
  "apps/desktop/electron/main.cjs",
  "apps/desktop/electron/stdio.cjs",
  "apps/desktop/electron/media-protocol.cjs",
  "apps/desktop/electron/window-interactions.cjs",
  "apps/desktop/electron/workspace-unavailable.html",
  "apps/desktop/electron/auth.cjs",
  "apps/desktop/electron/sse-client.cjs",
  "apps/desktop/electron/event-bus.cjs",
  "apps/desktop/electron/startup-cache.cjs",
  "apps/desktop/electron/user-errors.cjs",
  "apps/desktop/electron/observability.cjs",
  "apps/desktop/electron/sentry.cjs",
  "services/cloud/diagnostic_catalog.json",
  "apps/desktop/electron/beike",
  "apps/desktop/electron/updates.cjs",
  "apps/desktop/electron/preload.cjs",
  "apps/desktop/electron/panorama",
  "apps/desktop/electron/production",
  "apps/desktop/electron/publishing/dist/runtime.cjs",
  "apps/desktop/electron/artifact-media/dist/runtime.cjs",
  "apps/desktop/electron/publishing/plugins/publish/OPENCLI_LICENSE",
  "apps/desktop/electron/publishing/README.md",
];
for (const file of [
  "apps/desktop/dist/index.html",
  "apps/desktop/electron/publishing/dist/runtime.cjs",
  "apps/desktop/electron/artifact-media/dist/runtime.cjs",
])
  await readFile(path.join(root, file));
await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });
const bundledTools = path.join(stage, "media-tools");
await mkdir(bundledTools);
const bundledFrameCraft = path.join(stage, "framecraft-engine");
const bundledTemplates = path.join(stage, "framecraft-templates");
await mkdir(bundledFrameCraft);
await mkdir(bundledTemplates);
if (installer) {
  await cp(framecraftSidecar, bundledFrameCraft, {
    recursive: true,
    verbatimSymlinks: true,
  });
  await cp(framecraftTemplates, bundledTemplates, { recursive: true });
} else {
  try {
    await access(framecraftSidecar);
    await cp(framecraftSidecar, bundledFrameCraft, {
      recursive: true,
      verbatimSymlinks: true,
    });
  } catch {
    // Optional in non-installer local packaging until provisioned via scripts/provision-framecraft.mjs
  }
  try {
    await access(framecraftTemplates);
    await cp(framecraftTemplates, bundledTemplates, { recursive: true });
  } catch {
    // Optional in non-installer local packaging until provisioned via scripts/provision-framecraft.mjs
  }
}
// Keep the versioned tour rules outside app.asar for the native renderer.
await cp(path.join(root, "templates", "tours"), bundledTemplates, {
  recursive: true,
  force: false,
});
await cp(
  path.join(root, "apps/desktop/electron/panorama/speech.ps1"),
  path.join(bundledTools, "speech.ps1"),
);
if (installer) {
  await cp(mediaTools, bundledTools, { recursive: true });
  const releaseMetadata = { publicOrigin };
  if (process.env.KEAGENT_SENTRY_DSN?.trim()) {
    releaseMetadata.sentryDsn = process.env.KEAGENT_SENTRY_DSN.trim();
  }
  if (process.env.KEAGENT_SENTRY_ENVIRONMENT?.trim()) {
    releaseMetadata.sentryEnvironment =
      process.env.KEAGENT_SENTRY_ENVIRONMENT.trim();
  }
  await writeFile(
    path.join(stage, "desktop-release.json"),
    JSON.stringify(releaseMetadata) + "\n",
  );
}
for (const file of files) {
  const target = path.join(stage, file);
  await mkdir(path.dirname(target), { recursive: true });
  await cp(path.join(root, file), target, { recursive: true });
}
await cp(
  path.join(root, "output/desktop-updater/runtime.cjs"),
  path.join(stage, "apps/desktop/electron/updater-runtime.cjs"),
);
await cp(
  path.join(root, "output/desktop-sentry/runtime.cjs"),
  path.join(stage, "apps/desktop/electron/sentry-runtime.cjs"),
);
const source = JSON.parse(
  await readFile(path.join(root, "package.json"), "utf8"),
);
// Main uses only Electron and Node built-ins; renderer libraries are already in Vite bundles.
await writeFile(
  path.join(stage, "package.json"),
  JSON.stringify(
    {
      name: source.name,
      // Electron uses this internal name for the existing profile and macOS Keychain.
      productName: "KeAgent Studio",
      description: `${source.build.productName}桌面客户端`,
      version: source.version,
      private: true,
      type: "module",
      main: source.build.extraMetadata.main,
      dependencies: {},
    },
    null,
    2,
  ) + "\n",
);
console.log("Prepared isolated desktop package: output/desktop-app");
