import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { _electron } from "@playwright/test";
import { expect, it } from "vitest";

const require = createRequire(import.meta.url);

it("restores the desktop route after a disconnected startup and a failed refresh", async () => {
  const profile = await mkdtemp(path.join(tmpdir(), "workspace-recovery-"));
  let status = 0;
  const server = createServer((_request, response) => {
    if (!status) return response.destroy();
    response.writeHead(status, { "Content-Type": "text/html" });
    response.end("<h1>Workspace ready</h1>");
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const entry =
      "http://127.0.0.1:" +
      (server.address() as AddressInfo).port +
      "/#/studio";
    const fixture = path.join(profile, "main.cjs");
    await writeFile(
      fixture,
      `
      const { app, BrowserWindow } = require("electron");
      const { loadWorkspace } = require(${JSON.stringify(require.resolve("./window-interactions.cjs"))});
      app.whenReady().then(() => {
        const window = new BrowserWindow({ show: false });
        loadWorkspace(window, ${JSON.stringify(entry)}, error => { throw error; });
      });
    `,
    );
    const desktop = await _electron.launch({
      executablePath: require("electron"),
      args: [fixture, "--user-data-dir=" + profile],
    });
    try {
      const page = await desktop.firstWindow();
      page.setDefaultTimeout(5000);
      const retry = page.getByRole("link", { name: "重新打开工作台" });
      await retry.waitFor();
      status = 200;
      await retry.click();
      await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
      expect(page.url()).toBe(entry);
      status = 503;
      await page.evaluate(() => location.reload());
      await retry.waitFor();
      status = 200;
      await retry.click();
      await page.getByRole("heading", { name: "Workspace ready" }).waitFor();
      expect(page.url()).toBe(entry);
    } finally {
      await desktop.close();
    }
  } finally {
    server.closeAllConnections();
    server.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}, 25000);
