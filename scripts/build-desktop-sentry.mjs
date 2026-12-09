import { build } from "vite";
import { builtinModules } from "node:module";

await build({
  configFile: false,
  build: {
    target: "node22",
    outDir: "output/desktop-sentry",
    emptyOutDir: true,
    lib: {
      entry: "scripts/desktop-sentry-entry.cjs",
      formats: ["cjs"],
      fileName: () => "runtime.cjs",
    },
    rollupOptions: {
      external: [
        "electron",
        "@sentry/node-native",
        ...builtinModules,
        ...builtinModules.map((name) => `node:${name}`),
      ],
    },
  },
});
