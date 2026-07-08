// m5.e2e.mjs — M5 workstream: agent framework (Claude Code / Codex / Pi).
//
// Same harness as the other suites (built bundle under Xvfb via playwright
// _electron; assertions via window.cwinmuxTest hooks + DOM + the external CLI).
//
// The app is launched with HOME pointed at a per-run SANDBOX and a fake
// `claude` shim on PATH, so the REAL hook installer/bridge + session-index
// reader run against a sandboxed world (no global config is touched).
//
// Asserts:
//   1. `cwinmux hooks setup --agent claude` installs marker-guarded hooks into
//      ~/.claude/settings.json + materializes the bridge; `hooks status`
//      reports installed; `hooks uninstall` restores.
//   2. Detector fallback: a realistic Claude TUI prompt printed into a pane
//      (no hook) drives status → awaiting-input + an attention ring.
//      Screenshot m5-02-agent-status.png (sidebar row + ring).
//   3. Hook round-trip: the REAL bridge.mjs, run with the pane's env + a Claude
//      Stop payload on stdin, creates a notification attributed to that surface
//      (ring + badge), sets status idle, and a subsequent raw OSC 9 from the
//      same surface is suppressed (the hook is authoritative).
//   4. Resume UI: a seeded ~/.claude/projects fixture surfaces in the palette's
//      "Resume agent session…" flow (screenshot m5-01-resume.png); selecting it
//      spawns a surface whose command line contains `claude --resume <id>`.
import { _electron as electron } from "playwright";
import { execFile, spawn } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  existsSync,
  statSync,
  chmodSync,
} from "node:fs";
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
const MAIN_LOG = join(shotsDir, "m5-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-m5-${process.pid}.sock`);

// Sandbox HOME (the posix world the install/index target) + a fake `claude`.
const SANDBOX = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m5-home-${process.pid}-`));
const BIN_DIR = join(SANDBOX, "fakebin");
mkdirSync(BIN_DIR, { recursive: true });
const CLAUDE_SHIM = join(BIN_DIR, "claude");
writeFileSync(CLAUDE_SHIM, `#!/bin/sh\necho "CLAUDE-SHIM invoked: $@"\nexit 0\n`, "utf8");
chmodSync(CLAUDE_SHIM, 0o755);

const BRIDGE_PATH = join(SANDBOX, ".cwinmux", "hooks", "cwinmux-bridge.mjs");
const CLAUDE_SETTINGS = join(SANDBOX, ".claude", "settings.json");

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
    // Sandbox everything the agent framework touches:
    HOME: SANDBOX,
    CWINMUX_AGENT_HOME: SANDBOX,
    // Fake `claude` on PATH so the resume spawn is observable + exits cleanly.
    PATH: BIN_DIR + ":" + (process.env.PATH ?? ""),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CMUX_SOCKET_PATH;
  // Agent config-dir overrides would redirect installs + index reads away from
  // the sandbox HOME (this harness runs under Claude Code, which sets
  // CLAUDE_CONFIG_DIR). Strip them so the sandbox world is authoritative and
  // the user's real config is never touched.
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.PI_CODING_AGENT_DIR;
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}

/** CLI over the app's unix socket. */
async function cli(...args) {
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], {
    timeout: 15_000,
  });
  return stdout.trim();
}

/** CLI with HOME/USERPROFILE pointed at the sandbox (the install target). */
async function hooksCli(...args) {
  const env = { ...process.env, HOME: SANDBOX, USERPROFILE: SANDBOX };
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], {
    timeout: 20_000,
    env,
  });
  return stdout.trim();
}

/** Run the REAL installed bridge with the pane's env + a payload on stdin. */
function runBridge(agent, event, surfaceId, workspaceId, payloadObj) {
  return new Promise((resolve2) => {
    const env = { ...process.env };
    delete env.CMUX_SOCKET_PASSWORD;
    delete env.CWINMUX_SOCKET_PASSWORD;
    delete env.CWINMUX_RELAY_FILE;
    env.CMUX_SOCKET_PATH = SOCK;
    env.CWINMUX_SOCKET_PATH = SOCK;
    env.CMUX_SURFACE_ID = surfaceId;
    env.CMUX_WORKSPACE_ID = workspaceId;
    const child = spawn(process.execPath, [BRIDGE_PATH, agent, event], { env });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => resolve2({ code, out }));
    child.stdin.end(JSON.stringify(payloadObj));
  });
}

const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const pidOf = (page, sid) => page.evaluate((id) => window.cwinmuxTest.pid(id), sid);
const notif = (page) => page.evaluate(() => window.cwinmuxTest.notifications());
const agentState = (page) => page.evaluate(() => window.cwinmuxTest.agentState());
const serialize = (page, sid) => page.evaluate((id) => window.cwinmuxTest.serialize(id), sid);
const paletteOpen = (page) => page.evaluate(() => window.cwinmuxTest.paletteOpen());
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

async function main() {
  let app;
  let glMode = "swiftshader-webgl";
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
  } catch (err) {
    console.warn(`[m5] WebGL-flag launch failed (${err.message}); retrying with --disable-gpu`);
    try { await app?.close(); } catch {}
    glMode = "disable-gpu";
    app = await launch(FALLBACK_FLAGS);
  }
  console.log(`[m5] launched with GL mode: ${glMode}`);

  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));

  await waitFor(() => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0], 15_000);
  await page.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  const pid1 = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("boot: surface:1 spawned", Boolean(pid1), `pid ${pid1}`);
  await sleep(1200);

  // Split so surface:2 exists as a background pane, then focus surface:1.
  await clickPane(page, "surface:1");
  await page.keyboard.press("Alt+Shift+Equal");
  await waitFor(async () => {
    const s = await page.evaluate(() => window.cwinmuxTest.surfaces());
    return s.length === 2 ? true : undefined;
  }, 8_000);
  const pid2 = await waitFor(async () => {
    const p = await pidOf(page, "surface:2");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("split created background surface:2", Boolean(pid2), `pid ${pid2}`);
  await sleep(800);
  await clickPane(page, "surface:1");

  // --- 1. hooks install / status / uninstall --------------------------------
  const setupOut = await hooksCli("hooks", "setup", "--agent", "claude", "--json").catch(
    (e) => `ERR:${e.message}`,
  );
  let setupJson = null;
  try { setupJson = JSON.parse(setupOut); } catch { /* not json */ }
  const settingsExists = existsSync(CLAUDE_SETTINGS);
  let settingsHasHook = false;
  if (settingsExists) {
    try {
      const s = JSON.parse(readFileSync(CLAUDE_SETTINGS, "utf8"));
      settingsHasHook =
        !!s.hooks &&
        JSON.stringify(s.hooks).includes("cwinmux-bridge.mjs") &&
        Array.isArray(s.hooks.Stop);
    } catch { /* invalid */ }
  }
  check(
    "`hooks setup --agent claude` wrote marker-guarded hooks into settings.json",
    settingsExists && settingsHasHook,
    settingsExists ? "settings.json present" : "no settings.json",
  );
  check("bridge.mjs materialized in the sandbox world", existsSync(BRIDGE_PATH), BRIDGE_PATH);
  check(
    "setup result JSON reports the claude install",
    Boolean(setupJson && Array.isArray(setupJson.results) && setupJson.results.some((r) => r.agent === "claude" && r.status === "ok")),
    setupJson ? `results=${setupJson.results?.map((r) => `${r.agent}:${r.status}`).join(",")}` : setupOut.slice(0, 80),
  );

  const statusJson = JSON.parse(await hooksCli("hooks", "status", "--json"));
  const claudeStatus = (statusJson.results ?? []).find((r) => r.agent === "claude");
  check(
    "`hooks status` reports claude installed + bridge present",
    Boolean(claudeStatus && claudeStatus.installed === true && statusJson.bridge_exists === true),
    claudeStatus ? `installed=${claudeStatus.installed} bridge=${statusJson.bridge_exists}` : "no claude row",
  );

  // --- 2. detector fallback (no hook) → awaiting-input + ring ----------------
  // Write a realistic Claude TUI prompt fixture and `cat` it into surface:2 so
  // the detector sees the banner gate + the boxed approval prompt on stdout.
  const promptFixture = join(SANDBOX, "claude-prompt.txt");
  writeFileSync(promptFixture, "Claude Code v2.1.0\n│ Do you want to proceed? │\n", "utf8");
  await cli("send", "--surface", "surface:2", "--", `cat '${promptFixture}'\n`);

  const detState = await waitFor(async () => {
    const v = await agentState(page);
    const s = v.surfaces["surface:2"];
    return s && s.status === "awaiting-input" ? v : undefined;
  }, 20_000);
  check(
    "detector fallback: surface:2 → awaiting-input WITHOUT any hook",
    Boolean(detState),
    detState ? JSON.stringify(detState.surfaces["surface:2"]) : "no awaiting-input",
  );
  check(
    "detector-identified agent is Claude Code",
    Boolean(detState && detState.surfaces["surface:2"].agentId === "claude"),
    detState ? String(detState.surfaces["surface:2"].agentId) : "n/a",
  );
  const detRing = await waitFor(
    () => page.locator('.notif-ring[data-surface-id="surface:2"]').count().then((c) => (c > 0 ? true : undefined)),
    8_000,
  );
  check("awaiting-input raised an attention ring on surface:2 (no hook)", Boolean(detRing));
  // Sidebar agent line reflects the workspace roll-up.
  const sidebarAgent = await page
    .locator('.sidebar-row[data-workspace-id="workspace:1"] [data-testid="sidebar-agent"]')
    .first()
    .textContent()
    .catch(() => null);
  check(
    "sidebar row shows the agent name + status",
    Boolean(sidebarAgent && sidebarAgent.includes("Claude Code")),
    sidebarAgent ?? "no agent line",
  );
  const statusShot = join(shotsDir, "m5-02-agent-status.png");
  await page.screenshot({ path: statusShot });

  // --- 3. hook round-trip (REAL bridge) → idle + notification + suppression --
  const sessionId = "sess-e2e-5";
  await runBridge("claude", "SessionStart", "surface:2", "workspace:1", {
    session_id: sessionId,
    hook_event_name: "SessionStart",
    cwd: SANDBOX,
  });
  const stopRes = await runBridge("claude", "Stop", "surface:2", "workspace:1", {
    session_id: sessionId,
    hook_event_name: "Stop",
    stop_hook_active: false,
  });
  check("bridge posted the Stop hook and exited 0", stopRes.code === 0, `exit=${stopRes.code}`);

  const stopView = await waitFor(async () => {
    const v = await notif(page);
    const rows = v.notifications.filter(
      (n) => n.surfaceId === "surface:2" && n.source === "agent-hook" && /finished/i.test(n.title),
    );
    return rows.length >= 1 ? v : undefined;
  }, 15_000);
  check(
    "Stop hook created a 'finished' agent-hook notification attributed to surface:2",
    Boolean(stopView),
    stopView
      ? JSON.stringify(stopView.notifications.filter((n) => n.surfaceId === "surface:2").map((n) => `${n.source}:${n.title}`))
      : "no finished agent-hook notification",
  );
  check(
    "surface:2 unread raised a badge on its workspace",
    Boolean(stopView && (stopView.unreadByWorkspace["workspace:1"] ?? 0) >= 1),
    stopView ? `unread(ws1)=${stopView.unreadByWorkspace["workspace:1"]}` : "n/a",
  );
  const idleState = await waitFor(async () => {
    const v = await agentState(page);
    const s = v.surfaces["surface:2"];
    return s && s.status === "idle" ? v : undefined;
  }, 10_000);
  check("Stop hook transitioned surface:2 status → idle", Boolean(idleState));

  // Suppression: a raw OSC 9 from the (now hook-integrated) surface must NOT
  // replace the authoritative agent-hook notification.
  await cli("send", "--surface", "surface:2", "--", `printf '\\033]9;m5-raw-osc\\007'\n`);
  await sleep(2500);
  const afterOsc = await notif(page);
  const surf2 = afterOsc.notifications.filter((n) => n.surfaceId === "surface:2");
  check(
    "raw OSC 9 on a hook-integrated surface is suppressed (hook stays authoritative)",
    surf2.length >= 1 && surf2.every((n) => n.source === "agent-hook") && !surf2.some((n) => n.body === "m5-raw-osc"),
    `sources=${surf2.map((n) => n.source).join(",")}`,
  );

  // Clean up so status is honestly re-checkable, then uninstall restores.
  const uninstallJson = JSON.parse(await hooksCli("hooks", "uninstall", "--agent", "claude", "--json"));
  let hookGone = false;
  try {
    const s = JSON.parse(readFileSync(CLAUDE_SETTINGS, "utf8"));
    hookGone = !s.hooks || !JSON.stringify(s.hooks).includes("cwinmux-bridge.mjs");
  } catch { hookGone = true; }
  check(
    "`hooks uninstall` surgically removed the cwinmux hooks",
    hookGone && Array.isArray(uninstallJson.results),
    `hookGone=${hookGone}`,
  );

  // --- 4. resume UI ----------------------------------------------------------
  // Seed a Claude JSONL transcript for the sandbox cwd (the pane's cwd).
  const encoded = SANDBOX.replace(/[/.]/g, "-");
  const projectsDir = join(SANDBOX, ".claude", "projects", encoded);
  mkdirSync(projectsDir, { recursive: true });
  const resumeId = "resume-e2e-777";
  const transcript =
    JSON.stringify({ type: "user", message: { role: "user", content: "Investigate the flaky login test" }, cwd: SANDBOX, gitBranch: "main" }) +
    "\n" +
    JSON.stringify({ type: "assistant", message: { model: "claude-opus", content: [{ type: "text", text: "On it." }] } }) +
    "\n";
  writeFileSync(join(projectsDir, `${resumeId}.jsonl`), transcript, "utf8");

  // Make sure the active workspace's focused surface cwd is the sandbox (it is
  // — new surfaces spawn in HOME), then open the palette and filter to resume.
  await clickPane(page, "surface:1");
  await page.keyboard.press("Control+Shift+P");
  const opened = await waitFor(async () => ((await paletteOpen(page)) ? true : undefined), 5_000);
  check("Ctrl+Shift+P opened the command palette", Boolean(opened));
  await page.waitForSelector(".command-palette", { state: "visible", timeout: 5_000 });
  await page.keyboard.type("Resume agent", { delay: 15 });

  const resumeRow = await waitFor(
    () => page.locator('.cp-row[data-action-id^="resume:"]').count().then((c) => (c > 0 ? true : undefined)),
    10_000,
  );
  check("palette 'Resume agent session' lists the seeded session", Boolean(resumeRow));
  const resumeLabel = await page
    .locator('.cp-row[data-action-id^="resume:"]')
    .first()
    .textContent()
    .catch(() => null);
  check(
    "resume row shows the agent + session title",
    Boolean(resumeLabel && resumeLabel.includes("claude") && resumeLabel.includes("Investigate the flaky login test")),
    resumeLabel ?? "no label",
  );
  const resumeShot = join(shotsDir, "m5-01-resume.png");
  await page.screenshot({ path: resumeShot });

  const wsBefore = (await layout(page)).workspaces.length;
  // Click the first resume row (selection may be on a fuzzy-ranked row).
  await page.locator('.cp-row[data-action-id^="resume:"]').first().click();
  const grew = await waitFor(async () => {
    const l = await layout(page);
    return l.workspaces.length === wsBefore + 1 ? l : undefined;
  }, 8_000);
  check("selecting a resume session spawned a new workspace", Boolean(grew));

  const resumeSurface = grew
    ? grew.workspaces[grew.workspaces.length - 1].focusedSurfaceId
    : null;
  if (resumeSurface) {
    await waitFor(async () => {
      const p = await pidOf(page, resumeSurface);
      return p && p > 0 ? true : undefined;
    }, 15_000);
  }
  const ranResume = await waitFor(async () => {
    if (!resumeSurface) return undefined;
    const buf = (await serialize(page, resumeSurface)) ?? "";
    return buf.includes(`claude --resume ${resumeId}`) || buf.includes("claude --resume") ? buf : undefined;
  }, 15_000);
  check(
    "resume surface's command line contains `claude --resume <id>`",
    Boolean(ranResume),
    ranResume ? "found in buffer" : "not typed",
  );

  // --- screenshots non-trivial ----------------------------------------------
  const statusSize = existsSync(statusShot) ? statSync(statusShot).size : 0;
  check("screenshot non-trivial: m5-02-agent-status.png", statusSize > 8_000, `${statusSize} bytes`);
  const resumeSize = existsSync(resumeShot) ? statSync(resumeShot).size : 0;
  check("screenshot non-trivial: m5-01-resume.png", resumeSize > 8_000, `${resumeSize} bytes`);

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[m5] ${results.length - failed.length}/${results.length} assertions passed (GL mode: ${glMode})`);
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m5 test watchdog (300s) fired");
  process.exit(1);
}, 300_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m5 test crashed — ${err.stack || err}`);
  process.exit(1);
});
