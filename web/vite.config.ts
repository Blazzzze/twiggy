import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In dev the API runs on :8787; in production the same Express server serves this build.
export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": "http://localhost:8787", "/mcp": "http://localhost:8787" } },
  build: { outDir: "dist", sourcemap: false },
});
