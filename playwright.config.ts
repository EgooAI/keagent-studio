import { defineConfig, devices } from "@playwright/test";

const mockDesktop = "http://127.0.0.1:5184";
const liveDesktop = "http://127.0.0.1:5183";
const localRegression = process.env.KEAGENT_LOCAL_REGRESSION === "1";
const adminPort = localRegression ? 5185 : 5174;
const factorySpecs = "**/factory-settings.spec.ts";

export default defineConfig({
  testDir: "./tests/e2e",
  fullyParallel: localRegression,
  workers: localRegression ? 3 : 1,
  timeout: 90000,
  expect: { timeout: 15000 },
  use: {
    ...devices["Desktop Chrome"],
    channel: "chrome",
    actionTimeout: localRegression ? 15000 : 0,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "browser-mock",
      testIgnore: factorySpecs,
      use: { baseURL: mockDesktop },
    },
    {
      name: "factory-desktop-bridge",
      testMatch: factorySpecs,
      use: { baseURL: liveDesktop },
    },
  ],
  webServer: [
    {
      command:
        "pnpm --filter @keagent/desktop exec vite --host 127.0.0.1 --port 5184 --strictPort",
      env: {
        VITE_API_MODE: "mock",
        KEAGENT_VITE_CACHE_DIR: "node_modules/.vite-e2e-mock",
      },
      url: mockDesktop,
      reuseExistingServer: !localRegression && !process.env.CI,
      timeout: 60000,
    },
    {
      command:
        "pnpm --filter @keagent/desktop exec vite --host 127.0.0.1 --port 5183 --strictPort",
      env: {
        VITE_API_MODE: "live",
        KEAGENT_VITE_CACHE_DIR: "node_modules/.vite-e2e-live",
      },
      url: liveDesktop,
      reuseExistingServer: !localRegression && !process.env.CI,
      timeout: 60000,
    },
    {
      command: localRegression
        ? "pnpm --filter @keagent/admin exec vite --host 127.0.0.1 --port 5185 --strictPort"
        : "pnpm dev:admin",
      env: { VITE_API_MODE: "mock" },
      url: `http://127.0.0.1:${adminPort}`,
      reuseExistingServer: !localRegression && !process.env.CI,
      timeout: 60000,
    },
  ],
});
