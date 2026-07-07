import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Renderer build. Relative base so the bundle loads via file:// from
// dist/renderer/index.html in the packaged app.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: {
    outDir: "dist/renderer",
    emptyOutDir: true,
    target: "chrome130",
    sourcemap: true,
  },
});
