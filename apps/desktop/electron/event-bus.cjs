const topics = new Set([
  "production",
  "vr",
  "listing-images",
  "catalog",
  "library",
  "credits",
  "announcements",
]);

class DesktopEventBus {
  constructor({ send, windowMs = 70 }) {
    this.send = send;
    this.windowMs = windowMs;
    this.pending = new Set();
  }

  emit(topic) {
    if (!topics.has(topic)) return;
    this.pending.add(topic);
    if (this.timer !== undefined) return;
    this.timer = setTimeout(() => this.flush(), this.windowMs);
    this.timer.unref?.();
  }

  flush() {
    const topics = [...this.pending];
    this.clear();
    if (topics.length) this.send({ topics });
  }

  clear() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }

  stop() {
    this.clear();
  }
}

module.exports = { DesktopEventBus };
