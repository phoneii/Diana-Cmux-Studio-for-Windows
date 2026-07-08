// m3a.e2e.mjs — M3 workstream A: notifications (state machine + rings + panel
// + sidebar badge + titlebar bell + CLI `notify` + coalescing + suppression).
//
// Same harness as smoke/m1/m2/m2p2 (built bundle under Xvfb via playwright
// _electron; WebGL renderer -> assertions via window.cwinmuxTest hooks, DOM
// queries for the ring/badge/panel chrome, and the external CLI over the
// per-run socket).
//
// Asserts:
//   1. burst of 10 OSC 9s to one surface coalesces to a SINGLE notification
//      (cmux per-(workspace,surface) last-write-wins; store count via hook)
//   2. that background/non-focused pane gets an attention ring (DOM overlay +
//      attentionSurfaces); screenshot m3a-01-ring.png
//   3. sidebar unread badge + latest-text on the workspace row; titlebar bell
//      unread count
//   4. `cwinmux notify --title T --body B` from inside a pane is attributed to
//      that pane's surface (source=socket) — unblocks the CLI's
//      notification.create
//   5. notification panel: opens via the bell, rows render (title/body/meta),
//      clicking a row navigates to the surface + marks it read; screenshot
//      m3a-02-panel.png
//   6. focusing an unread surface clears its unread + ring (auto-withdraw)
//   7. focused-surface suppression: OSC 9 in the focused pane (window focused)
//      records NO unread
//   8. a background workspace's OSC 9 shows a sidebar badge + latest text +
//      bumps the bell count (without stealing focus)
import { _electron as electron } from "playwright";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, existsSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { promisify } from "node:util";

const execFileP = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, "..");
const repoRoot = resolve(__dirname, "../../..");
const shotsDir = join(__dirname, "screenshots");
mkdirSync(shotsDir, { recursive: true });

const ELECTRON_TEE = join(__dirname, "electron-tee.sh");
const MAIN_LOG = join(shotsDir, "m3a-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-m3a-${process.pid}.sock`);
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
    CWINMUX_SOCKET_PATH: SOCK,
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

async function cli(...args) {
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], {
    timeout: 15_000,
  });
  return stdout.trim();
}

// --- page helpers -----------------------------------------------------------
const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const surfaces = (page) => page.evaluate(() => window.cwinmuxTest.surfaces());
const pidOf = (page, sid) => page.evaluate((id) => window.cwinmuxTest.pid(id), sid);
const notif = (page) => page.evaluate(() => window.cwinmuxTest.notifications());
const notifPanelOpen = (page) => page.evaluate(() => window.cwinmuxTest.notifPanelOpen());
const focusedSurface = (page) => page.evaluate(() => window.cwinmuxTest.focusedSurface());

const readMainLog = () => {
  try {
    return readFileSync(MAIN_LOG, "utf8");
  } catch {
    return "";
  }
};

async function clickPane(page, sid) {
  await page.locator(`.terminal-pane[data-surface-id="${sid}"] .xterm`).first().click();
  await sleep(200);
}

/** Emit one OSC 9 notification on a surface's PTY output via `cwinmux send`. */
async function emitOsc9(sid, msg) {
  await cli("send", "--surface", sid, "--", `printf '\\033]9;${msg}\\007'\\n`);
}

/** Emit a burst of N OSC 9s on a surface (one shell loop). */
async function emitBurst(sid, n, prefix) {
  await cli(
    "send",
    "--surface",
    sid,
    "--",
    `for i in $(seq 1 ${n}); do printf "\\033]9;${prefix}-$i\\007"; done\\n`,
  );
}

/** Notifications attributed to a surface (any read state). */
function forSurface(view, sid) {
  return view.notifications.filter((n) => n.surfaceId === sid);
}

async function main() {
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[m3a] WebGL-flag launch failed (${err.message}); retrying with --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[m3a] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));

  await waitFor(
    () => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0],
    15_000,
  );
  await page.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  const pid1 = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("boot: surface:1 spawned", Boolean(pid1), `pid ${pid1}`);
  await sleep(1500);

  // Split so surface:2 exists as a second (initially non-focused-after-refocus)
  // pane in the visible workspace, then focus back to surface:1.
  await clickPane(page, "surface:1");
  await page.keyboard.press("Alt+Shift+Equal");
  await waitFor(async () => ((await surfaces(page)).length === 2 ? true : undefined), 8_000);
  const pid2 = await waitFor(async () => {
    const p = await pidOf(page, "surface:2");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("split created surface:2", Boolean(pid2), `pid ${pid2}`);
  await sleep(1200);
  await clickPane(page, "surface:1"); // focus A; B (surface:2) is now background
  await waitFor(async () => ((await focusedSurface(page)) === "surface:1" ? true : undefined), 5_000);

  // --- 1 & 2. burst coalescing + attention ring -----------------------------
  await emitBurst("surface:2", 10, "m3a-burst");
  const coalesced = await waitFor(async () => {
    const v = await notif(page);
    const rows = forSurface(v, "surface:2");
    return rows.length === 1 && rows[0].body.includes("m3a-burst-10") ? v : undefined;
  }, 20_000);
  check(
    "burst of 10 OSC 9s coalesced to a single notification for the surface",
    Boolean(coalesced),
    coalesced ? `count=${forSurface(coalesced, "surface:2").length} body=${forSurface(coalesced, "surface:2")[0].body}` : "not coalesced",
  );
  check(
    "coalesced entry is unread + non-suppressed (non-focused pane)",
    coalesced ? forSurface(coalesced, "surface:2")[0].read === false : false,
  );

  const ring = await waitFor(
    () => page.locator('.notif-ring[data-surface-id="surface:2"]').count().then((c) => (c > 0 ? true : undefined)),
    8_000,
  );
  check("attention ring rendered on the background pane (surface:2)", Boolean(ring));
  check(
    "attentionSurfaces includes surface:2",
    coalesced ? coalesced.attentionSurfaces.includes("surface:2") : false,
  );

  const ringShot = join(shotsDir, "m3a-01-ring.png");
  await page.screenshot({ path: ringShot });

  // --- 3. sidebar badge + bell count ----------------------------------------
  const wsBadge = await page
    .locator('.sidebar-row[data-workspace-id="workspace:1"] [data-testid="sidebar-badge"]')
    .first()
    .textContent()
    .catch(() => null);
  check("sidebar unread badge on workspace:1 row", wsBadge === "1", wsBadge ?? "no badge");
  const latestText = await page
    .locator('.sidebar-row[data-workspace-id="workspace:1"] [data-testid="sidebar-latest"]')
    .first()
    .textContent()
    .catch(() => null);
  check("sidebar shows latest-notification text", Boolean(latestText && latestText.includes("m3a-burst-10")), latestText ?? "none");
  const bellBadge = await page.locator('[data-testid="notif-bell-badge"]').first().textContent().catch(() => null);
  check("titlebar bell shows the global unread count", bellBadge === "1", bellBadge ?? "no bell badge");

  // --- 4. `cwinmux notify` from inside a pane attributes to its surface ------
  // Runs inside surface:2's shell (CMUX_SURFACE_ID=surface:2); coalesces with
  // the burst entry (same surface), replacing it with the socket notification.
  await cli("send", "--surface", "surface:2", "--", `cwinmux notify --title m3a-notify --body hello-notify\\n`);
  const notifyView = await waitFor(async () => {
    const v = await notif(page);
    const rows = forSurface(v, "surface:2");
    return rows.length === 1 && rows[0].source === "socket" && rows[0].title === "m3a-notify"
      ? v
      : undefined;
  }, 25_000);
  check(
    "`cwinmux notify` from a pane attributed to its surface (source=socket)",
    Boolean(notifyView),
    notifyView ? JSON.stringify(forSurface(notifyView, "surface:2")[0]) : "not attributed",
  );

  // --- 5. notification panel -------------------------------------------------
  await page.locator('[data-testid="notif-bell"]').click();
  const panelOpen = await waitFor(async () => ((await notifPanelOpen(page)) ? true : undefined), 5_000);
  check("clicking the bell opened the notification panel", Boolean(panelOpen));
  await page.waitForSelector(".notification-panel", { state: "visible", timeout: 5_000 });
  const rowCount = await page.locator(".notif-row").count();
  check("panel renders notification rows", rowCount >= 1, `${rowCount} rows`);
  const rowTitle = await page
    .locator('.notif-row[data-surface-id="surface:2"] .notif-row-title')
    .first()
    .textContent()
    .catch(() => null);
  check("panel row shows the notification title", rowTitle === "m3a-notify", rowTitle ?? "none");

  const panelShot = join(shotsDir, "m3a-02-panel.png");
  await page.screenshot({ path: panelShot });

  // Click the row -> navigate to surface:2 + mark read + close the panel.
  await page.locator('.notif-row[data-surface-id="surface:2"]').first().click();
  const navigated = await waitFor(async () => {
    const f = await focusedSurface(page);
    return f === "surface:2" ? true : undefined;
  }, 6_000);
  check("clicking a panel row navigated to its surface", Boolean(navigated));
  const afterClick = await waitFor(async () => {
    const v = await notif(page);
    const rows = forSurface(v, "surface:2");
    return rows.length === 1 && rows[0].read === true ? v : undefined;
  }, 6_000);
  check("clicking a panel row marked the notification read", Boolean(afterClick));
  check("panel closed after opening the row", !(await notifPanelOpen(page)));
  check("ring cleared once the notification is read", afterClick ? !afterClick.attentionSurfaces.includes("surface:2") : false);

  // --- 6. focusing an unread surface clears its unread + ring ---------------
  await clickPane(page, "surface:1"); // focus A
  await waitFor(async () => ((await focusedSurface(page)) === "surface:1" ? true : undefined), 5_000);
  await emitOsc9("surface:2", "m3a-clearme");
  await waitFor(async () => {
    const v = await notif(page);
    return v.attentionSurfaces.includes("surface:2") ? true : undefined;
  }, 15_000);
  await clickPane(page, "surface:2"); // focus B -> auto-withdraw
  const cleared = await waitFor(async () => {
    const v = await notif(page);
    return !v.attentionSurfaces.includes("surface:2") && (v.unreadByWorkspace["workspace:1"] ?? 0) === 0
      ? v
      : undefined;
  }, 8_000);
  check("focusing the surface cleared its unread + ring (auto-withdraw)", Boolean(cleared));

  // --- 7. focused-surface suppression ---------------------------------------
  await clickPane(page, "surface:1"); // focus A, window focused
  await page.bringToFront().catch(() => {});
  await waitFor(async () => ((await focusedSurface(page)) === "surface:1" ? true : undefined), 5_000);
  await sleep(400);
  const beforeSuppress = (await notif(page)).unreadTotal;
  await emitOsc9("surface:1", "m3a-suppressed");
  // Give the OSC + state machine time; then assert it did NOT add unread.
  await sleep(2500);
  const afterSuppress = await notif(page);
  const suppressedRow = forSurface(afterSuppress, "surface:1").find((n) => n.body === "m3a-suppressed");
  check(
    "focused-surface OSC 9 recorded NO unread (suppressed/auto-read)",
    afterSuppress.unreadTotal === beforeSuppress && (!suppressedRow || suppressedRow.read === true),
    `before=${beforeSuppress} after=${afterSuppress.unreadTotal} row=${suppressedRow ? "read=" + suppressedRow.read : "absent"}`,
  );

  // --- 8. background workspace badge + bell count ---------------------------
  const created = JSON.parse(await cli("new-workspace", "--title", "m3a-bg", "--json"));
  check("created background workspace:2", created.workspace_ref === "workspace:2", created.workspace_ref);
  await waitFor(async () => ((await layout(page)).workspaces.length === 2 ? true : undefined), 8_000);
  const bgSurface = await waitFor(async () => {
    const l = await layout(page);
    const ws2 = l.workspaces.find((w) => w.id === "workspace:2");
    return ws2 ? ws2.focusedSurfaceId : undefined;
  }, 8_000);
  await waitFor(async () => {
    const p = await pidOf(page, bgSurface);
    return p && p > 0 ? true : undefined;
  }, 15_000);
  await cli("select-workspace", "workspace:1");
  await waitFor(async () => ((await layout(page)).activeWorkspaceId === "workspace:1" ? true : undefined), 8_000);
  await sleep(600);
  const bellBefore = (await notif(page)).unreadTotal;
  await emitOsc9(bgSurface, "m3a-background");
  const bgView = await waitFor(async () => {
    const v = await notif(page);
    const rows = v.notifications.filter((n) => n.workspaceId === "workspace:2" && n.body === "m3a-background");
    return rows.length === 1 && (v.unreadByWorkspace["workspace:2"] ?? 0) === 1 ? v : undefined;
  }, 20_000);
  check("background workspace OSC 9 recorded unread", Boolean(bgView));
  check(
    "bell count grew for the background notification",
    bgView ? bgView.unreadTotal === bellBefore + 1 : false,
    bgView ? `before=${bellBefore} after=${bgView.unreadTotal}` : "n/a",
  );
  const bg2Badge = await page
    .locator('.sidebar-row[data-workspace-id="workspace:2"] [data-testid="sidebar-badge"]')
    .first()
    .textContent()
    .catch(() => null);
  check("background workspace row shows an unread badge", bg2Badge === "1", bg2Badge ?? "no badge");
  const bg2Latest = await page
    .locator('.sidebar-row[data-workspace-id="workspace:2"] [data-testid="sidebar-latest"]')
    .first()
    .textContent()
    .catch(() => null);
  check("background workspace row shows latest text", Boolean(bg2Latest && bg2Latest.includes("m3a-background")), bg2Latest ?? "none");

  // --- screenshots non-trivial ----------------------------------------------
  const ringSize = existsSync(ringShot) ? statSync(ringShot).size : 0;
  check("screenshot non-trivial: m3a-01-ring.png", ringSize > 8_000, `${ringSize} bytes`);
  const panelSize = existsSync(panelShot) ? statSync(panelShot).size : 0;
  check("screenshot non-trivial: m3a-02-panel.png", panelSize > 8_000, `${panelSize} bytes`);

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n[m3a] ${results.length - failed.length}/${results.length} assertions passed (GL mode: ${glMode})`,
  );
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m3a test watchdog (300s) fired");
  process.exit(1);
}, 300_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m3a test crashed — ${err.stack || err}`);
  process.exit(1);
});
