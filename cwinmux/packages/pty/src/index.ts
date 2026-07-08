/**
 * @cmux-win/pty — ConPTY/forkpty SessionHost for cmux-win.
 *
 * Portions adapted from wmux (https://github.com/amirlehmam/wmux), MIT License,
 * Copyright (c) amirlehmam. See THIRD_PARTY_NOTICES.md.
 */

export type {
  SessionEvents,
  SessionHost,
  SessionSnapshot,
  ShellKind,
  SpawnSpec,
  SurfaceId,
} from "./session-host.js";

export { InProcessSessionHost } from "./in-process-session-host.js";

// Pure, testable building blocks — exported for reuse and direct testing.
export {
  CHUNK_SIZE,
  CHUNK_THRESHOLD,
  SerialWriter,
  splitIntoChunks,
} from "./lib/chunker.js";
export { DA1_QUERY, DA1_REPLY, isDa1Query } from "./lib/da1.js";
export { isNoOpResize } from "./lib/resize-guard.js";
export type { Size } from "./lib/resize-guard.js";
export { DEFAULT_WSL_ENV_VARS, buildWslEnv } from "./lib/wslenv.js";
export type { WslEnvVar } from "./lib/wslenv.js";
export {
  buildCmdArgs,
  buildDefaultArgs,
  buildGitBashArgs,
  buildPosixArgs,
  buildPowershellArgs,
  buildPwshArgs,
  buildWslArgs,
  isPosixPath,
} from "./lib/args.js";
export { buildSpawnEnv, cleanProcessEnv } from "./lib/identity.js";
export {
  bareShellCandidates,
  findWindowsPwsh7,
  getWindowsDefaultShell,
  isWslAvailable,
  resolveBareShellName,
  resolveLaunchableWindowsExe,
  windowsGitBashCandidates,
  windowsPowerShell51Path,
  windowsPwsh7Candidates,
} from "./lib/shell-resolution.js";
