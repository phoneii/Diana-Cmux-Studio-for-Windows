#!/usr/bin/env node
/**
 * Bundles the CLI into dist/cmux-win.cjs — one self-contained file runnable
 * via `node dist/cmux-win.cjs …` (no node_modules needed at runtime). The
 * Windows shim / Electron RUN_AS_NODE packaging happens in app wiring.
 */
import { build } from "esbuild";
import { chmodSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = resolve(packageDir, "dist/cmux-win.cjs");

await build({
  entryPoints: [resolve(packageDir, "src/bin.ts")],
  outfile,
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  sourcemap: false,
  banner: { js: "#!/usr/bin/env node" },
  logLevel: "info",
});

try {
  chmodSync(outfile, 0o755);
} catch {
  // Windows filesystems may not support the mode bit; harmless.
}
