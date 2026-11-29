import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { DianaProfile, DianaUsage, UsageWindow } from "../shared/diana";
import { profileEnvironment, validateProfile } from "./diana-profile";

const APP_SERVER_TIMEOUT_MS = 12_000;
const readers = new Set<ReturnType<typeof spawn>>();

export function parseAccountIdentity(value: unknown, provider: "claude" | "codex"): NonNullable<DianaUsage["account"]> | null {
  if (!isObject(value)) return null;
  const account = provider === "codex" ? value.account : value;
  if (!isObject(account) || (provider === "claude" && account.loggedIn !== true)) return null;
  const email = account.email;
  if (typeof email !== "string" || email.length > 254 || !email.includes("@") || /[\x00-\x1f]/.test(email)) return null;
  const plan = provider === "claude" ? account.subscriptionType : account.planType;
  return { email, plan: typeof plan === "string" && plan.length <= 80 && !/[\x00-\x1f]/.test(plan) ? plan : null };
}

function findClaudeExe(): string {
  const paths = execFileSync("where.exe", ["claude.exe", "claude.cmd"], { encoding: "utf8", timeout: 2_000, windowsHide: true }).trim().split(/\r?\n/);
  const shim = paths.find((path) => path.toLowerCase().endsWith(".cmd"));
  const bundled = shim ? join(dirname(shim), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe") : "";
  const executable = existsSync(bundled) ? bundled : paths.find((path) => path.toLowerCase().endsWith(".exe"));
  if (!executable) throw new Error("Claude CLI executable was not found.");
  return executable;
}

function readClaudeLimits(profile: DianaProfile): Promise<JsonObject> {
  return new Promise((resolve, reject) => {
    let child: ReturnType<typeof spawn>;
    try {
      const executable = findClaudeExe();
      const cwd = join(tmpdir(), "cmux-studio-usage");
      mkdirSync(cwd, { recursive: true });
      const env: NodeJS.ProcessEnv = { ...process.env, ...profileEnvironment(profile), DISABLE_AUTOUPDATER: "1" };
      for (const key of Object.keys(env)) {
        if (/^(CMUX_|CWINMUX_)/.test(key) || ["CLAUDECODE", "CODEX_THREAD_ID", "ELECTRON_RUN_AS_NODE"].includes(key)) delete env[key];
      }
      child = spawn(executable, ["--print", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        "--no-session-persistence", "--tools", "", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}',
        "--permission-mode", "dontAsk", "--setting-sources", ""], { cwd, env, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      readers.add(child);
    } catch (error) { reject(error); return; }
    let buffer = "";
    let account: DianaUsage["account"] = null;
    let outcome: { error: Error | null; result: JsonObject | undefined } | undefined;
    let closed = false;
    const deliver = () => {
      if (!closed || !outcome) return;
      readers.delete(child);
      if (outcome.error) reject(outcome.error); else resolve(outcome.result!);
    };
    const finish = (error: Error | null, result?: JsonObject) => {
      if (outcome) return;
      outcome = { error, result };
      clearTimeout(timeout);
      child.kill();
      deliver();
    };
    const timeout = setTimeout(() => finish(new Error("Claude usage read timed out.")), 25_000);
    child.once("error", () => finish(new Error("Claude usage reader could not start.")));
    child.stdin?.on("error", () => finish(new Error("Claude usage connection closed.")));
    child.once("close", () => {
      closed = true;
      if (!outcome) finish(new Error("Claude exited before returning usage."));
      deliver();
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > 1_048_576) { finish(new Error("Claude usage response is oversized.")); return; }
      let newline: number;
      while (!outcome && (newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim(); buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let frame: unknown;
        try { frame = JSON.parse(line); } catch { finish(new Error("Claude returned invalid usage data.")); return; }
        if (!isObject(frame) || frame.type !== "control_response" || !isObject(frame.response)) continue;
        const reply = frame.response;
        if (reply.request_id !== "usage-init" && reply.request_id !== "usage-read") continue;
        if (reply.subtype !== "success" || !isObject(reply.response)) { finish(new Error("Native Claude usage is unavailable.")); return; }
        if (reply.request_id === "usage-init") {
          const identity = isObject(reply.response.account) ? reply.response.account : {};
          if (identity.apiProvider !== undefined && identity.apiProvider !== "firstParty") { finish(new Error("Claude subscription identity is unavailable.")); return; }
          account = parseAccountIdentity({ ...identity, loggedIn: true }, "claude");
          if (!account) { finish(new Error("Claude usage identity is unavailable.")); return; }
          // Experimental native /usage query; never send a user/model message.
          send(child, { type: "control_request", request_id: "usage-read", request: { subtype: "get_usage", skip_behaviors: true } });
        } else finish(null, { ...reply.response, accountIdentity: account });
      }
    });
    send(child, { type: "control_request", request_id: "usage-init", request: { subtype: "initialize" } });
  });
}

export function parseClaudeUsageWindows(result: JsonObject): UsageWindow[] {
  if (result.rate_limits_available !== true || typeof result.subscription_type !== "string" ||
      !["pro", "max", "team", "enterprise", "ultra"].includes(result.subscription_type) || !isObject(result.rate_limits)) return [];
  const windows: UsageWindow[] = [];
  for (const [key, label] of [["five_hour", "5H"], ["seven_day", "7D"]] as const) {
    const window = result.rate_limits[key];
    if (!isObject(window)) continue;
    const used = window.utilization;
    const reset = typeof window.resets_at === "string" ? Date.parse(window.resets_at) : NaN;
    windows.push({ label, usedPercent: typeof used === "number" && Number.isFinite(used) && used >= 0 && used <= 100 ? used : null,
      resetsAt: Number.isFinite(reset) ? reset / 1000 : null });
  }
  return windows;
}

export function disposeDianaUsage(): void {
  for (const child of readers) child.kill();
  readers.clear();
  remembered.clear();
  lastGood.clear();
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function findCodexExe(): string {
  const paths = execFileSync("where.exe", ["codex.exe", "codex.cmd"], {
    encoding: "utf8",
    timeout: 2_000,
    windowsHide: true,
  }).split(/\r?\n/).map((path) => path.trim()).filter(Boolean);

  for (const path of paths) {
    if (!path.toLowerCase().endsWith(".cmd")) continue;
    const appServer = join(dirname(path), "node_modules", "@openai", "codex", "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
    if (existsSync(appServer)) return appServer;

    const flatAppServer = join(dirname(path), "node_modules", "@openai", "codex-win32-x64", "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
    if (existsSync(flatAppServer)) return flatAppServer;
  }
  const executable = paths.find((path) => path.toLowerCase().endsWith(".exe") && existsSync(path));
  if (executable) return executable;

  throw new Error("Codex CLI executable was not found.");
}

function send(child: ReturnType<typeof spawn>, message: JsonObject): void {
  child.stdin?.write(`${JSON.stringify(message)}\n`);
}

function readCodexLimits(profile: DianaProfile): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let account: DianaUsage["account"] = null;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(findCodexExe(), ["app-server"], {
        env: { ...process.env, ...profileEnvironment(profile) },
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
      });
      readers.add(child);
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    let buffer = "";
    const finish = (error: Error | null, result?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      readers.delete(child);
      child.kill();
      if (error) reject(error);
      else resolve(result);
    };
    const timeout = setTimeout(() => finish(new Error("Codex usage read timed out.")), APP_SERVER_TIMEOUT_MS);

    child.once("error", () => finish(new Error("Codex app-server could not start.")));
    child.stdin?.on("error", () => finish(new Error("Codex app-server connection closed.")));
    child.once("exit", () => {
      if (!settled) finish(new Error("Codex app-server exited before returning usage."));
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      if (buffer.length > 1_048_576) {
        finish(new Error("Codex app-server returned an oversized response."));
        return;
      }
      let newline: number;
      while (!settled && (newline = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line) continue;
        let message: JsonObject;
        try {
          const parsed: unknown = JSON.parse(line);
          if (!isObject(parsed)) throw new Error("Expected an object.");
          message = parsed;
        } catch {
          finish(new Error("Codex app-server returned invalid data."));
          return;
        }
        if (message.id === 1) {
          if (message.error) {
            finish(new Error("Codex app-server initialization failed."));
            return;
          }
          send(child, { method: "initialized", params: {} });
          send(child, { method: "account/read", params: { refreshToken: false }, id: 3 });
        } else if (message.id === 3) {
          account = parseAccountIdentity(message.result, "codex");
          send(child, { method: "account/rateLimits/read", id: 2 });
        } else if (message.id === 2) {
          if (message.error || !isObject(message.result)) {
            finish(new Error("Codex usage data is unavailable."));
            return;
          }
          finish(null, { ...message.result, accountIdentity: account });
        }
      }
    });

    send(child, {
      method: "initialize",
      id: 1,
      params: { clientInfo: { name: "diana_cmux_win", title: "DIANA", version: "0.1.0" } },
    });
  });
}

export function parseCodexUsageWindows(result: JsonObject): UsageWindow[] {
  const byId = isObject(result.rateLimitsByLimitId) ? result.rateLimitsByLimitId : null;
  const buckets = byId ? Object.entries(byId) : isObject(result.rateLimits)
    ? [[String(result.rateLimits.limitId ?? "codex"), result.rateLimits] as [string, unknown]]
    : [];
  const windows: UsageWindow[] = [];

  for (const [id, value] of buckets) {
    if (!isObject(value)) continue;
    const name = typeof value.limitName === "string" && value.limitName.trim()
      ? value.limitName.trim().slice(0, 60)
      : id === "codex" ? "Codex" : id.replaceAll("_", " ");
    for (const key of ["primary", "secondary"] as const) {
      const window = value[key];
      if (!isObject(window)) continue;
      const minutes = window.windowDurationMins;
      const duration = minutes === 300 ? "5H" : minutes === 10080 ? "7D" :
        typeof minutes === "number" && Number.isFinite(minutes) ? `${minutes}m` : key;
      windows.push({
        label: id === "codex" ? duration : `${name} ${duration}`,
        usedPercent: typeof window.usedPercent === "number" && Number.isFinite(window.usedPercent)
          ? Math.max(0, Math.min(100, window.usedPercent))
          : null,
        resetsAt: typeof window.resetsAt === "number" && Number.isFinite(window.resetsAt)
          ? window.resetsAt
          : null,
      });
    }
  }
  return windows;
}

function unavailable(profileId: string, source: string, message: string, status: "unavailable" | "error" = "unavailable"): DianaUsage {
  return { profileId, status, source, message, checkedAt: Date.now(), windows: [] };
}

const pending = new Map<string, Promise<DianaUsage>>();

export async function readDianaUsage(value: unknown): Promise<DianaUsage> {
  let profile: DianaProfile;
  try {
    profile = validateProfile(value);
  } catch {
    return unavailable("", "DIANA", "Invalid account profile.", "error");
  }

  if (profile.provider !== "codex" && profile.provider !== "claude") {
    return unavailable(profile.id, `${profile.provider} native usage`, "This provider does not expose an authoritative usage source here.");
  }

  const cacheKey = `${profile.provider}:${profile.id}:${profile.configDir ?? "default"}`;
  const existing = pending.get(cacheKey);
  if (existing) return existing;
  const memo = profile.provider === "claude" ? remembered.get(cacheKey) : undefined;
  if (memo && Date.now() - memo.at < CLAUDE_MIN_READ_MS) return withPastResetsCleared(memo.usage);
  const request = profile.provider === "claude" ? readProfileLimits(profile).then((usage) => settleUsage(cacheKey, usage)) : readProfileLimits(profile);
  pending.set(cacheKey, request);
  try {
    return await request;
  } finally { pending.delete(cacheKey); }
}

/**
 * Claude's usage endpoint (/api/oauth/usage) answers 429 when asked too often
 * (seen 2026-11-27: the personal Pro account, polled every 60s and on focus,
 * got 429 and "not asked again for 296s"), and the CLI then reports
 * `rate_limits: null`. So a good reading is reused for 5 minutes, and while
 * Claude refuses, the last good bars stay with their read time instead of
 * vanishing.
 */
export const CLAUDE_MIN_READ_MS = 5 * 60_000;
const THROTTLED = "Claude ยังไม่ให้อ่าน limit ตอนนี้ (ถามถี่เกิน) — ลองใหม่อัตโนมัติใน 5 นาที";
const remembered = new Map<string, { at: number; usage: DianaUsage }>();
const lastGood = new Map<string, DianaUsage>();

function settleUsage(cacheKey: string, usage: DianaUsage): DianaUsage {
  if (usage.status === "available") {
    lastGood.set(cacheKey, usage);
    remembered.set(cacheKey, { at: Date.now(), usage });
    return usage;
  }
  if (usage.message !== THROTTLED) return usage;
  const good = lastGood.get(cacheKey);
  const shown: DianaUsage = good
    ? { ...good, account: usage.account ?? good.account ?? null, message: `ค่าล่าสุดเมื่อ ${new Date(good.checkedAt).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })} · ${THROTTLED}` }
    : usage;
  remembered.set(cacheKey, { at: Date.now(), usage: shown });
  return withPastResetsCleared(shown);
}

/** A remembered window whose reset time has passed no longer knows its usage. */
function withPastResetsCleared(usage: DianaUsage): DianaUsage {
  const now = Date.now() / 1000;
  if (!usage.windows.some((w) => w.resetsAt !== null && w.resetsAt <= now)) return usage;
  return { ...usage, windows: usage.windows.map((w) => (w.resetsAt !== null && w.resetsAt <= now ? { ...w, usedPercent: null, resetsAt: null } : w)) };
}

async function readProfileLimits(profile: DianaProfile): Promise<DianaUsage> {
  try {
    if (profile.provider === "claude") {
      const result = await readClaudeLimits(profile);
      const account = result.accountIdentity as DianaUsage["account"];
      if (!account) return unavailable(profile.id, "Claude Code /usage", "ยังยืนยันบัญชีของ limit ไม่ได้ กดรีเฟรชหลัง login");
      const windows = parseClaudeUsageWindows(result);
      if (windows.length) return { profileId: profile.id, status: "available", source: "Claude Code /usage", message: "ใช้ไปของบัญชีนี้ · อ่านจาก CLI โดยตรง", checkedAt: Date.now(), windows, account };
      // A plan that has limits but came back with none: Claude refused this read (429).
      const throttled = parseClaudeUsageWindows({ ...result, rate_limits: { five_hour: {} } }).length > 0 && result.rate_limits == null;
      return { ...unavailable(profile.id, "Claude Code /usage", throttled ? THROTTLED : "CLI ไม่ส่ง limit ของแผนนี้กลับมา — ดู /usage ใน terminal"), account };
    }
    const result = await readCodexLimits(profile) as JsonObject;
    const account = result.accountIdentity as DianaUsage["account"];
    if (!account) return unavailable(profile.id, "Codex app-server account/read", "ยังยืนยันบัญชีของ limit ไม่ได้ กดรีเฟรชหลัง login");
    const windows = parseCodexUsageWindows(result);
    return windows.length
      ? { profileId: profile.id, status: "available", source: "Codex app-server account/rateLimits/read", message: "Limit จากบัญชีที่แสดงด้านบน", checkedAt: Date.now(), windows, account }
      : { ...unavailable(profile.id, "Codex app-server account/rateLimits/read", "CLI ไม่ส่ง limit ของแผนนี้กลับมา"), account };
  } catch (error) {
    if (profile.provider === "claude") return unavailable(profile.id, "Claude Code /usage", "อ่าน limit ไม่ได้ กดรีเฟรช หรือเปิด /usage ใน Claude Code ของบัญชีนี้", "error");
    const message = error instanceof Error && error.message.includes("timed out")
      ? "อ่าน limit เกินเวลา กดรีเฟรชเพื่อลองใหม่"
      : "อ่าน limit ไม่ได้ ตรวจว่า Codex login ด้วยบัญชี ChatGPT แล้ว";
    return unavailable(profile.id, "Codex app-server account/rateLimits/read", message, "error");
  }
}
