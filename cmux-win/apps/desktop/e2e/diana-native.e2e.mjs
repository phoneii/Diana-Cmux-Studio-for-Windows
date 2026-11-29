// Start installed native CLIs through the actual UI, without accepting trust or sending a prompt.
import assert from "node:assert/strict";
import { _electron as electron } from "playwright";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const scratch = mkdtempSync(join(tmpdir(), "diana-native-"));
const project = join(scratch, "project");
mkdirSync(project);
const shots = join(repo, ".ai-work", "cmux-studio-ui-20261125");
mkdirSync(shots, { recursive: true });
const env = { ...process.env, CWINMUX_SOCKET_PATH: `\\\\.\\pipe\\diana-native-${process.pid}`, CWINMUX_CONFIG_PATH: join(scratch, "cmux.json") };
delete env.ELECTRON_RUN_AS_NODE;
let app;
async function waitFor(fn, timeout = 40_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await new Promise((resolveWait) => setTimeout(resolveWait, 200));
  }
  throw new Error("Native terminal acceptance timed out");
}
try {
  app = await electron.launch({ executablePath: process.env.DIANA_E2E_APP ?? join(repo, "dist/cmux-studio-limits/win-unpacked/cmux Studio.exe"), args: [`--user-data-dir=${join(scratch, "userdata")}`], cwd: project, env, timeout: 45_000 });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.cwinmuxTest?.surfaces().length === 4);
  const ids = await page.evaluate(() => window.cwinmuxTest.surfaces());
  await waitFor(() => page.evaluate(() => window.cwinmuxTest.surfaces().every((id) => window.cwinmuxTest.pid(id))));
  const shell = ids[1];
  await page.locator(`.terminal-pane[data-surface-id="${shell}"] .xterm`).click();
  await page.keyboard.type('Write-Output ("COLOR_ENV=" + $env:NO_COLOR + "|" + $env:TERM)');
  await page.keyboard.press("Enter");
  await waitFor(() => page.evaluate((id) => window.cwinmuxTest.serialize(id)?.includes("COLOR_ENV=|xterm-256color"), shell));
  console.log("PASS: real PTY has colors enabled, even when parent has NO_COLOR=1");

  // Account environment applies only to this throwaway test shell.
  const accountDir = join(scratch, "codex-account");
  mkdirSync(accountDir);
  const account = await page.evaluate(async ({ directory, cwd }) => {
    const id = "surface:profile-check";
    let text = "";
    const off = window.cwinmux.onData((event) => { if (event.surfaceId === id) text += event.data; });
    await window.cwinmux.spawn({ surfaceId: id, shell: "powershell", cols: 80, rows: 20, cwd, profile: { id: "test", name: "test", provider: "codex", configDir: directory } });
    await new Promise((resolveWait) => setTimeout(resolveWait, 1_000));
    window.cwinmux.write(id, 'Write-Output ("PROFILE_ENV=" + $env:CODEX_HOME)\r');
    const deadline = Date.now() + 10_000;
    while (!text.includes("PROFILE_ENV=" + directory) && Date.now() < deadline) await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    const ok = text.includes("PROFILE_ENV=" + directory);
    off();
    window.cwinmux.kill(id);
    return ok;
  }, { directory: accountDir, cwd: project });
  assert.equal(account, true);
  console.log("PASS: custom account environment reaches its native PTY");

  const historyMarker = `NATIVE_HISTORY_${process.pid}`;
  await page.evaluate(({ id, pid }) => window.cwinmux.write(id, `Write-Output ('NATIVE_' + 'HISTORY_' + '${pid}'); 1..40 | ForEach-Object { 'HISTORY_PADDING_' + $_ }\r`), { id: shell, pid: process.pid });
  await waitFor(() => page.evaluate((id) => window.cwinmuxTest.terminalLines(id).some((line) => line.text.trim() === 'HISTORY_PADDING_40'), shell));

  for (const [index, name, marker] of [[1, "Claude A", /Quick safety check|Accessing workspace|Yes, I trust|Welcome to Claude|Claude Code v/], [2, "Codex A", /OpenAI Codex.*\(v|Ask Codex to do anything|Do you trust the contents/], [0, "Hermes", /Hermes Agent v|Available Tools|Personal AI workspace/]]) {
    const visibleMarker = new RegExp(marker.source.replaceAll(" ", "\\s*"), "i");
    await page.evaluate((id) => {
      window.__dianaNativeOff?.();
      window.__dianaNativeOutput = "";
      window.__dianaNativeOff = window.cwinmux.onData((event) => {
        if (event.surfaceId === id) window.__dianaNativeOutput = (window.__dianaNativeOutput + event.data).slice(-200_000);
      });
    }, ids[index]);
    await page.getByRole("button", { name: `Start ${name}`, exact: true }).click();
    const keptHistory = await page.evaluate(({ id, marker, check }) => {
      // Inspect synchronously before any native CLI output can arrive.
      [...document.querySelectorAll('dialog button')].find((button) => button.textContent.trim() === 'เริ่ม agent').click();
      return !check || window.cwinmuxTest.serialize(id).includes(marker);
    }, { id: ids[index], marker: historyMarker, check: index === 1 });
    assert.equal(keptHistory, true, 'Starting an agent must not clear only the frontend buffer');
    await waitFor(async () => {
      const buffer = await page.evaluate(() => window.__dianaNativeOutput);
      // SerializeAddon optimizes spaces into cursor moves; observe real output instead.
      const plain = (buffer ?? "").replace(/\x1b\[\d*C/g, " ").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
      if (/configuration file not found|ModuleNotFoundError|not recognized as|Traceback/.test(plain)) throw new Error(`${name} failed to start; inspect the captured native screenshot`);
      return visibleMarker.test(plain);
    }, 60_000);
    console.log(`PASS: ${name} opens its successful native TUI after an explicit click`);
  }
  await page.screenshot({ path: join(shots, "07-native-agent-terminals.png") });
  await app.close();
  app = null;
  console.log("PASS: native-agent acceptance completed without a model prompt or trust acceptance");
} catch (error) {
  const page = app ? await app.firstWindow().catch(() => null) : null;
  await page?.screenshot({ path: join(shots, "native-failure.png") }).catch(() => {});
  throw error;
} finally {
  await app?.close().catch(() => {});
  rmSync(scratch, { recursive: true, force: true });
}
