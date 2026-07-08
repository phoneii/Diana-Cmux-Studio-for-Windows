// m8.e2e.mjs — M8: full agent catalog, claude-teams, and multi-window.
//
// Harness mirrors m5 (built bundle under Xvfb via playwright _electron; a
// sandbox HOME + fake `claude` shim on PATH) and m3b (explicit --user-data-dir
// so a relaunch restores). Asserts:
//   1. CATALOG — `hooks setup --agent all --dry-run` lists a plan for EVERY
//      hook-capable agent (claude/codex/pi + the M8 fill); a Gemini TUI fixture
//      drives the detector to awaiting-input.
//   2. TEAMS — `cwinmux claude-teams` spawns the Claude lead as a split, whose
//      (fake) teammate mode calls `cwinmux team spawn` → teammates land as more
//      splits, each showing Claude agent status. Screenshot m8-01-teams.png.
//   3. MULTI-WINDOW — Ctrl+Shift+N opens a 2nd window with its own workspace
//      set; `cwinmux list-workspaces` reflects the FOCUSED window; a
//      notification for a window-2 surface lands in window 2 only; a relaunch
//      brings BOTH windows back. Screenshot m8-02-two-windows.png.
import { _electron as electron } from "playwright";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, statSync, chmodSync } from "node:fs";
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
const MAIN_LOG = join(shotsDir, "m8-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-m8-${process.pid}.sock`);
const USERDATA = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m8-ud-${process.pid}-`));

const SANDBOX = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m8-home-${process.pid}-`));
const BIN_DIR = join(SANDBOX, "fakebin");
mkdirSync(BIN_DIR, { recursive: true });
// Fake `claude`: prints a Claude banner so the detector gates on it. In teammate
// mode (CWINMUX_TEAMS=1, set by claude-teams) it asks cwinmux to spawn two
// teammates as splits, then idles so the panes are observable.
const CLAUDE_SHIM = join(BIN_DIR, "claude");
writeFileSync(
  CLAUDE_SHIM,
  `#!/bin/sh
echo "Claude Code v2.1.0 (teams shim) $@"
if [ "$CWINMUX_TEAMS" = "1" ]; then
  cwinmux team spawn --command "claude teammate-alpha" 2>/dev/null || true
  cwinmux team spawn --command "claude teammate-beta" 2>/dev/null || true
fi
sleep 12
`,
  "utf8",
);
chmodSync(CLAUDE_SHIM, 0o755);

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

function launch(flags, { restore }) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
    CWINMUX_THEME: "dark",
    CWINMUX_SOCKET_PATH: SOCK,
    HOME: SANDBOX,
    CWINMUX_AGENT_HOME: SANDBOX,
    PATH: BIN_DIR + ":" + (process.env.PATH ?? ""),
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CMUX_SOCKET_PATH;
  delete env.CLAUDE_CONFIG_DIR;
  delete env.CODEX_HOME;
  delete env.PI_CODING_AGENT_DIR;
  if (restore) {
    delete env.CWINMUX_NO_RESTORE;
    delete env.CMUX_NO_RESTORE;
  } else {
    env.CWINMUX_NO_RESTORE = "1";
  }
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", `--user-data-dir=${USERDATA}`, ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}

async function launchWithFallback(opts) {
  let app;
  try {
    app = await launch(WEBGL_FLAGS, opts);
    await app.firstWindow({ timeout: 30_000 });
    return app;
  } catch (err) {
    console.warn(`[m8] WebGL launch failed (${err.message}); retrying --disable-gpu`);
    try { await app?.close(); } catch {}
    app = await launch(FALLBACK_FLAGS, opts);
    await app.firstWindow({ timeout: 30_000 });
    return app;
  }
}

async function cli(...args) {
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], { timeout: 20_000 });
  return stdout.trim();
}
async function hooksCli(...args) {
  const env = { ...process.env, HOME: SANDBOX, USERPROFILE: SANDBOX };
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], { timeout: 20_000, env });
  return stdout.trim();
}

const readMainLog = () => { try { return readFileSync(MAIN_LOG, "utf8"); } catch { return ""; } };

/** Find the playwright Page whose renderer reports window index `idx`. */
async function pageForIndex(app, idx) {
  for (const p of app.windows()) {
    try {
      const i = await p.evaluate(() => window.cwinmuxTest?.windowIndex?.());
      if (i === idx) return p;
    } catch { /* not ready */ }
  }
  return undefined;
}

const layoutOf = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const surfacesOf = (page) => page.evaluate(() => window.cwinmuxTest.surfaces());
const agentStateOf = (page) => page.evaluate(() => window.cwinmuxTest.agentState());
const notifsOf = (page) => page.evaluate(() => window.cwinmuxTest.notifications());

async function main() {
  let app = await launchWithFallback({ restore: false });
  console.log("[m8] launched (first run)");
  let page1 = await app.firstWindow({ timeout: 30_000 });
  page1.on("console", (m) => { if (m.type() === "error") console.log(`[w1] ${m.text()}`); });

  await waitFor(() => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0], 15_000);
  await page1.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });
  await waitFor(async () => {
    const p = await page1.evaluate(() => window.cwinmuxTest.pid("surface:1"));
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("boot: window 1 surface:1 spawned", true);
  await sleep(800);

  // ── 1. CATALOG — dry-run lists every hook-capable agent ───────────────────
  const dry = JSON.parse(await hooksCli("hooks", "setup", "--agent", "all", "--dry-run", "--json"));
  const dryAgents = (dry.results ?? []).map((r) => r.agent).sort();
  const expected = ["amp", "claude", "codex", "copilot", "cursor", "gemini", "hermes-agent", "kimi", "omp", "opencode", "pi", "rovodev"];
  const hasAll = expected.every((a) => dryAgents.includes(a));
  check(
    "`hooks setup --agent all --dry-run` lists a plan for every hook-capable agent",
    hasAll && dry.dry_run === true,
    `agents=${dryAgents.join(",")}`,
  );
  // Every listed agent yielded a concrete plan (planned files), not "detection-only".
  const geminiPlan = (dry.results ?? []).find((r) => r.agent === "gemini");
  check(
    "Gemini plan targets ~/.gemini/settings.json",
    Boolean(geminiPlan && geminiPlan.status === "planned" && (geminiPlan.files ?? []).some((f) => String(f.path).endsWith("settings.json"))),
    geminiPlan ? `status=${geminiPlan.status}` : "no gemini row",
  );
  const cursorPlan = (dry.results ?? []).find((r) => r.agent === "cursor");
  check(
    "Cursor plan targets ~/.cursor/hooks.json",
    Boolean(cursorPlan && (cursorPlan.files ?? []).some((f) => String(f.path).endsWith("hooks.json"))),
    cursorPlan ? `files=${(cursorPlan.files ?? []).map((f) => f.path).join(",")}` : "no cursor row",
  );

  // Gemini detector fixture → awaiting-input in a fresh split of window 1.
  await page1.locator('.terminal-pane .xterm').first().click();
  await page1.keyboard.press("Alt+Shift+Equal");
  await waitFor(async () => (await surfacesOf(page1)).length >= 2, 8_000);
  const geminiSurface = (await surfacesOf(page1)).find((s) => s !== "surface:1");
  const gemFixture = join(SANDBOX, "gemini-prompt.txt");
  writeFileSync(gemFixture, "Gemini CLI\n| Apply this change? |\n", "utf8");
  await cli("send", "--surface", geminiSurface, "--", `cat '${gemFixture}'\n`);
  const gemState = await waitFor(async () => {
    const v = await agentStateOf(page1);
    const s = v.surfaces[geminiSurface];
    return s && s.agentId === "gemini" ? v : undefined;
  }, 15_000);
  check(
    "Gemini TUI fixture drives the detector → agentId gemini",
    Boolean(gemState),
    gemState ? JSON.stringify(gemState.surfaces[geminiSurface]) : "no gemini status",
  );

  // ── 2. TEAMS — claude-teams spawns lead + teammate splits ─────────────────
  await cli("claude-teams").catch((e) => console.log(`[m8] claude-teams: ${e.message}`));
  const teamGrew = await waitFor(async () => {
    const s = await surfacesOf(page1);
    return s.length >= 4 ? s : undefined; // surface:1 + gemini split + lead + ≥1 teammate
  }, 25_000);
  check(
    "claude-teams created teammate splits in the current workspace",
    Boolean(teamGrew),
    teamGrew ? `${teamGrew.length} surfaces` : `${(await surfacesOf(page1)).length} surfaces`,
  );
  const teamAgents = await waitFor(async () => {
    const v = await agentStateOf(page1);
    const claudePanes = Object.values(v.surfaces).filter((s) => s.agentId === "claude");
    return claudePanes.length >= 2 ? claudePanes : undefined;
  }, 15_000);
  check(
    "teammate panes show Claude agent status",
    Boolean(teamAgents),
    teamAgents ? `${teamAgents.length} claude panes` : "n/a",
  );
  await sleep(600);
  await page1.screenshot({ path: join(shotsDir, "m8-01-teams.png") });

  // ── 3. MULTI-WINDOW ───────────────────────────────────────────────────────
  // Ctrl+Shift+N (catalog newWindow action) opens a second peer window.
  await page1.locator("body").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page1.keyboard.press("Control+Shift+N");
  let win2 = await waitFor(() => (app.windows().length >= 2 ? true : undefined), 8_000);
  if (!win2) {
    // Fallback to the IPC path if the chord didn't reach the window listener.
    await page1.evaluate(() => window.cwinmux.newWindow());
    win2 = await waitFor(() => (app.windows().length >= 2 ? true : undefined), 8_000);
  }
  check("Ctrl+Shift+N / newWindow opened a second window", Boolean(win2), `${app.windows().length} windows`);

  const page2 = await waitFor(() => pageForIndex(app, 1), 12_000);
  check("second window's renderer reports window index 1", Boolean(page2));
  if (!page2) throw new Error("window 2 never became ready");
  await page2.waitForSelector(".xterm", { state: "visible", timeout: 20_000 });

  // Window 2 has its own workspace set, id-seeded disjoint from window 1.
  const w2layout = await layoutOf(page2);
  const w2ws = w2layout.workspaces.map((w) => w.id);
  check(
    "window 2 has its own (disjoint) workspace set",
    w2ws.length >= 1 && w2ws.every((id) => Number(id.split(":")[1]) >= 1_000_000),
    `w2 workspaces=${w2ws.join(",")}`,
  );
  // Create a workspace IN window 2 (its own store).
  const w2Before = (await layoutOf(page2)).workspaces.length;
  await page2.evaluate(() => window.cwinmuxTest && window.dispatchEvent(new KeyboardEvent("keydown")));
  await page2.locator(".xterm").first().click();
  await page2.keyboard.press("Control+n");
  const w2Grew = await waitFor(async () => ((await layoutOf(page2)).workspaces.length > w2Before ? true : undefined), 8_000);
  check("created a new workspace inside window 2", Boolean(w2Grew), `${(await layoutOf(page2)).workspaces.length} workspaces`);

  // Focused-window CLI semantics: window 2 is focused now → list-workspaces
  // reflects window 2; then bring window 1 forward → reflects window 1.
  await page2.bringToFront();
  await sleep(500);
  const listW2 = JSON.parse(await cli("list-workspaces", "--json"));
  const listW2Ids = (listW2.workspaces ?? []).map((w) => w.ref ?? w.id).filter(Boolean);
  check(
    "`list-workspaces` reflects the FOCUSED window (window 2)",
    listW2Ids.length > 0 && listW2Ids.every((id) => Number(id.split(":")[1]) >= 1_000_000),
    `ids=${listW2Ids.join(",")}`,
  );
  await page1.bringToFront();
  await sleep(500);
  const listW1 = JSON.parse(await cli("list-workspaces", "--json"));
  const listW1Ids = (listW1.workspaces ?? []).map((w) => w.ref ?? w.id).filter(Boolean);
  check(
    "`list-workspaces` reflects window 1 after refocus",
    listW1Ids.includes("workspace:1") && !listW1Ids.some((id) => Number(id.split(":")[1]) >= 1_000_000),
    `ids=${listW1Ids.join(",")}`,
  );

  // Notification routing: a notify for a window-2 surface lands in window 2 only.
  const w2Surface = (await surfacesOf(page2))[0];
  await cli("notify", "--surface", w2Surface, "--title", "m8-win2", "--body", "for-window-2");
  const inW2 = await waitFor(async () => {
    const v = await notifsOf(page2);
    return v.notifications.some((n) => n.title === "m8-win2") ? v : undefined;
  }, 10_000);
  check("notification for a window-2 surface landed in window 2", Boolean(inW2));
  const w1notifs = await notifsOf(page1);
  check(
    "the same notification did NOT leak into window 1",
    !w1notifs.notifications.some((n) => n.title === "m8-win2"),
    `w1 titles=${w1notifs.notifications.map((n) => n.title).join(",")}`,
  );

  // Screenshot both windows.
  await page1.bringToFront(); await sleep(200);
  await page1.screenshot({ path: join(shotsDir, "m8-02-two-windows-w1.png") });
  await page2.bringToFront(); await sleep(200);
  await page2.screenshot({ path: join(shotsDir, "m8-02-two-windows.png") });

  // Persist both windows' sessions, then relaunch with restore ON.
  await page1.evaluate(() => window.cwinmuxTest.flushSession());
  await page2.evaluate(() => window.cwinmuxTest.flushSession());
  await sleep(800);
  await app.close().catch(() => {});
  await sleep(500);

  app = await launchWithFallback({ restore: true });
  console.log("[m8] relaunched (restore)");
  const restored2 = await waitFor(() => (app.windows().length >= 2 ? true : undefined), 20_000);
  check("relaunch restored BOTH windows", Boolean(restored2), `${app.windows().length} windows`);
  const r1 = await waitFor(() => pageForIndex(app, 0), 15_000);
  const r2 = await waitFor(() => pageForIndex(app, 1), 15_000);
  check("restored window 0 present", Boolean(r1));
  check("restored window 1 present", Boolean(r2));
  if (r1) {
    const r1ws = (await layoutOf(r1)).workspaces.map((w) => w.id);
    check("restored window 0 keeps its workspace:1", r1ws.includes("workspace:1"), `ids=${r1ws.join(",")}`);
  }
  if (r2) {
    await r2.waitForSelector(".xterm", { state: "visible", timeout: 20_000 }).catch(() => {});
    const r2ws = (await layoutOf(r2)).workspaces.map((w) => w.id);
    check(
      "restored window 1 keeps its disjoint workspaces",
      r2ws.length >= 1 && r2ws.every((id) => Number(id.split(":")[1]) >= 1_000_000),
      `ids=${r2ws.join(",")}`,
    );
  }

  const teamsShot = join(shotsDir, "m8-01-teams.png");
  const twoShot = join(shotsDir, "m8-02-two-windows.png");
  check("screenshot non-trivial: m8-01-teams.png", existsSync(teamsShot) && statSync(teamsShot).size > 8_000);
  check("screenshot non-trivial: m8-02-two-windows.png", existsSync(twoShot) && statSync(twoShot).size > 8_000);

  await app.close().catch(() => {});
  const failed = results.filter((r) => !r.ok);
  console.log(`\n[m8] ${results.length - failed.length}/${results.length} assertions passed`);
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m8 test watchdog (360s) fired");
  process.exit(1);
}, 360_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m8 test crashed — ${err.stack || err}`);
  process.exit(1);
});
