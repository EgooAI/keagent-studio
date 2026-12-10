import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);

it("keeps Electron responsive when a warning is printed after the launcher closes both pipes", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "wendujia-stdio-"));
  const script = path.join(dir, "main.cjs");
  const result = path.join(dir, "result");
  const start = path.join(dir, "start");
  try {
    await writeFile(
      script,
      `
      const { app, BrowserWindow } = require("electron");
      const fs = require("node:fs");
      const path = require("node:path");
      app.setPath("userData", __dirname);
      process.prependOnceListener("uncaughtException", error => {
        fs.writeFileSync(path.join(__dirname, "result"), String(error));
        process.exit(1);
      });
      require(${JSON.stringify(require.resolve("./stdio.cjs"))});
      app.whenReady().then(() => {
        const window = new BrowserWindow({show:false});
        process.stdout.write("fixture ready\\n");
        process.stderr.write("fixture ready\\n");
        const timer = setInterval(async () => {
          if (!fs.existsSync(path.join(__dirname, "start"))) return;
          clearInterval(timer);
          process.emitWarning("fixture warning");
          process.stdout.write("fixture log\\n");
          await window.loadURL("data:text/html,<title>navigation completed</title>");
          fs.writeFileSync(path.join(__dirname, "result"), window.webContents.getTitle());
          app.exit(0);
        }, 20);
      });
    `,
    );
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(require("electron"), [script], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const closed = new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    const timeout = setTimeout(() => child.kill(), 15000);
    try {
      child.stdout.resume();
      child.stderr.on("data", (chunk) => {
        if (!chunk.toString().includes("fixture ready")) return;
        child.stdout.destroy();
        child.stderr.destroy();
        writeFileSync(start, "");
      });
      const code = await closed;
      expect(await readFile(result, "utf8")).toBe("navigation completed");
      expect(code).toBe(0);
    } finally {
      clearTimeout(timeout);
      child.kill();
      await closed;
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}, 25_000);
