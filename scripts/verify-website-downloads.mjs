import fs from "node:fs/promises";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { releaseDownloads } from "../website/src/config/downloads.ts";

const require = createRequire(import.meta.url);
const builder = createRequire(
  require.resolve("app-builder-lib", {
    paths: [require.resolve("electron-builder")],
  }),
);
const yaml = builder("js-yaml");

for (const [id, directory, manifest, suffix] of [
  ["win-x64", "win32-x64", "latest.yml", ".exe"],
  ["mac-arm64", "darwin-arm64", "latest-mac.yml", ".dmg"],
]) {
  test(`官网下载与公开更新清单一致 · ${id}`, async () => {
    const base = `https://update.laike.zhaihealth.com/desktop-updates/${directory}/`;
    const response = await fetch(base + manifest, {
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, 200);
    const feed = yaml.load(await response.text());
    assert.equal(releaseDownloads.version, feed.version);
    const file = feed.files.find((entry) => entry.url.endsWith(suffix));
    assert.ok(file, `更新清单缺少 ${suffix} 安装包`);
    const pkg = releaseDownloads.packages.find((entry) => entry.id === id);
    assert.equal(pkg.url, new URL(file.url, base).href);
    const html = await fs.readFile(
      new URL("../website/dist/download/index.html", import.meta.url),
      "utf8",
    );
    assert.ok(html.includes(`href="${pkg.url}"`), `下载按钮缺少 ${pkg.url}`);
  });
}
