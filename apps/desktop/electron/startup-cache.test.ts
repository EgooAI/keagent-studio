import fs from "node:fs";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";

const { StartupCache } = createRequire(import.meta.url)("./startup-cache.cjs");
const session = {
  userId: "user",
  sessionId: "session",
  name: "Name",
  email: "",
  role: "user",
};

function fixture() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), "startup-cache-"));
  const file = path.join(dir, "startup-cache.enc");
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = randomBytes(32);
  const storage = {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((value: string) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([
        cipher.update(value, "utf8"),
        cipher.final(),
      ]);
      return Buffer.concat([iv, cipher.getAuthTag(), body]);
    }),
    decryptString(value: Buffer) {
      const cipher = createDecipheriv(
        "aes-256-gcm",
        key,
        value.subarray(0, 12),
      );
      cipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([
        cipher.update(value.subarray(28)),
        cipher.final(),
      ]).toString();
    },
  };
  const open = () => new StartupCache(dir, storage);
  return { file, storage, open, cache: open() };
}

it("atomically saves only the encrypted session summary with owner-only creation mode", () => {
  const { file, storage, cache, open } = fixture();
  const write = vi.spyOn(fs, "writeFileSync");
  onTestFinished(() => write.mockRestore());
  cache.write("device", { ...session, token: "secret" });
  expect(write).toHaveBeenCalledWith(
    file + ".tmp",
    expect.any(Buffer),
    expect.objectContaining({ mode: 0o600 }),
  );
  if (process.platform !== "win32")
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(fs.existsSync(file + ".tmp")).toBe(false);
  const bytes = fs.readFileSync(file);
  expect(bytes.includes(Buffer.from(session.userId))).toBe(false);
  expect(JSON.parse(storage.decryptString(bytes))).toEqual({
    version: 1,
    savedAt: expect.any(Number),
    deviceId: "device",
    session,
  });
  expect(open().read("device")).toEqual(session);
  open().write("device", { ...session, token: "rotated" });
  expect(storage.encryptString).toHaveBeenCalledTimes(1);
  cache.write("device", { ...session, name: "Updated" });
  expect(open().read("device")).toEqual({ ...session, name: "Updated" });
});

it("removes mismatched, expired and corrupted cache files on read", () => {
  const { cache, file } = fixture();
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  cache.write("a", session);
  expect(cache.read("b")).toBeNull();
  expect(fs.existsSync(file)).toBe(false);
  cache.write("a", session);
  vi.advanceTimersByTime(24 * 3600_000);
  expect(cache.read("a")).toBeNull();
  expect(fs.existsSync(file)).toBe(false);
  cache.write("a", session);
  fs.writeFileSync(file, "damaged");
  expect(cache.read("a")).toBeNull();
  expect(fs.existsSync(file)).toBe(false);
});

it("immediately erases both the cache and a leftover temporary file", () => {
  const { cache, file } = fixture();
  cache.write("a", session);
  fs.copyFileSync(file, file + ".tmp");
  cache.clear();
  expect(fs.existsSync(file)).toBe(false);
  expect(fs.existsSync(file + ".tmp")).toBe(false);
  expect(cache.read("a")).toBeNull();
});

it("degrades safely when encryption is unavailable or fails", () => {
  const { cache, file, storage } = fixture();
  storage.isEncryptionAvailable.mockReturnValue(false);
  cache.write("a", session);
  expect(storage.encryptString).not.toHaveBeenCalled();
  expect(fs.existsSync(file)).toBe(false);
  storage.isEncryptionAvailable.mockReturnValue(true);
  cache.write("a", session);
  storage.isEncryptionAvailable.mockReturnValue(false);
  expect(cache.read("a")).toBeNull();
  storage.isEncryptionAvailable.mockReturnValue(true);
  storage.encryptString.mockImplementationOnce(() => {
    throw new Error("unavailable");
  });
  cache.write("a", { ...session, name: "Changed" });
  expect(cache.read("a")).toBeNull();
});
