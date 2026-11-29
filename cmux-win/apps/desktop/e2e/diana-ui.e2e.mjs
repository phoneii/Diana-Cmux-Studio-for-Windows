// DIANA packaged-app acceptance. Uses real Electron + native Windows PTYs;
// no agent CLI is launched and no model prompts are sent.
import { _electron as electron } from "playwright";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runDailyHello } from "../../../scripts/daily-hello.mjs";

const execFileP = promisify(execFile);

if (process.platform !== "win32") {
  console.error("FAIL: e2e:diana-ui requires Windows");
  process.exit(1);
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const appBin = process.env.DIANA_E2E_APP ?? join(repoRoot, "dist", "cmux-studio-limits", "win-unpacked", "cmux Studio.exe");
const runPrefix = `diana-ui-${process.pid}-`;
const userData = join(tmpdir(), `${runPrefix}data`);
const projectDir = join(tmpdir(), `${runPrefix}project`);
const configPath = join(userData, "cmux.json");
const stateFile = join(userData, "state", "session", "session.json");
const socketPath = `\\\\.\\pipe\\diana-ui-${process.pid}-${Date.now()}`;
const screenshotDir = join(repoRoot, ".ai-work", "cmux-studio-ui-20261125");
const results = [];
const pageErrors = [];
const consoleErrors = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` - ${detail}` : ""}`);
  return ok;
}

async function waitFor(fn, timeoutMs = 15_000, stepMs = 200) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(stepMs);
  }
  return undefined;
}

function bindPageErrors(page) {
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
}

async function launch() {
  const env = {
    ...process.env,
    CWINMUX_CONFIG_PATH: configPath,
    CWINMUX_SOCKET_PATH: socketPath,
    CWINMUX_THEME: "dark",
    ELECTRON_DISABLE_SANDBOX: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CWINMUX_NO_RESTORE;
  delete env.CMUX_NO_RESTORE;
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
  bindPageErrors(page);
  await page.waitForFunction(
    () => Boolean(window.cwinmuxTest) && window.cwinmuxTest.surfaces().length >= 4,
    { timeout: 30_000 },
  );
  await page.waitForFunction(
    () => [...document.querySelectorAll(".terminal-pane")].some((pane) => pane.getClientRects().length > 0 && pane.querySelector(".xterm")),
    { timeout: 20_000 },
  );
  await waitFor(async () => {
    const ids = await page.evaluate(() => window.cwinmuxTest.surfaces());
    const pids = await Promise.all(ids.map((id) => page.evaluate((sid) => window.cwinmuxTest.pid(sid), id)));
    return pids.length >= 4 && pids.every(Boolean) ? true : undefined;
  }, 30_000);
  return page;
}

const layout = (page) => page.evaluate(() => window.cwinmuxTest.layout());
const surfaces = (page) => page.evaluate(() => window.cwinmuxTest.surfaces());
const workspaceSurfaces = (page, id) => page.evaluate((wid) => window.cwinmuxTest.workspaceSurfaces(wid), id);
const pidOf = (page, id) => page.evaluate((sid) => window.cwinmuxTest.pid(sid), id);
const rectOf = (page, id) => page.evaluate((sid) => window.cwinmuxTest.paneRect(sid), id);
const serialize = (page, id) => page.evaluate((sid) => window.cwinmuxTest.serialize(sid), id);

async function descendantProcessNames(pid) {
  // Return process names only; exclude the native control-only usage readers.
  const script = `$root=${pid}; $all=@(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine); $seen=[System.Collections.Generic.HashSet[int]]::new(); [void]$seen.Add($root); $changed=$true; while($changed){$changed=$false; foreach($p in $all){if($seen.Contains([int]$p.ParentProcessId) -and $seen.Add([int]$p.ProcessId)){$changed=$true}}}; @($all | Where-Object {$seen.Contains([int]$_.ProcessId) -and [int]$_.ProcessId -ne $root -and -not ($_.Name -ieq 'claude.exe' -and $_.CommandLine -like '*--print*--input-format*stream-json*')} | ForEach-Object {$_.Name}) | ConvertTo-Json -Compress`;
  const { stdout } = await execFileP("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    timeout: 10_000,
    windowsHide: true,
  });
  if (!stdout.trim()) return [];
  const parsed = JSON.parse(stdout);
  return Array.isArray(parsed) ? parsed : [parsed];
}

async function screenshotAt(app, page, width, height, file) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => !candidate.getURL().includes("settings"));
    window?.setContentSize(size.width, size.height);
  }, { width, height });
  // Native minimum width is 390px, so the phone screenshot uses a real window size.
  await page.setViewportSize({ width, height });
  await sleep(250);
  await page.screenshot({ path: file });
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  const bytes = (await import("node:fs/promises")).stat(file).then((s) => s.size);
  check(`screenshot ${width}x${height}`, size.width === width && size.height === height && await bytes > 8_000, `${size.width}x${size.height}`);
}

async function responsiveScreenshot(page, width, height, file) {
  await page.setViewportSize({ width, height });
  await sleep(250);
  const metrics = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scrollWidth: document.documentElement.scrollWidth }));
  await page.screenshot({ path: file });
  check(`responsive viewport ${width}x${height} has no horizontal overflow`, metrics.width === width && metrics.scrollWidth <= metrics.width, `viewport=${metrics.width} scroll=${metrics.scrollWidth}`);
}

let firstApp;
let secondApp;
try {
  if (!existsSync(appBin)) throw new Error(`Packaged app missing: ${appBin}`);
  rmSync(userData, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
  mkdirSync(userData, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(screenshotDir, { recursive: true });
  const fixtureAccountDir = join(userData, "claude-b-fixture");
  mkdirSync(fixtureAccountDir);
  writeFileSync(configPath, JSON.stringify({ session: { restoreOnLaunch: true } }, null, 2));
  writeFileSync(join(userData, "accounts.json"), JSON.stringify([
    { id: "claude-b-fixture", name: "Claude B fixture", provider: "claude", configDir: fixtureAccountDir },
    { id: "invalid", name: "Invalid", provider: "shell", configDir: projectDir },
  ]));

  firstApp = await launch();
  let page = await boot(firstApp);
  const appPid = firstApp.process().pid;
  const initial = await layout(page);
  const defaultWorkspaceId = initial.activeWorkspaceId;
  const defaultSurfaceIds = await workspaceSurfaces(page, defaultWorkspaceId);
  const expectedHeaders = [
    "Hermes · Coordinator",
    "Claude A Frontend",
    "Codex A Backend",
    "Codex B Testing",
  ];

  check("cmux Studio brand is visible", (await page.locator(".diana-brand").getAttribute("aria-label"))?.startsWith("cmux Studio"));
  check("workspace toolbar is visible", await page.locator("[data-testid='workspace-toolbar']").isVisible().catch(() => false));
  const accounts = page.locator(".diana-accounts[aria-label='Accounts & limits']");
  check("Accounts & limits shows 5H and 7D", await accounts.isVisible().catch(() => false) && await accounts.getByText("5H", { exact: true }).count() > 0 && await accounts.getByText("7D", { exact: true }).count() > 0);
  const headerTexts = (await page.getByTestId("diana-pane-header").allTextContents()).map((value) => value.replace(/[·•]/g, " ").replace(/\s+/g, " ").trim());
  check("four role-labeled pane headers appear", expectedHeaders.every((name) => {
    const expected = name.replace(/[·•]/g, " ").replace(/\s+/g, " ").trim();
    return headerTexts.some((header) => header.includes(expected));
  }));
  check("all four terminals are real PTYs", defaultSurfaceIds.length === 4 && (await Promise.all(defaultSurfaceIds.map(pidOf.bind(null, page)))).every(Boolean));
  check("agents are not started on first launch", await page.getByText("ยังไม่เริ่ม", { exact: true }).count() >= 4 && await Promise.all(["Start Hermes", "Start Claude A", "Start Codex A", "Start Codex B"].map((name) => page.getByRole("button", { name, exact: true }).count())).then((counts) => counts.every((count) => count > 0)));
  await page.waitForSelector('.diana-accounts[aria-busy="false"]', { timeout: 20_000 });
  const importedAccount = accounts.locator(".diana-account-row").filter({ hasText: "Claude B fixture" });
  check("registered second Claude profile appears without duplicating the default", await importedAccount.count() === 1 && await accounts.locator(".account-name strong").filter({ hasText: /^Claude A$/ }).count() === 1);
  check("unlogged second Claude never displays the default account identity", (await importedAccount.locator(".usage-identity").innerText()).includes("ยังไม่ยืนยันบัญชี"));
  const codexAccount = accounts.locator(".diana-account-row").filter({ hasText: "Codex A" });
  const codexUsage = await page.evaluate(() => window.cwinmux.getDianaUsage({ id: "codex-default", name: "Codex A", provider: "codex", configDir: null }));
  check("quota row names the actual account returned by its own reader", codexUsage.account
    ? (await codexAccount.locator(".usage-identity").innerText()).includes(codexUsage.account.email)
    : await codexAccount.getByRole("progressbar").count() === 0);
  check("usage source/unavailable state is visible", await accounts.locator(".usage-source").count() >= 2);
  await sleep(500);
  const bootNames = await descendantProcessNames(appPid);
  check("no Claude or Hermes agent process starts on boot", !bootNames.some((name) => /claude|hermes/i.test(name)), bootNames.join(", "));

  await screenshotAt(firstApp, page, 1366, 768, join(screenshotDir, "01-desktop-1366x768.png"));
  await screenshotAt(firstApp, page, 783, 774, join(screenshotDir, "02-tablet-783x774.png"));
  await screenshotAt(firstApp, page, 390, 844, join(screenshotDir, "03-phone-390x844.png"));
  await responsiveScreenshot(page, 1440, 900, join(screenshotDir, "04-responsive-1440x900.png"));
  await responsiveScreenshot(page, 1024, 768, join(screenshotDir, "05-responsive-1024x768.png"));
  await responsiveScreenshot(page, 768, 1024, join(screenshotDir, "06-responsive-768x1024.png"));
  await responsiveScreenshot(page, 320, 844, join(screenshotDir, "07-responsive-320x844.png"));
  const toggleSidebar = page.getByRole("button", { name: "Toggle sidebar", exact: true });
  await toggleSidebar.click();
  const phoneSidebarOpened = await page.evaluate(() => !window.cwinmuxTest.layout().sidebarCollapsed && document.documentElement.scrollWidth <= innerWidth);
  check("phone Toggle sidebar opens overlay without horizontal overflow", phoneSidebarOpened && await page.locator("[data-testid='sidebar']").isVisible());
  await toggleSidebar.click();
  check("phone Toggle sidebar closes overlay", await page.evaluate(() => window.cwinmuxTest.layout().sidebarCollapsed));
  await firstApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((candidate) => !candidate.getURL().includes("settings"))?.setContentSize(1366, 768));
  await page.setViewportSize({ width: 1366, height: 768 });

  // Exercise toolbar controls against real native shells.
  const beforeRight = await workspaceSurfaces(page, defaultWorkspaceId);
  check("split-right and split-down controls are visible", await page.getByRole("button", { name: "Split right", exact: true }).isVisible() && await page.getByRole("button", { name: "Split down", exact: true }).isVisible());
  const splitRight = page.getByRole("button", { name: "Split right", exact: true });
  await splitRight.focus();
  check("Split right is keyboard focusable", await splitRight.evaluate((button) => document.activeElement === button));
  await page.keyboard.press("Enter");
  const rightIds = await waitFor(async () => {
    const ids = await workspaceSurfaces(page, defaultWorkspaceId);
    return ids.length === beforeRight.length + 1 ? ids : undefined;
  });
  const rightId = rightIds?.find((id) => !beforeRight.includes(id));
  const rightPid = rightId ? await waitFor(async () => (await pidOf(page, rightId)) || undefined, 20_000) : undefined;
  check("Split right creates an independent real PTY", Boolean(rightId && rightPid && !defaultSurfaceIds.includes(rightId)));
  const rightGeometry = rightId ? await rectOf(page, rightId) : null;
  const anchorGeometry = rightId ? await rectOf(page, beforeRight.at(-1)) : null;
  check("Split right places the new pane to the right", Boolean(rightGeometry && anchorGeometry && rightGeometry.x > anchorGeometry.x));

  const beforeDown = await workspaceSurfaces(page, defaultWorkspaceId);
  await page.getByRole("button", { name: "Split down", exact: true }).click();
  const downIds = await waitFor(async () => {
    const ids = await workspaceSurfaces(page, defaultWorkspaceId);
    return ids.length === beforeDown.length + 1 ? ids : undefined;
  });
  const downId = downIds?.find((id) => !beforeDown.includes(id));
  const downPid = downId ? await waitFor(async () => (await pidOf(page, downId)) || undefined, 20_000) : undefined;
  const downGeometry = downId ? await rectOf(page, downId) : null;
  const downAnchor = rightId ? await rectOf(page, rightId) : null;
  check("Split down creates an independent real PTY below", Boolean(downId && downPid && downGeometry && downAnchor && downGeometry.y > downAnchor.y), `id=${downId} pid=${downPid} rect=${JSON.stringify(downGeometry)} anchor=${JSON.stringify(downAnchor)}`);

  if (downId && downPid) {
    const pane = page.locator(`.terminal-pane[data-surface-id="${downId}"]`);
    const maximize = pane.getByRole("button", { name: /^Maximize / });
    await maximize.click();
    const maximizedRect = await rectOf(page, downId);
    check("pane Maximize keeps its PTY and expands the pane", (await pidOf(page, downId)) === downPid && maximizedRect?.width > (downGeometry?.width ?? Infinity));
    await pane.getByRole("button", { name: "Restore all panes", exact: true }).click();
    check("pane Restore returns the same PTY", (await pidOf(page, downId)) === downPid);
  }

  const markerA = `DIANA-PANE-A-${process.pid}`;
  const markerB = `DIANA-PANE-B-${process.pid}`;
  for (const [id, marker] of [[defaultSurfaceIds[0], markerA], [rightId, markerB]]) {
    await page.locator(`.terminal-pane[data-surface-id="${id}"] .xterm`).click();
    await page.keyboard.type(`Write-Output "${marker}"`, { delay: 5 });
    await page.keyboard.press("Enter");
  }
  check("separate shells accept independent input", Boolean(await waitFor(async () => {
    const [a, b] = await Promise.all([serialize(page, defaultSurfaceIds[0]), serialize(page, rightId)]);
    return a?.includes(markerA) && b?.includes(markerB) ? true : undefined;
  }, 10_000)));

  // Create a normal project through the UI, then switch away and back without
  // restarting its existing shell processes.
  await page.getByRole("button", { name: "New project", exact: true }).click();
  const projectName = page.locator('[aria-label="Project name"]');
  const projectDirectory = page.locator('[aria-label="Project directory"]');
  const createProject = page.getByRole("button", { name: "Create project", exact: true });
  await createProject.click();
  check("project dialog rejects a missing required name", await page.getByRole("alert").isVisible());
  await projectName.fill("DIANA E2E Secondary");
  await projectDirectory.fill(join(tmpdir(), `${runPrefix}missing`));
  await createProject.click();
  await page.getByRole("alert").waitFor({ state: "visible" });
  check("project dialog reports an invalid directory and stays open", await page.getByRole("alert").isVisible() && await page.getByRole("dialog").isVisible());
  await projectDirectory.fill(projectDir);
  await createProject.click();
  const secondary = await waitFor(async () => {
    const value = await layout(page);
    const ws = value.workspaces.find((workspace) => workspace.id === value.activeWorkspaceId);
    const ids = ws ? await workspaceSurfaces(page, ws.id) : [];
    const pid = ids[0] ? await pidOf(page, ids[0]) : null;
    return ws && ws.id !== defaultWorkspaceId && ids.length > 0 && pid ? { id: ws.id, ids } : undefined;
  }, 20_000);
  check("Create project opens a project with a real terminal", Boolean(secondary));
  const secondaryPids = secondary ? await Promise.all(secondary.ids.map(pidOf.bind(null, page))) : [];
  const initialPids = await Promise.all(defaultSurfaceIds.map(pidOf.bind(null, page)));
  await page.locator(`.sidebar-row[data-workspace-id="${defaultWorkspaceId}"] .project-select`).click();
  await waitFor(async () => (await layout(page)).activeWorkspaceId === defaultWorkspaceId ? true : undefined);
  check("switching project retains the original terminal PIDs", JSON.stringify(await Promise.all(defaultSurfaceIds.map(pidOf.bind(null, page)))) === JSON.stringify(initialPids));
  if (secondary) {
    await page.locator(`.sidebar-row[data-workspace-id="${secondary.id}"] .project-select`).click();
    await waitFor(async () => (await layout(page)).activeWorkspaceId === secondary.id ? true : undefined);
    check("switching back retains the other project PID", JSON.stringify(await Promise.all(secondary.ids.map(pidOf.bind(null, page)))) === JSON.stringify(secondaryPids));
  }

  // Reference layout creates four plain shells; the agent picker is never
  // opened and Start agent is never clicked.
  await page.getByRole("button", { name: "4-pane layout", exact: true }).click();
  const reference = await waitFor(async () => {
    const value = await layout(page);
    if (value.workspaces.length < 3) return undefined;
    const ws = value.workspaces.find((workspace) => workspace.id === value.activeWorkspaceId);
    if (!ws || ws.id === defaultWorkspaceId || ws.id === secondary?.id) return undefined;
    const ids = await workspaceSurfaces(page, ws.id);
    const pids = await Promise.all(ids.map(pidOf.bind(null, page)));
    return ids.length === 4 && pids.every(Boolean) ? { id: ws.id, ids } : undefined;
  }, 30_000);
  check("4-pane layout creates a new project with four real terminals", Boolean(reference));
  check("reference-layout agents remain not started", await page.getByText("ยังไม่เริ่ม", { exact: true }).count() >= 4);
  const afterReferenceNames = await descendantProcessNames(appPid);
  check("reference layout starts no Claude or Hermes agent process", !afterReferenceNames.some((name) => /claude|hermes/i.test(name)), afterReferenceNames.join(", "));

  // Exercise account metadata and live terminal preferences through real UI/IPC.
  await page.getByRole("button", { name: "Add account", exact: true }).click();
  await page.getByRole("textbox", { name: "Account name", exact: true }).fill("Claude acceptance profile");
  await page.getByRole("textbox", { name: "Profile directory", exact: true }).fill("relative-path");
  await page.getByRole("button", { name: "Save account profile", exact: true }).click();
  check("account form rejects relative directories", await page.getByRole("alert").isVisible());
  await page.getByRole("textbox", { name: "Profile directory", exact: true }).fill(projectDir);
  await page.getByRole("button", { name: "Save account profile", exact: true }).click();
  await page.getByRole("dialog").getByRole("status").waitFor();
  await page.screenshot({ path: join(screenshotDir, "10-accounts-desktop.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: join(screenshotDir, "11-accounts-phone.png") });
  check("phone account dialog fits the viewport", await page.getByRole("dialog").evaluate((dialog) => {
    const box = dialog.getBoundingClientRect();
    return box.x >= 0 && box.right <= innerWidth && box.y >= 0 && box.bottom <= innerHeight;
  }));
  await page.setViewportSize({ width: 1366, height: 768 });
  check("account form saves only name and directory metadata", await page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem("diana.profiles.v1"));
    const profile = saved.find((item) => item.name === "Claude acceptance profile");
    return profile?.provider === "claude" && typeof profile.configDir === "string" &&
      Object.keys(profile).every((key) => ["id", "name", "provider", "configDir"].includes(key));
  }));
  const registeredAccounts = JSON.parse(readFileSync(join(userData, "accounts.json"), "utf8"));
  check("new UI account is registered for the background schedule", registeredAccounts.some(profile => profile.name === "Claude acceptance profile" && profile.configDir === projectDir));
  const helloPlan = await runDailyHello({ userData, dryRun: true });
  check("daily hello discovers the new account without restarting or editing the task", helloPlan.results.some(result => result.name === "Claude acceptance profile" && result.prompt === "say hello only" && result.status === "scheduled"));
  await page.getByRole("button", { name: "Close dialog", exact: true }).click();
  await page.getByRole("button", { name: "Add agent", exact: true }).click();
  check("saved account is available in the agent picker", await page.locator("#agent-profile option").filter({ hasText: "Claude acceptance profile" }).count() === 1);
  await page.keyboard.press("Escape");
  check("agent picker cancels without starting an agent", await page.getByRole("dialog").count() === 0);

  const settingsPids = await Promise.all((await surfaces(page)).map(pidOf.bind(null, page)));
  await page.getByTestId("open-settings").click();
  const settings = await waitFor(() => firstApp.windows().find((candidate) => candidate.url().includes("#settings")), 15_000);
  if (!settings) throw new Error("Settings button did not open Settings window");
  bindPageErrors(settings);
  await settings.getByTestId("settings-root").waitFor();
  await settings.locator('[data-settings-section="terminal"]').click();
  const fontSize = settings.getByTestId("terminal-font-size");
  await fontSize.fill("99");
  await fontSize.press("Tab");
  check("Settings rejects an invalid font size visibly", await settings.getByRole("alert").isVisible());
  await fontSize.fill("17");
  await fontSize.press("Tab");
  await settings.getByTestId("terminal-font-family").fill("Consolas");
  await settings.getByTestId("terminal-font-family").press("Tab");
  await settings.getByTestId("terminal-scrollback").fill("1500");
  await settings.getByTestId("terminal-scrollback").press("Tab");
  check("Settings applies font and scrollback to live xterm instances", Boolean(await waitFor(() => page.evaluate(() =>
    window.cwinmuxTest.surfaces().every((id) => {
      const value = window.cwinmuxTest.terminalOptions(id);
      return value?.fontSize === 17 && value?.fontFamily === "Consolas" && value?.scrollback === 1500;
    })), 10_000)));
  check("changing terminal preferences preserves every PTY PID", JSON.stringify(settingsPids) === JSON.stringify(await Promise.all((await surfaces(page)).map(pidOf.bind(null, page)))));
  check("Settings recovers from validation error and confirms save", await settings.getByRole("alert").count() === 0 && (await settings.getByTestId("settings-save-status").textContent()).includes("Saved"));
  await settings.screenshot({ path: join(screenshotDir, "08-settings-desktop.png") });
  await settings.setViewportSize({ width: 390, height: 844 });
  await settings.screenshot({ path: join(screenshotDir, "09-settings-phone.png") });
  check("phone Settings has no page overflow", await settings.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  check("phone Settings text is at least 15px", await settings.locator(".settings-row-hint").first().evaluate((element) => parseFloat(getComputedStyle(element).fontSize) >= 15));
  await settings.locator('[data-settings-section="accounts"]').click();
  check("Settings sees accounts from the main window", await settings.getByTestId("settings-custom-accounts").getByText("Claude acceptance profile", { exact: true }).isVisible());
  await settings.locator('[data-settings-section="about"]').click();
  check("About identifies the community fork", (await settings.locator("main").innerText()).includes("independent") && (await settings.locator("main").innerText()).includes("GPL"));
  await settings.close();
  await page.keyboard.press("Control+,");
  const reopened = await waitFor(() => firstApp.windows().find((candidate) => candidate.url().includes("#settings")), 10_000);
  check("Ctrl+, opens Settings", Boolean(reopened));
  await reopened?.close();

  await page.evaluate(() => window.cwinmuxTest.flushSession());
  await sleep(1_200);
  const pidsBeforeClose = await Promise.all((await surfaces(page)).map(pidOf.bind(null, page)));
  await firstApp.close();
  firstApp = undefined;

  const saved = await waitFor(() => existsSync(stateFile) ? true : undefined, 8_000);
  if (!saved) throw new Error(`Session snapshot missing: ${stateFile}`);
  const envelope = JSON.parse(readFileSync(stateFile, "utf8"));
  const resumeSurfaceId = defaultSurfaceIds[0];
  const resumeMarker = `DIANA-RESUME-SENTINEL-${process.pid}`;
  envelope.payload.surfaces[resumeSurfaceId] = {
    ...envelope.payload.surfaces[resumeSurfaceId],
    agentId: "claude",
    agentSessionId: `test-session-${process.pid}`,
    agentResumeCommand: `Write-Output "${resumeMarker}"`,
  };
  writeFileSync(stateFile, JSON.stringify(envelope));

  secondApp = await launch();
  page = await boot(secondApp);
  const restoredLayout = await waitFor(async () => {
    const value = await layout(page);
    const ids = await surfaces(page);
    const pids = await Promise.all(ids.map(pidOf.bind(null, page)));
    return value.workspaces.length >= 3 && value.workspaces.some((workspace) => workspace.id === defaultWorkspaceId) &&
      ids.length === pidsBeforeClose.length && pids.every(Boolean)
      ? value
      : undefined;
  }, 20_000);
  check("relaunch restores project layout", Boolean(restoredLayout));
  check("terminal preferences survive relaunch", Boolean(await waitFor(() => page.evaluate(() =>
    window.cwinmuxTest.surfaces().every((id) => window.cwinmuxTest.terminalOptions(id)?.fontSize === 17)), 10_000)));
  check("custom account metadata survives relaunch", await page.evaluate(() =>
    JSON.parse(localStorage.getItem("diana.profiles.v1")).some((profile) => profile.name === "Claude acceptance profile")));
  check("second Claude remains one separate persisted profile after relaunch", await page.evaluate(() =>
    JSON.parse(localStorage.getItem("diana.profiles.v1")).filter((profile) => profile.id === "claude-b-fixture").length === 1));
  check("persisted agent resume command is not autoexecuted", Boolean(await waitFor(async () => {
    const values = await Promise.all((await surfaces(page)).map((id) => serialize(page, id)));
    return values.every((value) => !value?.includes(resumeMarker)) ? true : undefined;
  }, 5_000)));
  const restoredPids = await Promise.all((await surfaces(page)).map(pidOf.bind(null, page)));
  check("restore respawns real shells with new PIDs", restoredPids.length >= 4 && restoredPids.every((pid) => pid && !pidsBeforeClose.includes(pid)));

  await secondApp.close();
  secondApp = undefined;
  check("app closes every PTY it spawned", pidsBeforeClose.concat(restoredPids).every((pid) => !pidAlive(pid)));
  check("renderer has no uncaught exceptions", pageErrors.length === 0, pageErrors.join(" | "));
  check("renderer console has no errors", consoleErrors.length === 0, consoleErrors.join(" | "));
} catch (error) {
  console.error(`FAIL: DIANA UI E2E crashed - ${error.stack || error}`);
  process.exitCode = 1;
} finally {
  await firstApp?.close().catch(() => {});
  await secondApp?.close().catch(() => {});
  if (basename(userData).startsWith(runPrefix)) rmSync(userData, { recursive: true, force: true });
  if (basename(projectDir).startsWith(runPrefix)) rmSync(projectDir, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok);
console.log(`DIANA UI E2E: ${results.length - failed.length}/${results.length} checks passed`);
console.log(`Screenshots: ${screenshotDir}`);
if (failed.length > 0) process.exitCode = 1;

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
