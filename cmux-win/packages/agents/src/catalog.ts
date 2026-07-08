/**
 * @cmux-win/agents — the agent catalog.
 *
 * One data structure describes every agent cmux-win integrates with, so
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
   * The cmux-win CLI subcommand the generated hook command invokes, when the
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

/**
 * How a `json` hook config lays out its `hooks` map:
 *  - `nested` — Claude/Codex/Gemini/Copilot style: `hooks[event] = [{ matcher,
 *    hooks: [{ type:"command", command, timeout? }] }]`.
 *  - `flat`   — Cursor style: `hooks[event] = [{ command }]` with a top-level
 *    `version` field (cmux `.flat`).
 */
export type JsonHookStyle = "nested" | "flat";

export interface HookConfig {
  readonly format: HookConfigFormat;
  readonly files: readonly HookConfigFile[];
  readonly events: readonly HookEventDef[];
  /**
   * Env var that disables this agent's cmux-win hooks for one process
   * (cmux's `disableEnvVar`, e.g. `CMUX_CODEX_HOOKS_DISABLED`).
   */
  readonly disableEnvVar: string;
  /**
   * Suffix for the hook session store: `~/.cmuxterm/<suffix>-hook-sessions.json`
   * (the file the app writes; the bridge does not).
   */
  readonly sessionStoreSuffix: string;
  /** JSON layout (`format: "json"` only). Defaults to `nested`. */
  readonly jsonStyle?: JsonHookStyle;
  /**
   * Per-hook timeout (ms) written into nested-JSON hook leaves and the
   * TOML-array / YAML-block hook entries (cmux's `.nested(timeoutMs:)`). Codex
   * derives its own per-event timeout (see planner) and ignores this.
   */
  readonly hookTimeoutMs?: number;
  /** Cursor's flat hooks.json carries a top-level `version` integer. */
  readonly flatVersion?: number;
  /**
   * True when this agent's `session-end` event fires once per conversation turn
   * (grok/antigravity/hermes-agent) rather than at a real teardown — the app
   * must treat it as a non-destructive turn boundary. Mirrors cmux's
   * `sessionEndIsTurnBoundary`.
   */
  readonly sessionEndIsTurnBoundary?: boolean;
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
  // cmux handles Claude via a wrapper; cmux-win uses the plugin-LESS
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

  // ── M8 catalog fill (hook-capable, from CLI/CMUXCLI+AgentHookCatalog.swift +
  //    docs/agent-hooks.md). Each mirrors cmux's AgentHookDef: config file
  //    paths (win+posix via resolveFilePath), events → payloadKinds, disable
  //    env var, resume argv. Session restore for all of these rides the hook
  //    session store (~/.cmuxterm/<suffix>-hook-sessions.json), matching cmux's
  //    feed/plugin model — no native transcript index reader (kind: none).

  // ── Gemini (json settings.json, cmux .nested(10000ms)) ────────────────────
  {
    id: "gemini",
    displayName: "Gemini",
    executables: { posix: ["gemini"], win: winVariants("gemini") },
    hookCapable: true,
    hookConfig: {
      format: "json",
      jsonStyle: "nested",
      hookTimeoutMs: 10_000,
      disableEnvVar: "CMUX_GEMINI_HOOKS_DISABLED",
      sessionStoreSuffix: "gemini",
      files: [{ role: "settings", dir: [".gemini"], file: ["settings.json"] }],
      events: [
        { name: "SessionStart", payloadKind: "session-start" },
        { name: "BeforeAgent", payloadKind: "prompt-submit" },
        { name: "AfterAgent", payloadKind: "stop" },
        { name: "SessionEnd", payloadKind: "session-end" },
        { name: "PreToolUse", payloadKind: "pre-tool-use", longTimeout: true },
      ],
    },
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["gemini", "--resume", id],
    detectPatternsKey: "gemini",
  },

  // ── Cursor CLI (json hooks.json, cmux .flat + version:1) ──────────────────
  {
    id: "cursor",
    displayName: "Cursor",
    executables: { posix: ["cursor-agent"], win: winVariants("cursor-agent") },
    hookCapable: true,
    hookConfig: {
      format: "json",
      jsonStyle: "flat",
      flatVersion: 1,
      disableEnvVar: "CMUX_CURSOR_HOOKS_DISABLED",
      sessionStoreSuffix: "cursor",
      files: [{ role: "hooks", dir: [".cursor"], file: ["hooks.json"] }],
      events: [
        { name: "beforeSubmitPrompt", payloadKind: "prompt-submit" },
        { name: "stop", payloadKind: "stop" },
        { name: "afterAgentResponse", payloadKind: "stop" },
        { name: "beforeShellExecution", payloadKind: "pre-tool-use", longTimeout: true },
        { name: "afterShellExecution", payloadKind: "post-tool-use" },
      ],
    },
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["cursor-agent", "--resume", id],
    detectPatternsKey: "cursor",
  },

  // ── Amp (generated TS plugin ~/.config/amp/plugins) ───────────────────────
  {
    id: "amp",
    displayName: "Amp",
    executables: { posix: ["amp"], win: winVariants("amp") },
    hookCapable: true,
    hookConfig: {
      format: "extension-ts",
      disableEnvVar: "CMUX_AMP_HOOKS_DISABLED",
      sessionStoreSuffix: "amp",
      files: [
        {
          role: "plugin",
          dir: [".config", "amp"],
          file: ["plugins", "cwinmux-session.ts"],
        },
      ],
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
    resumeCommand: (id) => ["amp", "threads", "continue", id],
    detectPatternsKey: undefined,
  },

  // ── OpenCode (generated JS plugins ~/.config/opencode/plugins) ────────────
  // cmux installs cmux-session.js (lifecycle) + cmux-feed.js (Feed). cmux-win
  // names them cwinmux-*.js so they never clash with a co-installed cmux.
  {
    id: "opencode",
    displayName: "OpenCode",
    executables: { posix: ["opencode"], win: winVariants("opencode") },
    hookCapable: true,
    hookConfig: {
      format: "plugin-js",
      disableEnvVar: "CMUX_OPENCODE_HOOKS_DISABLED",
      sessionStoreSuffix: "opencode",
      files: [
        {
          role: "session-plugin",
          dir: [".config", "opencode"],
          file: ["plugins", "cwinmux-session.js"],
          homeEnvOverride: { var: "OPENCODE_CONFIG_DIR" },
        },
        {
          role: "feed-plugin",
          dir: [".config", "opencode"],
          file: ["plugins", "cwinmux-feed.js"],
          homeEnvOverride: { var: "OPENCODE_CONFIG_DIR" },
        },
      ],
      events: [
        { name: "session.start", payloadKind: "session-start" },
        { name: "message.updated", payloadKind: "prompt-submit" },
        { name: "tool.execute.before", payloadKind: "pre-tool-use" },
        { name: "tool.execute.after", payloadKind: "post-tool-use" },
        { name: "permission.updated", payloadKind: "approval-request", longTimeout: true },
        { name: "session.idle", payloadKind: "stop" },
      ],
    },
    // OpenCode keeps its own session store (~/.local/share/opencode); restore
    // rides the cmux-win hook session store like cmux's plugin path. A native
    // index reader can be added later behind the same SessionEntry output.
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["opencode", "--session", id],
    detectPatternsKey: "opencode",
  },

  // ── Copilot CLI (json ~/.copilot/config.json, cmux .nested(5000ms)) ───────
  {
    id: "copilot",
    displayName: "Copilot",
    executables: { posix: ["copilot"], win: winVariants("copilot") },
    hookCapable: true,
    hookConfig: {
      format: "json",
      jsonStyle: "nested",
      hookTimeoutMs: 5_000,
      disableEnvVar: "CMUX_COPILOT_HOOKS_DISABLED",
      sessionStoreSuffix: "copilot",
      files: [
        {
          role: "config",
          dir: [".copilot"],
          file: ["config.json"],
          homeEnvOverride: { var: "COPILOT_HOME" },
        },
      ],
      events: [
        { name: "SessionStart", payloadKind: "session-start" },
        { name: "Stop", payloadKind: "stop" },
        { name: "Notification", payloadKind: "notification" },
        { name: "SessionEnd", payloadKind: "session-end" },
        { name: "PreToolUse", payloadKind: "pre-tool-use", longTimeout: true },
      ],
    },
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["copilot", "--resume", id],
    detectPatternsKey: "copilot",
  },

  // ── Kimi Code (TOML array-of-tables ~/.kimi-code/config.toml) ─────────────
  {
    id: "kimi",
    displayName: "Kimi Code",
    executables: { posix: ["kimi"], win: winVariants("kimi") },
    hookCapable: true,
    hookConfig: {
      format: "toml",
      hookTimeoutMs: 5_000,
      disableEnvVar: "CMUX_KIMI_HOOKS_DISABLED",
      sessionStoreSuffix: "kimi",
      files: [
        {
          role: "config",
          dir: [".kimi-code"],
          file: ["config.toml"],
          homeEnvOverride: { var: "KIMI_CODE_HOME" },
        },
      ],
      events: [
        { name: "SessionStart", payloadKind: "session-start" },
        { name: "UserPromptSubmit", payloadKind: "prompt-submit" },
        { name: "PermissionRequest", payloadKind: "approval-request", longTimeout: true },
        { name: "Stop", payloadKind: "stop" },
        { name: "StopFailure", payloadKind: "notification" },
        { name: "Interrupt", payloadKind: "stop" },
        { name: "SessionEnd", payloadKind: "session-end" },
        { name: "PreToolUse", payloadKind: "pre-tool-use", longTimeout: true },
        { name: "PostToolUse", payloadKind: "post-tool-use" },
      ],
    },
    // docs/agent-hooks.md: Kimi session restore is "not yet"; the resume argv is
    // provided for parity but restore rides the hook session store.
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["kimi", "--resume", id],
    detectPatternsKey: undefined,
  },

  // ── Rovo Dev (YAML ~/.rovodev/config.yml, binary acli) ────────────────────
  {
    id: "rovodev",
    displayName: "Rovo Dev",
    executables: { posix: ["acli"], win: winVariants("acli") },
    hookCapable: true,
    hookConfig: {
      format: "yaml",
      disableEnvVar: "CMUX_ROVODEV_HOOKS_DISABLED",
      sessionStoreSuffix: "rovodev",
      files: [{ role: "config", dir: [".rovodev"], file: ["config.yml"] }],
      events: [
        { name: "on_complete", payloadKind: "stop" },
        { name: "on_error", payloadKind: "stop" },
        { name: "on_tool_permission", payloadKind: "prompt-submit" },
      ],
    },
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["acli", "rovodev", "run", "--restore", id],
    detectPatternsKey: undefined,
    aliases: ["rovo"],
  },

  // ── Hermes Agent (YAML ~/.hermes/config.yaml, binary hermes) ──────────────
  {
    id: "hermes-agent",
    displayName: "Hermes Agent",
    executables: { posix: ["hermes"], win: winVariants("hermes") },
    hookCapable: true,
    hookConfig: {
      format: "yaml",
      disableEnvVar: "CMUX_HERMES_AGENT_HOOKS_DISABLED",
      sessionStoreSuffix: "hermes-agent",
      sessionEndIsTurnBoundary: true,
      files: [
        {
          role: "config",
          dir: [".hermes"],
          file: ["config.yaml"],
          homeEnvOverride: { var: "HERMES_HOME" },
        },
      ],
      events: [
        { name: "on_session_start", payloadKind: "session-start" },
        { name: "pre_llm_call", payloadKind: "prompt-submit" },
        { name: "post_llm_call", payloadKind: "stop" },
        { name: "pre_approval_request", payloadKind: "notification" },
        { name: "post_approval_response", payloadKind: "approval-response" },
        { name: "on_session_end", payloadKind: "session-end" },
        { name: "on_session_finalize", payloadKind: "session-end" },
      ],
    },
    sessionIndex: { kind: "none", paths: [] },
    resumeCommand: (id) => ["hermes", "--resume", id],
    detectPatternsKey: undefined,
    aliases: ["hermes"],
  },

  // ── OMP — the oh-my-* wrapper cmux catalogs (generated TS extension) ───────
  // OMP uses OMP's native extension system; discovery scans
  // ${PI_CODING_AGENT_DIR:-~/.omp/agent}/extensions/. cmux gives it a distinct
  // cmux-omp-session.ts so it never reuses Pi's file; cmux-win uses
  // cwinmux-omp-session.ts. omo/omx/omc siblings share this wrapper family.
  {
    id: "omp",
    displayName: "OMP",
    executables: { posix: ["omp"], win: winVariants("omp") },
    hookCapable: true,
    hookConfig: {
      format: "extension-ts",
      disableEnvVar: "CMUX_OMP_HOOKS_DISABLED",
      sessionStoreSuffix: "omp",
      files: [
        {
          role: "extension",
          dir: [".omp", "agent"],
          file: ["extensions", "cwinmux-omp-session.ts"],
          homeEnvOverride: { var: "PI_CODING_AGENT_DIR" },
        },
      ],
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
    resumeCommand: (id) => ["omp", "--session", id],
    detectPatternsKey: undefined,
    aliases: ["oh-my-pi"],
  },

  // ── Aider — process/pattern-only (cmux has NO hook support for aider) ──────
  // Kept detection-only per PLAN.md's "fidelity over invention": aider is not
  // in cmux's agent-hooks catalog, so cmux-win does not invent hooks for it.
  stub("aider", "Aider", ["aider"], winVariants("aider"), "aider"),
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
