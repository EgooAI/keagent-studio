import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { gunzipSync } from "node:zlib";

const require = createRequire(import.meta.url);
const builderRequire = createRequire(
  require.resolve("app-builder-lib", {
    paths: [require.resolve("electron-builder")],
  }),
);
const yaml = builderRequire("js-yaml");
const asar = builderRequire("@electron/asar");
const directory = path.resolve(process.argv[2]);
const { version, build } = JSON.parse(await readFile("package.json", "utf8"));
const name = build.artifactName
  .replace("${version}", version)
  .replace("${os}", "win")
  .replace("${arch}", "x64")
  .replace("${ext}", "exe");
const installer = path.join(directory, name);
const manifest = yaml.load(
  await readFile(path.join(directory, "latest.yml"), "utf8"),
);
assert.equal(manifest.version, version);
assert.equal(manifest.path, name);
const entry = manifest.files.find((file) => file.url === name);
assert.ok(entry, "清单缺少当前 Windows 安装包");
const size = (await stat(installer)).size;
assert.equal(entry.size, size);
const digest = createHash("sha512");
for await (const chunk of createReadStream(installer)) digest.update(chunk);
assert.equal(entry.sha512, digest.digest("base64"));
assert.equal(manifest.sha512, entry.sha512);
const map = JSON.parse(gunzipSync(await readFile(installer + ".blockmap")));
for (const file of map.files) {
  assert.equal(file.checksums.length, file.sizes.length);
  assert.ok(
    file.sizes.every((bytes) => Number.isSafeInteger(bytes) && bytes > 0),
  );
}
assert.equal(
  map.files.flatMap((f) => f.sizes).reduce((a, b) => a + b, 0),
  size,
);
const archive = path.join(directory, "win-unpacked", "resources", "app.asar");
assert.equal(
  JSON.parse(asar.extractFile(archive, "package.json")).version,
  version,
);
for (const filename of [
  "main.cjs",
  "updates.cjs",
  "window-interactions.cjs",
  "user-errors.cjs",
  "sentry.cjs",
  "sse-client.cjs",
  "event-bus.cjs",
  "startup-cache.cjs",
]) {
  const modulePath = path.join("apps", "desktop", "electron", filename);
  assert.deepEqual(asar.extractFile(archive, modulePath), await readFile(modulePath));
}
assert.ok(
  asar.extractFile(
    archive,
    path.join("apps", "desktop", "electron", "sentry-runtime.cjs"),
  ).length > 0,
  "app.asar 缺少 sentry-runtime.cjs",
);
const leakedMaps = asar
  .listPackage(archive)
  .filter((entry) => entry.endsWith(".map"));
assert.deepEqual(leakedMaps, [], "app.asar 不得包含 .map 源码映射文件");
for (const rel of [
  "win-unpacked/resources/framecraft-engine/framecraft-engine.exe",
  "win-unpacked/resources/framecraft-templates/wendujia-short-tour.zip",
  "win-unpacked/resources/framecraft-templates/wendujia-agent-opening.zip",
  "win-unpacked/resources/media-tools/ffmpeg.exe",
  "win-unpacked/resources/media-tools/ffprobe.exe",
  "win-unpacked/resources/media-tools/speech.ps1",
  "win-unpacked/resources/channels-runtime/channels-worker.exe",
  "win-unpacked/resources/channels-runtime/_internal/playwright/driver/package/package.json",
  "win-unpacked/resources/channels-browser/chrome.exe",
]) {
  const s = await stat(path.join(directory, rel));
  assert.ok(s.isFile() && s.size > 0, `安装包缺少关键运行组件：${rel}`);
}
for (const dirRel of [
  "win-unpacked/resources/framecraft-engine/_internal",
  "win-unpacked/resources/channels-runtime/_internal",
]) {
  const entries = await readdir(path.join(directory, dirRel));
  assert.ok(entries.length > 0, `安装包运行时目录为空：${dirRel}`);
  if (dirRel.endsWith("channels-runtime/_internal"))
    assert.ok(
      !entries.includes("browser-probe.mp4"),
      "浏览器自检视频应内嵌在发布组件中",
    );
}
const origin = JSON.parse(
  asar.extractFile(archive, "desktop-release.json"),
).publicOrigin;
assert.equal(new URL(origin).protocol, "https:");
if (process.env.KEAGENT_PUBLIC_ORIGIN)
  assert.equal(origin, new URL(process.env.KEAGENT_PUBLIC_ORIGIN).origin);
const feed = yaml.load(
  await readFile(
    path.join(directory, "win-unpacked/resources/app-update.yml"),
    "utf8",
  ),
);
const feedURL = new URL(feed.url);
assert.equal(feed.provider, "generic");
assert.equal(feedURL.protocol, "https:");
assert.equal(feedURL.pathname, "/desktop-updates/win32-x64/");
if (process.env.KEAGENT_UPDATE_ORIGIN)
  assert.equal(
    feedURL.origin,
    new URL(process.env.KEAGENT_UPDATE_ORIGIN).origin,
  );
const notes = await readFile(`docs/desktop-releases/${version}.md`, "utf8");
assert.equal(
  manifest.releaseNotes.trim().replaceAll("\r\n", "\n"),
  notes.trim().replaceAll("\r\n", "\n"),
);
console.log(
  `已核对 Windows x64 ${version} 安装包、SHA-512、差分块大小、内置版本、服务地址和发布说明。`,
);
