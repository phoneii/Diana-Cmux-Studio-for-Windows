/**
 * Typed IPC contract shared by main, preload, and renderer.
 *
 * Channel names and payload shapes live here so all three processes agree on
 * one definition. Terminal domain types (SurfaceId, SpawnSpec, ShellKind) come
 * from the stable SessionHost contract in packages/pty.
 */
import type { SpawnSpec, SurfaceId } from "../../../../packages/pty/src/session-host";

export type { SurfaceId };

/** Channel identifiers. Keep them namespaced (`term:`) for the growing surface. */
export const Channels = {
  spawn: "term:spawn",
  write: "term:write",
  resize: "term:resize",
  kill: "term:kill",
  data: "term:data",
  exit: "term:exit",
} as const;

/**
 * What the renderer supplies when spawning a surface. The renderer owns the
 * SurfaceId and picks a ShellKind; the main process resolves the concrete
 * executable (the full Store-alias/WSL resolver lands in M1).
 */
export type RendererSpawnSpec = Pick<
  SpawnSpec,
  "surfaceId" | "shell" | "cols" | "rows" | "cwd"
>;

export interface SpawnResult {
  pid: number;
}

/** main -> renderer output event. */
export interface TermDataEvent {
  surfaceId: SurfaceId;
  data: string;
}

/** main -> renderer exit event. */
export interface TermExitEvent {
  surfaceId: SurfaceId;
  exitCode: number;
}

/**
 * The surface API exposed on `window.cwinmux` by the preload bridge.
 * on* methods return an unsubscribe function.
 */
export interface CwinmuxApi {
  readonly platform: NodeJS.Platform;
  spawn(spec: RendererSpawnSpec): Promise<SpawnResult>;
  write(surfaceId: SurfaceId, data: string): void;
  resize(surfaceId: SurfaceId, cols: number, rows: number): void;
  kill(surfaceId: SurfaceId): void;
  onData(cb: (event: TermDataEvent) => void): () => void;
  onExit(cb: (event: TermExitEvent) => void): () => void;
}

declare global {
  interface Window {
    cwinmux: CwinmuxApi;
  }
}
