import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const sentry = require("./sentry.cjs");

describe("desktop sentry config", () => {
  it("enables production defaults for packaged builds and disables in test/smoke", () => {
    const prod = sentry.resolveSentryConfig({
      isPackaged: true,
      version: "0.1.14",
      env: {},
      argv: ["app.exe"],
      platform: "win32",
      arch: "x64",
    });
    expect(prod.enabled).toBe(true);
    expect(prod.dsn).toBe(sentry.DEFAULT_SENTRY_DSN);
    expect(prod.environment).toBe("production");
    expect(prod.release).toBe("com.keagent.studio@0.1.14");
    expect(prod.dist).toBe("win32-x64");
    expect(prod.tracesSampleRate).toBe(0.08);

    const dev = sentry.resolveSentryConfig({
      isPackaged: false,
      version: "0.1.14",
      env: {},
      argv: ["electron"],
    });
    expect(dev.enabled).toBe(false);

    const devOptIn = sentry.resolveSentryConfig({
      isPackaged: false,
      version: "0.1.14",
      env: { KEAGENT_SENTRY_ENABLE_DEV: "1" },
      argv: ["electron"],
    });
    expect(devOptIn.enabled).toBe(true);
    expect(devOptIn.environment).toBe("development");
    expect(devOptIn.tracesSampleRate).toBe(1);

    const smoke = sentry.resolveSentryConfig({
      isPackaged: true,
      version: "0.1.14",
      env: {},
      argv: ["app.exe", "--smoke-test"],
    });
    expect(smoke.enabled).toBe(false);

    const disabled = sentry.resolveSentryConfig({
      isPackaged: true,
      version: "0.1.14",
      env: { KEAGENT_SENTRY_DISABLED: "1" },
      argv: ["app.exe"],
    });
    expect(disabled.enabled).toBe(false);
  });

  it("supports releaseConfig and env DSN overrides", () => {
    const fromRelease = sentry.resolveSentryConfig({
      isPackaged: true,
      version: "0.1.14",
      releaseConfig: {
        sentryDsn: "https://abc@telemetry.example.com/123",
        sentryEnvironment: "staging",
      },
      env: {},
      argv: [],
    });
    expect(fromRelease.enabled).toBe(true);
    expect(fromRelease.dsn).toBe("https://abc@telemetry.example.com/123");
    expect(fromRelease.environment).toBe("staging");
  });
});

describe("desktop sentry sanitization and filtering", () => {
  it("redacts local paths including non-system drives, volumes, secrets, query strings, and phone numbers", () => {
    const raw =
      "Failed reading C:\\Users\\张三\\Desktop\\天通苑3居.mp4 and D:\\client media\\private-address.mp4 and /Users/alice/Movies/intro.mov and /Volumes/Projects/client.mov with Bearer eyJhbGciOiJIUzI1NiJ9.secret for 13812345678 at https://api.example.com/v1/test?token=abc&foo=bar";
    const clean = sentry.sanitizeString(raw);
    expect(clean).not.toContain("张三");
    expect(clean).not.toContain("天通苑3居");
    expect(clean).not.toContain("private-address");
    expect(clean).not.toContain("client media");
    expect(clean).not.toContain("alice");
    expect(clean).not.toContain("intro.mov");
    expect(clean).not.toContain("Projects");
    expect(clean).not.toContain("client.mov");
    expect(clean).not.toContain("eyJhbGciOiJIUzI1NiJ9");
    expect(clean).not.toContain("13812345678");
    expect(clean).not.toContain("token=abc");
    expect(clean).toContain("C:\\Users\\<user>\\<file>.mp4");
    expect(clean).toContain("D:\\<path>\\<file>.mp4");
    expect(clean).toContain("/Users/<user>/<file>.mov");
    expect(clean).toContain("/Volumes/<volume>/<file>.mov");
    expect(clean).toContain("[FilteredPhone]");
    expect(clean).toContain("https://api.example.com/v1/test?[Filtered]");
  });

  it("drops expected business and cancellation errors while keeping unexpected errors", () => {
    const creditsErr = Object.assign(new Error("积分不足"), {
      code: "CREDITS_INSUFFICIENT",
    });
    expect(
      sentry.sanitizeEvent(
        { message: "积分不足" },
        { originalException: creditsErr },
        { rateLimit: false },
      ),
    ).toBeNull();

    const abortErr = new DOMException("任务已取消", "AbortError");
    expect(
      sentry.sanitizeEvent(
        { message: "任务已取消" },
        { originalException: abortErr },
        { rateLimit: false },
      ),
    ).toBeNull();

    const unexpected = sentry.sanitizeEvent(
      {
        message: "Cannot read properties of undefined",
        user: {
          id: "usr_123",
          email: "a@b.com",
          username: "alice",
          ip_address: "1.2.3.4",
        },
        breadcrumbs: [
          { category: "ui.input", message: "typed secret" },
          { category: "desktop.render", message: "ok" },
        ],
      },
      {
        originalException: new TypeError("Cannot read properties of undefined"),
      },
      { rateLimit: false },
    );
    expect(unexpected).not.toBeNull();
    expect(unexpected.user).toEqual({ id: "usr_123" });
    expect(unexpected.breadcrumbs).toHaveLength(1);
    expect(unexpected.breadcrumbs[0].category).toBe("desktop.render");
  });

  it("rate limits repeated identical JS errors (including real Electron browser/renderer tags) and enforces global cap", () => {
    for (const proc of ["browser", "renderer"]) {
      const buckets = new Map();
      const globalLog: number[] = [];
      const baseTime = 1_700_000_000_000;
      const makeEvent = () => ({
        tags: { "event.process": proc },
        exception: {
          values: [
            {
              type: "TypeError",
              value: "Boom in render loop",
              stacktrace: {
                frames: [
                  { function: "render", filename: "App.tsx", lineno: 42 },
                ],
              },
            },
          ],
        },
      });
      expect(
        sentry.sanitizeEvent(
          makeEvent(),
          {},
          { now: baseTime, buckets, globalLog },
        ),
      ).not.toBeNull();
      expect(
        sentry.sanitizeEvent(
          makeEvent(),
          {},
          { now: baseTime + 1000, buckets, globalLog },
        ),
      ).not.toBeNull();
      expect(
        sentry.sanitizeEvent(
          makeEvent(),
          {},
          { now: baseTime + 2000, buckets, globalLog },
        ),
      ).not.toBeNull();
      expect(
        sentry.sanitizeEvent(
          makeEvent(),
          {},
          { now: baseTime + 3000, buckets, globalLog },
        ),
      ).toBeNull();
      expect(
        sentry.sanitizeEvent(
          makeEvent(),
          {},
          { now: baseTime + 11 * 60 * 1000, buckets, globalLog },
        ),
      ).not.toBeNull();
    }

    const floodBuckets = new Map();
    const floodLog: number[] = [];
    const now = 1_700_000_000_000;
    let allowed = 0;
    for (let i = 0; i < 40; i++) {
      const res = sentry.sanitizeEvent(
        {
          tags: { "event.process": "renderer" },
          message: `Unique dynamic failure #${i}`,
        },
        {},
        { now: now + i * 10, buckets: floodBuckets, globalLog: floodLog },
      );
      if (res) allowed++;
    }
    expect(allowed).toBe(30);
  });

  it("never drops real native minidump crash events", () => {
    const minidumpByMechanism = {
      tags: { "event.process": "renderer" },
      exception: { values: [{ mechanism: { type: "minidump" } }] },
    };
    expect(
      sentry.sanitizeEvent(minidumpByMechanism, {}, { rateLimit: true }),
    ).not.toBeNull();

    const minidumpByAttachment = {
      tags: { "event.process": "browser" },
      message: "Native crash",
    };
    expect(
      sentry.sanitizeEvent(
        minidumpByAttachment,
        {
          attachments: [
            { attachmentType: "event.minidump", filename: "crash.dmp" },
          ],
        },
        { rateLimit: true },
      ),
    ).not.toBeNull();
  });
});
