/**
 * `planInstall(agentId, ctx)` → a pure, serializable `InstallPlan` describing
 * every file the installer would touch (path + marker-scoped mutation). The
 * plan is separate from applying it so it can be previewed, diffed, and tested
 * without any filesystem access (mirrors the split cmux draws between building
 * hook commands and writing config).
 */

import {
  agentById,
  resolveFilePath,
  type AgentCatalogEntry,
  type HookConfigFile,
} from "../catalog.js";
import { bridgeCommand, BRIDGE_MARKER } from "./bridge.js";
import type { FileEdit, InstallContext, InstallPlan } from "./types.js";

/** Marker for generated extension/plugin files (Pi, OpenCode, …). */
export const GENERATED_FILE_MARKER = "cwinmux-agent-hook";
/** Marker comment written above a TOML flag cwinmux owns. */
export const TOML_FLAG_MARKER = "# cwinmux-agent-hook";

function fileByRole(entry: AgentCatalogEntry, role: string): HookConfigFile | undefined {
  return entry.hookConfig?.files.find((f) => f.role === role);
}

/** Codex hook timeouts (ms): long for approval/tool waits, short otherwise. */
function codexTimeoutMs(longTimeout: boolean | undefined): number {
  return longTimeout ? 120_000 : 10_000;
}

function planClaude(entry: AgentCatalogEntry, ctx: InstallContext): FileEdit[] {
  const settings = fileByRole(entry, "settings");
  if (!settings) return [];
  const path = resolveFilePath(settings, ctx);
  const entries = entry.hookConfig!.events.map((ev) => ({
    event: ev.name,
    matcher: ev.matcher ?? "",
    command: bridgeCommand(ctx, entry.id, ev.name),
  }));
  return [
    {
      role: "settings",
      path,
      format: "json",
      marker: BRIDGE_MARKER,
      mutation: { kind: "json-hooks", entries },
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
      mutation: { kind: "json-hooks", entries },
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

/**
 * Generates a Pi extension file. Pi discovers extensions in
 * `~/.pi/agent/extensions/` (or `$PI_CODING_AGENT_DIR/extensions/`) and loads
 * their default export. This template forwards the documented lifecycle /
 * tool-execution callbacks to the cwinmux bridge (event via argv, payload via
 * stdin). The exact Pi extension signature is finalized in M8; the marker and
 * install mechanics are stable now.
 */
function generatePiExtension(ctx: InstallContext): string {
  const node = ctx.nodeCommand ?? "node";
  const bridge = ctx.bridgePath;
  return `// ${GENERATED_FILE_MARKER}: cwinmux Pi session/telemetry bridge (GENERATED)
// Forwards Pi lifecycle + tool-execution events to the cwinmux control socket
// via the stable bridge at: ${bridge}
import { spawn } from "node:child_process";

const BRIDGE = ${JSON.stringify(bridge)};
const NODE = ${JSON.stringify(node)};

function emit(event, payload) {
  try {
    const child = spawn(NODE, [BRIDGE, "pi", event], { stdio: ["pipe", "ignore", "ignore"], detached: true });
    child.stdin.end(JSON.stringify(payload ?? {}));
    child.unref();
  } catch {}
}

export default {
  name: "cwinmux-session",
  onSessionStart(ctx) { emit("session_start", { session_id: ctx?.sessionId, cwd: ctx?.cwd }); },
  onPromptSubmit(ctx) { emit("prompt_submit", { session_id: ctx?.sessionId }); },
  onToolExecutionStart(ctx) { emit("tool_execution_start", { tool: ctx?.tool, session_id: ctx?.sessionId }); },
  onToolExecutionEnd(ctx) { emit("tool_execution_end", { tool: ctx?.tool, session_id: ctx?.sessionId }); },
  onStop(ctx) { emit("stop", { session_id: ctx?.sessionId }); },
  onSessionEnd(ctx) { emit("session_end", { session_id: ctx?.sessionId }); },
};
`;
}

function planPi(entry: AgentCatalogEntry, ctx: InstallContext): FileEdit[] {
  const extension = fileByRole(entry, "extension");
  if (!extension) return [];
  return [
    {
      role: "extension",
      path: resolveFilePath(extension, ctx),
      format: "extension-ts",
      marker: GENERATED_FILE_MARKER,
      mutation: { kind: "write-file", content: generatePiExtension(ctx) },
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
  switch (entry.id) {
    case "claude":
      edits = planClaude(entry, ctx);
      break;
    case "codex":
      edits = planCodex(entry, ctx);
      break;
    case "pi":
      edits = planPi(entry, ctx);
      break;
    default:
      // Future JSON-hook agents can reuse the Claude path by convention.
      edits = planClaude(entry, ctx);
      break;
  }

  const note =
    entry.id === "codex"
      ? "Codex loads hooks.json only with `hooks = true` in config.toml (added by cwinmux). Restart the Codex session."
      : "Restart the agent session for the hooks to take effect.";

  return { agentId: entry.id, displayName: entry.displayName, edits, note };
}
