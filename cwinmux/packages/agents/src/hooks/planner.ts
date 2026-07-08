/**
 * `planInstall(agentId, ctx)` → a pure, serializable `InstallPlan` describing
 * every file the installer would touch (path + marker-scoped mutation). The
 * plan is separate from applying it so it can be previewed, diffed, and tested
 * without any filesystem access (mirrors the split cmux draws between building
 * hook commands and writing config).
 *
 * Dispatches on the catalog entry's `hookConfig.format`:
 *   json         → nested (Claude/Codex/Gemini/Copilot) or flat (Cursor) hooks map
 *   toml         → Codex `hooks = true` flag, or Kimi `[[hooks]]` array-of-tables
 *   extension-ts → generated TS extension/plugin (Pi, Amp, OMP)
 *   plugin-js    → generated JS plugin (OpenCode: session + feed)
 *   yaml         → marker-fenced YAML `hooks:` block (Rovo Dev, Hermes)
 */

import {
  agentById,
  resolveFilePath,
  type AgentCatalogEntry,
  type HookConfigFile,
} from "../catalog.js";
import { bridgeCommand, BRIDGE_MARKER } from "./bridge.js";
import type { FileEdit, InstallContext, InstallPlan } from "./types.js";

/** Marker for generated extension/plugin files (Pi, OpenCode, Amp, OMP, …). */
export const GENERATED_FILE_MARKER = "cwinmux-agent-hook";
/** Marker comment written above a TOML flag cwinmux owns. */
export const TOML_FLAG_MARKER = "# cwinmux-agent-hook";

/** Begin/end fence markers for a block install (TOML array / YAML). */
export function blockMarkers(agentId: string): { begin: string; end: string } {
  return {
    begin: `# ${GENERATED_FILE_MARKER} ${agentId} begin`,
    end: `# ${GENERATED_FILE_MARKER} ${agentId} end`,
  };
}

function fileByRole(entry: AgentCatalogEntry, role: string): HookConfigFile | undefined {
  return entry.hookConfig?.files.find((f) => f.role === role);
}

/** Codex hook timeouts (ms): long for approval/tool waits, short otherwise. */
function codexTimeoutMs(longTimeout: boolean | undefined): number {
  return longTimeout ? 120_000 : 10_000;
}

// ── JSON (nested + flat) ─────────────────────────────────────────────────────

/**
 * Generic JSON hooks planner. Covers Claude/Gemini/Copilot (nested, optional
 * per-hook timeout) and Cursor (flat + top-level version). One edit per config
 * file, all events folded into it.
 */
function planJsonHooks(entry: AgentCatalogEntry, ctx: InstallContext): FileEdit[] {
  const cfg = entry.hookConfig!;
  const style = cfg.jsonStyle ?? "nested";
  const file = cfg.files[0];
  if (!file) return [];
  const entries = cfg.events.map((ev) => ({
    event: ev.name,
    matcher: ev.matcher ?? "",
    command: bridgeCommand(ctx, entry.id, ev.name),
    ...(style === "nested" && cfg.hookTimeoutMs !== undefined ? { timeoutMs: cfg.hookTimeoutMs } : {}),
  }));
  return [
    {
      role: file.role,
      path: resolveFilePath(file, ctx),
      format: "json",
      marker: BRIDGE_MARKER,
      mutation: {
        kind: "json-hooks",
        style,
        ...(cfg.flatVersion !== undefined ? { version: cfg.flatVersion } : {}),
        entries,
      },
    },
  ];
}

function planCodex(entry: AgentCatalogEntry, ctx: InstallContext): FileEdit[] {
  const edits: FileEdit[] = [];
  const hooks = fileByRole(entry, "hooks");
  if (hooks) {
    const entries = entry.hookConfig!.events.map((ev) => ({
      event: ev.name,
      matcher: ev.matcher ?? "",
      command: bridgeCommand(ctx, entry.id, ev.name),
      timeoutMs: codexTimeoutMs(ev.longTimeout),
    }));
    edits.push({
      role: "hooks",
      path: resolveFilePath(hooks, ctx),
      format: "json",
      marker: BRIDGE_MARKER,
      mutation: { kind: "json-hooks", style: "nested", entries },
    });
  }
  const tomlFlag = fileByRole(entry, "toml-flag");
  if (tomlFlag) {
    edits.push({
      role: "toml-flag",
      path: resolveFilePath(tomlFlag, ctx),
      format: "toml",
      marker: TOML_FLAG_MARKER,
      // Codex only honors hooks.json when `hooks = true` is set in config.toml
      // (cmux .codexConfigToml). Removed on uninstall.
      mutation: { kind: "toml-flag", key: "hooks", value: true },
    });
  }
  return edits;
}

// ── Generated extensions / plugins (write-file) ──────────────────────────────

/** Shared header + emit() helper for a generated TS/JS bridge extension. */
function generatedExtensionPreamble(agentId: string, ctx: InstallContext): string {
  const node = ctx.nodeCommand ?? (ctx.platform === "win" ? "node" : "node");
  const bridge = ctx.bridgePath;
  return `// ${GENERATED_FILE_MARKER}: cwinmux ${agentId} session/telemetry bridge (GENERATED)
// Forwards ${agentId} lifecycle + tool-execution events to the cmux-win control
// socket via the stable bridge at: ${bridge}
import { spawn } from "node:child_process";

const BRIDGE = ${JSON.stringify(bridge)};
const NODE = ${JSON.stringify(node)};
const AGENT = ${JSON.stringify(agentId)};

function emit(event, payload) {
  try {
    const child = spawn(NODE, [BRIDGE, AGENT, event], { stdio: ["pipe", "ignore", "ignore"], detached: true });
    child.stdin.end(JSON.stringify(payload ?? {}));
    child.unref();
  } catch {}
}
`;
}

/** Pi / Amp / OMP share the same lifecycle-callback extension shape. */
function generateLifecycleExtension(agentId: string, name: string, ctx: InstallContext): string {
  return `${generatedExtensionPreamble(agentId, ctx)}
export default {
  name: ${JSON.stringify(name)},
  onSessionStart(ctx) { emit("session_start", { session_id: ctx?.sessionId, cwd: ctx?.cwd }); },
  onPromptSubmit(ctx) { emit("prompt_submit", { session_id: ctx?.sessionId }); },
  onToolExecutionStart(ctx) { emit("tool_execution_start", { tool: ctx?.tool, session_id: ctx?.sessionId }); },
  onToolExecutionEnd(ctx) { emit("tool_execution_end", { tool: ctx?.tool, session_id: ctx?.sessionId }); },
  onStop(ctx) { emit("stop", { session_id: ctx?.sessionId }); },
  onSessionEnd(ctx) { emit("session_end", { session_id: ctx?.sessionId }); },
};
`;
}

/** OpenCode plugin (event-bus). Two files: session (lifecycle) + feed (approvals). */
function generateOpenCodeSessionPlugin(ctx: InstallContext): string {
  return `${generatedExtensionPreamble("opencode", ctx)}
export const CmuxWinSession = async ({ project, client, $ }) => ({
  event: async ({ event }) => {
    const t = event?.type;
    if (t === "session.start") emit("session.start", { session_id: event?.properties?.sessionID });
    else if (t === "message.updated") emit("message.updated", { session_id: event?.properties?.sessionID });
    else if (t === "session.idle") emit("session.idle", { session_id: event?.properties?.sessionID });
  },
});
export default CmuxWinSession;
`;
}

function generateOpenCodeFeedPlugin(ctx: InstallContext): string {
  return `${generatedExtensionPreamble("opencode", ctx)}
export const CmuxWinFeed = async ({ project, client, $ }) => ({
  "tool.execute.before": async (input) => { emit("tool.execute.before", { tool: input?.tool }); },
  "tool.execute.after": async (input) => { emit("tool.execute.after", { tool: input?.tool }); },
  "permission.updated": async (input) => { emit("permission.updated", { id: input?.id }); },
});
export default CmuxWinFeed;
`;
}

function planExtensionFiles(entry: AgentCatalogEntry, ctx: InstallContext): FileEdit[] {
  const edits: FileEdit[] = [];
  for (const file of entry.hookConfig!.files) {
    let content: string;
    if (entry.id === "opencode") {
      content = file.role === "feed-plugin" ? generateOpenCodeFeedPlugin(ctx) : generateOpenCodeSessionPlugin(ctx);
    } else {
      content = generateLifecycleExtension(entry.id, `cwinmux-${entry.id}-session`, ctx);
    }
    edits.push({
      role: file.role,
      path: resolveFilePath(file, ctx),
      format: entry.hookConfig!.format,
      marker: GENERATED_FILE_MARKER,
      mutation: { kind: "write-file", content },
    });
  }
  return edits;
}

// ── TOML array-of-tables (Kimi) ──────────────────────────────────────────────

function planTomlArray(entry: AgentCatalogEntry, ctx: InstallContext): FileEdit[] {
  const cfg = entry.hookConfig!;
  const file = cfg.files[0];
  if (!file) return [];
  const { begin, end } = blockMarkers(entry.id);
  const timeout = cfg.hookTimeoutMs ?? 5_000;
  const tables = cfg.events
    .map((ev) => {
      const cmd = bridgeCommand(ctx, entry.id, ev.name).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
      return `[[hooks]]\nevent = "${ev.name}"\ncommand = "${cmd}"\ntimeout = ${timeout}`;
    })
    .join("\n\n");
  return [
    {
      role: file.role,
      path: resolveFilePath(file, ctx),
      format: "toml",
      marker: begin,
      mutation: { kind: "block", beginMarker: begin, endMarker: end, body: tables },
    },
  ];
}

// ── YAML block (Rovo Dev, Hermes) ────────────────────────────────────────────

function planYaml(entry: AgentCatalogEntry, ctx: InstallContext): FileEdit[] {
  const cfg = entry.hookConfig!;
  const file = cfg.files[0];
  if (!file) return [];
  const { begin, end } = blockMarkers(entry.id);
  // A self-contained `hooks:` mapping (event → list of {command}). Divergence:
  // cmux-win appends a marked block rather than merging into an existing `hooks:`
  // key (cmux does a full YAML merge); a fresh config.yml is assumed.
  const lines: string[] = ["hooks:"];
  for (const ev of cfg.events) {
    const cmd = bridgeCommand(ctx, entry.id, ev.name).replace(/"/g, '\\"');
    lines.push(`  ${ev.name}:`);
    lines.push(`    - command: "${cmd}"`);
  }
  return [
    {
      role: file.role,
      path: resolveFilePath(file, ctx),
      format: "yaml",
      marker: begin,
      mutation: { kind: "block", beginMarker: begin, endMarker: end, body: lines.join("\n") },
    },
  ];
}

/**
 * Builds the install plan for an agent. Throws for an unknown agent; returns a
 * plan with an empty `edits` list (and a note) for a known-but-not-yet-wired
 * stub, so callers can distinguish "no such agent" from "nothing to install".
 */
export function planInstall(agentId: string, ctx: InstallContext): InstallPlan {
  const entry = agentById(agentId);
  if (!entry) {
    throw new Error(`Unknown agent: ${agentId}`);
  }
  if (!entry.hookCapable || !entry.hookConfig) {
    return {
      agentId: entry.id,
      displayName: entry.displayName,
      edits: [],
      note: `${entry.displayName} is detection-only in this build; no hooks to install.`,
    };
  }

  let edits: FileEdit[];
  if (entry.id === "codex") {
    edits = planCodex(entry, ctx);
  } else {
    switch (entry.hookConfig.format) {
      case "json":
        edits = planJsonHooks(entry, ctx);
        break;
      case "extension-ts":
      case "plugin-js":
        edits = planExtensionFiles(entry, ctx);
        break;
      case "toml":
        edits = planTomlArray(entry, ctx);
        break;
      case "yaml":
        edits = planYaml(entry, ctx);
        break;
      default:
        edits = planJsonHooks(entry, ctx);
        break;
    }
  }

  const note = postInstallNote(entry.id);
  return { agentId: entry.id, displayName: entry.displayName, edits, note };
}

function postInstallNote(id: string): string {
  switch (id) {
    case "codex":
      return "Codex loads hooks.json only with `hooks = true` in config.toml (added by cmux-win). Restart the Codex session.";
    case "rovodev":
    case "hermes-agent":
      return "Added a cmux-win hooks block to the agent's YAML config. If it already defined `hooks:`, merge the block by hand. Restart the agent session.";
    default:
      return "Restart the agent session for the hooks to take effect.";
  }
}
