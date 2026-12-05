import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  stat,
} from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { _electron } from "@playwright/test";

assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
const [oldDir, nextDir] = process.argv.slice(2);
async function zip(dir) {
  const files = (await readdir(dir)).filter((f) => f.endsWith("-arm64.zip"));
  assert.equal(files.length, 1);
  return files[0];
}
const oldZip = await zip(oldDir),
  newZip = await zip(nextDir);
const targetVersion = JSON.parse(await readFile("package.json")).version;
const targetBytes = (await stat(path.join(nextDir, newZip))).size;
const allowed = new Map([
  ["latest-mac.yml", path.join(nextDir, "latest-mac.yml")],
  [newZip, path.join(nextDir, newZip)],
  [newZip + ".blockmap", path.join(nextDir, newZip + ".blockmap")],
  [oldZip + ".blockmap", path.join(oldDir, oldZip + ".blockmap")],
]);
const requests = [];
const server = createServer(async (req, res) => {
  const name = new URL(req.url, "http://localhost").pathname.slice(1);
  const file = allowed.get(name);
  if (!file) return res.writeHead(404).end();
  try {
    const { size } = await stat(file);
    const range = req.headers.range?.match(/^bytes=(\d+)-(\d+)$/);
    const start = range ? Number(range[1]) : 0;
    const end = range ? Number(range[2]) : size - 1;
    if (name === newZip)
      requests.push({ range: !!range, bytes: end - start + 1 });
    res.writeHead(range ? 206 : 200, {
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
      ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
    });
    createReadStream(file, { start, end })
      .on("error", (e) => res.destroy(e))
      .pipe(res);
  } catch (e) {
    res.destroy(e);
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const feed = "http://127.0.0.1:" + server.address().port;
const apps = path.join(homedir(), "Applications");
await mkdir(apps, { recursive: true });
const run = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8" }).trim();
try {
  for (const mode of ["full", "delta"]) {
    const root = await mkdtemp(path.join(apps, "Wendujia-upgrade-"));
    run("ditto", ["-x", "-k", path.join(oldDir, oldZip), root]);
    const bundleName = (await readdir(root)).find((entry) =>
      entry.endsWith(".app"),
    );
    assert.ok(bundleName, "Missing .app bundle in baseline archive");
    const bundle = path.join(root, bundleName);
    const appExecutable = () =>
      path.join(
        bundle,
        "Contents/MacOS",
        run("/usr/libexec/PlistBuddy", [
          "-c",
          "Print CFBundleExecutable",
          path.join(bundle, "Contents/Info.plist"),
        ]),
      );
    const exe = appExecutable();
    const appVersion = () =>
      run("/usr/libexec/PlistBuddy", [
        "-c",
        "Print CFBundleShortVersionString",
        path.join(bundle, "Contents/Info.plist"),
      ]);
    run("spctl", ["--assess", "--type", "execute", bundle]);
    const initial = appVersion();
    assert.notEqual(initial, targetVersion);
    const updateConfig = await readFile(
      path.join(bundle, "Contents/Resources/app-update.yml"),
      "utf8",
    );
    const cacheName = updateConfig.match(
      /^updaterCacheDirName: ([\w-]+)$/m,
    )?.[1];
    assert.ok(cacheName);
    const cache = path.join(homedir(), "Library/Caches", cacheName);
    requests.length = 0;
    if (mode === "delta") {
      await rename(cache, cache + "-" + path.basename(root));
      await mkdir(cache);
      await cp(path.join(oldDir, oldZip), path.join(cache, "update.zip"));
    }
    const proc = await _electron.launch({
      executablePath: exe,
      args: ["--user-data-dir=" + path.join(root, "profile-" + mode)],
      timeout: 60000,
    });
    const oldProcess = proc.process();
    const oldPid = oldProcess.pid;
    try {
      const page = await proc.firstWindow();
      await page.waitForFunction(() => !!window.desktop?.updates);
      await proc.evaluate(({ app }, url) => {
        const req = process
          .getBuiltinModule("node:module")
          .createRequire(app.getAppPath() + "/package.json");
        const updater = req("./apps/desktop/electron/updater-runtime.cjs");
        updater.setFeedURL({
          provider: "generic",
          url,
          useMultipleRangeRequest: false,
        });
      }, feed);
      const deadline = Date.now() + 240000;
      let state;
      while (Date.now() < deadline) {
        state = await page.evaluate(() =>
          window.desktop.updates.request("check"),
        );
        if (state.phase === "ready") break;
        await delay(1000);
      }
      assert.equal(state?.phase, "ready", mode + ": " + JSON.stringify(state));
      assert.equal(state.version, initial);
      assert.equal(state.nextVersion, targetVersion);
      assert.ok(
        requests.length &&
          requests.every((r) => r.range === (mode === "delta")),
        JSON.stringify(requests),
      );
      const downloadedBytes = requests.reduce((n, r) => n + r.bytes, 0);
      if (mode === "full") assert.equal(downloadedBytes, targetBytes);
      else assert.ok(downloadedBytes > 0 && downloadedBytes < targetBytes);
      console.log(
        mode,
        initial,
        "->",
        targetVersion,
        "requests",
        requests.length,
        "ZIP bytes",
        downloadedBytes,
        "of",
        targetBytes,
      );

      await page.evaluate(() => {
        void window.desktop.updates.request("install");
      });
      const end = Date.now() + 120000;
      let pid;
      while (Date.now() < end) {
        await delay(1000);
        const currentExe = appExecutable();
        const rows = run("ps", ["-axo", "pid=,comm="]).split("\n");
        pid = rows
          .map((r) => r.trim().match(/^(\d+)\s+(.+)$/))
          .find(
            (m) =>
              m &&
              Number(m[1]) !== oldPid &&
              (m[2] === currentExe || m[2] === exe),
          )?.[1];
        if (pid && appVersion() === targetVersion) break;
      }
      assert.ok(
        pid && appVersion() === targetVersion,
        "Updated app did not relaunch",
      );
      run("codesign", ["--verify", "--deep", "--strict", bundle]);
      run("xcrun", ["stapler", "validate", bundle]);
      console.log("Relaunched notarized app", appVersion(), "pid", pid);
      process.kill(Number(pid), "SIGTERM");
    } finally {
      if (oldProcess.exitCode === null && oldProcess.signalCode == null)
        await proc.close().catch(() => {});
    }
  }
} finally {
  server.close();
}
