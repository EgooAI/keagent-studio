import { defineConfig } from "vite";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { desktopSentryVitePlugins } from "./scripts/sentry-vite.mjs";
export default defineConfig({
  plugins: [...desktopSentryVitePlugins()],
  resolve: {
    alias: {
      "@keagent/shared-types": fileURLToPath(
        new URL("./packages/shared-types/src/index.ts", import.meta.url),
      ),
    },
  },
  build: {
    target: "node22",
    outDir: "apps/desktop/electron/publishing/dist",
    emptyOutDir: true,
    commonjsOptions: {
      include: [
        /node_modules/,
        /panorama[/\\](?:preview-images|media-command)\.cjs$/,
      ],
    },
    lib: {
      entry: "apps/desktop/electron/publishing/index.ts",
      formats: ["cjs"],
      fileName: () => "runtime.cjs",
    },
    rollupOptions: {
      external: [
        "electron",
        ...builtinModules,
        ...builtinModules.map((name) => `node:${name}`),
      ],
    },
  },
});
