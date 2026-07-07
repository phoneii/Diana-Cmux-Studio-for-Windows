#!/usr/bin/env node
// Cross-builds the Windows portable artifacts from Linux.
//
// Pipeline:
//   1. build renderer + main + preload (apps/desktop `npm run build`)
//   2. ensure node-pty win32 prebuilds are staged (scripts/fetch-node-pty-win32.mjs,
//      owned by a parallel workstream) — tolerated if that script isn't there yet
//   3. electron-builder --win --x64 --publish never (zip + dir per electron-builder.yml)
//   4. print artifact paths (expected under cwinmux/dist)
//
// Tolerant by design: a missing fetch script prints a clear TODO and continues,
// so the pipeline shape is testable before the PTY workstream lands.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsDir, "..");
const desktopDir = join(repoRoot, "apps", "desktop");
const distDir = join(repoRoot, "dist");
const fetchScript = join(scriptsDir, "fetch-node-pty-win32.mjs");
const stagingDir = join(repoRoot, "prebuilt-cache", "node-pty-win32");

function run(cmd, args, cwd) {
  return new Promise((res, rej) => {
    console.log(`\n> ${cmd} ${args.join(" ")}  (cwd: ${cwd})`);
    const child = spawn(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
    child.on("error", rej);
    child.on("exit", (code) =>
      code === 0 ? res() : rej(new Error(`${cmd} exited with code ${code}`)),
    );
  });
}

async function main() {
  console.log("[build-win] 1/4 building renderer + main + preload");
  await run("npm", ["run", "build"], desktopDir);

  console.log("[build-win] 2/4 ensuring node-pty win32 prebuilds");
  if (existsSync(fetchScript)) {
    await run("node", [fetchScript, "--out", stagingDir], repoRoot);
  } else {
    console.warn(
      "[build-win] TODO: scripts/fetch-node-pty-win32.mjs not found (PTY workstream).\n" +
        `           The win32 build needs node-pty prebuilds staged at ${stagingDir}.\n` +
        "           Continuing without them — the produced artifact will lack a working PTY.",
    );
  }

  console.log("[build-win] 3/4 running electron-builder --win --x64");
  await run(
    "npx",
    ["--no-install", "electron-builder", "--win", "--x64", "--publish", "never"],
    desktopDir,
  );

  console.log("[build-win] 4/4 done. Artifacts expected under:");
  console.log(`           ${distDir}`);
  console.log("           (reachable from Windows via \\\\wsl$)");
}

main().catch((err) => {
  console.error("[build-win] failed:", err.message);
  process.exit(1);
});
