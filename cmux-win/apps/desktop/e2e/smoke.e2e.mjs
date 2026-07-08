// smoke.e2e.mjs — headless Linux smoke test for the cwinmux desktop app.
//
// Drives the built Electron bundle (apps/desktop/dist) under Xvfb via
// playwright's _electron. Run through `npm run e2e` at the repo root, which
// sources scripts/e2e-env.sh (sysroot LD_LIBRARY_PATH, DISPLAY, Xvfb).
//
// Asserts:
//   1. main process selected the REAL pty host ("[cmux-win] SessionHost: @cmux-win/pty")
//   2. a window opens and the .xterm terminal mounts
//   3. the titlebar strip shows a spawned shell pid
//   4. keystrokes round-trip through the PTY: types
//      `echo cwinmux-e2e-"ok" | tee <marker>` — the marker file proves a
//      real shell executed it, and the exact string `cwinmux-e2e-ok`
//      (only produced by echo — the typed line has quotes) appears in the
//      DOM when the DOM renderer is active
//   5. screenshots (start + after typing) exist and are non-trivial
//
// GL: tries WebGL-capable SwiftShader flags first so the xterm WebGL
// renderer is exercised; falls back to --disable-gpu if launch fails.

import { _electron as electron } from "playwright";
import { mkdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, "..");
const repoRoot = resolve(__dirname, "../../..");
const shotsDir = join(__dirname, "screenshots");
mkdirSync(shotsDir, { recursive: true });

const ELECTRON_BIN = join(repoRoot, "node_modules/electron/dist/electron");
// wrapper tees main-process stdio to MAIN_LOG so early output (printed
// before playwright's launch() resolves) is still assertable
const ELECTRON_TEE = join(__dirname, "electron-tee.sh");
const MAIN_LOG = join(shotsDir, "main-process.log");
const WEBGL_FLAGS = [
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
];
const FALLBACK_FLAGS = ["--disable-gpu"];

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(flags) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    // M3b: this suite expects a fresh single-workspace start; disable session
    // restore so a snapshot left by a prior suite/run can't hydrate stale state.
    CWINMUX_NO_RESTORE: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
  };
  delete env.ELECTRON_RUN_AS_NODE; // sandbox harness leaks this; fatal for Electron apps
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}

const readMainLog = () => {
  try {
    return readFileSync(MAIN_LOG, "utf8");
  } catch {
    return "";
  }
};

async function waitFor(fn, timeoutMs, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return undefined;
    await sleep(stepMs);
  }
}

async function main() {
  // --- launch (WebGL-capable flags first, --disable-gpu fallback) ---------
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[smoke] WebGL-flag launch failed (${err.message}); retrying with --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[smoke] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));

  // --- 1. real pty SessionHost selected in the main process ---------------
  const hostLine = await waitFor(
    () => readMainLog().match(/\[cmux-win\] SessionHost: .*/)?.[0],
    15_000
  );
  check(
    "main process selected real pty host",
    hostLine === "[cmux-win] SessionHost: @cmux-win/pty",
    hostLine ?? "no SessionHost line in main-process output"
  );

  // --- 2. window + terminal mounted ---------------------------------------
  await page.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  check("window opened and .xterm terminal mounted", true);

  // --- 3. shell spawned with a real pid (via layout test hook) ------------
  // M2 moved the pid off the titlebar; it's exposed per-surface on the hook.
  const pid = await waitFor(async () => {
    const p = await page.evaluate(() => {
      const s = window.cwinmuxTest?.surfaces?.()[0];
      return s ? window.cwinmuxTest.pid(s) : null;
    });
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("shell spawned with a real pid", Boolean(pid), pid ? `pid ${pid}` : "no pid");

  const gpu = await app.evaluate(({ app: a }) => a.getGPUFeatureStatus()).catch(() => null);
  const usingWebgl = await page.evaluate(
    () => Boolean(document.querySelector(".xterm canvas"))
  );
  console.log(
    `[smoke] xterm renderer: ${usingWebgl ? "WebGL (canvas present)" : "DOM"};` +
      ` chromium webgl status: ${gpu?.webgl ?? "unknown"}`
  );

  // let the shell prompt render before the first screenshot
  await sleep(1500);
  const shot1 = join(shotsDir, "01-launch.png");
  await page.screenshot({ path: shot1 });

  // --- 4. PTY round trip ---------------------------------------------------
  // The marker file can only exist if a REAL shell executed the command; the
  // exact string `cwinmux-e2e-ok` can only appear on screen via echo output
  // (the typed command line renders with quotes: cwinmux-e2e-"ok").
  const marker = join(tmpdir(), `cwinmux-e2e-${process.pid}-${Date.now()}.txt`);
  await page.click(".xterm");
  await page.keyboard.type(`echo cwinmux-e2e-"ok" | tee ${marker}`, { delay: 15 });
  await page.keyboard.press("Enter");

  const markerContent = await waitFor(() => {
    try {
      const c = readFileSync(marker, "utf8");
      return c.includes("cwinmux-e2e-ok") ? c.trim() : undefined;
    } catch {
      return undefined;
    }
  }, 15_000);
  check(
    "typed command executed by real shell (marker file written)",
    Boolean(markerContent),
    markerContent ? `marker content: ${markerContent}` : `marker never appeared: ${marker}`
  );

  // echo output visible in the terminal DOM (only checkable with the DOM
  // renderer — under WebGL the buffer is drawn to canvas, covered by the
  // marker-file assertion + screenshot instead)
  if (!usingWebgl) {
    const domText = await waitFor(async () => {
      const t = await page
        .locator(".xterm-rows")
        .innerText()
        .catch(() => "");
      return t.includes("cwinmux-e2e-ok") ? t : undefined;
    }, 10_000);
    check("echo output visible in terminal DOM", Boolean(domText));
  } else {
    console.log("[smoke] skipping DOM text assertion (WebGL renderer active)");
  }

  await sleep(800); // let the frame render the output
  const shot2 = join(shotsDir, "02-after-echo.png");
  await page.screenshot({ path: shot2 });

  // --- 5. screenshots are non-trivial --------------------------------------
  // A solid-color 1600x1000 PNG compresses to ~2-6KB; a rendered terminal UI
  // (titlebar + prompt + antialiased text) lands well above 8KB. Additionally
  // the two shots must differ: typing added visible content.
  for (const shot of [shot1, shot2]) {
    const size = existsSync(shot) ? statSync(shot).size : 0;
    check(
      `screenshot non-trivial: ${shot.split("/").pop()}`,
      size > 8_000,
      `${size} bytes`
    );
  }
  const differ =
    existsSync(shot1) &&
    existsSync(shot2) &&
    !readFileSync(shot1).equals(readFileSync(shot2));
  check("screenshots differ (typing changed rendered pixels)", differ);

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n[smoke] ${results.length - failed.length}/${results.length} assertions passed` +
      ` (GL mode: ${glMode})`
  );
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: smoke test watchdog (120s) fired");
  process.exit(1);
}, 120_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: smoke test crashed — ${err.stack || err}`);
  process.exit(1);
});
