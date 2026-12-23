import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      minify: true,
      lib: {
        entry: resolve("src/main/main.ts"),
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      minify: true,
      lib: {
        entry: resolve("src/preload/preload.ts"),
      },
      rollupOptions: {
        external: ["electron"],
        output: {
          format: "cjs",
        },
      },
    },
  },
  renderer: {
    root: "src/renderer",
    plugins: [react()],
    build: {
      minify: true,
      rollupOptions: {
        input: {
          index: resolve("src/renderer/index.html"),
          "thumbnail-worker": resolve("src/renderer/thumbnail-worker.html"),
        },
      },
    },
  },
});
