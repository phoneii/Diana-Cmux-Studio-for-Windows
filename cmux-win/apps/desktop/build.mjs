// Bundles the Electron main and preload with esbuild.
//
// Output is CommonJS (.cjs) so it runs regardless of package.json "type":
//   dist/main/index.cjs     -> app entry (package.json "main")
//   dist/preload/index.cjs  -> sandboxed preload
//
// electron + node-pty (native) stay external and are resolved at runtime.
// @cmux-win/pty is bundled IN (plain JS); its node-pty import stays external,
// so a missing native binary surfaces inside the loader's try/catch and the
// app falls back to DevEchoHost instead of failing at boot.
import { build } from "esbuild";

// @lydell/node-pty is packages/pty's Linux-dev fallback (devDependency, never
// packaged for Windows) — its dynamic import must stay external so a packaged
// app just rejects it inside the loader's fallback chain.
const external = ["electron", "node-pty", "@lydell/node-pty"];

/** @type {import("esbuild").BuildOptions} */
const common = {
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: true,
  logLevel: "info",
  external,
};

await Promise.all([
  build({
    ...common,
    entryPoints: ["src/main/index.ts"],
    outfile: "dist/main/index.cjs",
  }),
  build({
    ...common,
    entryPoints: ["src/preload/index.ts"],
    outfile: "dist/preload/index.cjs",
  }),
  // M6: panel preload (window.cmuxAgentBridge) for the markdown/diff viewers.
  build({
    ...common,
    entryPoints: ["src/preload/panel-preload.ts"],
    outfile: "dist/preload/panel.cjs",
  }),
]);

console.log("[cmux-win] built main + preload -> dist/{main,preload}/index.cjs (+ panel.cjs)");
