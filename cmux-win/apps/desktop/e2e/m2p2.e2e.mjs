// m2p2.e2e.mjs — M2 phase 2: control server + in-terminal CLI + keybindings
// package swap + command palette + ghost-exit fix.
//
// Same harness as smoke/m1/m2 (built bundle under Xvfb via playwright
// _electron; WebGL renderer -> assertions via window.cwinmuxTest hooks,
// marker files, and xterm serialize).
//
// Asserts:
//   1. control server binds the env-overridden unix socket at startup
//   2. CLI-in-terminal round trip: `cwinmux ping` prints PONG (marker +
//      serialize), `cwinmux list-workspaces --json > file` parses with the
//      store's workspace:N refs
//   3. external CLI against the app socket: identify, new-workspace (+select
//      follows), select-workspace back, send into a BACKGROUND workspace's
//      surface verified via marker file
//   4. keybinding regression: Ctrl+D reaches the shell again (`cat` then
//      Ctrl+D ends it; no split happens); split now on Alt+Shift+Plus
//   5. ghost-exit fix: after a split, neither the old nor the new pane's
//      buffer contains "process exited", and the old pane's PTY pid is
//      UNCHANGED (terminal survives the React remount)
//   6. cross-pane send from INSIDE a terminal: `cwinmux send --surface ...`
//   7. command palette: Ctrl+Shift+P opens the overlay, typing filters to
//      "New Workspace", Enter runs it (workspace count grows), Escape-closed
//      state respected; screenshot m2p2-01-palette.png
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
const MAIN_LOG = join(shotsDir, "m2p2-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-${process.pid}.sock`);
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
    CWINMUX_SOCKET_PATH: SOCK, // per-run socket; avoids /tmp/cwinmux.sock races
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

/** Run the external CLI against the app socket; returns stdout (trimmed). */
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
const serializeOf = (page, sid) => page.evaluate((id) => window.cwinmuxTest.serialize(id), sid);
const paletteOpen = (page) => page.evaluate(() => window.cwinmuxTest.paletteOpen());

async function focusPane(page, sid) {
  await page.locator(`.terminal-pane[data-surface-id="${sid}"] .xterm`).first().click();
  await sleep(150);
}
async function typeLine(page, text) {
  await page.keyboard.type(text, { delay: 12 });
  await page.keyboard.press("Enter");
}

function markerPath(tag) {
  return join(tmpdir(), `cwinmux-m2p2-${tag}-${process.pid}.txt`);
}

function readMarker(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

async function main() {
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[m2p2] WebGL-flag launch failed (${err.message}); retrying with --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[m2p2] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));

  // --- 1. control server up on the per-run socket ---------------------------
  const serverLine = await waitFor(
    () => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0],
    15_000,
  );
  check(
    "control server bound the env-overridden socket",
    serverLine === `[cmux-win] control server listening on ${SOCK}`,
    serverLine ?? "no control-server line",
  );
  check("socket file exists", existsSync(SOCK), SOCK);

  await page.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  const pid1 = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("boot: surface:1 spawned", Boolean(pid1), `pid ${pid1}`);
  await sleep(1500); // let the shell reach a prompt

  // --- 2. CLI inside the terminal -------------------------------------------
  // Dual-name check: the primary program name (`cmux-win`) AND the legacy
  // alias (`cwinmux`) both exec the same bundle and must PONG from a live pane.
  await focusPane(page, "surface:1");
  for (const cmd of ["cmux-win", "cwinmux"]) {
    const pingMarker = markerPath(`ping-${cmd}`);
    await typeLine(page, `${cmd} ping | tee ${pingMarker}`);
    const pong = await waitFor(() => {
      const c = readMarker(pingMarker);
      return c && c.includes("PONG") ? c.trim() : undefined;
    }, 25_000);
    check(`in-terminal \`${cmd} ping\` printed PONG (marker)`, pong === "PONG", pong);
  }
  const s1buf = await serializeOf(page, "surface:1");
  check(
    "PONG visible in the pane buffer (serialize)",
    typeof s1buf === "string" && s1buf.includes("PONG"),
  );

  const listMarker = markerPath("list");
  await typeLine(page, `cwinmux list-workspaces --json > ${listMarker}`);
  const listJson = await waitFor(() => {
    const c = readMarker(listMarker);
    if (!c || !c.trim().startsWith("{")) return undefined;
    try {
      return JSON.parse(c);
    } catch {
      return undefined;
    }
  }, 25_000);
  const rows = listJson && Array.isArray(listJson.workspaces) ? listJson.workspaces : [];
  check(
    "in-terminal `cwinmux list-workspaces --json` shows the real workspace",
    rows.length === 1 && rows[0].ref === "workspace:1" && rows[0].selected === true,
    JSON.stringify(rows.map((r) => r.ref)),
  );

  // --- 3. external CLI against the app socket -------------------------------
  const identify = JSON.parse(await cli("identify"));
  check(
    "external identify: app/window/workspace identity",
    identify.app === "cmux-win" &&
      identify.focused_window?.window_ref === "window:1" &&
      identify.workspace_count === 1,
    JSON.stringify(identify.focused_window),
  );

  const created = JSON.parse(await cli("new-workspace", "--title", "e2e-external", "--json"));
  check(
    "external new-workspace returns workspace:2",
    created.workspace_ref === "workspace:2",
    created.workspace_ref,
  );
  const afterCreate = await waitFor(async () => {
    const l = await layout(page);
    return l.workspaces.length === 2 && l.activeWorkspaceId === "workspace:2" ? l : undefined;
  }, 8_000);
  check("app selected the CLI-created workspace", Boolean(afterCreate));
  check(
    "CLI-created workspace shows its title",
    afterCreate?.workspaces.some((w) => w.title === "e2e-external") ?? false,
    JSON.stringify(afterCreate?.workspaces.map((w) => w.title)),
  );
  // Its surface (surface:2) spawns a real PTY.
  const pid2 = await waitFor(async () => {
    const p = await pidOf(page, "surface:2");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("CLI-created workspace spawned a PTY", Boolean(pid2), `pid ${pid2}`);

  const selectOut = await cli("select-workspace", "workspace:1");
  const backOnOne = await waitFor(async () => {
    const l = await layout(page);
    return l.activeWorkspaceId === "workspace:1" ? true : undefined;
  }, 8_000);
  check("external select-workspace switched back", selectOut === "OK" && Boolean(backOnOne));

  // send into surface:2 — which now lives in a BACKGROUND workspace.
  const extSendMarker = markerPath("extsend");
  await sleep(800);
  const sendOut = await cli(
    "send",
    "--surface",
    "surface:2",
    "--",
    `echo m2p2-ext-send | tee ${extSendMarker}\\n`,
  );
  const extSent = await waitFor(() => {
    const c = readMarker(extSendMarker);
    return c && c.includes("m2p2-ext-send") ? true : undefined;
  }, 15_000);
  check(
    "external send wrote into a background pane (marker)",
    sendOut === "OK" && Boolean(extSent),
  );

  // --- 4. keybinding regression: Ctrl+D is EOF again -------------------------
  await focusPane(page, "surface:1");
  await typeLine(page, "cat > /dev/null");
  await sleep(700);
  await page.keyboard.press("Control+d"); // must reach the shell as EOF
  await sleep(500);
  const surfacesAfterEof = await surfaces(page);
  check(
    "Ctrl+D did NOT split (protected stroke passes through)",
    surfacesAfterEof.length === 2,
    surfacesAfterEof.join(","),
  );
  const eofMarker = markerPath("eof");
  await typeLine(page, `echo after-eof | tee ${eofMarker}`);
  const afterEof = await waitFor(() => {
    const c = readMarker(eofMarker);
    return c && c.includes("after-eof") ? true : undefined;
  }, 15_000);
  check("Ctrl+D ended `cat` (shell is interactive again)", Boolean(afterEof));

  // --- 5. split via the new chord; no ghost exit line; stable pid ------------
  const pid1Before = await pidOf(page, "surface:1");
  await focusPane(page, "surface:1");
  await page.keyboard.press("Alt+Shift+Equal"); // splitRight (WT chord)
  const threeSurfaces = await waitFor(async () => {
    const s = await surfaces(page);
    return s.length === 3 ? s : undefined;
  }, 8_000);
  check("Alt+Shift+Plus split the pane", Boolean(threeSurfaces), (threeSurfaces ?? []).join(","));
  const pid3 = await waitFor(async () => {
    const p = await pidOf(page, "surface:3");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("new split pane spawned its own PTY", Boolean(pid3) && pid3 !== pid1Before);
  await sleep(1800); // let exit events (if any) and the fresh prompt land

  const freshBuf = await serializeOf(page, "surface:3");
  check(
    "no ghost '[process exited]' in the fresh split pane",
    typeof freshBuf === "string" && !freshBuf.includes("process exited"),
  );
  const oldBuf = await serializeOf(page, "surface:1");
  check(
    "no ghost '[process exited]' in the pre-split pane",
    typeof oldBuf === "string" && !oldBuf.includes("process exited"),
  );
  const pid1After = await pidOf(page, "surface:1");
  check(
    "pre-split pane's PTY survived the split (same pid — remount fix)",
    pid1After === pid1Before,
    `before=${pid1Before} after=${pid1After}`,
  );
  check(
    "pre-split pane kept its scrollback across the split",
    typeof oldBuf === "string" && oldBuf.includes("after-eof"),
  );

  // --- 6. cross-pane send from INSIDE a terminal -----------------------------
  const xpaneMarker = markerPath("xpane");
  await focusPane(page, "surface:1");
  await typeLine(
    page,
    `cwinmux send --surface surface:3 'echo m2p2-xpane | tee ${xpaneMarker}\\n'`,
  );
  const xpane = await waitFor(() => {
    const c = readMarker(xpaneMarker);
    return c && c.includes("m2p2-xpane") ? true : undefined;
  }, 25_000);
  check("in-terminal `cwinmux send --surface surface:3` ran in the other pane", Boolean(xpane));

  // --- 7. command palette -----------------------------------------------------
  await focusPane(page, "surface:1");
  await page.keyboard.press("Control+Shift+P");
  const opened = await waitFor(async () => ((await paletteOpen(page)) ? true : undefined), 5_000);
  check("Ctrl+Shift+P opened the command palette", Boolean(opened));
  await page.waitForSelector(".command-palette", { state: "visible", timeout: 5_000 });

  await page.keyboard.type("New Workspace", { delay: 20 });
  await sleep(300);
  const selectedAction = await page
    .locator(".cp-row.selected")
    .getAttribute("data-action-id")
    .catch(() => null);
  check("palette fuzzy filter selects New Workspace (newTab)", selectedAction === "newTab", selectedAction ?? "none");

  const paletteShot = join(shotsDir, "m2p2-01-palette.png");
  await page.screenshot({ path: paletteShot });

  const wsCountBefore = (await layout(page)).workspaces.length;
  await page.keyboard.press("Enter");
  const grew = await waitFor(async () => {
    const l = await layout(page);
    return l.workspaces.length === wsCountBefore + 1 ? l : undefined;
  }, 8_000);
  check(
    "Enter ran New Workspace (workspace count grew)",
    Boolean(grew),
    `before=${wsCountBefore} after=${grew?.workspaces.length}`,
  );
  check("palette closed after running the command", !(await paletteOpen(page)));

  // Reopen and Escape-close.
  await page.keyboard.press("Control+Shift+P");
  await waitFor(async () => ((await paletteOpen(page)) ? true : undefined), 5_000);
  await page.keyboard.press("Escape");
  const escClosed = await waitFor(
    async () => (!(await paletteOpen(page)) ? true : undefined),
    5_000,
  );
  check("Escape closes the palette", Boolean(escClosed));

  // --- screenshots non-trivial ------------------------------------------------
  const size = existsSync(paletteShot) ? statSync(paletteShot).size : 0;
  check("screenshot non-trivial: m2p2-01-palette.png", size > 8_000, `${size} bytes`);

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n[m2p2] ${results.length - failed.length}/${results.length} assertions passed` +
      ` (GL mode: ${glMode})`,
  );
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m2p2 test watchdog (300s) fired");
  process.exit(1);
}, 300_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m2p2 test crashed — ${err.stack || err}`);
  process.exit(1);
});
