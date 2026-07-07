/**
 * SessionHost — the seam between the app and terminal process management.
 *
 * v1 ships InProcessSessionHost (PTYs live in the Electron main process).
 * Post-v1 a DaemonSessionHost can implement the same interface for live
 * session survival across app restarts. Nothing above this interface may
 * assume where the PTY lives.
 *
 * This file is the CONTRACT shared by apps/desktop and packages/pty.
 * Keep it dependency-free (types only, no node-pty imports).
 */

export type SurfaceId = string;

export type ShellKind =
  | "pwsh" // PowerShell 7+
  | "powershell" // Windows PowerShell 5.1
  | "cmd"
  | "git-bash"
  | "wsl" // WSL2 distro (spec.distro required)
  | "posix"; // Linux/dev-loop fallback ($SHELL)

export interface SpawnSpec {
  surfaceId: SurfaceId;
  shell: ShellKind;
  /** WSL distro name when shell === "wsl". */
  distro?: string;
  /** Windows path, or POSIX path for WSL (translated by the host). */
  cwd?: string;
  /** Extra environment merged over the inherited one. CMUX_* / CWINMUX_* identity vars are added by the host. */
  env?: Record<string, string>;
  cols: number;
  rows: number;
  /** Explicit argv override (e.g. agent launches). Otherwise the shell's default interactive invocation. */
  command?: { file: string; args: string[] };
}

export interface SessionEvents {
  /** Raw PTY output (post DA1-answer filtering). Batched by the host. */
  onData(surfaceId: SurfaceId, data: string): void;
  onExit(surfaceId: SurfaceId, exitCode: number, signal?: number): void;
  /** Host-detected title changes (OSC 0/2). */
  onTitle?(surfaceId: SurfaceId, title: string): void;
}

export interface SessionSnapshot {
  surfaceId: SurfaceId;
  shell: ShellKind;
  distro?: string;
  cwd?: string;
  /** Serialized scrollback (xterm addon-serialize output), if captured. */
  scrollback?: string;
}

export interface SessionHost {
  spawn(spec: SpawnSpec): Promise<{ pid: number }>;
  /** Chunked + serialized writes; safe for pastes of any size. */
  write(surfaceId: SurfaceId, data: string): void;
  /** No-op resizes are suppressed by the implementation. */
  resize(surfaceId: SurfaceId, cols: number, rows: number): void;
  /** Tree-kill (taskkill /T /F on Windows) then dispose the PTY. */
  kill(surfaceId: SurfaceId): Promise<void>;
  has(surfaceId: SurfaceId): boolean;
  pids(): Map<SurfaceId, number>;
  snapshot(surfaceId: SurfaceId): SessionSnapshot | undefined;
  dispose(): Promise<void>;
}
