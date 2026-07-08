/**
 * @cmux-win/agents — catalog-driven agent integration framework for cmux-win.
 *
 * Adding an agent is a catalog entry (+ at most a tiny adapter), never a code
 * fork (PLAN.md M5/M8). This package is pure logic (no Electron, no PTY
 * ownership): the app taps `AgentDetector`/`ActivityMonitor` onto each PTY
 * stream, installs hooks via the planner/applier + bridge, matches running
 * processes with `matchProcess`, and reads the session index for the resume UI.
 *
 * First-class NOW: Claude Code, Codex, Pi. See WIRING.md for the app seam.
 *
 * Portions adapted from wmux (MIT, © 2025 openwong2kim) and modeled on cmux
 * (GPL-3.0, manaflow-ai/cmux @ bd0b24b). See ATTRIBUTION.md.
 */

export {
  AGENT_CATALOG,
  FIRST_CLASS_AGENT_IDS,
  agentById,
  hookCapableAgents,
  resolveFilePath,
  resolveHookFiles,
  resolveSessionIndexPaths,
} from "./catalog.js";
export type {
  AgentCatalogEntry,
  Executables,
  HookConfig,
  HookConfigFile,
  HookConfigFormat,
  HookEventDef,
  HookPayloadKind,
  PlatformCtx,
  PlatformKind,
  SessionIndexKind,
  SessionIndexSpec,
} from "./catalog.js";

export { AgentDetector, agentDisplayToSlug, agentStatusToSignalKind } from "./detector.js";
export type { AgentEvent, AgentEventStatus, CriticalEvent, AgentSlug } from "./detector.js";

export { ActivityMonitor, ManualClock, systemClock } from "./activity.js";
export type { Clock, TimerHandle, ActivityMonitorOptions } from "./activity.js";

export { matchProcess, matchProcesses, basename } from "./process-match.js";
export type { ProcessIdentity, ProcessMatch } from "./process-match.js";

export * from "./hooks/index.js";
export * from "./session-index/index.js";
