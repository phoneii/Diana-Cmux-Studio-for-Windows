// Keeps every Claude account on this PC in step with the master (~/.claude).
// Runs from the SessionStart hook in every account, and by hand:  node sync-accounts.mjs
// One setup for all panes, so anything added in one account reaches all.
// Accounts: each folder in ~/.claude-accounts/ that holds a login (.credentials.json),
// started with CLAUDE_CONFIG_DIR=<that folder>. The master is ~/.claude.
//
// Shared: settings (permissions, hooks, plugins on/off, skill switches, auto-mode rules),
// skills / agents / commands (junctions to the master), auto-memory (junctions per project),
// user MCP servers (union), plugins (installed where missing).
// Per account: login, model, the claude.ai "synced" skills, transcripts.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const HOME = os.homedir();
const MASTER = path.join(HOME, ".claude");
const ACC_ROOT = path.join(HOME, ".claude-accounts");
const ACCOUNTS = fs.existsSync(ACC_ROOT)
  ? fs.readdirSync(ACC_ROOT).map((n) => path.join(ACC_ROOT, n)).filter((d) => fs.existsSync(path.join(d, ".credentials.json")))
  : [];
const ALL = [MASTER, ...ACCOUNTS];
const CLAUDE_EXE = path.join(process.env.APPDATA ?? "", "npm/node_modules/@anthropic-ai/claude-code/bin/claude.exe");
const KEEP_OWN = new Set(["model"]); // settings keys each account keeps for itself
const log = [];

const readJson = (f, d = {}) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const writeJson = (f, v) => {
  const text = JSON.stringify(v, null, 2) + "\n";
  if (fs.existsSync(f) && fs.readFileSync(f, "utf8") === text) return false;
  fs.writeFileSync(f + ".sync-tmp", text);
  fs.renameSync(f + ".sync-tmp", f);
  return true;
};
const union = (...lists) => [...new Set(lists.flat().filter(Boolean))];
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const junction = (target, at) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(target, at, "junction"); };

// Move a real folder's entries into the master folder, then replace it with a junction.
function adopt(own, master, label) {
  fs.mkdirSync(master, { recursive: true });
  if (fs.existsSync(own) && !isLink(own)) {
    for (const name of fs.readdirSync(own)) {
      const from = path.join(own, name), to = path.join(master, name);
      if (!fs.existsSync(to)) fs.renameSync(from, to);
      else if (name === "MEMORY.md") {
        const have = fs.readFileSync(to, "utf8");
        const extra = fs.readFileSync(from, "utf8").split(/\r?\n/).filter((l) => l.trim() && !have.includes(l));
        if (extra.length) fs.appendFileSync(to, (have.endsWith("\n") ? "" : "\n") + extra.join("\n") + "\n");
      } else if (fs.readFileSync(from, "utf8") !== fs.readFileSync(to, "utf8")) {
        fs.renameSync(from, to.replace(/(\.\w+)?$/, `.from-${path.basename(label)}$1`));
      }
    }
    fs.rmSync(own, { recursive: true, force: true });
    log.push(`moved ${own} into master`);
  }
  if (!fs.existsSync(own)) junction(master, own);
}

function syncSettings() {
  const files = ALL.map((d) => path.join(d, "settings.json"));
  const all = files.map((f) => readJson(f));
  const master = all[0];
  const glued = (r) => r.includes(") Write\\(");
  master.permissions = {
    ...master.permissions,
    allow: union(...all.map((s) => s.permissions?.allow ?? [])).filter((r) => !glued(r)),
    deny: union(...all.map((s) => s.permissions?.deny ?? [])),
  };
  master.autoMode = { ...master.autoMode, soft_deny: union(...all.map((s) => s.autoMode?.soft_deny ?? [])) };
  const hook = `node "${path.join(MASTER, "team", "sync-accounts.mjs").replaceAll("\\", "/")}"`;
  const start = (master.hooks ??= {}).SessionStart ??= [];
  if (!JSON.stringify(start).includes("sync-accounts.mjs")) start.push({ hooks: [{ type: "command", command: hook, timeout: 60 }] });
  if (writeJson(files[0], master)) log.push("master settings updated");
  ACCOUNTS.forEach((dir, i) => {
    const own = all[i + 1];
    const next = { ...master };
    for (const k of KEEP_OWN) if (k in own) next[k] = own[k]; else delete next[k];
    // per-model settings: master values plus anything the account set for itself
    next.modelSettings = { ...own.modelSettings };
    for (const [m, v] of Object.entries(master.modelSettings ?? {})) next.modelSettings[m] = { ...v, ...own.modelSettings?.[m] };
    if (writeJson(files[i + 1], next)) log.push(`settings -> ${path.basename(dir)}`);
  });
}

function syncFolders() {
  for (const dir of ACCOUNTS) {
    for (const kind of ["agents", "commands"]) adopt(path.join(dir, kind), path.join(MASTER, kind), dir);
    // skills: one junction per skill, because skills/synced belongs to each login
    const mine = path.join(dir, "skills"), theirs = path.join(MASTER, "skills");
    fs.mkdirSync(mine, { recursive: true });
    for (const name of fs.readdirSync(mine)) {
      const p = path.join(mine, name);
      if (name !== "synced" && !isLink(p) && !fs.existsSync(path.join(theirs, name))) { fs.renameSync(p, path.join(theirs, name)); log.push(`skill ${name} moved to master`); }
    }
    for (const name of fs.readdirSync(theirs)) {
      if (name !== "synced" && !name.startsWith(".") && !fs.existsSync(path.join(mine, name))) { junction(path.join(theirs, name), path.join(mine, name)); log.push(`skill ${name} -> ${path.basename(dir)}`); }
    }
    // auto-memory: every project's memory folder points at the master's
    const projects = (d) => (fs.existsSync(path.join(d, "projects")) ? fs.readdirSync(path.join(d, "projects")) : []);
    for (const slug of union(projects(dir), projects(MASTER))) {
      const own = path.join(dir, "projects", slug, "memory"), master = path.join(MASTER, "projects", slug, "memory");
      if (isLink(own)) continue;
      if (fs.existsSync(own) || fs.existsSync(master)) adopt(own, master, dir);
    }
  }
}

function claude(dir, args) {
  const env = { ...process.env };
  if (dir === MASTER) delete env.CLAUDE_CONFIG_DIR; else env.CLAUDE_CONFIG_DIR = dir;
  return execFileSync(CLAUDE_EXE, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000 });
}

function syncMcp() {
  const cfg = (d) => (d === MASTER ? path.join(HOME, ".claude.json") : path.join(d, ".claude.json"));
  const servers = {};
  for (const d of ALL) Object.assign(servers, readJson(cfg(d)).mcpServers ?? {});
  // The owner wants no browser windows popping up on the screen.
  const pw = servers.playwright;
  if (pw?.args && !pw.args.includes("--headless")) pw.args.push("--headless");
  for (const d of ALL) {
    const have = readJson(cfg(d)).mcpServers ?? {};
    for (const [name, spec] of Object.entries(servers)) {
      if (JSON.stringify(have[name]) === JSON.stringify(spec)) continue;
      if (have[name]) claude(d, ["mcp", "remove", "-s", "user", name]);
      claude(d, ["mcp", "add-json", "-s", "user", name, JSON.stringify(spec)]);
      log.push(`mcp ${name} -> ${path.basename(d)}`);
    }
  }
}

function syncPlugins() {
  const settings = readJson(path.join(MASTER, "settings.json"));
  const markets = readJson(path.join(MASTER, "plugins", "known_marketplaces.json"));
  for (const dir of ALL) {
    const installed = readJson(path.join(dir, "plugins", "installed_plugins.json")).plugins ?? {};
    const known = readJson(path.join(dir, "plugins", "known_marketplaces.json"));
    for (const id of Object.keys(settings.enabledPlugins ?? {})) {
      if (installed[id]) continue;
      const market = id.split("@")[1];
      const src = markets[market]?.source ?? settings.extraKnownMarketplaces?.[market]?.source;
      if (!known[market] && src?.repo) claude(dir, ["plugin", "marketplace", "add", src.repo]);
      claude(dir, ["plugin", "install", id]);
      log.push(`plugin ${id} -> ${path.basename(dir)}`);
    }
  }
}

// Many panes start together after a restart: let one run, the rest skip.
const LOCK = path.join(MASTER, "team", ".sync-lock");
try {
  fs.mkdirSync(LOCK);
} catch {
  if (Date.now() - fs.statSync(LOCK).mtimeMs < 5 * 60000) process.exit(0);
  fs.rmSync(LOCK, { recursive: true, force: true });
  fs.mkdirSync(LOCK);
}
const steps = { syncSettings, syncFolders, syncMcp, syncPlugins };
const errors = [];
try {
  for (const [name, step] of Object.entries(steps)) {
    try { step(); } catch (e) { errors.push(`${name}: ${e.message.split("\n")[0]}`); }
  }
} finally {
  fs.rmSync(LOCK, { recursive: true, force: true });
}
const line = `${new Date().toISOString()} ${[...log, ...errors.map((e) => "ERROR " + e)].join("; ") || "in sync"}\n`;
fs.appendFileSync(path.join(MASTER, "team", "sync.log"), line);
if (log.length || errors.length) process.stdout.write(line);
