/**
 * Loads the real ConPTY/posix SessionHost from @cmux-win/pty, falling back to the
 * built-in DevEchoHost when that package isn't importable yet (parallel
 * workstream) or fails to load (e.g. node-pty native binary missing on this
 * platform). Either way the app boots with a working SessionHost.
 *
 * The @cmux-win/pty export shape isn't frozen, so we probe a few plausible
 * factory names rather than binding to one.
 */
import type { SessionEvents, SessionHost } from "../../../../packages/pty/src/session-host";
import { DevEchoHost } from "./dev-echo-host";

export interface LoadedHost {
  host: SessionHost;
  kind: "pty" | "dev-echo";
}

function instantiate(mod: unknown, events: SessionEvents): SessionHost | null {
  const m = mod as Record<string, unknown> & { default?: unknown };
  const candidate =
    (m.createSessionHost as unknown) ??
    (m.createInProcessSessionHost as unknown) ??
    (m.InProcessSessionHost as unknown) ??
    (m.SessionHost as unknown) ??
    (m.default as unknown);

  if (typeof candidate !== "function") return null;

  // Support both factory functions and constructors.
  try {
    const asFactory = (candidate as (e: SessionEvents) => SessionHost)(events);
    if (asFactory && typeof asFactory.spawn === "function") return asFactory;
  } catch {
    // fall through to constructor attempt
  }
  try {
    const Ctor = candidate as new (e: SessionEvents) => SessionHost;
    const inst = new Ctor(events);
    if (inst && typeof inst.spawn === "function") return inst;
  } catch {
    // give up
  }
  return null;
}

export async function loadSessionHost(events: SessionEvents): Promise<LoadedHost> {
  try {
    const mod = await import("@cmux-win/pty");
    const host = instantiate(mod, events);
    if (host) {
      console.log("[cmux-win] SessionHost: @cmux-win/pty");
      return { host, kind: "pty" };
    }
    console.warn("[cmux-win] @cmux-win/pty loaded but no usable factory export; using DevEchoHost");
  } catch (err) {
    console.warn(
      `[cmux-win] @cmux-win/pty unavailable (${(err as Error).message}); using DevEchoHost`,
    );
  }
  return { host: new DevEchoHost(events), kind: "dev-echo" };
}
