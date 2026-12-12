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
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { newestFirst } from "./build-order.mjs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptsDir, "..");
const desktopDir = join(repoRoot, "apps", "desktop");
// Builds land in dist/<version>/; the version lives in apps/desktop/package.json only.
const version = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8")).version;
const distDir = join(repoRoot, "dist", version);
const outputArg = `--config.directories.output=${distDir}`;
const fetchScript = join(scriptsDir, "fetch-node-pty-win32.mjs");
const stagingDir = join(repoRoot, "prebuilt-cache", "node-pty-win32");

// M8: `--zip-only` (or CWINMUX_ZIP_ONLY=1) skips the NSIS target. Used as the
// documented fallback when electron-builder's NSIS toolchain can't run in this
// environment (it may need wine to stamp the installer stub; PLAN.md forbids
// installing wine, so we degrade to the portable zip and report it).
const zipOnly = process.argv.includes("--zip-only") || process.env.CWINMUX_ZIP_ONLY === "1";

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
  await run("npm", ["run", "build"], repoRoot);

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

  // Targets: zip + dir always; nsis (the real installer) unless zip-only.
  const targets = zipOnly ? ["zip", "dir"] : ["zip", "dir", "nsis"];
  const targetArgs = targets.flatMap((t) => ["--win", t]);

  console.log(`[build-win] version ${version} -> ${distDir}`);
  console.log(`[build-win] 3/4 running electron-builder (${targets.join(", ")})`);
  try {
    await run(
      "npx",
      ["--no-install", "electron-builder", ...targetArgs, "--x64", "--publish", "never", outputArg],
      desktopDir,
    );
  } catch (err) {
    if (zipOnly) throw err;
    // NSIS most often fails on a non-Windows host because its stub-stamping
    // step wants wine. Retry zip-only so the pipeline still yields a runnable
    // portable artifact, and surface the finding loudly.
    console.error(
      "\n[build-win] NSIS target FAILED (likely needs wine on this host).\n" +
        `           Cause: ${err.message}\n` +
        "           Falling back to zip + dir only. Re-run on Windows (or a\n" +
        "           wine-capable CI runner) to produce the .exe installer, or\n" +
        "           pass --zip-only to skip NSIS deliberately.",
    );
    await run(
      "npx",
      ["--no-install", "electron-builder", "--win", "zip", "--win", "dir", "--x64", "--publish", "never", outputArg],
      desktopDir,
    );
  }

  pruneOldBuilds();
  console.log("[build-win] 4/4 done. Artifacts expected under:");
  console.log(`           ${distDir}`);
  console.log("           (reachable from Windows via \\\\wsl$)");
}

/** Owner 2026-12-12: keep the newest builds only (each is ~640 MB). A build that is open stays (delete fails). */
function pruneOldBuilds(keep = 2) {
  const root = join(repoRoot, "dist");
  for (const name of newestFirst(readdirSync(root)).slice(keep)) {
    // Rename first: Windows refuses while any file in it is open, so a running build is never half-deleted.
    const doomed = join(root, `.removing-${name}`);
    try { renameSync(join(root, name), doomed); } catch { console.log(`[build-win] kept ${name} (open)`); continue; }
    rmSync(doomed, { recursive: true, force: true });
    console.log(`[build-win] removed old build ${name}`);
  }
}

main().catch((err) => {
  console.error("[build-win] failed:", err.message);
  process.exit(1);
});
