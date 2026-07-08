// m3b.e2e.mjs — M3 workstream B: sidebar metadata (git branch/dirty + listening
// ports via real OSC 7 flows) and session persistence + restore.
//
// Same harness as the other suites (built bundle under Xvfb via playwright
// _electron; WebGL renderer -> assertions via window.cwinmuxTest hooks + DOM
// queries + the external CLI over the per-run socket). Each phase uses its own
// dedicated --user-data-dir so the session store cannot leak between phases.
//
// Phase A — metadata:
//   * create a real git repo in a temp dir, cd a pane into it (real bash emits
//     OSC 7 → main's MetadataHub relocates git); assert the sidebar shows the
//     branch (+ dirty dot) within the throttle window; screenshot m3b-01.
//   * start a background node HTTP listener in the pane; assert the port chip
//     appears in the metadata snapshot + sidebar.
// Phase B — restore:
//   * build a 2-workspace layout with distinctive scrollback markers + a cd;
//     force a full snapshot, close the app; relaunch with the SAME userData;
//     assert workspaces/splits/titles restored, scrollback markers sit ABOVE
//     the "session restored" divider, PTYs are alive with NEW pids, and the cwd
//     restored; screenshot m3b-02.
import { _electron as electron } from "playwright";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, statSync, rmSync } from "node:fs";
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
const MAIN_LOG = join(shotsDir, "m3b-main-process.log");
const CLI = join(repoRoot, "packages/cli/dist/cmux-win.cjs");
const WEBGL_FLAGS = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const FALLBACK_FLAGS = ["--disable-gpu"];
// Per-run unique port so a leaked listener from a prior run can't cause
// EADDRINUSE (which would silently leave nothing for the scan to find).
const PORT = 40000 + (process.pid % 20000);

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` — ${detail}` : ""}`);
  return ok;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeoutMs, stepMs = 250) {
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

async function launch(userDataDir, sock, flags) {
  const env = {
    ...process.env,
    ELECTRON_DISABLE_SANDBOX: "1",
    CWINMUX_E2E_MAIN_LOG: MAIN_LOG,
    CWINMUX_THEME: "dark",
    CWINMUX_SOCKET_PATH: sock,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  // m3b tests restore itself, so it must NOT inherit a disable flag from the
  // shell or a sibling suite's environment.
  delete env.CWINMUX_NO_RESTORE;
  delete env.CMUX_NO_RESTORE;
  return electron.launch({
    executablePath: ELECTRON_TEE,
    args: [".", "--no-sandbox", `--user-data-dir=${userDataDir}`, ...flags],
    cwd: desktopDir,
    env,
    timeout: 45_000,
  });
}

async function launchWithFallback(userDataDir, sock) {
  let app;
  try {
    app = await launch(userDataDir, sock, WEBGL_FLAGS);
    await app.firstWindow({ timeout: 30_000 });
    return { app, glMode: "swiftshader-webgl" };
  } catch (err) {
    console.warn(`[m3b] WebGL-flag launch failed (${err.message}); retrying --disable-gpu`);
    try { await app?.close(); } catch {}
    app = await launch(userDataDir, sock, FALLBACK_FLAGS);
    return { app, glMode: "disable-gpu" };
  }
}

function cliFor(sock) {
  return async (...args) => {
    const { stdout } = await execFileP(process.execPath, [CLI, "--socket", sock, ...args], {
      timeout: 15_000,
    });
    return stdout.trim();
  };
}

// page helpers
const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const surfaces = (page) => page.evaluate(() => window.cwinmuxTest.surfaces());
const pidOf = (page, sid) => page.evaluate((id) => window.cwinmuxTest.pid(id), sid);
const serialize = (page, sid) => page.evaluate((id) => window.cwinmuxTest.serialize(id), sid);
const metadataOf = (page, wid) => page.evaluate((id) => window.cwinmuxTest.metadata(id), wid);
const flushSession = (page) => page.evaluate(() => window.cwinmuxTest.flushSession());

async function bootWindow(app) {
  const page = await app.firstWindow({ timeout: 30_000 });
  page.on("console", (m) => console.log(`[renderer] ${m.type()}: ${m.text()}`));
  await waitFor(
    () => readMainLog().match(/\[cmux-win\] control server listening on .*/)?.[0],
    15_000,
  );
  // A restored launch mounts multiple panes (some in hidden workspaces), so
  // wait for the test hook to report at least one live surface rather than for
  // the FIRST .xterm to be visible.
  await page.waitForFunction(
    () => Boolean(window.cwinmuxTest) && window.cwinmuxTest.surfaces().length > 0,
    { timeout: 20_000 },
  );
  return page;
}

// ---------------------------------------------------------------------------
// Phase A: metadata
// ---------------------------------------------------------------------------
async function phaseMetadata() {
  const udata = join(tmpdir(), `cwinmux-m3b-A-udata-${process.pid}`);
  const sock = join(tmpdir(), `cwinmux-e2e-m3b-A-${process.pid}.sock`);
  const gitRepo = join(tmpdir(), `cwinmux-m3b-repo-${process.pid}`);
  rmSync(udata, { recursive: true, force: true });
  rmSync(gitRepo, { recursive: true, force: true });
  mkdirSync(gitRepo, { recursive: true });

  // Real git repo on a distinctive branch, with an uncommitted file (→ dirty).
  await execFileP("git", ["init", "-b", "m3b-branch", gitRepo]);
  await execFileP("git", ["-C", gitRepo, "config", "user.email", "e2e@cwinmux.test"]);
  await execFileP("git", ["-C", gitRepo, "config", "user.name", "cwinmux e2e"]);
  writeFileSync(join(gitRepo, "README.md"), "hello m3b\n");
  await execFileP("git", ["-C", gitRepo, "add", "."]);
  await execFileP("git", ["-C", gitRepo, "commit", "-m", "init"]);
  writeFileSync(join(gitRepo, "dirty.txt"), "uncommitted\n"); // untracked → dirty
  writeFileSync(
    join(gitRepo, "listener.js"),
    `require("http").createServer((_, res) => res.end("ok")).listen(${PORT}, "127.0.0.1");\n`,
  );

  const { app, glMode } = await launchWithFallback(udata, sock);
  console.log(`[m3b] phase A launched (GL: ${glMode})`);
  const page = await bootWindow(app);
  const cli = cliFor(sock);

  const pid1 = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("A: surface:1 spawned", Boolean(pid1), `pid ${pid1}`);
  await sleep(1200);

  // cd the pane into the git repo (bash emits OSC 7 on the next prompt).
  await cli("send", "--surface", "surface:1", "--", `cd '${gitRepo}'\\n`);

  const gitView = await waitFor(async () => {
    const m = await metadataOf(page, "workspace:1");
    return m && m.git && m.git.branch === "m3b-branch" ? m : undefined;
  }, 20_000);
  check(
    "A: sidebar metadata reports the git branch within the throttle window",
    Boolean(gitView),
    gitView ? `branch=${gitView.git.branch} dirty=${gitView.git.dirty}` : "no branch",
  );
  check("A: repo shows dirty (uncommitted file)", gitView ? gitView.git.dirty === true : false);

  // Sidebar row renders the branch on its third line.
  const branchText = await page
    .locator('.sidebar-row[data-workspace-id="workspace:1"] [data-testid="sidebar-branch"]')
    .first()
    .textContent()
    .catch(() => null);
  check(
    "A: sidebar row third line shows the branch",
    Boolean(branchText && branchText.includes("m3b-branch")),
    branchText ?? "none",
  );
  const dirtyDot = await page
    .locator('.sidebar-row[data-workspace-id="workspace:1"] [data-testid="sidebar-dirty"]')
    .count();
  check("A: sidebar row shows the dirty dot", dirtyDot > 0);

  const shot1 = join(shotsDir, "m3b-01-metadata.png");
  await page.screenshot({ path: shot1 });

  // Start a background listener in the pane; assert the port chip appears.
  await cli("send", "--surface", "surface:1", "--", `node '${join(gitRepo, "listener.js")}' &\\n`);
  const portView = await waitFor(async () => {
    const m = await metadataOf(page, "workspace:1");
    return m && Array.isArray(m.ports) && m.ports.includes(PORT) ? m : undefined;
  }, 30_000);
  check(
    "A: listening port detected in the workspace's port scan",
    Boolean(portView),
    portView ? `ports=${JSON.stringify(portView.ports)}` : "no port",
  );
  const portPill = await waitFor(
    () =>
      page
        .locator('.sidebar-row[data-workspace-id="workspace:1"] [data-testid="sidebar-ports"]')
        .first()
        .textContent()
        .then((t) => (t && t.includes(`:${PORT}`) ? t : undefined))
        .catch(() => undefined),
    8_000,
  );
  check("A: sidebar row shows the port pill", Boolean(portPill), portPill ?? "none");

  const shot1Size = existsSync(shot1) ? statSync(shot1).size : 0;
  check("A: screenshot non-trivial: m3b-01-metadata.png", shot1Size > 8_000, `${shot1Size} bytes`);

  await app.close().catch(() => {});
  rmSync(gitRepo, { recursive: true, force: true });
  rmSync(udata, { recursive: true, force: true });
  return glMode;
}

// ---------------------------------------------------------------------------
// Phase B: session restore
// ---------------------------------------------------------------------------
async function phaseRestore() {
  const udata = join(tmpdir(), `cwinmux-m3b-B-udata-${process.pid}`);
  const sock1 = join(tmpdir(), `cwinmux-e2e-m3b-B1-${process.pid}.sock`);
  const sock2 = join(tmpdir(), `cwinmux-e2e-m3b-B2-${process.pid}.sock`);
  const cdDir = join(tmpdir(), `cwinmux-m3b-cd-${process.pid}`);
  rmSync(udata, { recursive: true, force: true });
  rmSync(cdDir, { recursive: true, force: true });
  mkdirSync(cdDir, { recursive: true });

  const ALPHA = `MARKER-ALPHA-${process.pid}`;
  const BETA = `MARKER-BETA-${process.pid}`;

  // ---- first run: build the layout + markers, then flush + close ----
  const first = await launchWithFallback(udata, sock1);
  console.log(`[m3b] phase B first run launched (GL: ${first.glMode})`);
  let page = await bootWindow(first.app);
  let cli = cliFor(sock1);

  const pid1a = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("B: first-run surface:1 spawned", Boolean(pid1a), `pid ${pid1a}`);
  await sleep(1000);

  // workspace:1 stays single-pane: distinctive marker + cd into a known dir.
  // (single pane → metadata primary == focused surface, so the cwd overlay at
  // save time lands on surface:1 and it respawns at the saved cwd on restore.)
  await cli("send", "--surface", "surface:1", "--", `echo ${ALPHA}\\n`);
  await cli("send", "--surface", "surface:1", "--", `cd '${cdDir}'\\n`);
  await waitFor(async () => ((await serialize(page, "surface:1"))?.includes(ALPHA) ? true : undefined), 10_000);
  // Wait for the metadata cwd to track the cd (so the save overlays it).
  await waitFor(
    async () => ((await metadataOf(page, "workspace:1"))?.cwd === cdDir ? true : undefined),
    12_000,
  );

  // Second workspace with its own marker, then a split (restore split tree).
  const created = JSON.parse(await cli("new-workspace", "--title", "m3b-ws2", "--json"));
  check("B: created workspace:2", created.workspace_ref === "workspace:2", created.workspace_ref);
  await waitFor(async () => ((await layout(page)).workspaces.length === 2 ? true : undefined), 8_000);
  const ws2Surface = await waitFor(async () => {
    const l = await layout(page);
    const ws2 = l.workspaces.find((w) => w.id === "workspace:2");
    return ws2 ? ws2.focusedSurfaceId : undefined;
  }, 8_000);
  const pid2a = await waitFor(async () => {
    const p = await pidOf(page, ws2Surface);
    return p && p > 0 ? p : undefined;
  }, 15_000);
  check("B: first-run workspace:2 surface spawned", Boolean(pid2a), `${ws2Surface} pid ${pid2a}`);
  await cli("send", "--surface", ws2Surface, "--", `echo ${BETA}\\n`);
  await waitFor(async () => ((await serialize(page, ws2Surface))?.includes(BETA) ? true : undefined), 10_000);

  // Split workspace:2 (it is active) so restore has a real split tree to rebuild.
  await page.locator(`.terminal-pane[data-surface-id="${ws2Surface}"] .xterm`).first().click();
  await sleep(200);
  await page.keyboard.press("Alt+Shift+Equal");
  await waitFor(async () => ((await surfaces(page)).length === 3 ? true : undefined), 8_000);

  // Force a full snapshot (with scrollback); give main's flush time to land.
  await flushSession(page);
  await sleep(1500);
  // Assert the scrollback sidecars actually persisted before we relaunch.
  const sdir = join(udata, "state", "session");
  const sbDir = join(sdir, "scrollback");
  const sbFiles = existsSync(sbDir)
    ? readdirSync(sbDir).filter((f) => f.endsWith(".txt"))
    : [];
  check(
    "B: scrollback sidecars persisted before relaunch",
    sbFiles.length >= 3,
    `[${sbFiles.join(" ")}]`,
  );
  await first.app.close().catch(() => {});
  await sleep(1000);

  // ---- second run: same userData → restore ----
  const second = await launchWithFallback(udata, sock2);
  console.log(`[m3b] phase B second run launched (GL: ${second.glMode})`);
  page = await bootWindow(second.app);

  const restored = await waitFor(async () => {
    const l = await layout(page);
    return l.workspaces.length === 2 ? l : undefined;
  }, 15_000);
  check("B: restored 2 workspaces", Boolean(restored), restored ? `${restored.workspaces.length}` : "n/a");

  if (restored) {
    const titles = restored.workspaces.map((w) => w.title);
    check(
      "B: restored workspace titles match",
      titles.includes("m3b-ws2"),
      JSON.stringify(titles),
    );
    const ws2 = restored.workspaces.find((w) => w.id === "workspace:2");
    // workspace:2 was split → its tree is a split node.
    check("B: restored split tree for workspace:2", ws2 ? ws2.tree.type === "split" : false);
  }

  // PTYs alive with NEW pids.
  const pid1b = await waitFor(async () => {
    const p = await pidOf(page, "surface:1");
    return p && p > 0 ? p : undefined;
  }, 20_000);
  check("B: restored surface:1 PTY alive", Boolean(pid1b), `pid ${pid1b}`);
  check("B: restored surface:1 has a NEW pid", Boolean(pid1b && pid1b !== pid1a), `was ${pid1a}, now ${pid1b}`);

  // Scrollback markers present ABOVE the "session restored" divider.
  const s1 = (await serialize(page, "surface:1")) ?? "";
  const alphaIdx = s1.indexOf(ALPHA);
  const dividerIdx = s1.indexOf("session restored");
  check("B: surface:1 scrollback marker restored", alphaIdx >= 0, `alpha@${alphaIdx}`);
  check("B: restore divider rendered", dividerIdx >= 0, `divider@${dividerIdx}`);
  check(
    "B: marker sits ABOVE the restore divider",
    alphaIdx >= 0 && dividerIdx >= 0 && alphaIdx < dividerIdx,
  );

  // workspace:2 marker restored too (BETA was echoed in ws2's FIRST pane,
  // which survives the split as the first leaf of the tree).
  const l2 = await layout(page);
  const ws2b = l2.workspaces.find((w) => w.id === "workspace:2");
  const firstLeaf = (node) => (node.type === "leaf" ? node.surfaceId : firstLeaf(node.first));
  const ws2FirstSurface = ws2b ? firstLeaf(ws2b.tree) : null;
  const s2 = ws2FirstSurface ? (await serialize(page, ws2FirstSurface)) ?? "" : "";
  check("B: workspace:2 scrollback marker restored", s2.includes(BETA), `surface=${ws2FirstSurface} beta present=${s2.includes(BETA)}`);

  // cwd restored: the respawned surface:1 shell is in cdDir (send pwd, read it).
  cli = cliFor(sock2);
  await cli("send", "--surface", "surface:1", "--", `pwd\\n`);
  const cwdOk = await waitFor(
    async () => ((await serialize(page, "surface:1"))?.includes(cdDir) ? true : undefined),
    10_000,
  );
  check("B: restored surface:1 respawned at the saved cwd", Boolean(cwdOk), cdDir);

  const shot2 = join(shotsDir, "m3b-02-restored.png");
  await page.screenshot({ path: shot2 });
  const shot2Size = existsSync(shot2) ? statSync(shot2).size : 0;
  check("B: screenshot non-trivial: m3b-02-restored.png", shot2Size > 8_000, `${shot2Size} bytes`);

  await second.app.close().catch(() => {});
  rmSync(udata, { recursive: true, force: true });
  rmSync(cdDir, { recursive: true, force: true });
}

async function main() {
  const glMode = await phaseMetadata();
  await phaseRestore();

  const failed = results.filter((r) => !r.ok);
  console.log(
    `\n[m3b] ${results.length - failed.length}/${results.length} assertions passed (GL mode: ${glMode})`,
  );
  if (failed.length > 0) process.exitCode = 1;
}

const watchdog = setTimeout(() => {
  console.error("FAIL: m3b test watchdog (360s) fired");
  process.exit(1);
}, 360_000);
watchdog.unref();

main().catch((err) => {
  console.error(`FAIL: m3b test crashed — ${err.stack || err}`);
  process.exit(1);
});
