import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  build: {
    target: ["chrome107", "edge107", "firefox104", "safari16.0"],
  },
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
