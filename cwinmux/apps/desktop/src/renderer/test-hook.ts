/**
 * Renderer-side test hook (`window.cwinmuxTest`) for the e2e harness.
 *
 * The xterm WebGL renderer draws the buffer to a canvas, so e2e cannot assert
 * terminal content from the DOM. This registry exposes what tests need:
 * the live surface ids (to feed window.cwinmux.getOscEvents) and each
 * surface's serialized buffer (@xterm/addon-serialize — the same call session
 * restore will use later).
 *
 * Renderer-owned global, separate from the preload's frozen `window.cwinmux`.
 */

export interface SurfaceTestHooks {
  /** Serialized terminal buffer (xterm serialize addon). */
  serialize: () => string;
  /** Whether this pane's find bar overlay is currently open. */
  findBarOpen: () => boolean;
}

export interface CwinmuxTestApi {
  surfaces: () => string[];
  serialize: (surfaceId: string) => string | null;
  findBarOpen: (surfaceId: string) => boolean;
}

declare global {
  interface Window {
    cwinmuxTest: CwinmuxTestApi;
  }
}

const registry = new Map<string, SurfaceTestHooks>();

export function registerSurface(surfaceId: string, hooks: SurfaceTestHooks): void {
  registry.set(surfaceId, hooks);
}

export function unregisterSurface(surfaceId: string): void {
  registry.delete(surfaceId);
}

window.cwinmuxTest = {
  surfaces: () => [...registry.keys()],
  serialize: (surfaceId) => registry.get(surfaceId)?.serialize() ?? null,
  findBarOpen: (surfaceId) => registry.get(surfaceId)?.findBarOpen() ?? false,
};
