import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";

const WEB_DIR = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  root: WEB_DIR,
  plugins: [tailwindcss()],
  esbuild: {
    jsx: "automatic",
    jsxImportSource: "react",
  },
  build: {
    outDir: path.join(WEB_DIR, "dist"),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5178,
    proxy: {
      "/api": "http://127.0.0.1:4318",
      "/health": "http://127.0.0.1:4318",
      "/jobs": "http://127.0.0.1:4318",
      "/mcp": "http://127.0.0.1:4318",
    },
  },
});
