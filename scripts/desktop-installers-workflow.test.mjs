import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const builderRequire = createRequire(
  require.resolve("app-builder-lib", {
    paths: [require.resolve("electron-builder")],
  }),
);
const yaml = builderRequire("js-yaml");

test("desktop installer workflow parses with its Windows and macOS jobs", async () => {
  const file = new URL(
    "../.github/workflows/desktop-installers.yml",
    import.meta.url,
  );
  const workflow = yaml.load(await readFile(file, "utf8"));
  assert.ok(workflow.jobs.windows.steps.length);
  assert.ok(workflow.jobs["mac-finish"].steps.length);
});

test(
  "Windows upgrades preserve the old app on locks, blocked copies, invalid files, failed swaps and startup failures",
  {
    skip: process.platform !== "win32",
  },
  async (t) => {
    const { getMakeNsisPath, getNsisPluginsPath } = builderRequire(
      "./toolsets/windows.js",
    );
    const { getPath7za } = builderRequire("./toolsets/7zip.js");
    const nsis = await getMakeNsisPath();
    const templates = path.dirname(
      builderRequire.resolve("../templates/nsis/installSection.nsh"),
    );
    const section = await readFile(
      path.join(templates, "installSection.nsh"),
      "utf8",
    );
    assert.match(
      section,
      /!insertmacro customPrepareUpgrade installPreparedFiles[\s\S]*!insertmacro uninstallOldVersion[\s\S]*installPreparedFiles:[\s\S]*!insertmacro installApplicationFiles\s+!ifmacrodef customFinishUpgrade\s+!insertmacro customFinishUpgrade[\s\S]*!insertmacro registryAddInstallInfo/,
    );
    const output = path.resolve("output");
    await mkdir(output, { recursive: true });
    const cwd = await mkdtemp(path.join(output, "update-lock-"));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const target = path.join(cwd, "Program Files", "keagent-studio");
    const legacy = path.join(
      target,
      "resources/channels-runtime/_internal/browser-probe.mp4",
    );
    await mkdir(path.dirname(legacy), { recursive: true });
    await writeFile(legacy, "old video");
    const files = [
      "温度家.exe",
      "Uninstall 温度家.exe",
      "resources/app.asar",
      "resources/app-update.yml",
      "resources/channels-runtime/channels-worker.exe",
      "resources/channels-browser/chrome.exe",
      "resources/framecraft-engine/framecraft-engine.exe",
      "resources/media-tools/ffmpeg.exe",
      "resources/media-tools/ffprobe.exe",
      "payload.bin",
    ];
    const source = path.join(cwd, "source");
    for (const file of files) {
      for (const dir of [target, source]) {
        const name = path.join(dir, file);
        await mkdir(path.dirname(name), { recursive: true });
        await writeFile(name, dir === source ? "replacement" : "original");
      }
    }
    execFileSync(
      nsis.path,
      [
        "/V2",
        "/WX",
        "/INPUTCHARSET",
        "UTF8",
        "/DPLUGINS=" + path.join(await getNsisPluginsPath(), "x86-unicode"),
        "/DTEMPLATES=" + templates,
        "/DPROJECT=" + process.cwd(),
        "/DOUTPUT=" + cwd,
        path.resolve("scripts/test-windows-update.nsi"),
      ],
      { cwd, env: { ...process.env, ...nsis.env }, windowsHide: true },
    );
    await copyFile(path.join(cwd, "test.exe"), path.join(source, "温度家.exe"));
    execFileSync(
      await getPath7za(),
      ["a", path.join(cwd, "test.7z"), ...files],
      { cwd: source, windowsHide: true },
    );
    for (const [mode, code] of [
      ["legacy", 2],
      ["copy", 2],
      ["missing", 2],
      ["corrupt", 2],
      ["switch", 2],
      ["startup", 2],
      ["free", 0],
    ]) {
      const result = spawnSync(path.join(cwd, "test.exe"), ["/S", mode], {
        cwd,
        windowsHide: true,
        timeout: 30000,
      });
      assert.ifError(result.error);
      assert.equal(result.status, code, mode);
      if (code) assert.equal(await readFile(legacy, "utf8"), "old video");
      else await assert.rejects(readFile(legacy), { code: "ENOENT" });
      for (const file of files)
        assert.deepEqual(
          await readFile(path.join(target, file)),
          code
            ? Buffer.from("original")
            : await readFile(path.join(source, file)),
          mode + " " + file,
        );
    }
  },
);
