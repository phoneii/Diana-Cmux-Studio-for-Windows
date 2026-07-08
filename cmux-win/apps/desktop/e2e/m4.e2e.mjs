// m4.e2e.mjs — M4 workstream: WSL2 first-class.
//
// Same harness as the other suites (built bundle under Xvfb via playwright
// _electron; assertions via window.cwinmuxTest hooks + DOM + the external CLI).
//
// No real wsl.exe exists in the sandbox, so distro enumeration is driven by
// CWINMUX_FAKE_WSL_DISTROS and a `wsl` surface falls back to posix bash with its
// distro label preserved. The loopback-TCP relay + the in-WSL CLI path are
// REAL here (a Linux CLI over TCP is exactly what runs inside WSL).
//
// Asserts:
//   1. the app wrote a valid relay.json (+ relay.pw) with a live TCP port
//   2. `cwinmux wsl list-distros` (app socket) returns the fake distro set
//   3. `cwinmux wsl install-cli --distro Ubuntu --dry-run` prints the plan
//   4. the "+" shell picker lists the WSL distro entries (screenshot)
//   5. creating an "Ubuntu (WSL)" workspace spawns (posix fallback) + the
//      sidebar row shows the "Ubuntu (WSL)" distro label
//   6. REAL TCP bridge: from ONLY env pointing at the relay file (as inside
//      WSL), `cwinmux ping` + `list-workspaces` work over TCP+password
//   7. `cwinmux notify` from a relay-env "pane" is attributed to that surface
//      (source=socket) and raises an unread badge on its (background) workspace
//   8. a wrong-password TCP connection is rejected
import { _electron as electron } from "playwright";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, existsSync, statSync } from "node:fs";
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
const MAIN_LOG = join(shotsDir, "m4-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-m4-${process.pid}.sock`);
const RELAY_DIR = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m4-relay-${process.pid}-`));
const RELAY_PATH = join(RELAY_DIR, "relay.json");
const FAKE_DISTROS = JSON.stringify([
  { name: "Ubuntu", state: "Running", version: 2, isDefault: true },
  { name: "Debian", state: "Stopped", version: 2, isDefault: false },
]);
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
    CWINMUX_NO_RESTORE: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
    CWINMUX_THEME: "dark",
    CWINMUX_SOCKET_PATH: SOCK,
    CWINMUX_RELAY_DIR: RELAY_DIR,
    CWINMUX_FAKE_WSL_DISTROS: FAKE_DISTROS,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // The relay path must NOT be inherited by the app process itself.
  delete env.CMUX_SOCKET_PATH;
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}

/** CLI over the app's unix socket (the in-app path). */
async function cli(...args) {
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], {
    timeout: 15_000,
  });
  return stdout.trim();
}

/** CLI with ONLY env pointing at the relay file — exactly the in-WSL path. */
async function relayCli(extraEnv, ...args) {
  const env = { ...process.env };
  // Strip every ambient control-plane var FIRST, then set only the relay path
  // (+ any caller context the "pane" carries) so nothing leaks the app socket.
  delete env.CWINMUX_SOCKET_PATH;
  delete env.CMUX_SOCKET;
  delete env.CMUX_SOCKET_PASSWORD;
  delete env.CWINMUX_SOCKET_PASSWORD;
  delete env.CMUX_SURFACE_ID;
  delete env.CMUX_WORKSPACE_ID;
  env.CMUX_SOCKET_PATH = RELAY_PATH;
  Object.assign(env, extraEnv);
  const { stdout } = await execFileP(process.execPath, [CLI, ...args], { timeout: 15_000, env });
  return stdout.trim();
}

const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const pidOf = (page, sid) => page.evaluate((id) => window.cwinmuxTest.pid(id), sid);
const notif = (page) => page.evaluate(() => window.cwinmuxTest.notifications());
const readMainLog = () => {
  try {
    return readFileSync(MAIN_LOG, "utf8");
  } catch {
    return "";
  }
};

async function main() {
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[m4] WebGL-flag launch failed (${err.message}); retrying with --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[m4] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));

  await waitFor(() => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0], 15_000);
  await page.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  const pid1 = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("boot: surface:1 spawned", Boolean(pid1), `pid ${pid1}`);

  // --- 1. relay file written --------------------------------------------------
  const relayReady = await waitFor(() => (existsSync(RELAY_PATH) ? true : undefined), 15_000);
  let relay = null;
  if (relayReady) {
    try {
      relay = JSON.parse(readFileSync(RELAY_PATH, "utf8"));
    } catch {
      /* invalid */
    }
  }
  check(
    "app wrote a valid relay.json with a live TCP port",
    Boolean(relay && relay.v === 1 && typeof relay.tcpPort === "number" && relay.tcpPort > 0),
    relay ? `port=${relay.tcpPort} passwordRef=${relay.passwordRef}` : "no relay.json",
  );
  const pwPath = join(RELAY_DIR, "relay.pw");
  const pwValue = existsSync(pwPath) ? readFileSync(pwPath, "utf8").trim() : "";
  check(
    "relay.pw sidecar written and the password value is not in relay.json",
    pwValue.length > 0 && !readFileSync(RELAY_PATH, "utf8").includes(pwValue),
    `pw len=${pwValue.length}`,
  );

  // --- 2. wsl list-distros returns the fake set ------------------------------
  const distrosJson = JSON.parse(await cli("wsl", "list-distros", "--json"));
  check(
    "`cwinmux wsl list-distros` returns the fake distro set",
    Array.isArray(distrosJson.distros) &&
      distrosJson.distros.some((d) => d.name === "Ubuntu" && d.default === true) &&
      distrosJson.distros.some((d) => d.name === "Debian"),
    `distros=${distrosJson.distros?.map((d) => d.name).join(",")}`,
  );

  // --- 3. install-cli --dry-run prints the plan ------------------------------
  const plan = await cli("wsl", "install-cli", "--distro", "Ubuntu", "--dry-run");
  check(
    "`wsl install-cli --dry-run` prints the command plan",
    plan.includes("Install plan for 'Ubuntu'") &&
      plan.includes("mkdir -p") &&
      plan.includes(".cwinmux/bin") &&
      plan.includes("--version"),
    plan.split("\n")[0],
  );

  // --- 4. "+" shell picker lists the WSL distro entries ----------------------
  await page.locator('[data-testid="titlebar-new-menu"]').click();
  const pickerOpen = await waitFor(
    () => page.locator('[data-testid="shell-picker"]').count().then((c) => (c > 0 ? true : undefined)),
    5_000,
  );
  check("clicking the + opens the shell picker", Boolean(pickerOpen));
  const ubuntuEntry = await page.locator('[data-shell-id="wsl:Ubuntu"]').count();
  const debianEntry = await page.locator('[data-shell-id="wsl:Debian"]').count();
  check("shell picker lists WSL distro entries", ubuntuEntry === 1 && debianEntry === 1, `ubuntu=${ubuntuEntry} debian=${debianEntry}`);
  const pickerShot = join(shotsDir, "m4-01-shell-picker.png");
  await page.screenshot({ path: pickerShot });

  // --- 5. create an "Ubuntu (WSL)" workspace ---------------------------------
  await page.locator('[data-shell-id="wsl:Ubuntu"]').click();
  await waitFor(async () => ((await layout(page)).workspaces.length === 2 ? true : undefined), 8_000);
  const wslWs = (await layout(page)).workspaces.find((w) => w.id === "workspace:2");
  const wslSurface = wslWs?.focusedSurfaceId;
  check("Ubuntu (WSL) workspace created (workspace:2)", Boolean(wslWs), wslWs?.id ?? "none");
  const wslPid = await waitFor(async () => {
    const p = await pidOf(page, wslSurface);
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("WSL surface spawned (posix fallback)", Boolean(wslPid), `surface=${wslSurface} pid=${wslPid}`);

  const sidebarMeta = await page
    .locator('.sidebar-row[data-workspace-id="workspace:2"] .sidebar-row-meta')
    .first()
    .textContent()
    .catch(() => null);
  check(
    "sidebar shows the 'Ubuntu (WSL)' distro label",
    Boolean(sidebarMeta && sidebarMeta.includes("Ubuntu (WSL)")),
    sidebarMeta ?? "no meta line",
  );
  const wslShot = join(shotsDir, "m4-02-wsl-workspace.png");
  await page.screenshot({ path: wslShot });

  // --- 6. REAL TCP bridge from the relay env ---------------------------------
  const pong = await relayCli({}, "ping").catch((e) => `ERR:${e.message}`);
  check("in-WSL relay: `cwinmux ping` over TCP+password → PONG", pong === "PONG", pong);
  const lw = await relayCli({}, "list-workspaces").catch((e) => `ERR:${e.message}`);
  check("in-WSL relay: `cwinmux list-workspaces` over TCP", lw.includes("workspace:1") && lw.includes("workspace:2"), lw.replace(/\n/g, " | "));

  // --- 7. notify from a relay "pane" attributed to its surface --------------
  // Put the WSL workspace in the background first so the delivery is unread.
  await cli("select-workspace", "workspace:1");
  await waitFor(async () => ((await layout(page)).activeWorkspaceId === "workspace:1" ? true : undefined), 6_000);
  await sleep(500);
  await relayCli(
    { CMUX_SURFACE_ID: wslSurface, CMUX_WORKSPACE_ID: "workspace:2" },
    "notify",
    "--title",
    "WSL",
    "--body",
    "hi",
  ).catch((e) => console.warn(`[m4] relay notify failed: ${e.message}`));

  const notifyView = await waitFor(async () => {
    const v = await notif(page);
    const rows = v.notifications.filter(
      (n) => n.surfaceId === wslSurface && n.title === "WSL" && n.source === "socket",
    );
    return rows.length >= 1 && (v.unreadByWorkspace["workspace:2"] ?? 0) >= 1 ? v : undefined;
  }, 20_000);
  check(
    "in-WSL relay: `cwinmux notify` attributed to the WSL surface (source=socket)",
    Boolean(notifyView),
    notifyView ? `unread(ws2)=${notifyView.unreadByWorkspace["workspace:2"]}` : "not attributed",
  );
  const wslBadge = await page
    .locator('.sidebar-row[data-workspace-id="workspace:2"] [data-testid="sidebar-badge"]')
    .first()
    .textContent()
    .catch(() => null);
  check("WSL workspace shows an unread badge from the relay notify", wslBadge === "1", wslBadge ?? "no badge");

  // --- 8. wrong-password TCP rejected ----------------------------------------
  let rejected = false;
  let rejectDetail = "";
  try {
    await execFileP(
      process.execPath,
      [CLI, "--socket", `127.0.0.1:${relay.tcpPort}`, "--password", "WRONG-PASSWORD", "ping"],
      { timeout: 10_000 },
    );
  } catch (e) {
    rejected = e.code === 1;
    rejectDetail = String(e.stderr || e.message).trim().slice(0, 80);
  }
  check("wrong-password TCP connection rejected (exit 1)", rejected, rejectDetail);

  // --- screenshots non-trivial ----------------------------------------------
  const pickerSize = existsSync(pickerShot) ? statSync(pickerShot).size : 0;
  check("screenshot non-trivial: m4-01-shell-picker.png", pickerSize > 8_000, `${pickerSize} bytes`);

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[m4] ${results.length - failed.length}/${results.length} assertions passed (GL mode: ${glMode})`);
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m4 test watchdog (300s) fired");
  process.exit(1);
}, 300_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m4 test crashed — ${err.stack || err}`);
  process.exit(1);
});
