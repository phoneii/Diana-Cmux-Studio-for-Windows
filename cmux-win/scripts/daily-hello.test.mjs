import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { PROMPT, accountKey, bangkokTime, childEnvironment, helloArguments, readAccounts, runCommand, runDailyHello, sendHello } from './daily-hello.mjs';

const atFive = new Date('2026-11-26T22:00:00.000Z');
const completed = { status: 'completed', exitCode: 0, reply: 'hello' };

function fixture(t) {
  const userData = mkdtempSync(join(tmpdir(), 'cmux-daily-hello-test-'));
  t.after(() => rmSync(userData, { recursive: true, force: true }));
  const save = profiles => writeFileSync(join(userData, 'accounts.json'), JSON.stringify(profiles));
  const profile = (id, provider = 'claude', configDir = join(userData, 'profiles', id)) => ({ id, name: id, provider, configDir });
  return { userData, save, profile };
}

test('05:00 Bangkok boundary follows UTC+7 and the Bangkok calendar date', () => {
  assert.deepEqual(bangkokTime(new Date('2026-11-26T20:59:59.999Z')), { date: '2026-11-27', hour: 3 });
  assert.deepEqual(bangkokTime(atFive), { date: '2026-11-27', hour: 5 });
  assert.deepEqual(bangkokTime(new Date('2026-11-26T17:00:00.000Z')), { date: '2026-11-27', hour: 0 });
});

test('headless provider arguments send only the exact hello prompt with restricted capabilities', () => {
  assert.equal(PROMPT, 'say hello only');
  for (const provider of ['claude', 'codex', 'hermes']) {
    const args = helloArguments(provider);
    assert.equal(args.filter(value => value === PROMPT).length, 1);
    assert.ok(!args.some(value => /bypassPermissions|dangerously|yolo/.test(value)));
  }
  const claude = helloArguments('claude');
  assert.equal(claude[claude.indexOf('--tools') + 1], '');
  assert.ok(claude.includes('--strict-mcp-config'));
  assert.ok(claude.includes('--no-session-persistence'));
  assert.equal(JSON.parse(claude[claude.indexOf('--settings') + 1]).disableAllHooks, true);
  const codex = helloArguments('codex');
  assert.equal(codex[codex.indexOf('--sandbox') + 1], 'read-only');
  assert.equal(codex[codex.indexOf('--disable') + 1], 'shell_tool');
  assert.ok(codex.includes('--ephemeral') && codex.includes('--ignore-user-config'));
  const hermes = helloArguments('hermes');
  assert.ok(hermes.includes('--toolsets='));
  assert.equal(hermes[hermes.indexOf('--format') + 1], 'stream-json');
  assert.ok(hermes.includes('--ignore-rules'));
  assert.ok(!hermes.includes('--run-budget'), 'the stream-json gateway rejects the general CLI run-budget option before inference');
  assert.ok(!hermes.includes('--safe-mode'), 'the scheduler must retain native Hermes model routing');
  assert.throws(() => helloArguments('unsupported'));
});

test('profile environment is child-only and removes parent terminal/session bindings', t => {
  const { profile } = fixture(t);
  const overrides = { CMUX_DAILY_HELLO_TEST: 'parent', CWINMUX_DAILY_HELLO_TEST: 'parent', CLAUDECODE: 'parent', CODEX_THREAD_ID: 'parent', ELECTRON_RUN_AS_NODE: 'parent' };
  const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, overrides);
    const native = childEnvironment(profile('native', 'claude', null));
    assert.equal(native.CLAUDE_CONFIG_DIR, process.env.CLAUDE_CONFIG_DIR);
    const custom = profile('company');
    const env = childEnvironment(custom);
    assert.equal(env.CLAUDE_CONFIG_DIR, custom.configDir);
    assert.equal(env.PATH, process.env.PATH);
    for (const key of Object.keys(overrides)) {
      assert.equal(env[key], undefined);
      assert.equal(process.env[key], 'parent');
    }
    assert.notEqual(process.env.CLAUDE_CONFIG_DIR, custom.configDir);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('account identity deduplicates aliases and normalized directories while separating providers and A/B', t => {
  const { profile } = fixture(t);
  const a = profile('company');
  const alias = { ...a, id: 'alias', name: 'Alias', configDir: a.configDir.toUpperCase().replaceAll('\\', '/') + '/' };
  assert.equal(accountKey(a, {}), accountKey(alias, {}));
  assert.notEqual(accountKey(a, {}), accountKey(profile('personal'), {}));
  assert.notEqual(accountKey(a, {}), accountKey({ ...a, provider: 'codex' }, {}));
  assert.equal(accountKey({ ...a, configDir: null }, { CLAUDE_CONFIG_DIR: a.configDir }), accountKey(a, {}));
});

test('account registry validates untrusted records before any provider invocation', t => {
  const { userData, save, profile } = fixture(t);
  const valid = profile('valid');
  save([valid]);
  assert.deepEqual(readAccounts(userData), [valid]);
  for (const bad of [
    { ...valid, provider: 'constructor' },
    { ...valid, configDir: 'relative-profile' },
    { ...valid, configDir: valid.configDir + '\n' },
    { ...valid, id: '' },
    { ...valid, id: 'a'.repeat(101) },
  ]) {
    save([bad]);
    assert.throws(() => readAccounts(userData));
  }
  save(Array(257).fill(valid));
  assert.throws(() => readAccounts(userData));
});

test('daily discovery includes later-added accounts, sends once per unique account/day, and resumes next day', async t => {
  const { userData, save, profile } = fixture(t);
  const a = profile('company');
  const b = profile('personal', 'claude', null);
  const codex = profile('codex', 'codex');
  const hermes = profile('hermes', 'hermes');
  const alias = { ...a, id: 'company-alias', name: 'Company alias', configDir: a.configDir.toUpperCase() + '/' };
  const profiles = [a, b, codex, hermes, alias];
  save(profiles);
  const calls = [];
  const invoke = async (account, cwd) => {
    assert.equal(cwd, join(userData, 'daily-hello', 'workspace'));
    calls.push(account.id);
    return completed;
  };
  const first = await runDailyHello({ userData, now: atFive, invoke });
  assert.equal(first.status, 'completed');
  assert.equal(calls.length, 4);
  assert.ok(calls.includes(b.id) && calls.includes(alias.id));
  await runDailyHello({ userData, now: atFive, invoke });
  assert.equal(calls.length, 4);
  const added = profile('new-codex', 'codex');
  save([...profiles, added]);
  await runDailyHello({ userData, now: new Date(atFive.getTime() + 60_000), invoke });
  assert.equal(calls.length, 5);
  assert.equal(calls.at(-1), added.id);
  await runDailyHello({ userData, now: new Date(atFive.getTime() + 86_400_000), invoke });
  assert.equal(calls.length, 10);
});

test('before 05:00 and dry-run never invoke models or create run state', async t => {
  const { userData, save, profile } = fixture(t);
  save([profile('company')]);
  const registry = readFileSync(join(userData, 'accounts.json'), 'utf8');
  const invoke = async () => { assert.fail('no provider may be invoked'); };
  const early = await runDailyHello({ userData, now: new Date(atFive.getTime() - 1), invoke });
  assert.equal(early.status, 'before_05_00');
  const dry = await runDailyHello({ userData, now: atFive, dryRun: true, invoke });
  assert.equal(dry.status, 'dry_run');
  assert.equal(dry.results[0].status, 'scheduled');
  assert.equal(existsSync(join(userData, 'daily-hello')), false);
  assert.equal(readFileSync(join(userData, 'accounts.json'), 'utf8'), registry);
});

test('a failed or ambiguous attempt does not block others and is never automatically resent that day', async t => {
  const { userData, save, profile } = fixture(t);
  const failed = profile('failed');
  const timeout = profile('timeout', 'codex');
  const healthy = profile('healthy', 'hermes');
  save([failed, timeout, healthy]);
  const calls = [];
  const invoke = async account => {
    calls.push(account.id);
    if (account.id === failed.id) throw new Error('an ambiguous transport failure');
    if (account.id === timeout.id) return { status: 'timeout', exitCode: null };
    return completed;
  };
  const first = await runDailyHello({ userData, now: atFive, invoke });
  assert.equal(first.status, 'partial_failure');
  assert.deepEqual(calls, [failed.id, timeout.id, healthy.id]);
  const recordPath = account => join(userData, 'daily-hello', 'runs', first.date, accountKey(account) + '.json');
  assert.equal(JSON.parse(readFileSync(recordPath(timeout), 'utf8')).status, 'timeout');
  assert.equal(JSON.parse(readFileSync(recordPath(healthy), 'utf8')).status, 'completed');
  const repeated = await runDailyHello({ userData, now: atFive, invoke });
  assert.equal(repeated.status, 'partial_failure', 'a repeated logon must not disguise an earlier failed attempt');
  assert.equal(calls.length, 3);
  assert.equal(JSON.parse(readFileSync(recordPath(failed), 'utf8')).status, 'launch_error');
  assert.equal(JSON.parse(readFileSync(recordPath(timeout), 'utf8')).status, 'timeout');
});

test('concurrent scheduler invocations claim an account before sending', async t => {
  const { userData, save, profile } = fixture(t);
  save([profile('single')]);
  let calls = 0;
  const invoke = async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 20));
    return completed;
  };
  await Promise.all([runDailyHello({ userData, now: atFive, invoke }), runDailyHello({ userData, now: atFive, invoke })]);
  assert.equal(calls, 1);
});

test('runCommand captures a harmless real child and distinguishes exit/launch errors with bounded output', async t => {
  const { userData } = fixture(t);
  const options = { cwd: userData, env: { ...process.env } };
  const good = await runCommand(process.execPath, ['-e', 'process.stdout.write("fake hello")'], options);
  assert.deepEqual(good, { status: 'completed', exitCode: 0, output: 'fake hello' });
  const bad = await runCommand(process.execPath, ['-e', 'process.stdout.write("fixture failure"); process.exit(7)'], options);
  assert.equal(bad.status, 'cli_error');
  assert.equal(bad.exitCode, 7);
  const missing = await runCommand(join(userData, 'not-installed.exe'), [], options);
  assert.equal(missing.status, 'launch_error');
  const bounded = await runCommand(process.execPath, ['-e', 'process.stdout.write("x".repeat(100000) + "TAIL")'], options);
  assert.ok(bounded.output.length <= 65_536);
  assert.ok(bounded.output.endsWith('TAIL'));
});

test('Hermes hello stops the gateway it started, and leaves one that was already running', async () => {
  const hermes = { id: 'h', name: 'h', provider: 'hermes', configDir: null };
  const reply = JSON.stringify({ type: 'result', exit_code: 0, text: 'hello' });
  for (const [wasRunning, stops] of [[false, true], [true, false]]) {
    const calls = [];
    const run = async (command, args) => { calls.push(args); return { status: 'completed', exitCode: 0, output: reply }; };
    const result = await sendHello(hermes, '.', { executable: () => 'hermes.exe', run, gatewayRunning: () => wasRunning });
    assert.equal(result.reply, 'hello');
    assert.deepEqual(calls.slice(1), stops ? [['gateway', 'stop', '-y']] : []);
  }
  const calls = [];
  await sendHello({ ...hermes, provider: 'codex' }, '.', { executable: () => 'codex.exe', run: async (c, args) => { calls.push(args); return { status: 'completed', exitCode: 0, output: '' }; }, gatewayRunning: () => false });
  assert.equal(calls.length, 1, 'other providers never touch the gateway');
});
