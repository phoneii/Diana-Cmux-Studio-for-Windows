// m9.e2e.mjs — M9: panel parity (file explorer, task manager / `cwinmux top`,
// right-sidebar Dock, canvas layout, feed, saved layouts).
//
// Same harness as the other suites: the built bundle runs under Xvfb via
// playwright _electron; assertions use window.cwinmuxTest hooks + DOM + the
// external CLI over the app's unix socket. Agent hooks are injected with the
// REAL installed bridge (as in m5).
import { _electron as electron } from "playwright";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, chmodSync } from "node:fs";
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
const MAIN_LOG = join(shotsDir, "m9-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const SOCK = join(tmpdir(), `cwinmux-e2e-m9-${process.pid}.sock`);
const SANDBOX = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m9-${process.pid}-`));
const USER_DATA = mkdtempSync(join(tmpdir(), `cwinmux-e2e-m9-ud-${process.pid}-`));

// A project dir with known files for the file explorer.
const PROJECT = join(SANDBOX, "project");
mkdirSync(join(PROJECT, "subdir"), { recursive: true });
writeFileSync(join(PROJECT, "note.md"), "# Marmalade Heading\n\nbody\n");
writeFileSync(join(PROJECT, "hello.txt"), "hello file\n");
writeFileSync(join(PROJECT, "readme.txt"), "readme\n");
writeFileSync(join(PROJECT, "subdir", "nested.txt"), "nested\n");

// Fake `claude` on PATH + the bridge target (installed by `hooks setup`).
const BIN_DIR = join(SANDBOX, "fakebin");
mkdirSync(BIN_DIR, { recursive: true });
const CLAUDE_SHIM = join(BIN_DIR, "claude");
writeFileSync(CLAUDE_SHIM, `#!/bin/sh\necho "CLAUDE-SHIM $@"\nexit 0\n`, "utf8");
chmodSync(CLAUDE_SHIM, 0o755);
const BRIDGE_PATH = join(SANDBOX, ".cwinmux", "hooks", "cwinmux-bridge.mjs");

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
const readMainLog = () => {
  try {
    return readFileSync(MAIN_LOG, "utf8");
  } catch {
    return "";
  }
};

function launch(flags) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    CWINMUX_NO_RESTORE: "1",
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
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", `--user-data-dir=${USER_DATA}`, ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}
async function launchWithFallback() {
  let app;
  try {
    app = await launch(WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
    return app;
  } catch (err) {
    console.warn(`[m9] WebGL launch failed (${err.message}); retrying --disable-gpu`);
    try { await app?.close(); } catch {}
    return launch(FALLBACK_FLAGS);
  }
}

async function cli(...args) {
  const env = { ...process.env, HOME: SANDBOX, USERPROFILE: SANDBOX };
  const { stdout } = await execFileP(process.execPath, [CLI, "--socket", SOCK, ...args], {
    timeout: 20_000,
    env,
  });
  return stdout.trim();
}

/** Run the REAL installed bridge with a pane's env + a payload on stdin (m5 pattern). */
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

const H = (page, fn, ...args) => page.evaluate(fn, ...args);
const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());

async function bootWindow(app) {
  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));
  await waitFor(() => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0], 15_000);
  await page.waitForFunction(
    () => Boolean(window.cwinmuxTest) && window.cwinmuxTest.surfaces().length > 0,
    { timeout: 20_000 },
  );
  return page;
}

async function main() {
  const app = await launchWithFallback();
  const page = await bootWindow(app);
  await sleep(600);

  // ============================ 1. FILE EXPLORER =============================
  // A workspace rooted at the project dir → the explorer root follows its cwd.
  await H(page, (dir) => window.cwinmuxTest.newWorkspaceAt(dir), PROJECT);
  await sleep(500);
  await H(page, () => window.cwinmuxTest.showRightSidebar("files"));

  const fxReady = await waitFor(async () => {
    const fx = await H(page, () => window.cwinmuxTest.fileExplorer());
    // Root is home-collapsed (e.g. ~/project) — match the tail, not the abs path.
    return fx.root && /project$/.test(fx.root) && fx.rows.some((r) => r.name === "note.md") ? fx : undefined;
  }, 12_000);
  check(
    "file explorer roots at the workspace cwd and lists the dir tree",
    Boolean(fxReady) &&
      fxReady.rows.some((r) => r.name === "hello.txt") &&
      fxReady.rows.some((r) => r.name === "subdir" && r.isDir),
    fxReady ? fxReady.rows.map((r) => r.name).join(",") : "not ready",
  );

  // Search filters the tree by name.
  await H(page, () => window.cwinmuxTest.setFileExplorerQuery("hello"));
  const filtered = await waitFor(async () => {
    const fx = await H(page, () => window.cwinmuxTest.fileExplorer());
    return fx.rows.length > 0 && fx.rows.every((r) => /hello/i.test(r.name)) ? fx : undefined;
  }, 5_000);
  check(
    "file explorer search filters the tree by name",
    Boolean(filtered) && filtered.rows.some((r) => r.name === "hello.txt"),
    filtered ? filtered.rows.map((r) => r.name).join(",") : "no filter",
  );
  await H(page, () => window.cwinmuxTest.setFileExplorerQuery(""));
  await sleep(300);

  // Path insertion: double-click a non-md file → its path is typed into the
  // focused terminal (shell echoes it). Do this BEFORE opening markdown (which
  // steals focus to the panel).
  const focusedBefore = (await layout(page)).workspaces.find((w) => true);
  const focusedSurface = await H(page, () => window.cwinmuxTest.focusedSurface());
  await page.waitForSelector('.fx-row[data-path$="hello.txt"]', { timeout: 8_000 });
  await page.dblclick('.fx-row[data-path$="hello.txt"]');
  const inserted = await waitFor(async () => {
    const buf = await H(page, (sid) => window.cwinmuxTest.serialize(sid), focusedSurface);
    return buf && buf.includes("hello.txt") ? buf : undefined;
  }, 8_000);
  check("double-click a file inserts its path into the terminal", Boolean(inserted));

  // Double-click a .md file → opens a markdown panel pane.
  await page.dblclick('.fx-row[data-path$="note.md"]');
  const mdPane = await waitFor(
    () => page.$('.panel-pane.markdown').then((el) => (el ? true : undefined)),
    8_000,
  );
  check("double-click a .md file opens a markdown pane", Boolean(mdPane));

  // ==================== 2. TASK MANAGER / `cwinmux top` ======================
  const topOut = await cli("top", "--json").catch((e) => `ERR:${e.message}`);
  let topJson = null;
  try { topJson = JSON.parse(topOut); } catch { /* not json */ }
  const liveSurface =
    topJson &&
    Array.isArray(topJson.workspaces) &&
    topJson.workspaces
      .flatMap((w) => w.surfaces ?? [])
      .find((s) => s.rootPid !== null && s.processCount >= 1);
  check(
    "`cwinmux top --json` returns the pane's shell process (pid + count)",
    Boolean(liveSurface),
    liveSurface ? `surface=${liveSurface.surfaceId} pid=${liveSurface.rootPid} procs=${liveSurface.processCount}` : topOut.slice(0, 120),
  );

  await H(page, () => window.cwinmuxTest.showRightSidebar("tasks"));
  const tmRow = await waitFor(
    () => page.$('.tm-panel .tm-surface').then((el) => (el ? true : undefined)),
    10_000,
  );
  check("task manager panel lists a surface's process tree", Boolean(tmRow));
  await sleep(600);
  await page.screenshot({ path: join(shotsDir, "m9-01-top.png") });

  // ============================ 3. DOCK (right sidebar) ======================
  const dock = await H(page, () => window.cwinmuxTest.rightSidebar());
  check(
    "right-sidebar Dock is visible and hosts the configured panels",
    dock.visible === true && dock.panels.includes("files") && dock.panels.includes("tasks") && dock.panels.includes("feed"),
    `visible=${dock.visible} panels=${dock.panels.join(",")}`,
  );
  await H(page, () => window.cwinmuxTest.showRightSidebar("files"));
  await page.waitForSelector('[data-testid="right-sidebar"]', { timeout: 5_000 });
  await sleep(400);
  await page.screenshot({ path: join(shotsDir, "m9-02-dock.png") });

  // ============================ 4. CANVAS LAYOUT =============================
  // A fresh 2-pane workspace so a drag is observable and toggle-back is testable.
  await H(page, (dir) => window.cwinmuxTest.newWorkspaceAt(dir), PROJECT);
  await sleep(400);
  await H(page, () => window.cwinmuxTest.splitFocused("horizontal"));
  await sleep(600);
  const canvasWs = (await layout(page)).activeWorkspaceId;
  const canvasSurfaces = await H(page, (id) => window.cwinmuxTest.workspaceSurfaces(id), canvasWs);
  check("canvas: built a 2-pane workspace", canvasSurfaces.length === 2, canvasSurfaces.join(","));

  await H(page, () => window.cwinmuxTest.toggleCanvas());
  const inCanvas = await waitFor(async () => {
    const c = await H(page, () => window.cwinmuxTest.canvas());
    return c.mode === "canvas" && c.panes.length === 2 ? c : undefined;
  }, 6_000);
  check("canvas: toggle switches the workspace to floating panes", Boolean(inCanvas));

  // Drag the first pane's title strip and assert its rect moved.
  const dragSid = canvasSurfaces[0];
  const beforeX = inCanvas ? inCanvas.panes.find((p) => p.surfaceId === dragSid)?.x ?? 0 : 0;
  const bar = await page.$(`.canvas-pane[data-surface-id="${dragSid}"] .canvas-pane-titlebar`);
  if (bar) {
    const box = await bar.boundingBox();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 90, { steps: 8 });
      await page.mouse.up();
    }
  }
  const moved = await waitFor(async () => {
    const c = await H(page, () => window.cwinmuxTest.canvas());
    const p = c.panes.find((pp) => pp.surfaceId === dragSid);
    return p && Math.abs(p.x - beforeX) > 40 ? p : undefined;
  }, 6_000);
  check("canvas: dragging a pane's title strip moves it", Boolean(moved), moved ? `x ${beforeX}→${moved.x}` : "no move");
  await sleep(400);
  await page.screenshot({ path: join(shotsDir, "m9-03-canvas.png") });

  // Toggle back → tiling restored (both surfaces still present in the tree).
  await H(page, () => window.cwinmuxTest.toggleCanvas());
  const backToSplits = await waitFor(async () => {
    const c = await H(page, () => window.cwinmuxTest.canvas());
    if (c.mode !== "splits") return undefined;
    const ids = await H(page, (id) => window.cwinmuxTest.workspaceSurfaces(id), canvasWs);
    return ids.length === 2 ? ids : undefined;
  }, 6_000);
  check("canvas: toggle back restores the tiled split tree", Boolean(backToSplits));

  // ============================ 5. FEED ======================================
  const setupOut = await cli("hooks", "setup", "--agent", "claude", "--json").catch((e) => `ERR:${e.message}`);
  check("feed: installed the claude hook bridge", setupOut.includes("cwinmux-bridge") || setupOut.includes("results"), setupOut.slice(0, 80));

  // Target the first workspace's first surface (a terminal) for the hook.
  const l0 = await layout(page);
  const targetWs = l0.workspaces[0].id;
  const targetSurface = await H(page, (id) => window.cwinmuxTest.workspaceSurfaces(id), targetWs).then((a) => a[0]);
  await runBridge("claude", "PreToolUse", targetSurface, targetWs, {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    message: "running a command",
  });
  const feedItem = await waitFor(async () => {
    const items = await H(page, () => window.cwinmuxTest.feed());
    return items.find((it) => it.surfaceId === targetSurface) ?? undefined;
  }, 10_000);
  check("feed: a simulated agent hook event appears in the feed", Boolean(feedItem), feedItem ? feedItem.title : "no feed item");

  // Make a different workspace active, then click the feed row → jump-to-surface.
  await H(page, (dir) => window.cwinmuxTest.newWorkspaceAt(dir), PROJECT);
  await sleep(300);
  await H(page, () => window.cwinmuxTest.showRightSidebar("feed"));
  await page.waitForSelector(`.feed-row[data-surface-id="${targetSurface}"]`, { timeout: 6_000 });
  await page.click(`.feed-row[data-surface-id="${targetSurface}"]`);
  const jumped = await waitFor(async () => {
    const cur = (await layout(page)).activeWorkspaceId;
    return cur === targetWs ? cur : undefined;
  }, 6_000);
  check("feed: clicking an item jumps to its workspace/surface", Boolean(jumped), `active=${jumped ?? "?"}`);

  // ============================ 6. SAVED LAYOUTS =============================
  // Build a fresh 3-pane workspace, save it, open it → a new 3-pane workspace.
  await H(page, (dir) => window.cwinmuxTest.newWorkspaceAt(dir), PROJECT);
  await sleep(300);
  await H(page, () => window.cwinmuxTest.splitFocused("horizontal"));
  await sleep(300);
  await H(page, () => window.cwinmuxTest.splitFocused("vertical"));
  await sleep(600);
  const srcWs = (await layout(page)).activeWorkspaceId;
  const srcSurfaces = await waitFor(async () => {
    const ids = await H(page, (id) => window.cwinmuxTest.workspaceSurfaces(id), srcWs);
    if (ids.length !== 3) return undefined;
    // wait until all 3 have a resolved cwd (spawned)
    const infos = await Promise.all(
      ids.map((sid) => H(page, (s) => window.cwinmuxTest.surfaceInfo(s), sid)),
    );
    return infos.every((i) => i && i.cwd) ? { ids, infos } : undefined;
  }, 15_000);
  check("saved layout: built a 3-pane source workspace", Boolean(srcSurfaces) && srcSurfaces.ids.length === 3);
  const srcCwds = srcSurfaces ? srcSurfaces.infos.map((i) => i.cwd).sort() : [];

  const saveOut = await cli("layout", "save", "m9three").catch((e) => `ERR:${e.message}`);
  check("`cwinmux layout save` succeeded", /OK layout=m9three/.test(saveOut), saveOut.slice(0, 80));

  const listOut = await cli("layout", "list").catch((e) => `ERR:${e.message}`);
  check("`cwinmux layout list` shows the saved 3-pane layout", /m9three/.test(listOut) && /3 panes/.test(listOut), listOut.slice(0, 80));

  const beforeWsIds = new Set((await layout(page)).workspaces.map((w) => w.id));
  const openOut = await cli("layout", "open", "m9three").catch((e) => `ERR:${e.message}`);
  check("`cwinmux layout open` returned a new workspace handle", /^workspace:\d+/.test(openOut), openOut.slice(0, 80));

  const applied = await waitFor(async () => {
    const l = await layout(page);
    const fresh = l.workspaces.find((w) => !beforeWsIds.has(w.id));
    if (!fresh) return undefined;
    const ids = await H(page, (id) => window.cwinmuxTest.workspaceSurfaces(id), fresh.id);
    if (ids.length !== 3) return undefined;
    const infos = await Promise.all(ids.map((sid) => H(page, (s) => window.cwinmuxTest.surfaceInfo(s), sid)));
    return infos.every((i) => i && i.cwd) ? { id: fresh.id, cwds: infos.map((i) => i.cwd).sort() } : undefined;
  }, 20_000);
  check(
    "saved layout: open created a NEW workspace with 3 panes at the saved cwds",
    Boolean(applied) && JSON.stringify(applied.cwds) === JSON.stringify(srcCwds),
    applied ? `cwds=${JSON.stringify(applied.cwds)} src=${JSON.stringify(srcCwds)}` : "no applied workspace",
  );

  await app.close().catch(() => {});

  const failed = results.filter((r) => !r.ok);
  console.log(`\n[m9] ${results.length - failed.length}/${results.length} assertions passed`);
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m9 test watchdog (360s) fired");
  process.exit(1);
}, 360_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m9 test crashed — ${err.stack || err}`);
  process.exit(1);
});
