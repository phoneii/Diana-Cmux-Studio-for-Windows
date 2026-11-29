// Native-Windows Phase 1 acceptance: real ConPTY splits, resize, restore, and cleanup.
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

if (process.platform !== "win32") {
  console.error("FAIL: e2e:windows-phase1 requires Windows");
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const appBin = process.env.DIANA_E2E_APP ?? join(repoRoot, "dist", "cmux-studio-limits", "win-unpacked", "cmux Studio.exe");
const tempPrefix = "diana-phase1-win-";
const userData = mkdtempSync(join(tmpdir(), tempPrefix));
const pipe = `\\\\.\\pipe\\diana-phase1-${process.pid}-${Date.now()}`;
const marker1 = `DIANA-RESTORE-A-${process.pid}`;
const marker2 = `DIANA-RESTORE-B-${process.pid}`;
const results = [];

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` - ${detail}` : ""}`);
  return ok;
}

async function waitFor(fn, timeoutMs, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(stepMs);
  }
  return undefined;
}

async function launch(noRestore) {
  const env = {
    ...process.env,
    CWINMUX_SOCKET_PATH: pipe,
    CWINMUX_THEME: "dark",
    ELECTRON_DISABLE_SANDBOX: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CMUX_NO_RESTORE;
  if (noRestore) env.CWINMUX_NO_RESTORE = "1";
  else delete env.CWINMUX_NO_RESTORE;

  return electron.launch({
    executablePath: appBin,
    args: ["--no-sandbox", "--disable-gpu", `--user-data-dir=${userData}`],
    cwd: repoRoot,
    env,
    timeout: 45_000,
  });
}

async function boot(app) {
  const page = await app.firstWindow({ timeout: 30_000 });
  await page.waitForFunction(
    () => Boolean(window.cwinmuxTest) && window.cwinmuxTest.surfaces().length > 0,
    { timeout: 20_000 },
  );
  await page.waitForSelector(".workspace-view.active .xterm", { state: "visible", timeout: 20_000 });
  return page;
}

const surfaces = (page) => page.evaluate(() => { const state = window.cwinmuxTest.layout(); return window.cwinmuxTest.workspaceSurfaces(state.activeWorkspaceId); });
const pidOf = (page, id) => page.evaluate((surfaceId) => window.cwinmuxTest.pid(surfaceId), id);
const rectOf = (page, id) => page.evaluate((surfaceId) => window.cwinmuxTest.paneRect(surfaceId), id);
const serialize = (page, id) => page.evaluate((surfaceId) => window.cwinmuxTest.serialize(surfaceId), id);
const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());

async function focus(page, id) {
  await page.locator(`.terminal-pane[data-surface-id="${id}"] .xterm`).click();
  await sleep(100);
}

async function typeLine(page, text) {
  await page.keyboard.type(text, { delay: 8 });
  await page.keyboard.press("Enter");
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidsToExit(pids) {
  return waitFor(() => (pids.every((pid) => !pidAlive(pid)) ? true : undefined), 15_000);
}

let firstApp;
let secondApp;
try {
  firstApp = await launch(true);
  let page = await boot(firstApp);
  await page.evaluate((cwd) => window.cwinmuxTest.newWorkspaceAt(cwd), userData);
  const firstId = (await surfaces(page))[0];

  const pid1 = await waitFor(async () => (await pidOf(page, firstId)) || undefined, 15_000);
  check("first terminal has a native PTY", Boolean(pid1), `pid=${pid1}`);
  await sleep(800);

  await focus(page, firstId);
  await typeLine(page, `Write-Output "${marker1}"`);
  await page.keyboard.press("Alt+Shift+Equal");
  const split = await waitFor(async () => ((await surfaces(page)).length === 2 ? true : undefined), 10_000);
  check("split-right creates two panes", Boolean(split));

  const secondId = (await surfaces(page)).find((id) => id !== firstId);
  const pid2 = await waitFor(async () => (await pidOf(page, secondId)) || undefined, 15_000);
  check("split pane has an independent PTY", Boolean(pid2 && pid2 !== pid1), `${pid1} / ${pid2}`);
  await sleep(800);
  await focus(page, secondId);
  await typeLine(page, `Write-Output "${marker2}"`);

  const markersWritten = await waitFor(async () => {
    const [a, b] = await Promise.all([serialize(page, firstId), serialize(page, secondId)]);
    return a?.includes(marker1) && b?.includes(marker2) ? true : undefined;
  }, 10_000);
  check("both PowerShell panes accept input", Boolean(markersWritten));

  const before = (await rectOf(page, firstId))?.width ?? 0;
  const divider = await page.locator(".workspace-view.active .split-divider").first().boundingBox();
  if (divider) {
    await page.mouse.move(divider.x + divider.width / 2, divider.y + divider.height / 2);
    await page.mouse.down();
    await page.mouse.move(divider.x + 120, divider.y + divider.height / 2, { steps: 10 });
    await page.mouse.up();
  }
  await sleep(300);
  const after = (await rectOf(page, firstId))?.width ?? 0;
  check("dragging the divider resizes the pane", after > before + 30, `${Math.round(before)} -> ${Math.round(after)}`);

  await page.evaluate(() => window.cwinmuxTest.flushSession());
  await sleep(1_500);
  await firstApp.close();
  firstApp = undefined;
  check("closing the app terminates both PTYs", Boolean(await waitForPidsToExit([pid1, pid2])));
  await sleep(500);

  secondApp = await launch(false);
  page = await boot(secondApp);
  const restoredLayout = await waitFor(async () => {
    const value = await layout(page);
    return value.workspaces.find((workspace) => workspace.id === value.activeWorkspaceId)?.tree.type === "split" ? value : undefined;
  }, 15_000);
  check("relaunch restores the split tree", Boolean(restoredLayout));

  const restoredPids = await waitFor(async () => {
    const ids = await surfaces(page);
    const values = await Promise.all(ids.map((id) => pidOf(page, id)));
    return values.length === 2 && values.every(Boolean) ? values : undefined;
  }, 20_000);
  check(
    "restored panes spawn new PTYs",
    Boolean(restoredPids && !restoredPids.includes(pid1) && !restoredPids.includes(pid2)),
    restoredPids?.join(" / ") ?? "missing",
  );

  const restoredScrollback = await waitFor(async () => {
    const ids = await surfaces(page);
    const values = await Promise.all(ids.map((id) => serialize(page, id)));
    return values.some((value) => value?.includes(marker1)) &&
      values.some((value) => value?.includes(marker2)) &&
      values.every((value) => value?.includes("session restored"))
      ? true
      : undefined;
  }, 15_000);
  check("relaunch restores both scrollback buffers", Boolean(restoredScrollback));

  await sleep(800);
  const cleanViewport = await page.evaluate(({ a, b }) => window.cwinmuxTest.surfaces().every((id) => {
    const state = window.cwinmuxTest.terminalBufferState(id);
    const viewport = window.cwinmuxTest.terminalLines(id).slice(-state.rows);
    return viewport.every((line) => !line.text.includes(a) && !line.text.includes(b) && !line.text.includes('session restored'));
  }), { a: marker1, b: marker2 });
  check("restored history stays above the fresh shell viewport", cleanViewport);
  const resumedId = (await surfaces(page))[0];
  await focus(page, resumedId);
  await typeLine(page, "Write-Output ('AFTER_' + 'RESTORE_OK')");
  const resumedOutput = await waitFor(() => page.evaluate((id) => window.cwinmuxTest.terminalLines(id).some((line) => line.text.trim() === 'AFTER_RESTORE_OK'), resumedId), 10_000);
  check("restored shell accepts input without stale text on its output", Boolean(resumedOutput));

  await secondApp.close();
  secondApp = undefined;
  check(
    "closing the restored app terminates its PTYs",
    Boolean(restoredPids && await waitForPidsToExit(restoredPids)),
  );
} catch (error) {
  console.error(`FAIL: Windows Phase 1 E2E crashed - ${error.stack || error}`);
  process.exitCode = 1;
} finally {
  await firstApp?.close().catch(() => {});
  await secondApp?.close().catch(() => {});
  // Only remove the exact mkdtemp directory created by this run.
  if (basename(userData).startsWith(tempPrefix)) rmSync(userData, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok);
console.log(`Windows Phase 1 E2E: ${results.length - failed.length}/${results.length} checks passed`);
if (failed.length > 0) process.exitCode = 1;
