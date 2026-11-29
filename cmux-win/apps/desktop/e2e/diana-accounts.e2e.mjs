// Verify the owner's two native logins through read-only auth status, never a model prompt.
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '../../..');
const scratch = mkdtempSync(join(tmpdir(), 'cmux-accounts-'));
const shots = join(repo, '.ai-work', 'cmux-studio-accounts-20261125');
mkdirSync(shots, { recursive: true });
const registered = JSON.parse(readFileSync(join(process.env.APPDATA, 'DIANA', 'accounts.json'), 'utf8'));
writeFileSync(join(scratch, 'accounts.json'), JSON.stringify(registered));
const env = { ...process.env, CWINMUX_CONFIG_PATH: join(scratch, 'cmux.json'), CWINMUX_SOCKET_PATH: `\\\\.\\pipe\\cmux-accounts-${process.pid}` };
delete env.ELECTRON_RUN_AS_NODE;
let app;
try {
  app = await electron.launch({
    executablePath: process.env.DIANA_E2E_APP ?? join(repo, 'dist/cmux-studio-limits/win-unpacked/cmux Studio.exe'),
    args: [`--user-data-dir=${scratch}`], cwd: repo, env, timeout: 45000,
  });
  const page = await app.firstWindow();
  await page.waitForSelector('.diana-accounts[aria-busy="false"]', { timeout: 25000 });
  for (const [id, name, email] of [
    ['claude-default', 'Claude A', process.env.CMUX_ACCOUNT_A_EMAIL],
    ['claude-b', 'Claude B', process.env.CMUX_ACCOUNT_B_EMAIL],
  ]) {
    assert.ok(email, 'Set CMUX_ACCOUNT_A_EMAIL and CMUX_ACCOUNT_B_EMAIL to the expected native login identities');
    const profile = registered.find((value) => value.id === id);
    assert.ok(profile);
    const usage = await page.evaluate((value) => window.cwinmux.getDianaUsage(value), profile);
    assert.equal(usage.account?.email, email);
    assert.equal(usage.status, 'available');
    for (const label of ['5H', '7D']) assert.equal(typeof usage.windows.find(window => window.label === label)?.usedPercent, 'number');
    const row = page.locator('.diana-account-row').filter({ has: page.locator('.account-name strong', { hasText: name }) });
    await row.locator('.usage-identity').filter({ hasText: email }).waitFor();
    assert.equal(await row.count(), 1);
    for (const label of ['5H', '7D']) {
      const bar = row.getByRole('progressbar', { name: `${name} ${label} used`, exact: true });
      await bar.waitFor();
      const percentage = Number(await bar.getAttribute('aria-valuenow'));
      assert.ok(Number.isFinite(percentage) && percentage >= 0 && percentage <= 100);
    }
    const details = row.locator('summary');
    await details.click();
    assert.equal(await row.getByText('Claude Code /usage', { exact: true }).isVisible(), true);
    for (const label of ['5H', '7D']) assert.equal(await row.locator('.usage-source').filter({ hasText: new RegExp(`^${label} รีเซ็ต`) }).isVisible(), true);
    await details.click();
    console.log(JSON.stringify({ profile: name, identity: usage.account.email, windows: usage.windows }));

    const actual = await page.evaluate(async ({ value, cwd }) => {
      const existing = value.id === 'claude-default' ? window.cwinmuxTest.surfaces()[1] : null;
      const surfaceId = existing ?? `surface:account-check-${value.id}`;
      let output = '';
      const off = window.cwinmux.onData((event) => { if (event.surfaceId === surfaceId) output = (output + event.data).slice(-65536); });
      try {
        if (!existing) await window.cwinmux.spawn({ surfaceId, shell: 'powershell', cwd, cols: 120, rows: 30, profile: value });
        const expectedDirectory = (value.configDir ?? '').replaceAll("'", "''");
        window.cwinmux.write(surfaceId, `Write-Output ('PROFILE_' + 'BINDING=' + ([string]$env:CLAUDE_CONFIG_DIR -eq '${expectedDirectory}')); claude auth status\r`);
        const deadline = Date.now() + 15000;
        while (!output.includes('"email"') && Date.now() < deadline) await new Promise((done) => setTimeout(done, 100));
        const plain = output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
        return { email: plain.match(/"email"\s*:\s*"([^"\r\n]+)"/)?.[1] ?? null, bound: plain.includes('PROFILE_BINDING=True') };
      } finally { off(); if (!existing) window.cwinmux.kill(surfaceId); }
    }, { value: profile, cwd: repo });
    assert.equal(actual.bound, true, `${name}: actual PowerShell must carry the selected account directory`);
    assert.equal(actual.email, email);
    console.log(`PASS: ${name} identity matches its native PTY login and actual shell environment${id === 'claude-default' ? ' in the existing reference pane' : ''}`);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.screenshot({ path: join(shots, 'accounts-desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  const sidebar = page.locator('[data-testid="sidebar"]');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Toggle sidebar', exact: true }).click();
  await page.waitForSelector('.diana-accounts[aria-busy="false"]', { timeout: 20000 });
  await page.screenshot({ path: join(shots, 'accounts-phone.png') });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log('PASS: both real accounts are visible as separate rows; narrow screen has no page overflow');
} finally {
  await app?.close();
  rmSync(scratch, { recursive: true, force: true });
}
