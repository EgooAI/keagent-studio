import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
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
