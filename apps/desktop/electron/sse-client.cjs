const retryDelays = [1000, 2000, 4000, 8000, 15000];
const changeEvents = new Set([
  "catalog.changed",
  "library.changed",
  "credits.changed",
  "announcements.changed",
  "publishing.limit.changed",
]);

class DesktopEventStream {
  constructor({
    enabled = !["0", "false"].includes(process.env.KEAGENT_SSE_ENABLED),
    apiBase,
    fetchFn = fetch,
    getAuth,
    onUnauthorized,
    onRevoked,
    onEvent,
    onStateChange,
    staleTimeoutMs = 45000,
    degradeAfterMs = 30000,
  }) {
    Object.assign(this, {
      enabled,
      apiBase,
      fetchFn,
      getAuth,
      onUnauthorized,
      onRevoked,
      onEvent,
      onStateChange,
      staleTimeoutMs,
      degradeAfterMs,
    });
    this.state = enabled ? "idle" : "disabled";
    this.lastActivityAt = null;
    this.disconnectedSince = null;
    this.retryIndex = 0;
  }

  isHealthy(now = Date.now()) {
    return (
      this.state === "connected" &&
      now - this.lastActivityAt < this.staleTimeoutMs
    );
  }

  status() {
    return {
      state: this.state,
      healthy: this.isHealthy(),
      lastActivityAt: this.lastActivityAt,
      disconnectedSince: this.disconnectedSince,
    };
  }

  setState(state) {
    if (state === this.state) return;
    this.state = state;
    this.onStateChange?.(this.status(), this.generation);
  }

  start(generation) {
    if (!this.enabled || this.generation === generation) return;
    this.stop();
    this.generation = generation;
    this.setState("connecting");
    this.watchdog = setInterval(
      () => {
        if (
          this.controller &&
          Date.now() - this.attemptActivityAt >= this.staleTimeoutMs
        )
          this.retry();
      },
      Math.min(10000, this.staleTimeoutMs / 2),
    );
    this.watchdog.unref?.();
    void this.connect();
  }

  abortAttempt() {
    this.controller?.abort();
    this.controller = undefined;
    clearTimeout(this.retryTimer);
  }

  stop() {
    this.abortAttempt();
    clearInterval(this.watchdog);
    clearTimeout(this.degradeTimer);
    this.lastActivityAt = null;
    this.disconnectedSince = null;
    this.retryIndex = 0;
    this.setState(this.enabled ? "idle" : "disabled");
    this.generation = undefined;
  }

  markDisconnected() {
    if (this.disconnectedSince !== null) return;
    this.disconnectedSince = Date.now();
    this.setState("reconnecting");
    this.degradeTimer = setTimeout(
      () => this.setState("degraded"),
      this.degradeAfterMs,
    );
    this.degradeTimer.unref?.();
  }

  reconnectNow(refreshToken = false) {
    if (this.generation === undefined) return;
    this.abortAttempt();
    this.markDisconnected();
    void this.connect({ refreshToken });
  }

  retry(unavailable = false) {
    this.abortAttempt();
    this.markDisconnected();
    let delay;
    if (unavailable) {
      this.setState("degraded");
      delay = 60000;
    } else {
      delay = retryDelays[Math.min(this.retryIndex++, retryDelays.length - 1)];
    }
    this.retryTimer = setTimeout(() => void this.connect(), delay);
    this.retryTimer.unref?.();
  }

  activity() {
    this.attemptActivityAt = this.lastActivityAt = Date.now();
    this.disconnectedSince = null;
    clearTimeout(this.degradeTimer);
    this.retryIndex = 0;
    this.setState("connected");
  }

  revoke(reason) {
    const generation = this.generation;
    this.stop();
    this.onRevoked?.(reason, generation);
  }

  async connect({ retried401 = false, refreshToken = false } = {}) {
    const generation = this.generation;
    this.controller = new AbortController();
    const { signal } = this.controller;
    this.attemptActivityAt = Date.now();
    try {
      const { accessToken, deviceId } = await this.getAuth(
        generation,
        refreshToken,
      );
      if (signal.aborted) return;
      const response = await this.fetchFn(this.apiBase + "/v1/events/stream", {
        method: "GET",
        headers: {
          Accept: "text/event-stream",
          Authorization: `Bearer ${accessToken}`,
          "X-Keagent-Device": deviceId,
        },
        redirect: "error",
        signal,
      });
      if (signal.aborted) return;
      if (response.status === 401 && !retried401) {
        this.abortAttempt();
        this.markDisconnected();
        this.onUnauthorized?.(generation);
        void this.connect({ retried401: true });
        return;
      }
      if ([401, 403, 503].includes(response.status)) {
        const data = await response.json().catch(() => ({}));
        if (signal.aborted) return;
        const error = data?.error ?? data;
        if (response.status === 503) {
          this.retry(error?.code === "SSE_DISABLED");
        } else {
          this.revoke({
            status: response.status,
            code: response.status === 401 ? "UNAUTHORIZED" : error?.code,
            message: error?.message || "请重新登录",
          });
        }
        return;
      }
      if (
        !response.ok ||
        response.headers
          .get("content-type")
          ?.split(";")[0]
          .trim()
          .toLowerCase() !== "text/event-stream"
      ) {
        this.retry(response.status === 404);
        return;
      }
      await this.read(response.body, signal);
    } catch {
      // Network errors and EOF share the same uninterrupted retry window.
    }
    if (!signal.aborted) this.retry();
  }

  async read(body, signal) {
    const reader = body.getReader();
    const cancel = () => void reader.cancel().catch(() => {});
    signal.addEventListener("abort", cancel, { once: true });
    const decoder = new TextDecoder();
    let buffer = "";
    let type = "";
    let data = [];
    try {
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done || signal.aborted) return;
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, end).replace(/\r$/, "");
          buffer = buffer.slice(end + 1);
          if (line.startsWith(":")) this.activity();
          else if (line.startsWith("event:")) type = line.slice(6).trim();
          else if (line.startsWith("data:"))
            data.push(line.slice(5).replace(/^ /, ""));
          else if (!line) {
            if (type && data.length) this.dispatch(type, data.join("\n"));
            type = "";
            data = [];
          }
          if (signal.aborted) return;
        }
      }
    } finally {
      signal.removeEventListener("abort", cancel);
      reader.releaseLock();
    }
  }

  dispatch(type, data) {
    let payload;
    try {
      payload = JSON.parse(data);
    } catch {
      return;
    }
    if (type === "session.revoked") {
      this.revoke({
        code: payload?.code,
        message: payload?.message || "请重新登录",
      });
    } else if (type === "reconnect") {
      this.reconnectNow(true);
    } else if (type === "ready" || changeEvents.has(type)) {
      this.activity();
      if (type !== "ready") this.onEvent?.(type, payload, this.generation);
    }
  }
}

module.exports = { DesktopEventStream };
