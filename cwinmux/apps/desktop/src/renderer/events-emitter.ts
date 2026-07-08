/**
 * Renderer model-lifecycle event emitter.
 *
 * The workspace store is the single mutation path (UI, keyboard, palette, and
 * CLI/socket all converge here), so it is the authoritative place to publish
 * `workspace.*` / `surface.*` lifecycle events — mirroring cmux, whose
 * lifecycle events come from the model and therefore cover every entrypoint
 * (docs/events.md: `source: "workspace.lifecycle"`). Emissions are forwarded to
 * main's control event bus over the `events:emit` IPC.
 *
 * Guarded so the store stays usable in tests / SSR where `window.cwinmux` is
 * absent, and suppressible during session-restore hydration (a boot-time replay
 * should not flood the stream).
 */
import type { JsonValue } from "../shared/ipc";

let suppressed = false;

/** Suppress emissions while `fn` runs (session-restore hydration). */
export function withEmissionSuppressed<T>(fn: () => T): T {
  const prev = suppressed;
  suppressed = true;
  try {
    return fn();
  } finally {
    suppressed = prev;
  }
}

export function emitLifecycle(
  name: string,
  category: string,
  fields: {
    workspaceId?: string | null;
    surfaceId?: string | null;
    paneId?: string | null;
    payload?: Record<string, JsonValue>;
  } = {},
): void {
  if (suppressed) return;
  const api = typeof window !== "undefined" ? window.cwinmux : undefined;
  if (!api || typeof api.emitEvent !== "function") return;
  api.emitEvent({
    name,
    category,
    workspaceId: fields.workspaceId ?? null,
    surfaceId: fields.surfaceId ?? null,
    paneId: fields.paneId ?? null,
    payload: fields.payload ?? {},
  });
}
