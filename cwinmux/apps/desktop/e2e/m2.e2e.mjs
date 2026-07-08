// m2.e2e.mjs — M2 chrome/sidebar/splits e2e for the cwinmux desktop app.
//
// Same harness as smoke/m1 (built bundle under Xvfb via playwright _electron;
// WebGL renderer means terminal text is NOT in the DOM — layout/geometry is
// asserted via window.cwinmuxTest hooks + marker files + screenshots).
//
// Asserts (M2 exit criteria; chords are @cmux-win/keybindings Windows
// defaults as of M2p2 — splits on Windows Terminal's Alt+Shift+Plus/Minus,
// close pane on WT's Ctrl+Shift+W, protected strokes like Ctrl+D now reach
// the shell):
//   1. boot: one workspace, one surface, one sidebar row
//   2. split-right (Alt+Shift+Plus) -> two panes with independent PTYs
//      (distinct pids; a marker command typed in each proves both shells ran)
//   3. focus follows clicks + Ctrl+Alt+Arrow directional navigation
//   4. divider drag changes pane sizes (asserted via pane bounding boxes)
//   5. split-down (Alt+Shift+Minus) builds a 2x2 layout with distinct content
//   6. Ctrl+Shift+W closes the focused pane and re-focuses a sibling
//   7. PTY pid is STABLE across title changes + sidebar interaction (no xterm
//      remount — the perf guardrail)
//   8. new-workspace (Ctrl+N) adds a sidebar row + switches; Ctrl+2 / sidebar
//      click select workspaces
//   9. sidebar collapse (Ctrl+B) removes it from the layout
//   screenshots: m2-01-two-workspaces / m2-02-splits / m2-03-collapsed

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
void ELECTRON_BIN;
const ELECTRON_TEE = join(__dirname, "electron-tee.sh");
const MAIN_LOG = join(shotsDir, "m2-main-process.log");
const WEBGL_FLAGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const FALLBACK_FLAGS = ["--disable-gpu"];

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, timeoutMs, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > deadline) return undefined;
    await sleep(stepMs);
  }
}

async function launch(flags) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    // M3b: fresh single-workspace start; disable session restore.
    CWINMUX_NO_RESTORE: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
    CWINMUX_THEME: "dark",
  };
  delete env.ELECTRON_RUN_AS_NODE;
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

// --- page helpers -----------------------------------------------------------
const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const focused = (page) => page.evaluate(() => window.cwinmuxTest.focusedSurface());
const surfaces = (page) => page.evaluate(() => window.cwinmuxTest.surfaces());
const pidOf = (page, sid) => page.evaluate((id) => window.cwinmuxTest.pid(id), sid);
const rectOf = (page, sid) => page.evaluate((id) => window.cwinmuxTest.paneRect(id), sid);
const rowCount = (page) => page.locator(".sidebar-row").count();

async function focusPane(page, sid) {
  await page.locator(`.terminal-pane[data-surface-id="${sid}"] .xterm`).first().click();
  await sleep(150);
}
async function typeLine(page, text) {
  await page.keyboard.type(text, { delay: 12 });
  await page.keyboard.press("Enter");
}

async function main() {
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[m2] WebGL-flag launch failed (${err.message}); retrying with --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[m2] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));

  // --- 1. boot -------------------------------------------------------------
  const hostLine = await waitFor(
    () => readMainLog().match(/\[cmux-win\] SessionHost: .*/)?.[0],
    15_000,
  );
  check("real pty host selected", hostLine === "[cmux-win] SessionHost: @cmux-win/pty", hostLine);

  await page.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  await page.waitForSelector(".sidebar", { state: "visible", timeout: 10_000 });

  const pid1 = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("boot: surface:1 spawned with a real pid", Boolean(pid1), `pid ${pid1}`);

  const boot = await layout(page);
  check(
    "boot: one workspace, one surface, tree is a leaf",
    boot.workspaces.length === 1 && boot.workspaces[0].tree.type === "leaf",
    `${boot.workspaces.length} ws`,
  );
  check("boot: one sidebar row", (await rowCount(page)) === 1, `${await rowCount(page)} rows`);

  // --- 2. split-right -> two independent PTYs ------------------------------
  await focusPane(page, "surface:1");
  await page.keyboard.press("Alt+Shift+Equal"); // split-right (WT chord)
  const twoSurfaces = await waitFor(async () => {
    const s = await surfaces(page);
    return s.length === 2 ? s : undefined;
  }, 8_000);
  check("split-right produced 2 surfaces", Boolean(twoSurfaces), (twoSurfaces ?? []).join(","));

  const pid2 = await waitFor(async () => {
    const p = await pidOf(page, "surface:2");
    return p && p > 0 ? p : undefined;
  }, 10_000);
  check(
    "split pane has its own PTY (distinct pid)",
    Boolean(pid2) && pid2 !== pid1,
    `s1=${pid1} s2=${pid2}`,
  );
  await sleep(1200); // let both shells reach a prompt

  const markerL = join(tmpdir(), `cwinmux-m2-L-${process.pid}-${Date.now()}.txt`);
  const markerR = join(tmpdir(), `cwinmux-m2-R-${process.pid}-${Date.now()}.txt`);
  await focusPane(page, "surface:2");
  check("click focuses the right pane (surface:2)", (await focused(page)) === "surface:2");
  await typeLine(page, `echo m2-right | tee ${markerR}`);
  await focusPane(page, "surface:1");
  check("click focuses the left pane (surface:1)", (await focused(page)) === "surface:1");
  await typeLine(page, `echo m2-left | tee ${markerL}`);

  const bothRan = await waitFor(() => {
    try {
      const l = readFileSync(markerL, "utf8");
      const r = readFileSync(markerR, "utf8");
      return l.includes("m2-left") && r.includes("m2-right") ? true : undefined;
    } catch {
      return undefined;
    }
  }, 15_000);
  check("both split shells ran independently (two marker files)", Boolean(bothRan));

  // --- 3. Ctrl+Alt+Arrow directional focus --------------------------------------
  // Focus is on surface:1 (left). Right, then back left.
  await page.keyboard.press("Control+Alt+ArrowRight");
  check("Ctrl+Alt+Right focuses the right pane", (await focused(page)) === "surface:2");
  await page.keyboard.press("Control+Alt+ArrowLeft");
  check("Ctrl+Alt+Left focuses the left pane", (await focused(page)) === "surface:1");

  // --- 4. divider drag resizes panes ---------------------------------------
  const widthBefore = (await rectOf(page, "surface:1"))?.width ?? 0;
  const divBox = await page.locator(".split-divider").first().boundingBox();
  if (divBox) {
    await page.mouse.move(divBox.x + divBox.width / 2, divBox.y + divBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(divBox.x + 160, divBox.y + divBox.height / 2, { steps: 12 });
    await page.mouse.up();
    await sleep(400);
  }
  const widthAfter = (await rectOf(page, "surface:1"))?.width ?? 0;
  check(
    "divider drag widened the left pane",
    widthAfter > widthBefore + 40,
    `before=${Math.round(widthBefore)} after=${Math.round(widthAfter)}`,
  );

  // --- 5. build a 2x2 with distinct content + screenshot -------------------
  await focusPane(page, "surface:1");
  await page.keyboard.press("Alt+Shift+Minus"); // split-down -> surface:3 under s1
  await waitFor(async () => (await surfaces(page)).length === 3, 8_000);
  await focusPane(page, "surface:2");
  await page.keyboard.press("Alt+Shift+Minus"); // split-down -> surface:4 under s2
  const fourSurfaces = await waitFor(async () => {
    const s = await surfaces(page);
    return s.length === 4 ? s : undefined;
  }, 8_000);
  check("2x2 layout has four surfaces", Boolean(fourSurfaces), (fourSurfaces ?? []).join(","));

  await sleep(1200);
  for (const sid of fourSurfaces ?? []) {
    await focusPane(page, sid);
    await typeLine(page, `echo PANE-${sid}`);
  }
  await sleep(800);
  const splitsShot = join(shotsDir, "m2-02-splits.png");
  await page.screenshot({ path: splitsShot });

  // --- 6. Ctrl+Shift+W closes focused pane, re-focuses sibling -------------------
  await focusPane(page, "surface:4");
  await page.keyboard.press("Control+Shift+W");
  const closed = await waitFor(async () => {
    const s = await surfaces(page);
    return s.length === 3 && !s.includes("surface:4") ? s : undefined;
  }, 8_000);
  check("Ctrl+Shift+W closed the focused pane", Boolean(closed), (closed ?? []).join(","));
  check(
    "Ctrl+Shift+W re-focused a surviving sibling",
    closed ? closed.includes(await focused(page)) : false,
    `focus=${await focused(page)}`,
  );

  // --- 7. pid stability across title change + sidebar interaction ----------
  const pidsBefore = {
    "surface:1": await pidOf(page, "surface:1"),
    "surface:2": await pidOf(page, "surface:2"),
    "surface:3": await pidOf(page, "surface:3"),
  };
  await focusPane(page, "surface:1");
  await typeLine(page, "printf '\\033]0;stable-check\\007' && sleep 1");
  await waitFor(async () => {
    const l = await layout(page);
    const ws = l.workspaces.find((w) => w.id === l.activeWorkspaceId);
    return ws && ws.title === "stable-check" ? true : undefined;
  }, 6_000, 50);
  // Interact with the sidebar (hover/click the active row) — must not remount.
  await page.locator(".sidebar-row").first().click();
  await sleep(300);
  const pidsAfter = {
    "surface:1": await pidOf(page, "surface:1"),
    "surface:2": await pidOf(page, "surface:2"),
    "surface:3": await pidOf(page, "surface:3"),
  };
  check(
    "PTY pids stable across title change + sidebar interaction (no remount)",
    JSON.stringify(pidsBefore) === JSON.stringify(pidsAfter),
    `${JSON.stringify(pidsBefore)} vs ${JSON.stringify(pidsAfter)}`,
  );

  // --- 8. new workspace + selection ----------------------------------------
  await focusPane(page, "surface:1");
  await page.keyboard.press("Control+n"); // new-workspace (cmux newTab)
  const twoRows = await waitFor(async () => ((await rowCount(page)) === 2 ? true : undefined), 8_000);
  check("new-workspace added a second sidebar row", Boolean(twoRows), `${await rowCount(page)} rows`);
  const afterNew = await layout(page);
  check(
    "new-workspace switched to the new workspace",
    afterNew.workspaces.length === 2 && afterNew.activeWorkspaceId === "workspace:2",
    afterNew.activeWorkspaceId,
  );
  const twoWsShot = join(shotsDir, "m2-01-two-workspaces.png");
  await page.screenshot({ path: twoWsShot });

  // Ctrl+1 -> workspace:1, Ctrl+2 -> workspace:2 (chord select).
  await page.keyboard.press("Control+1");
  check("Ctrl+1 selects workspace:1", (await layout(page)).activeWorkspaceId === "workspace:1");
  await page.keyboard.press("Control+2");
  check("Ctrl+2 selects workspace:2", (await layout(page)).activeWorkspaceId === "workspace:2");

  // Sidebar click selects a workspace.
  await page.locator('.sidebar-row[data-workspace-id="workspace:1"]').click();
  await sleep(200);
  check(
    "sidebar row click selects workspace:1",
    (await layout(page)).activeWorkspaceId === "workspace:1",
  );

  // --- 9. sidebar collapse (Ctrl+B) ----------------------------------------
  await focusPane(page, "surface:1");
  await page.keyboard.press("Control+b");
  const collapsed = await waitFor(async () => {
    const l = await layout(page);
    const n = await page.locator(".sidebar").count();
    return l.sidebarCollapsed && n === 0 ? true : undefined;
  }, 6_000);
  check("Ctrl+B collapses (removes) the sidebar", Boolean(collapsed));
  const collapsedShot = join(shotsDir, "m2-03-collapsed.png");
  await page.screenshot({ path: collapsedShot });

  // --- screenshots non-trivial ---------------------------------------------
  for (const shot of [splitsShot, twoWsShot, collapsedShot]) {
    const size = existsSync(shot) ? statSync(shot).size : 0;
    check(`screenshot non-trivial: ${shot.split("/").pop()}`, size > 8_000, `${size} bytes`);
  }

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n[m2] ${results.length - failed.length}/${results.length} assertions passed` +
      ` (GL mode: ${glMode})`,
  );
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m2 test watchdog (240s) fired");
  process.exit(1);
}, 240_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m2 test crashed — ${err.stack || err}`);
  process.exit(1);
});
