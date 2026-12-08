import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

const require = createRequire(import.meta.url);
const { linkOrCopy, isCasLinkEnabled } = require("./cas-link.cjs");
const hardLinks = ["linux", "win32"].includes(process.platform);
afterEach(() => vi.unstubAllEnvs());

async function files() {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "cas-link-"));
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
  const source = path.join(dir, "source");
  const target = path.join(dir, "target");
  await fs.writeFile(source, "cached bytes");
  return { source, target };
}

it("enables linking by default and recognizes explicit opt-outs", () => {
  expect(isCasLinkEnabled({})).toBe(true);
  for (const value of ["1", "", "true", "on", "yes"])
    expect(isCasLinkEnabled({ KEAGENT_CAS_LINK: value })).toBe(true);
  for (const value of ["0", " false ", "OFF", "No"])
    expect(isCasLinkEnabled({ KEAGENT_CAS_LINK: value })).toBe(false);
});

it.skipIf(!hardLinks).each(["source", "target"] as const)(
  "shares an inode and preserves the surviving file when %s is unlinked first",
  async (first) => {
    vi.stubEnv("KEAGENT_CAS_LINK", "1");
    const pair = await files();
    await linkOrCopy(pair.source, pair.target);
    const source = await fs.stat(pair.source, { bigint: true });
    expect((await fs.stat(pair.target, { bigint: true })).ino).toBe(source.ino);
    expect(source.nlink).toBe(2n);
    await fs.unlink(pair[first]);
    const remaining = pair[first === "source" ? "target" : "source"];
    expect(await fs.readFile(remaining, "utf8")).toBe("cached bytes");
    await fs.unlink(remaining);
  },
);

it("copies the complete file when linking across volumes fails", async () => {
  vi.stubEnv("KEAGENT_CAS_LINK", "1");
  const { source, target } = await files();
  const crossDevice = Object.assign(new Error(), { code: "EXDEV" });
  const link = vi.fn().mockRejectedValue(crossDevice);
  const copyFile = vi.fn(fs.copyFile);
  if (process.platform === "darwin")
    copyFile.mockRejectedValueOnce(crossDevice);
  await linkOrCopy(source, target, {
    fsModule: { link, copyFile, constants: fs.constants },
  });
  if (hardLinks) expect(link).toHaveBeenCalledWith(source, target);
  expect(copyFile).toHaveBeenLastCalledWith(source, target);
  expect(await fs.readFile(target, "utf8")).toBe("cached bytes");
});

it.each(["disabled", "mutable"])(
  "creates an independent copy when %s",
  async (mode) => {
    vi.stubEnv("KEAGENT_CAS_LINK", mode === "disabled" ? "0" : "1");
    const { source, target } = await files();
    await linkOrCopy(source, target, { immutable: mode !== "mutable" });
    expect((await fs.stat(target, { bigint: true })).ino).not.toBe(
      (await fs.stat(source, { bigint: true })).ino,
    );
    expect(await fs.readFile(target, "utf8")).toBe("cached bytes");
    await fs.writeFile(target, "changed");
    expect(await fs.readFile(source, "utf8")).toBe("cached bytes");
  },
);

it("requests a Darwin COW clone and retries without flags only for a supported fallback error", async () => {
  const module = { exports: { linkOrCopy } };
  runInNewContext(
    await fs.readFile(require.resolve("./cas-link.cjs"), "utf8"),
    {
      module,
      require,
      process: { platform: "darwin", env: {} },
    },
  );
  const copyFile = vi.fn().mockResolvedValue(undefined);
  const fsModule = { constants: fs.constants, copyFile };
  const clone = () =>
    module.exports.linkOrCopy("source", "target", { fsModule });
  await clone();
  const cloneArgs = ["source", "target", fs.constants.COPYFILE_FICLONE];
  expect(copyFile.mock.calls).toEqual([cloneArgs]);
  copyFile
    .mockClear()
    .mockRejectedValueOnce(Object.assign(new Error(), { code: "ENOTSUP" }));
  await clone();
  expect(copyFile.mock.calls).toEqual([cloneArgs, ["source", "target"]]);
  copyFile
    .mockClear()
    .mockRejectedValueOnce(Object.assign(new Error(), { code: "ENOENT" }));
  await expect(clone()).rejects.toMatchObject({ code: "ENOENT" });
  expect(copyFile.mock.calls).toEqual([cloneArgs]);
});
