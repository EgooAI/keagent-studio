const fs = require("node:fs");
const path = require("node:path");

const fields = ["userId", "sessionId", "name", "email", "role"];

function summary(session) {
  if (
    !session?.userId ||
    !session.sessionId ||
    !fields.every((key) => typeof session[key] === "string")
  )
    return null;
  return Object.fromEntries(fields.map((key) => [key, session[key]]));
}

class StartupCache {
  constructor(userData, safeStorage, maxAge = 24 * 3600_000) {
    this.file = path.join(userData, "startup-cache.enc");
    this.storage = safeStorage;
    this.maxAge = maxAge;
    this.saved = undefined;
  }

  valid(record, deviceId) {
    const age = Date.now() - record?.savedAt;
    return (
      record?.version === 1 &&
      deviceId &&
      record.deviceId === deviceId &&
      Number.isSafeInteger(record.savedAt) &&
      age >= 0 &&
      age < this.maxAge
    );
  }

  read(deviceId) {
    try {
      if (!this.storage.isEncryptionAvailable()) return null;
      const record = JSON.parse(
        this.storage.decryptString(fs.readFileSync(this.file)),
      );
      const session = summary(record?.session);
      if (!this.valid(record, deviceId) || !session) {
        this.clear();
        return null;
      }
      this.saved = { ...record, session };
      return session;
    } catch (error) {
      this.saved = null;
      if (error.code !== "ENOENT") this.clear();
      return null;
    }
  }

  write(deviceId, data) {
    const temp = this.file + ".tmp";
    try {
      if (!this.storage.isEncryptionAvailable() || !deviceId) return;
      const session = summary(data);
      if (!session) return;
      if (this.saved === undefined) this.read(deviceId);
      if (
        this.valid(this.saved, deviceId) &&
        fields.every((key) => this.saved.session[key] === session[key])
      )
        return;
      const record = { version: 1, savedAt: Date.now(), deviceId, session };
      fs.rmSync(temp, { force: true });
      fs.writeFileSync(
        temp,
        this.storage.encryptString(JSON.stringify(record)),
        {
          mode: 0o600,
          flag: "wx",
        },
      );
      fs.renameSync(temp, this.file);
      this.saved = record;
    } catch {
      // A cache failure must never interrupt a verified login.
      this.clear();
    }
  }

  clear() {
    this.saved = null;
    for (const file of [this.file, this.file + ".tmp"]) {
      try {
        fs.rmSync(file, { force: true });
      } catch {
        // Continue clearing the other file and the authoritative identity.
      }
    }
  }
}

module.exports = { StartupCache };
