import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../../..');
const scratch = mkdtempSync(join(tmpdir(), 'cmux-profile-binding-'));
const firstDirectory = join(scratch, 'first-account');
const changedDirectory = join(scratch, 'changed-account');
for (const dir of [firstDirectory, changedDirectory]) mkdirSync(dir);
const accountFile = join(scratch, 'accounts.json');
const profile = { id: 'claude-default', name: 'Claude A', provider: 'claude', configDir: firstDirectory };
writeFileSync(accountFile, JSON.stringify([profile]));
const env = { ...process.env, CWINMUX_CONFIG_PATH: join(scratch, 'cmux.json'), CWINMUX_SOCKET_PATH: `\\\\.\\pipe\\binding-${process.pid}` };
delete env.ELECTRON_RUN_AS_NODE;
delete env.CLAUDE_CONFIG_DIR;
let app;
async function launch() {
  app = await electron.launch({ executablePath: process.env.DIANA_E2E_APP ?? join(repo, 'dist/cmux-studio-limits/win-unpacked/cmux Studio.exe'),
    args: [`--user-data-dir=${scratch}`], cwd: repo, env, timeout: 45000 });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.cwinmuxTest?.surfaces().length >= 4 && window.cwinmuxTest.surfaces().every(id => window.cwinmuxTest.pid(id)));
  await page.waitForTimeout(1000);
  return page;
}
async function checkManualShell(page, directory, marker) {
  const id = await page.evaluate(() => window.cwinmuxTest.surfaces()[1]);
  await page.locator(`[data-surface-id="${id}"] .xterm`).click();
  await page.keyboard.type(`if ($env:CLAUDE_CONFIG_DIR -eq '${directory.replaceAll("'", "''")}') { 'BINDING_OK_${marker}' } else { 'BINDING_WRONG_${marker}' }`);
  await page.keyboard.press('Enter');
  await page.waitForFunction(({ sid, suffix }) => window.cwinmuxTest.terminalLines(sid).some(line => ['BINDING_OK_' + suffix, 'BINDING_WRONG_' + suffix].includes(line.text.trim())),
    { sid: id, suffix: marker }, { timeout: 12000 });
  assert.ok(await page.evaluate(({ sid, text }) => window.cwinmuxTest.terminalLines(sid).some(line => line.text.trim() === text),
    { sid: id, text: `BINDING_OK_${marker}` }), `${marker}: existing reference shell did not receive the assigned account directory`);
  await page.evaluate(sid => {
    window.__bindingRaw = '';
    window.__bindingOff?.();
    window.__bindingOff = window.cwinmux.onData(event => { if (event.surfaceId === sid) window.__bindingRaw += event.data; });
  }, id);
  // A manual native CLI command in the existing pane, not a separately spawned test PTY.
  await page.keyboard.type('claude auth status'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => /"loggedIn"\s*:\s*false/.test(window.__bindingRaw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')), null, { timeout: 12000 });
  console.log(`PASS: ${marker} reference pane's manually typed Claude uses its assigned empty profile, not the logged-in default`);
}
try {
  let page = await launch();
  await checkManualShell(page, firstDirectory, 'initial');
  await page.evaluate(() => window.cwinmuxTest.flushSession());
  await page.waitForTimeout(1300);
  await app.close(); app = null;
  writeFileSync(accountFile, JSON.stringify([{ ...profile, configDir: changedDirectory }]));
  page = await launch();
  await checkManualShell(page, changedDirectory, 'restored');
  const registry = JSON.parse(readFileSync(accountFile, 'utf8'));
  assert.equal(registry.find(value => value.id === profile.id).configDir, changedDirectory);
  const pids = await page.evaluate(() => window.cwinmuxTest.surfaces().map(id => window.cwinmuxTest.pid(id)));
  assert.equal(new Set(pids).size, pids.length);
  console.log('PASS: restored pane resolves the current profile assignment; existing independent PTYs remain intact');
} catch (error) {
  const page = app ? await app.firstWindow().catch(() => null) : null;
  if (page) console.log('BINDING FIXTURE OUTPUT ' + JSON.stringify(await page.evaluate(() => window.__bindingRaw?.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(-4000) ?? '').catch(() => 'unavailable')));
  throw error;
} finally {
  await app?.close();
  rmSync(scratch, { recursive: true, force: true });
}
