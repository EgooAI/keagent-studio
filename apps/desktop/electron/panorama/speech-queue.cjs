const { AsyncLocalStorage } = require("node:async_hooks");
const speechContext = new AsyncLocalStorage();

// Only requests that the speech provider explicitly rejected are safe to replay.
class SpeechQueue {
  pending = [];
  busy = false;
  resumeAt = 0;
  timer;

  dispatch() {
    clearTimeout(this.timer);
    if (this.busy || !this.pending.length) return;
    const delay = this.resumeAt - Date.now();
    if (delay > 0) {
      this.timer = setTimeout(
        () => this.dispatch(),
        Math.min(delay, 2147483647),
      );
      return;
    }
    const foreground = this.pending.findIndex((item) => !item.background);
    const [next] = this.pending.splice(Math.max(0, foreground), 1);
    this.busy = true;
    next.start();
  }

  acquire(signal, background) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const item = {
        background,
        start() {
          signal?.removeEventListener("abort", cancel);
          resolve();
        },
      };
      const cancel = () => {
        this.pending.splice(this.pending.indexOf(item), 1);
        reject(signal.reason);
        this.dispatch();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      this.pending.push(item);
      this.dispatch();
    });
  }

  async run(request, signal) {
    const { background, waiting } = speechContext.getStore() || {};
    for (let attempt = 0; ; attempt++) {
      if (Date.now() < this.resumeAt) waiting?.(true);
      await this.acquire(signal, background);
      try {
        signal?.throwIfAborted();
        waiting?.(false);
        return await request();
      } catch (error) {
        if (error.code !== "TTS_RATE_LIMITED") throw error;
        const seconds = Math.max(
          Number(error.retryAfterSeconds) || 0,
          2 ** (attempt + 1),
        );
        this.resumeAt = Date.now() + seconds * 1000;
        if (background) throw error;
        if (attempt >= 2)
          throw Object.assign(
            new Error("配音服务仍然繁忙，已自动重试两次，请稍后再试", {
              cause: error,
            }),
            { code: error.code, status: error.status },
          );
      } finally {
        this.busy = false;
        this.dispatch();
      }
    }
  }
}

module.exports = { SpeechQueue, speechContext };
