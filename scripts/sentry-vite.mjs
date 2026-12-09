import { readFileSync } from "node:fs";
import { sentryVitePlugin } from "@sentry/bundler-plugins/vite";

const manifest = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);

export function desktopSentryVitePlugins() {
  const authToken = process.env.SENTRY_AUTH_TOKEN?.trim();
  if (!authToken || process.env.KEAGENT_SENTRY_UPLOAD_SOURCEMAPS === "0") {
    return [];
  }
  return [
    sentryVitePlugin({
      org: process.env.SENTRY_ORG?.trim() || "actify-uc",
      project: process.env.SENTRY_PROJECT?.trim() || "wendujia-desktop",
      authToken,
      release: {
        name: `com.keagent.studio@${manifest.version}`,
        dist: `${process.platform}-${process.arch}`,
      },
      telemetry: false,
    }),
  ];
}
