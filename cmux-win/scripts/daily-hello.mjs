import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, normalize } from 'node:path';
import { pathToFileURL } from 'node:url';

export const PROMPT = 'say hello only';
const PROFILE_ENV = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', hermes: 'HERMES_HOME', qwen: 'QWEN_CODE_HOME' };

export function bangkokTime(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23',
  }).formatToParts(now).map(part => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

export function accountKey(profile, env = process.env) {
  const nativeHome = profile.provider === 'hermes' ? join(env.LOCALAPPDATA ?? homedir(), 'hermes') : join(homedir(), `.${profile.provider}`);
  const directory = profile.configDir ?? env[PROFILE_ENV[profile.provider]] ?? nativeHome;
  return createHash('sha256').update(profile.provider + ':' + normalize(directory).replace(/[\\/]+$/, '').toLowerCase()).digest('hex');
}

export function readAccounts(userData) {
  const profiles = JSON.parse(readFileSync(join(userData, 'accounts.json'), 'utf8'));
  if (!Array.isArray(profiles) || profiles.length > 256) throw new Error('Invalid account registry.');
  return profiles.map(profile => {
    if (!profile || !Object.hasOwn(PROFILE_ENV, profile.provider) || typeof profile.id !== 'string' || !profile.id || profile.id.length > 100 ||
        typeof profile.name !== 'string' || profile.name.length > 100 || (profile.configDir !== null &&
        (typeof profile.configDir !== 'string' || !isAbsolute(profile.configDir) || /[\x00-\x1f]/.test(profile.configDir)))) {
      throw new Error('Invalid account profile.');
    }
    return { id: profile.id, name: profile.name, provider: profile.provider, configDir: profile.configDir };
  });
}

function nativeExecutable(provider) {
  const npm = join(process.env.APPDATA ?? '', 'npm', 'node_modules');
  const candidates = {
    claude: [join(npm, '@anthropic-ai/claude-code/bin/claude.exe'), join(homedir(), '.local/bin/claude.exe')],
    codex: [join(npm, '@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe'),
      join(npm, '@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe')],
    hermes: [join(process.env.LOCALAPPDATA ?? '', 'hermes/bin/hermes.exe')],
  }[provider];
  return [...candidates, ...(process.env.PATH ?? '').split(delimiter).map(path => join(path, provider + '.exe'))].find(existsSync);
}

export function helloArguments(provider) {
  if (provider === 'claude') return ['-p', PROMPT, '--output-format', 'json', '--no-session-persistence', '--tools', '', '--strict-mcp-config',
    '--disable-slash-commands', '--settings', '{"disableAllHooks":true}', '--permission-mode', 'dontAsk'];
  if (provider === 'codex') return ['exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '--ignore-user-config', '--ignore-rules',
    '--disable', 'shell_tool', '--json', PROMPT];
  if (provider === 'hermes') return ['chat', '-q', PROMPT, '--oneshot', '--format', 'stream-json', '--toolsets=', '--ignore-rules', '--source', 'tool',
    '--max-turns', '1'];
  throw new Error('Unsupported provider.');
}

export function childEnvironment(profile) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(CMUX_|CWINMUX_)/.test(key) || ['CLAUDECODE', 'CODEX_THREAD_ID', 'ELECTRON_RUN_AS_NODE'].includes(key)) delete env[key];
  }
  if (profile.configDir !== null) env[PROFILE_ENV[profile.provider]] = profile.configDir;
  return env;
}

export function runCommand(command, args, options) {
  return new Promise(resolve => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let output = '';
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, 180_000);
    child.stdout.on('data', chunk => { output = (output + chunk.toString()).slice(-65_536); });
    child.once('error', () => { clearTimeout(timer); resolve({ status: 'launch_error', exitCode: null, output: '' }); });
    child.once('close', code => { clearTimeout(timer); resolve({ status: timedOut ? 'timeout' : code === 0 ? 'completed' : 'cli_error', exitCode: code, output }); });
  });
}

function responseText(provider, output) {
  if (provider === 'claude') {
    try { const value = JSON.parse(output); return !value.is_error && typeof value.result === 'string' ? value.result : ''; } catch { return ''; }
  }
  let text = '';
  for (const line of output.split(/\r?\n/)) {
    try {
      const value = JSON.parse(line);
      if (provider === 'codex' && value.type === 'item.completed' && value.item?.type === 'agent_message') text = value.item.text;
      if (provider === 'hermes' && value.type === 'result' && value.exit_code === 0) text = value.text;
    } catch { /* Ignore native progress lines. */ }
  }
  return typeof text === 'string' ? text : '';
}

// shortcut: default task name only; a Hermes profile with its own gateway task (Hermes_Gateway_<suffix>) needs its name here.
export function hermesGatewayRunning() {
  const query = spawnSync('schtasks.exe', ['/query', '/tn', 'Hermes_Gateway', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
  return /"Running"/.test(query.stdout ?? '');
}

export async function sendHello(profile, cwd, { executable = nativeExecutable, run = runCommand, gatewayRunning = hermesGatewayRunning } = {}) {
  if (profile.provider === 'qwen') return { status: 'unsupported_provider', exitCode: null };
  const command = executable(profile.provider);
  if (!command) return { status: 'cli_missing', exitCode: null };
  const options = { cwd, env: childEnvironment(profile) };
  // owner 2026-12-08: hermes chat starts the Hermes_Gateway task and leaves it up all day, its git calls flashing
  // windows; stop it after the hello unless it was already running before.
  const stopGateway = profile.provider === 'hermes' && !gatewayRunning();
  const result = await run(command, helloArguments(profile.provider), options);
  if (stopGateway) await run(command, ['gateway', 'stop', '-y'], options);
  const reply = responseText(profile.provider, result.output).trim();
  return { status: result.status === 'completed' && !reply ? 'no_reply' : result.status, exitCode: result.exitCode,
    ...(reply ? { reply: reply.slice(0, 500) } : {}) };
}

export async function runDailyHello({ userData, now = new Date(), dryRun = false, invoke = sendHello }) {
  const { date, hour } = bangkokTime(now);
  if (!dryRun && hour < 5) return { date, status: 'before_05_00', results: [] }; // owner 2026-12-07: 05:00, was 04:00
  const profiles = [...new Map(readAccounts(userData).map(profile => [accountKey(profile), profile])).values()];
  const root = join(userData, 'daily-hello');
  const directory = join(root, 'runs', date);
  const cwd = join(root, 'workspace');
  if (!dryRun) { mkdirSync(directory, { recursive: true }); mkdirSync(cwd, { recursive: true }); }
  const results = [];
  for (const profile of profiles) {
    const claim = join(directory, accountKey(profile) + '.json');
    const entry = { id: profile.id, name: profile.name, provider: profile.provider, prompt: PROMPT, date };
    if (dryRun) { results.push({ ...entry, status: existsSync(claim) ? 'already_attempted' : 'scheduled' }); continue; }
    try {
      // Claim before sending: a crash or ambiguous timeout must not send twice.
      writeFileSync(claim, JSON.stringify({ ...entry, status: 'started', startedAt: now.toISOString() }), { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const previous = JSON.parse(readFileSync(claim, 'utf8'));
      results.push({ ...entry, status: 'already_attempted', previousStatus: previous.status }); continue;
    }
    let result;
    try { result = await invoke(profile, cwd); } catch { result = { status: 'launch_error', exitCode: null }; }
    const record = { ...entry, ...result, finishedAt: new Date().toISOString() };
    writeFileSync(claim, JSON.stringify(record, null, 2) + '\n');
    results.push(record);
  }
  const summary = { date, status: dryRun ? 'dry_run' : results.every(result => result.status === 'completed' ||
    (result.status === 'already_attempted' && result.previousStatus === 'completed')) ? 'completed' : 'partial_failure', results };
  if (!dryRun) writeFileSync(join(root, 'latest.json'), JSON.stringify(summary, null, 2) + '\n');
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const index = process.argv.indexOf('--user-data');
    const userData = index >= 0 ? process.argv[index + 1] : join(process.env.APPDATA, 'DIANA');
    if (!userData || !isAbsolute(userData)) throw new Error('An absolute userData directory is required.');
    const result = await runDailyHello({ userData, dryRun: process.argv.includes('--dry-run') });
    console.log(JSON.stringify(result));
    if (result.status === 'partial_failure') process.exitCode = 1;
  } catch { console.error('Daily hello failed. Check the account registry and native CLI login.'); process.exitCode = 1; }
}
