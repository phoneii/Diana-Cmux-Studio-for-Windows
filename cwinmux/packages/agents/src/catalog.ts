/**
 * @cwinmux/agents — the agent catalog.
 *
 * One data structure describes every agent cwinmux integrates with, so
 * "adding an agent" is a catalog entry (+ at most a tiny adapter), never a
 * code fork. Modeled on cmux's `CLI/CMUXCLI+AgentHook{Definitions,Catalog}.swift`
 * and `docs/agent-hooks.md` (pinned upstream `bd0b24b`).
 *
 * First-class NOW (M5): Claude Code, Codex, Pi — full hook + session-index +
 * resume wiring. Everything else ships as a detection-only stub (executables +
 * detect key, `hookCapable: false`) to be filled in M8 without touching code.
 */

/**
 * Which "world" a path is resolved for. `posix` is shared by Linux, macOS, and
 * the in-WSL home (`~` inside a distro) — the POSIX form doubles as the in-WSL
 * install path, per PLAN.md's WSL-first-class model.
 */
export type PlatformKind = "win" | "posix";

/** Resolution context for turning catalog path segments into absolute paths. */
export interface PlatformCtx {
  readonly platform: PlatformKind;
  /**
   * Home directory. On `win` this is `%USERPROFILE%` (e.g.
   * `C:\\Users\\alice`); on `posix` it is `~` for the target world (the
   * Windows-side user home for native shells, or the in-WSL `$HOME` such as
   * `/home/alice` for a WSL distro).
   */
  readonly home: string;
  /** Environment used to resolve config-dir overrides (CODEX_HOME, …). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** How the agent's config file is encoded, which selects the installer path. */
export type HookConfigFormat =
  /** JSON with a `hooks` map (Claude settings.json, Codex hooks.json, Gemini). */
  | "json"
  /** TOML config toggled/augmented in place (Kimi, Codex config.toml flag). */
  | "toml"
  /** A generated TypeScript extension file (Pi, OMP, Amp). */
  | "extension-ts"
  /** A generated JS plugin file (OpenCode). */
  | "plugin-js"
  /** YAML (Rovo Dev, Hermes). */
  | "yaml"
  /** Anything else / not yet characterized. */
  | "other";

/**
 * The payload family a hook event carries once the bridge normalizes it. The
 * app's hook router keys behavior off this rather than the raw event name so
 * new agents reuse the same routing.
 */
export type HookPayloadKind =
  /** Session began; carries session id + cwd (drives resume record). */
  | "session-start"
  /** A user turn started (agent is now running). */
  | "prompt-submit"
  /** Turn ended; agent is idle/awaiting next prompt (ring + toast). */
  | "stop"
  /** Sub-agent/child turn ended. */
  | "subagent-stop"
  /** Model- or tool-initiated user-facing notification (push). */
  | "notification"
  /** Approval / permission / question requested — awaiting user input. */
  | "approval-request"
  /** The user's answer to an approval was recorded. */
  | "approval-response"
  /** A tool is about to run (Feed context / telemetry). */
  | "pre-tool-use"
  /** A tool finished (Feed context / telemetry). */
  | "post-tool-use"
  /** Session torn down (may be a per-turn boundary for restorable agents). */
  | "session-end";

/** A single hook subscription: agent event name → normalized payload kind. */
export interface HookEventDef {
  /** The agent's own event name as written into its config (e.g. `Stop`). */
  readonly name: string;
  /**
   * Optional matcher the agent scopes the hook to (Claude `PreToolUse` scoped
   * to `AskUserQuestion`; empty string = all). Written verbatim into config.
   */
  readonly matcher?: string;
  /** Normalized routing kind. */
  readonly payloadKind: HookPayloadKind;
  /**
   * The cwinmux CLI subcommand the generated hook command invokes, when the
   * agent routes through the CLI rather than the bridge (mirrors cmux's
   * `cmuxSubcommand`). Undefined for bridge-only (Claude) events.
   */
  readonly cliSubcommand?: string;
  /**
   * True for long-running events (approval/permission) whose hook must use a
   * generous timeout so the socket wait doesn't trip the agent's default hook
   * timeout while the user decides. Mirrors cmux's feed-hook 120s timeout.
   */
  readonly longTimeout?: boolean;
}

/**
 * A config/session file the installer edits, writes, or reads. Split into the
 * config DIR (relative to `home`) and the FILE under it, mirroring cmux's
 * `configDir` / `configFile` pair. `homeEnvOverride` relocates the config dir
 * via an env var (cmux's `configDirEnvOverride`): the override replaces the
 * `dir` root, an optional `subpath` is inserted beneath it, then `file` is
 * appended — so no segment is ever doubled.
 */
export interface HookConfigFile {
  /** Human role, for diagnostics ("settings", "hooks", "toml-flag", "extension"). */
  readonly role: string;
  /** Config-dir segments under `home`, e.g. `[".codex"]`, `[".pi","agent"]`. */
  readonly dir: readonly string[];
  /** File segments under the config dir, e.g. `["hooks.json"]`, `["projects"]`. */
  readonly file: readonly string[];
  /** Env var that, when set, replaces the config-dir root (e.g. `CODEX_HOME`). */
  readonly homeEnvOverride?: {
    readonly var: string;
    /** Sub-path inserted between the override root and `file` (cmux's subpath). */
    readonly subpath?: readonly string[];
  };
}

export interface HookConfig {
  readonly format: HookConfigFormat;
  readonly files: readonly HookConfigFile[];
  readonly events: readonly HookEventDef[];
  /**
   * Env var that disables this agent's cwinmux hooks for one process
   * (cmux's `disableEnvVar`, e.g. `CMUX_CODEX_HOOKS_DISABLED`).
   */
  readonly disableEnvVar: string;
  /**
   * Suffix for the hook session store: `~/.cmuxterm/<suffix>-hook-sessions.json`
   * (the file the app writes; the bridge does not).
   */
  readonly sessionStoreSuffix: string;
}

export type SessionIndexKind = "claude-jsonl" | "codex-sqlite" | "none";

/** Where session transcripts live, for the resume UI. */
export interface SessionIndexSpec {
  readonly kind: SessionIndexKind;
  /**
   * Directories/files the reader scans, as path segments under `home`. Empty
   * for `kind: none` (those agents restore purely from the hook session store).
   */
  readonly paths: readonly HookConfigFile[];
}

/** Basenames used to match a running process to this agent. */
export interface Executables {
  /** POSIX / in-WSL basenames (e.g. `claude`, `codex`). */
  readonly posix: readonly string[];
  /** Windows basenames incl. `.exe`/`.cmd` (e.g. `claude.exe`, `claude.cmd`). */
  readonly win: readonly string[];
}

export interface AgentCatalogEntry {
  readonly id: string;
  readonly displayName: string;
  readonly executables: Executables;
  readonly hookCapable: boolean;
  /** Present iff `hookCapable`. */
  readonly hookConfig?: HookConfig;
  readonly sessionIndex: SessionIndexSpec;
  /** Builds the native resume argv, e.g. `["claude","--resume","<id>"]`. */
  readonly resumeCommand: (sessionId: string) => readonly string[];
  /**
   * Key linking to the detector's gated output patterns (`src/detector.ts`
   * `AGENT_PATTERNS[].slug`). Undefined for agents with no output patterns yet.
   */
  readonly detectPatternsKey?: string;
  /** Aliases accepted by the CLI (`rovo` → `rovodev`). */
  readonly aliases?: readonly string[];
}

// ---------------------------------------------------------------------------
// Path resolution
// ---------------------------------------------------------------------------

function joinSegments(platform: PlatformKind, base: string, segments: readonly string[]): string {
  if (platform === "win") {
    const trimmed = base.replace(/[\\/]+$/, "");
    return [trimmed, ...segments].join("\\");
  }
  const trimmed = base.replace(/\/+$/, "");
  return [trimmed, ...segments].join("/");
}

function normalizedEnv(value: string | undefined): string | undefined {
  const t = value?.trim();
  return t !== undefined && t.length > 0 ? t : undefined;
}

/**
 * Resolves the absolute path of one config/session file for a platform,
 * honoring the file's `homeEnvOverride` (cmux's `resolvedConfigDir`
 * semantics): an env-provided config dir replaces the `dir` root, an optional
 * `subpath` is inserted, then the `file` segments are appended.
 */
export function resolveFilePath(file: HookConfigFile, ctx: PlatformCtx): string {
  const override = file.homeEnvOverride ? normalizedEnv(ctx.env?.[file.homeEnvOverride.var]) : undefined;
  if (override !== undefined && file.homeEnvOverride) {
    const subpath = file.homeEnvOverride.subpath ?? [];
    return joinSegments(ctx.platform, override, [...subpath, ...file.file]);
  }
  return joinSegments(ctx.platform, ctx.home, [...file.dir, ...file.file]);
}

/** Resolves every hook config file for an agent on a platform. */
export function resolveHookFiles(
  entry: AgentCatalogEntry,
  ctx: PlatformCtx,
): { role: string; path: string; format: HookConfigFormat }[] {
  if (!entry.hookConfig) return [];
  const format = entry.hookConfig.format;
  return entry.hookConfig.files.map((f) => ({ role: f.role, path: resolveFilePath(f, ctx), format }));
}

/** Resolves every session-index path for an agent on a platform. */
export function resolveSessionIndexPaths(entry: AgentCatalogEntry, ctx: PlatformCtx): string[] {
  return entry.sessionIndex.paths.map((p) => resolveFilePath(p, ctx));
}

// ---------------------------------------------------------------------------
// The catalog
// ---------------------------------------------------------------------------

function stub(
  id: string,
  displayName: string,
  posix: readonly string[],
  win: readonly string[],
  detectPatternsKey?: string,
  resume?: (sessionId: string) => readonly string[],
): AgentCatalogEntry {
  return {
    id,
    displayName,
    executables: { posix, win },
    hookCapable: false,
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: resume ?? ((id2) => [posix[0] ?? id, "--resume", id2]),
    detectPatternsKey,
  };
}

/** Adds `.exe`, `.cmd`, `.bat` variants for Windows process matching. */
function winVariants(...bases: string[]): string[] {
  const out: string[] = [];
  for (const b of bases) {
    out.push(b, `${b}.exe`, `${b}.cmd`, `${b}.bat`);
  }
  return out;
}

export const AGENT_CATALOG: readonly AgentCatalogEntry[] = [
  // ── Claude Code (full) ───────────────────────────────────────────────────
  // cmux handles Claude via a wrapper; cwinmux uses the plugin-LESS
  // settings.json path (wmux setupHooks.ts model). The 4 events named in
  // docs/agent-hooks.md are Stop / Notification / SubagentStop /
  // PreToolUse(AskUserQuestion); SessionStart drives the resume record and
  // PostToolUse bridges the PushNotification tool
  // (CLI/CMUXCLI+ClaudePushNotificationHook.swift).
  {
    id: "claude",
    displayName: "Claude Code",
    executables: { posix: ["claude"], win: winVariants("claude") },
    hookCapable: true,
    hookConfig: {
      format: "json",
      disableEnvVar: "CMUX_CLAUDE_HOOKS_DISABLED",
      sessionStoreSuffix: "claude",
      files: [
        {
          role: "settings",
          dir: [".claude"],
          file: ["settings.json"],
          homeEnvOverride: { var: "CLAUDE_CONFIG_DIR" },
        },
      ],
      events: [
        { name: "SessionStart", payloadKind: "session-start" },
        { name: "Stop", payloadKind: "stop" },
        { name: "SubagentStop", payloadKind: "subagent-stop" },
        { name: "Notification", payloadKind: "notification" },
        { name: "PreToolUse", matcher: "AskUserQuestion", payloadKind: "approval-request", longTimeout: true },
        { name: "PostToolUse", payloadKind: "notification" },
      ],
    },
    sessionIndex: {
      kind: "claude-jsonl",
      // ~/.claude/projects/<encoded-cwd>/<session-id>.jsonl
      paths: [
        {
          role: "projects",
          dir: [".claude"],
          file: ["projects"],
          homeEnvOverride: { var: "CLAUDE_CONFIG_DIR" },
        },
      ],
    },
    resumeCommand: (id) => ["claude", "--resume", id],
    detectPatternsKey: "claude",
  },

  // ── Codex (full) ─────────────────────────────────────────────────────────
  // hooks.json (nested type/command/timeout) + a config.toml flag
  // (`hooks = true`) written on install / removed on uninstall
  // (CLI/CMUXCLI+AgentHookCatalog.swift .codexConfigToml). Events from
  // agentDefs + codexWrapperInjectionEvents.
  {
    id: "codex",
    displayName: "Codex",
    executables: { posix: ["codex"], win: winVariants("codex") },
    hookCapable: true,
    hookConfig: {
      format: "json",
      disableEnvVar: "CMUX_CODEX_HOOKS_DISABLED",
      sessionStoreSuffix: "codex",
      files: [
        { role: "hooks", dir: [".codex"], file: ["hooks.json"], homeEnvOverride: { var: "CODEX_HOME" } },
        { role: "toml-flag", dir: [".codex"], file: ["config.toml"], homeEnvOverride: { var: "CODEX_HOME" } },
      ],
      events: [
        { name: "SessionStart", payloadKind: "session-start", cliSubcommand: "session-start" },
        { name: "UserPromptSubmit", payloadKind: "prompt-submit", cliSubcommand: "prompt-submit" },
        { name: "Stop", payloadKind: "stop", cliSubcommand: "stop" },
        { name: "PreToolUse", payloadKind: "pre-tool-use", cliSubcommand: "pre-tool-use", longTimeout: true },
        { name: "PostToolUse", payloadKind: "post-tool-use", cliSubcommand: "post-tool-use" },
        { name: "PermissionRequest", payloadKind: "approval-request", cliSubcommand: "notification", longTimeout: true },
      ],
    },
    sessionIndex: {
      // Primary read is the JSONL rollouts under ~/.codex/sessions (fully
      // parseable without SQLite). ~/.codex/state_5.sqlite is an optional
      // pre-extracted index; see session-index/codex-jsonl.ts + ATTRIBUTION.
      kind: "codex-sqlite",
      paths: [
        { role: "sessions", dir: [".codex"], file: ["sessions"], homeEnvOverride: { var: "CODEX_HOME" } },
        { role: "state-db", dir: [".codex"], file: ["state_5.sqlite"], homeEnvOverride: { var: "CODEX_HOME" } },
      ],
    },
    resumeCommand: (id) => ["codex", "resume", id],
    detectPatternsKey: "codex",
  },

  // ── Pi (full) ──────────────────────────────────────────────────────────
  // Pi uses its EXTENSION system, not a hook-event config: cmux installs a
  // generated `~/.pi/agent/extensions/cmux-session.ts` (agentDefs pi:
  // format .flat, events []). Feed bridge is tool_execution_start /
  // tool_execution_end telemetry emitted by that extension. No native
  // transcript index in cmux — resume/restore ride the hook session store
  // (~/.cmuxterm/pi-hook-sessions.json), so sessionIndex.kind = none.
  {
    id: "pi",
    displayName: "Pi",
    executables: { posix: ["pi"], win: winVariants("pi") },
    hookCapable: true,
    hookConfig: {
      format: "extension-ts",
      disableEnvVar: "CMUX_PI_HOOKS_DISABLED",
      sessionStoreSuffix: "pi",
      files: [
        {
          role: "extension",
          dir: [".pi", "agent"],
          file: ["extensions", "cmux-session.ts"],
          homeEnvOverride: { var: "PI_CODING_AGENT_DIR" },
        },
      ],
      // These are the extension's lifecycle callbacks, encoded so the app's
      // router and the docs share one source of truth. They are emitted from
      // generated extension code, not written as discrete config entries.
      events: [
        { name: "session_start", payloadKind: "session-start" },
        { name: "prompt_submit", payloadKind: "prompt-submit" },
        { name: "tool_execution_start", payloadKind: "pre-tool-use" },
        { name: "tool_execution_end", payloadKind: "post-tool-use" },
        { name: "stop", payloadKind: "stop" },
        { name: "session_end", payloadKind: "session-end" },
      ],
    },
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["pi", "--session", id],
    detectPatternsKey: "pi",
  },

  // ── Detection-only stubs (M8 fill from docs/agent-hooks.md) ───────────────
  stub("gemini", "Gemini", ["gemini"], winVariants("gemini"), "gemini", (id) => ["gemini", "--resume", id]),
  stub("cursor", "Cursor", ["cursor-agent"], winVariants("cursor-agent"), "cursor", (id) => ["cursor-agent", "--resume", id]),
  stub("amp", "Amp", ["amp"], winVariants("amp"), undefined, (id) => ["amp", "threads", "continue", id]),
  stub("opencode", "OpenCode", ["opencode"], winVariants("opencode"), "opencode", (id) => ["opencode", "--session", id]),
  stub("copilot", "Copilot", ["copilot"], winVariants("copilot"), "copilot", (id) => ["copilot", "--resume", id]),
  stub("aider", "Aider", ["aider"], winVariants("aider"), "aider"),
  stub("kimi", "Kimi Code", ["kimi"], winVariants("kimi")),
  {
    ...stub("rovodev", "Rovo Dev", ["acli"], winVariants("acli"), undefined, (id) => ["acli", "rovodev", "run", "--restore", id]),
    aliases: ["rovo"],
  },
  {
    ...stub("hermes-agent", "Hermes Agent", ["hermes"], winVariants("hermes")),
    aliases: ["hermes"],
  },
];

const BY_ID = new Map<string, AgentCatalogEntry>();
for (const e of AGENT_CATALOG) {
  BY_ID.set(e.id, e);
  for (const a of e.aliases ?? []) BY_ID.set(a, e);
}

/** Looks up an agent by id or alias (case-insensitive, trimmed). */
export function agentById(idOrAlias: string): AgentCatalogEntry | undefined {
  return BY_ID.get(idOrAlias.trim().toLowerCase());
}

/** Every agent flagged `hookCapable`. */
export function hookCapableAgents(): AgentCatalogEntry[] {
  return AGENT_CATALOG.filter((e) => e.hookCapable);
}

/** The M5 first-class targets. */
export const FIRST_CLASS_AGENT_IDS: readonly string[] = ["claude", "codex", "pi"];
