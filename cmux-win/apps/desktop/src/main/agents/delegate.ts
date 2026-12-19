/**
 * `cmux-win delegate` — an AI hands part of its job to another Claude in a new
 * split pane of the same project, with one command:
 *
 *   cmux-win delegate --brief D:/path/BRIEF.md [--account auto|"Claude B"|<id>] [--down]
 *
 * Owner 2026-11-28: every AI should be able to split work across panes without
 * being taught each time, and should spend the account whose weekly limit
 * resets first ("use it before it resets"). Before this, an AI had to send raw
 * JSON to the control pipe, type a PowerShell line into the pane, and press
 * Down+Enter through Claude's trust prompt by reading the scrollback file.
 *
 * Here main does all of it: pick the account from the live limit bars, split
 * the caller's pane, start `claude` with the account's config dir in the
 * brief's folder, and answer the folder-trust prompt with its "Yes" option
 * (owner-approved 2026-11-27).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { ok, err, type ControlServer, type JsonObject } from "@cmux-win/control-protocol";
import type { SessionHost } from "../../../../../packages/pty/src/session-host";
import type { DianaProfile, DianaUsage } from "../../shared/diana";
import { validateProfile } from "../diana-profile";
import type { RendererBridge } from "../control/renderer-bridge";
import type { AgentService } from "./agent-service";

/** At or above these, an account is too close to its limit to take new work (owner 2026-12-03). */
const FIVE_HOUR_FULL = 90;
const WEEK_FULL = 95;
const SHELL_WAIT_MS = 8_000;
const TRUST_WATCH_MS = 40_000;
const TRUST_KEY_DELAY_MS = 900;

export interface AccountChoice {
  profile: DianaProfile;
  reason: string;
  /** Every candidate is near a limit; `freeAt` (epoch s) is when this one frees up. */
  full: boolean;
  freeAt: number | null;
}

const pct = (u: DianaUsage | null, label: string): number | null =>
  u?.status === "available" ? (u.windows.find((w) => w.label === label)?.usedPercent ?? null) : null;
const resetOf = (u: DianaUsage | null, label: string): number | null =>
  u?.status === "available" ? (u.windows.find((w) => w.label === label)?.resetsAt ?? null) : null;
export const whenText = (s: number | null): string =>
  s === null ? "?" : new Date(s * 1000).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/**
 * Use the account whose weekly window resets first while it still has room,
 * so its remaining quota is not lost at the reset. Accounts near a limit go
 * last (`full`); accounts with unknown usage come after every known one with room.
 */
export function chooseAccount(candidates: ReadonlyArray<{ profile: DianaProfile; usage: DianaUsage | null }>): AccountChoice | null {
  if (candidates.length === 0) return null;
  const rows = candidates.map(({ profile, usage }) => {
    const five = pct(usage, "5H");
    const week = pct(usage, "7D");
    const fiveFull = five !== null && five >= FIVE_HOUR_FULL;
    const weekFull = week !== null && week >= WEEK_FULL;
    // A full account frees up once every window it is full in has reset.
    const freeAt = fiveFull || weekFull
      ? Math.max(fiveFull ? (resetOf(usage, "5H") ?? Infinity) : 0, weekFull ? (resetOf(usage, "7D") ?? Infinity) : 0)
      : null;
    return { profile, five, week, weekReset: resetOf(usage, "7D"), known: five !== null || week !== null, full: fiveFull || weekFull, freeAt };
  });
  const rank = (r: (typeof rows)[number]) => (r.full ? 2 : r.known ? 0 : 1);
  rows.sort((a, b) =>
    rank(a) - rank(b) ||
    (a.full ? (a.freeAt ?? Infinity) - (b.freeAt ?? Infinity) : (a.weekReset ?? Infinity) - (b.weekReset ?? Infinity)) ||
    (a.five ?? 0) - (b.five ?? 0));
  const best = rows[0]!;
  const freeAt = best.freeAt !== null && Number.isFinite(best.freeAt) ? best.freeAt : null;
  const reason = best.full
    ? `every account is near its limit; ${best.profile.name} frees up first (${whenText(freeAt)})`
    : best.known
      ? `${best.profile.name} has room (5H ${best.five ?? "?"}%, 7D ${best.week ?? "?"}%) and its week resets first (${whenText(best.weekReset)})`
      : `${best.profile.name}: no limit data yet`;
  return { profile: best.profile, reason, full: best.full, freeAt };
}

/** The account the caller named: "auto", a profile id, or a display name ("Claude B"). */
export function findAccount(profiles: readonly DianaProfile[], wanted: string): DianaProfile | null {
  const w = wanted.trim().toLowerCase();
  return profiles.find((p) => p.id.toLowerCase() === w) ?? profiles.find((p) => p.name.toLowerCase() === w) ?? null;
}

const psQuote = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** AIs `delegate` can start (owner 2026-12-04: Codex too), with the env var that picks their account. */
export const DELEGATE_AGENTS = { claude: "CLAUDE_CONFIG_DIR", codex: "CODEX_HOME" } as const;
export type DelegateAgent = keyof typeof DELEGATE_AGENTS;

/** One PowerShell line: account env, folder, then Claude or Codex (a new chat, or a Claude `resume`) with its first message. */
export function delegateLaunchLine(profile: DianaProfile, cwd: string, prompt: string, resume?: string): string {
  if (/[\x00-\x1f]/.test(cwd + prompt + (profile.configDir ?? ""))) throw new Error("Control characters are not allowed in a delegate brief or path.");
  const agent: DelegateAgent = profile.provider === "codex" ? "codex" : "claude";
  const envName = DELEGATE_AGENTS[agent];
  const env = profile.configDir
    ? `$env:${envName} = ${psQuote(profile.configDir)}`
    : `Remove-Item Env:${envName} -ErrorAction SilentlyContinue`;
  const chat = agent === "claude" && resume && /^[0-9a-f-]{36}$/.test(resume) ? `--resume ${resume} ` : "";
  // An empty prompt resumes the chat as it was, waiting for the owner (manual account switch).
  return `${env}; Set-Location -LiteralPath ${psQuote(cwd)}; ${`${agent} ${chat}${prompt ? psQuote(prompt) : ""}`.trimEnd()}\r`;
}

/** First message for the delegated Claude. */
export function delegatePrompt(brief: string | null, task: string | null, leadSurface: string | null): string {
  const from = leadSurface ? ` from the lead pane ${leadSurface}` : "";
  const work = brief ? `Read and follow the brief at ${brief.replaceAll("\\", "/")}.` : `Your task: ${task}`;
  return `You were started by cmux-win delegate${from}. ${work} Stay inside that scope; do not push or deploy unless the brief says so. Report back to the owner in Thai when done.`;
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-_]/g;

/**
 * Keys that pick "Yes" on Claude's folder-trust prompt (sent in order, a beat
 * apart), or null if the screen is not that prompt yet. Handles both layouts
 * seen live: numbered ("1. Yes, proceed") and unnumbered with "No, exit"
 * listed first and selected (the home-folder variant, 2026-11-28).
 */
export function trustAnswer(screen: string): string[] | null {
  const text = screen.replace(/\x1b\[(\d*)C/g, " ").replace(ANSI, "").replace(/\s+/g, "");
  if (!/trust/i.test(text) || !/Entertoconfirm|Yes,/i.test(text)) return null;
  const numbered = /(\d)\.Yes/i.exec(text);
  if (numbered) return [numbered[1]!, "\r"];
  const yes = text.search(/Yes,?I?trust/i);
  const no = text.search(/No,?exit/i);
  if (yes < 0 || no < 0) return null;
  return yes < no ? ["\r"] : ["\x1b[B", "\r"];
}

/** Watch a pane for a short while and accept Claude's folder-trust prompt once. */
export function watchTrustPrompt(agents: AgentService, write: (data: string) => void, surfaceId: string, ms = TRUST_WATCH_MS): void {
  let screen = "";
  let done = false;
  const stop = agents.tap(surfaceId, (chunk) => {
    if (done) return;
    screen = (screen + chunk).slice(-6_000);
    const keys = trustAnswer(screen);
    if (keys === null) return;
    done = true;
    stop();
    // The menu takes keys only after it finishes drawing: an early Enter landed
    // on the preselected "No, exit" (2026-11-28), so wait, then space the keys.
    keys.forEach((key, i) => setTimeout(() => write(key), TRUST_KEY_DELAY_MS + 400 * i));
  });
  setTimeout(() => { done = true; stop(); }, ms);
}

/** The accounts of one AI (default Claude) in Settings > Accounts (accounts.json). */
export function claudeProfiles(accountsPath: string, provider: DelegateAgent = "claude"): DianaProfile[] {
  if (!existsSync(accountsPath)) return [];
  try {
    const raw: unknown = JSON.parse(readFileSync(accountsPath, "utf8"));
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((v) => { try { const p = validateProfile(v); return p.provider === provider ? [p] : []; } catch { return []; } });
  } catch { return []; }
}

/** "auto": read every Claude account's limits and choose (delegate and the pane launcher share this). */
export async function pickClaudeAccount(profiles: readonly DianaProfile[], readUsage: (profile: DianaProfile) => Promise<DianaUsage>): Promise<AccountChoice | null> {
  const usage = await Promise.all(profiles.map((p) => readUsage(p).catch(() => null)));
  return chooseAccount(profiles.map((profile, i) => ({ profile, usage: usage[i] ?? null })));
}

/** Codex: no limit bars to rank by, so the named account, else the first one, else Codex's own default login. */
export function codexAccount(profiles: readonly DianaProfile[], wanted: string): DianaProfile | null {
  if (wanted.toLowerCase() !== "auto") return findAccount(profiles, wanted);
  return profiles[0] ?? { id: "codex", name: "Codex", provider: "codex", configDir: null };
}

export class DelegateService {
  constructor(
    private readonly resolveBridge: () => RendererBridge | null,
    private readonly host: SessionHost,
    private readonly agents: AgentService | null,
    private readonly accountsPath: string,
    private readonly readUsage: (profile: DianaProfile) => Promise<DianaUsage>,
  ) {}

  registerSocketMethods(server: ControlServer): void {
    server.register("agent.delegate", (params) => this.delegate(params));
    server.register("surface.rename", async (params) => {
      const surfaceId = typeof params["surface_id"] === "string" ? params["surface_id"] : "";
      const name = typeof params["name"] === "string" ? params["name"] : "";
      const bridge = this.resolveBridge();
      if (!bridge) return err("unavailable", "No cmux window");
      const result = (await bridge.call("surface.rename", { surfaceId, name }).catch(() => null)) as { surfaceId: string; name: string | null } | null;
      return result ? ok({ surface_id: result.surfaceId, surface_ref: result.surfaceId, name: result.name }) : err("not_found", "Surface not found", { surface_id: surfaceId });
    });
    server.register("agent.pick_account", async () => {
      const choice = await this.pick("auto");
      return choice ? ok({ account: choice.profile.name, account_id: choice.profile.id, reason: choice.reason, full: choice.full }) : err("not_found", "No Claude account is configured");
    });
  }

  private async pick(wanted: string): Promise<AccountChoice | null> {
    const profiles = claudeProfiles(this.accountsPath);
    if (wanted.toLowerCase() !== "auto") {
      const named = findAccount(profiles, wanted);
      return named ? { profile: named, reason: "named by the caller", full: false, freeAt: null } : null;
    }
    return pickClaudeAccount(profiles, this.readUsage);
  }

  private async delegate(params: JsonObject) {
    const str = (k: string) => (typeof params[k] === "string" && (params[k] as string).trim() ? (params[k] as string).trim() : null);
    const brief = str("brief");
    const task = str("task");
    if (!brief && !task) return err("invalid_params", "Give --brief <file> or --task <text>");
    if (brief && (!isAbsolute(brief) || !existsSync(brief))) return err("invalid_params", "The brief must be an existing absolute path", { brief });
    const agent = str("agent") ?? "claude";
    if (!Object.hasOwn(DELEGATE_AGENTS, agent)) return err("invalid_params", "--agent must be claude or codex", { agent });
    const wanted = str("account") ?? "auto";
    let choice: AccountChoice | null;
    if (agent === "codex") {
      const profile = codexAccount(claudeProfiles(this.accountsPath, "codex"), wanted);
      choice = profile ? { profile, reason: wanted.toLowerCase() === "auto" ? "first Codex account" : "named by the caller", full: false, freeAt: null } : null;
    } else {
      choice = await this.pick(wanted);
    }
    if (!choice) return err("not_found", `No matching ${agent === "codex" ? "Codex" : "Claude"} account in Accounts`, { account: str("account") });
    // New work never starts on an account that is nearly out (owner 2026-12-03).
    if (choice.full) return err("limit", `Every Claude account is near its limit; ${choice.reason}`, { free_at: choice.freeAt });

    const bridge = this.resolveBridge();
    if (!bridge) return err("unavailable", "No cmux window");
    const snapshot = await bridge.snapshot();
    const lead = str("surface_id");
    const workspace =
      snapshot.workspaces.find((w) => w.id === str("workspace_id")) ??
      snapshot.workspaces.find((w) => lead !== null && w.surfaces.some((s) => s.id === lead)) ??
      snapshot.workspaces.find((w) => w.id === snapshot.activeWorkspaceId);
    if (!workspace) return err("not_found", "No project to split");
    if (lead && workspace.surfaces.some((s) => s.id === lead)) await bridge.call("surface.focus", { surfaceId: lead }).catch(() => null);

    const split = (await bridge.call("layout.split", { workspaceId: workspace.id, orientation: params["down"] === true ? "vertical" : "horizontal" }).catch(() => null)) as { surfaceId: string } | null;
    if (!split) return err("internal_error", "Could not split the pane");
    const surfaceId = split.surfaceId;
    await bridge.call("surface.present", { surfaceId, profile: choice.profile }).catch(() => null);

    const deadline = Date.now() + SHELL_WAIT_MS;
    while (!this.host.has(surfaceId) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 100));
    if (!this.host.has(surfaceId)) return err("internal_error", "The new pane's shell did not start", { surface_id: surfaceId });
    await new Promise((r) => setTimeout(r, 1_200)); // let PowerShell draw its prompt

    const cwd = str("cwd") ?? (brief ? dirname(brief) : process.cwd());
    this.host.write(surfaceId, delegateLaunchLine(choice.profile, cwd, delegatePrompt(brief, task, lead)));
    this.agents?.noteTeammate(surfaceId, workspace.id, agent);
    // Codex's folder prompt is a permission choice (option 1 = no approvals), so the owner answers it.
    if (agent === "claude") this.answerTrust(surfaceId);

    return ok({
      surface_id: surfaceId,
      surface_ref: surfaceId,
      workspace_id: workspace.id,
      agent,
      account: choice.profile.name,
      account_id: choice.profile.id,
      reason: choice.reason,
      cwd,
    });
  }

  /** Watch the new pane briefly and accept Claude's folder-trust prompt once. */
  private answerTrust(surfaceId: string): void {
    if (this.agents) watchTrustPrompt(this.agents, (data) => this.host.write(surfaceId, data), surfaceId);
  }
}
