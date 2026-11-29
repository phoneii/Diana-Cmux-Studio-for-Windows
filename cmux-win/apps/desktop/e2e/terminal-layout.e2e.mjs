// Real GPU/ConPTY coverage: Thai ink bounds, fit geometry, typed input and resize.
import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

const repo = resolve(import.meta.dirname, '../../..');
const scale = process.env.CMUX_E2E_SCALE ?? '1';
const scratch = mkdtempSync(join(tmpdir(), 'cmux-terminal-layout-'));
const shots = join(repo, '.ai-work', 'terminal-overlap');
mkdirSync(shots, { recursive: true });
const env = { ...process.env, CWINMUX_CONFIG_PATH: join(scratch, 'cmux.json'), CWINMUX_SOCKET_PATH: `\\\\.\\pipe\\terminal-layout-${process.pid}`, CWINMUX_SHELL_INTEGRATION: '1', CMUX_SHELL_INTEGRATION: '1' };
delete env.ELECTRON_RUN_AS_NODE;
let app;
async function ready(page, marker) {
  await page.waitForFunction((text) => {
    const stream = window.__layoutRaw;
    return stream.includes(text) && /\x1b\]133;B(?:\x07|\x1b\\)/.test(stream.slice(stream.lastIndexOf(text) + text.length));
  }, marker, { timeout: 10000 });
}
async function output(page, id, marker) {
  await page.waitForFunction(({ sid, text }) => window.cwinmuxTest.terminalLines(sid).some((line) => line.text.trim() === text), { sid: id, text: marker }, { timeout: 20000 });
  await ready(page, marker);
}
async function geometry(page, id, stage) {
  await page.waitForTimeout(200);
  const value = await page.evaluate((sid) => {
    const options = window.cwinmuxTest.terminalOptions(sid);
    const host = document.querySelector(`[data-surface-id="${sid}"] .terminal-host`);
    const term = host.querySelector('.xterm');
    const rect = term.getBoundingClientRect();
    const css = getComputedStyle(term);
    const screen = host.querySelector('.xterm-screen').getBoundingClientRect();
    const viewport = host.querySelector('.xterm-viewport');
    const scrollbar = viewport ? viewport.offsetWidth - viewport.clientWidth : 14;
    const context = document.createElement('canvas').getContext('2d');
    context.font = `${options.fontSize}px ${options.fontFamily}`;
    const ink = context.measureText('ปี่ กิ๊ง กุ้ง ญู ฎู');
    return { cols: options.cols, rows: options.rows, cellHeight: screen.height / options.rows,
      inkHeight: ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent,
      availableWidth: rect.width - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) - scrollbar,
      availableHeight: rect.height - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom),
      screenWidth: screen.width, screenHeight: screen.height, dpr: devicePixelRatio,
      canvases: host.querySelectorAll('canvas').length };
  }, id);
  assert.ok(value.screenHeight <= value.availableHeight + 0.75, `${stage}: terminal rows exceed the available height: ${JSON.stringify(value)}`);
  assert.ok(value.screenWidth <= value.availableWidth + 1, `${stage}: terminal columns exceed the available width: ${JSON.stringify(value)}`);
  assert.ok(value.inkHeight <= value.cellHeight + 0.25, `${stage}: Thai glyphs exceed the row: ${JSON.stringify(value)}`);
  console.log(`PASS: ${stage} fits its box and Thai glyphs (${JSON.stringify(value)})`);
  return value;
}
async function writeAndCheck(page, id, stage) {
  const done = `LAYOUT_DONE_${stage}`;
  const pane = page.locator(`[data-surface-id="${id}"]`);
  await pane.locator('.xterm').click();
  await page.keyboard.type(`1..12 | ForEach-Object { 'ROW_{0:D2}|ปี่ กิ๊ง กุ้ง ญู ฎู|ABC xyz 0123456789' -f $_ }; '${done}'`, { delay: 2 });
  await page.keyboard.press('Enter');
  await output(page, id, done);
  const lines = await page.evaluate((sid) => {
    const result = [];
    for (const line of window.cwinmuxTest.terminalLines(sid)) {
      if (line.wrapped && result.length) result[result.length - 1] += line.text;
      else result.push(line.text);
    }
    return result;
  }, id);
  const end = lines.findLastIndex((line) => line.trim() === done);
  const expected = Array.from({ length: 12 }, (_, index) => `ROW_${String(index + 1).padStart(2, '0')}|ปี่ กิ๊ง กุ้ง ญู ฎู|ABC xyz 0123456789`);
  assert.deepEqual(lines.slice(end - 12, end), expected, `${stage}: the latest output lines were overwritten or split incorrectly`);
  const value = await geometry(page, id, stage);
  const size = `PTY_${stage}=`;
  await page.evaluate(({ sid, prefix }) => window.cwinmux.write(sid, `Write-Output ('${prefix}' + [Console]::WindowWidth + 'x' + [Console]::WindowHeight)\r`), { sid: id, prefix: size });
  await output(page, id, `${size}${value.cols}x${value.rows}`);
  console.log(`PASS: ${stage} typed Thai/ASCII output remains intact and PTY geometry matches xterm`);
}
try {
  app = await electron.launch({ executablePath: process.env.DIANA_E2E_APP ?? join(repo, 'dist/cmux-studio-limits/win-unpacked/cmux Studio.exe'),
    args: [...(process.env.CMUX_E2E_DEV === '1' ? [join(repo, 'apps/desktop')] : []), `--user-data-dir=${scratch}`, `--force-device-scale-factor=${scale}`], cwd: repo, env, timeout: 45000 });
  const page = await app.firstWindow();
  await page.waitForFunction(() => window.cwinmuxTest?.surfaces().length >= 4);
  await page.evaluate((cwd) => window.cwinmuxTest.newWorkspaceAt(cwd), repo);
  const id = await page.evaluate(() => window.cwinmuxTest.focusedSurface());
  await page.waitForFunction((sid) => window.cwinmuxTest.pid(sid), id);
  await page.evaluate((sid) => { window.__layoutRaw=''; window.cwinmux.onData((event) => { if(event.surfaceId===sid) window.__layoutRaw=(window.__layoutRaw+event.data).slice(-200000); }); }, id);
  const originalPid = await page.evaluate((sid) => window.cwinmuxTest.pid(sid), id);
  const historyMarker = `LAYOUT_HISTORY_${process.pid}`;
  await page.evaluate(({sid,pid}) => window.cwinmux.write(sid, `Set-PSReadLineOption -HistorySaveStyle SaveNothing; Write-Output ('LAYOUT_' + 'HISTORY_' + '${pid}')\r`), {sid:id,pid:process.pid});
  await output(page, id, historyMarker);
  // Run geometry before the new hook is used: the previous build fails here.
  await geometry(page, id, 'initial');
  await writeAndCheck(page, id, 'default13');
  await page.getByRole('button', { name: 'Split right', exact: true }).click();
  await writeAndCheck(page, id, 'split');
  const divider = page.locator('.workspace-view.active .split-divider.horizontal').first();
  const box = await divider.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + 100, box.y + box.height / 2, { steps: 12 }); await page.mouse.up();
  await writeAndCheck(page, id, 'drag');
  const pane = page.locator(`[data-surface-id="${id}"]`);
  await pane.getByRole('button', { name: /^Maximize / }).click();
  await writeAndCheck(page, id, 'maximized');
  await pane.getByRole('button', { name: 'Restore all panes', exact: true }).click();
  await writeAndCheck(page, id, 'restored');
  for (const fontSize of [17, 24, 13]) {
    await page.evaluate((value) => window.cwinmux.setConfig(['terminal', 'fontSize'], value), fontSize);
    await page.waitForFunction(({ sid, size }) => window.cwinmuxTest.terminalOptions(sid).fontSize === size, { sid: id, size: fontSize });
    await page.waitForTimeout(150);
    const buffer = await page.evaluate((sid) => window.cwinmuxTest.terminalBufferState(sid),id);
    assert.ok(buffer.length >= buffer.baseY + buffer.rows, 'resized viewport exceeds its backing buffer');
    assert.ok(buffer.length > buffer.baseY + buffer.cursorY, 'resized cursor row is missing');
    await writeAndCheck(page, id, `font${fontSize}`);
  }
  const commandCount = () => page.evaluate(() => (window.__layoutRaw.match(/\x1b\]133;C(?:\x07|\x1b\\)/g) ?? []).length);
  await pane.locator('.xterm').click();
  const beforeIncomplete = await commandCount();
  await page.keyboard.type('if ($true) {'); await page.keyboard.press('Enter');
  await page.waitForFunction((sid) => window.cwinmuxTest.terminalLines(sid).some((line) => line.text.trim() === '>>'), id);
  assert.equal(await commandCount(), beforeIncomplete, 'incomplete input must remain an editable continuation');
  await page.keyboard.type("Write-Output 'MULTILINE_INTACT'"); await page.keyboard.press('Enter');
  await page.waitForTimeout(100);
  assert.equal(await commandCount(), beforeIncomplete, 'incomplete multiline body must not clear or submit');
  await page.keyboard.type('}'); await page.keyboard.press('Enter');
  await output(page, id, 'MULTILINE_INTACT');
  assert.equal(await commandCount(), beforeIncomplete + 1, 'multiline command must execute exactly once');
  console.log('PASS: incomplete multiline input stays editable and executes once after completion');

  await page.keyboard.type('$global:__layout_prompt = $global:__cwinmux_prev_prompt; $global:__cwinmux_prev_prompt = { "CUSTOM_TOP`nCUSTOM> " }; "CUSTOM_READY"');
  await page.keyboard.press('Enter'); await output(page, id, 'CUSTOM_READY');
  await page.keyboard.type("Write-Output 'CUSTOM_PROMPT_INTACT'"); await page.keyboard.press('Enter');
  await output(page, id, 'CUSTOM_PROMPT_INTACT');
  assert.ok(await page.evaluate((sid) => window.cwinmuxTest.terminalLines(sid).some((line) => line.text.trim() === 'CUSTOM_TOP'), id));
  await page.keyboard.type('$global:__cwinmux_prev_prompt = $global:__layout_prompt; "PROMPT_RESTORED"');
  await page.keyboard.press('Enter'); await output(page, id, 'PROMPT_RESTORED');
  console.log('PASS: multiline custom prompt and prior command output are preserved');
  assert.ok((await page.evaluate((sid) => window.cwinmuxTest.serialize(sid), id)).includes(historyMarker), 'earlier history output must survive resize and input cleanup');

  await page.keyboard.press('Control+f');
  await pane.getByPlaceholder('Find', { exact: true }).fill('CUSTOM_PROMPT_INTACT');
  await page.keyboard.press('Enter'); await page.keyboard.press('Escape');
  assert.equal(await pane.getByTestId('find-bar').count(), 0);
  console.log('PASS: native terminal find opens, searches and closes');
  const activeWorkspace = await page.evaluate(() => window.cwinmuxTest.layout().activeWorkspaceId);
  const beforeHidden = await page.evaluate((sid) => window.cwinmuxTest.terminalOptions(sid), id);
  await page.evaluate((cwd) => window.cwinmuxTest.newWorkspaceAt(cwd), repo);
  await page.waitForTimeout(200);
  const hidden = await page.evaluate((sid) => window.cwinmuxTest.terminalOptions(sid), id);
  assert.equal(hidden.cols, beforeHidden.cols); assert.equal(hidden.rows, beforeHidden.rows);
  await page.locator(`.sidebar-row[data-workspace-id="${activeWorkspace}"] .project-select`).click();
  await writeAndCheck(page, id, 'switchback');
  console.log('PASS: hidden workspace keeps its PTY dimensions and restores cleanly');
  assert.equal(await page.evaluate((sid) => window.cwinmuxTest.pid(sid), id), originalPid);
  await page.screenshot({ path: join(shots, `verified-scale-${scale}.png`) });
  console.log(`PASS: display scale ${scale}; every resize and font change preserved the original PTY`);
} catch (error) {
  const page = app ? await app.firstWindow().catch(() => null) : null;
  if (page) {
    await page.screenshot({ path: join(shots, `failure-scale-${scale}.png`) }).catch(() => {});
    console.log('FAILURE BUFFER ' + JSON.stringify(await page.evaluate(() => window.cwinmuxTest.terminalLines(window.cwinmuxTest.workspaceSurfaces(window.cwinmuxTest.layout().activeWorkspaceId)[0]).slice(-35)).catch(() => [])));
    console.log('PROMPT MARKS ' + await page.evaluate(() => (window.__layoutRaw?.match(/\x1b\]133;B/g) ?? []).length).catch(() => 0));
    writeFileSync(join(shots,'failure-vt.json'),JSON.stringify(await page.evaluate(() => window.__layoutRaw ?? ''),null,2));
  }
  throw error;
} finally {
  await app?.close();
  rmSync(scratch, { recursive: true, force: true });
}
