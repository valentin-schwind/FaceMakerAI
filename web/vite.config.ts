import { defineConfig } from "vite";

// Relative Pfade, damit die fertige Seite in jedem Unterordner läuft.
export default defineConfig({
  base: "./",
  build: { chunkSizeWarningLimit: 900 },
  server: { proxy: { "/api": "http://127.0.0.1:8000" } },
});
