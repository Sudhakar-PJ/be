import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The E2E stack (e2e/stack/run.mjs) runs its own API on another port.
const apiTarget = process.env.API_PROXY_TARGET ?? "http://localhost:4000";

export default defineConfig({
  // The E2E stack's second dev server keeps its own dependency cache.
  ...(process.env.VITE_CACHE_DIR ? { cacheDir: process.env.VITE_CACHE_DIR } : {}),
  // The router plugin must run before the React plugin.
  plugins: [tanstackRouter({ target: "react", autoCodeSplitting: true }), react(), tailwindcss()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  server: {
    // 3000 matches the backend's CORS_ORIGIN and APP_BASE_URL defaults.
    port: 3000,
    strictPort: true,
    // Same-origin proxy: the SameSite=Strict refresh cookie only works when the page and
    // the API share a site. Never point this at the Railway URL from localhost.
    proxy: {
      "/api": apiTarget,
    },
  },
  preview: {
    port: 3000,
    strictPort: true,
    proxy: {
      "/api": apiTarget,
    },
  },
});
