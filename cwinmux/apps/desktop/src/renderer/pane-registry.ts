/**
 * Live registry of mounted terminal panes, keyed by surfaceId. Lets the
 * keyboard dispatch layer do geometric (Ctrl+Alt+Arrow) focus navigation and
 * lets the e2e test hook read pane rects / pids without the terminal panes
 * having to subscribe to any store. Populated by TerminalPane on mount.
 */
export interface PaneHandle {
  /** Bounding rect of the pane's host element (screen coords). */
  getRect: () => DOMRect | null;
  /** Focus the xterm instance. */
  focus: () => void;
  /** Serialized xterm buffer (session restore / e2e). */
  serialize: () => string;
  /** Live PTY pid, null until spawn resolves. */
  getPid: () => number | null;
  /** Whether this pane's find bar overlay is open. */
  findBarOpen: () => boolean;
  /** Open/close this pane's find bar (find / hideFind actions). */
  setFindBarOpen: (open: boolean) => void;
}

const registry = new Map<string, PaneHandle>();

export function registerPane(surfaceId: string, handle: PaneHandle): void {
  registry.set(surfaceId, handle);
}

export function unregisterPane(surfaceId: string): void {
  registry.delete(surfaceId);
}

export function getPane(surfaceId: string): PaneHandle | undefined {
  return registry.get(surfaceId);
}

export function paneRect(surfaceId: string): DOMRect | null {
  return registry.get(surfaceId)?.getRect() ?? null;
}

/**
 * Pick the nearest pane in a direction from `fromSurfaceId`, among `candidates`.
 * Uses rect centers: a candidate qualifies if it lies predominantly in the
 * requested direction; ties break by center-to-center distance. Returns null
 * when nothing qualifies.
 */
export function directionalTarget(
  fromSurfaceId: string,
  candidates: string[],
  dir: "left" | "right" | "up" | "down",
): string | null {
  const from = paneRect(fromSurfaceId);
  if (!from) return null;
  const fx = from.left + from.width / 2;
  const fy = from.top + from.height / 2;

  let best: string | null = null;
  let bestScore = Infinity;
  for (const sid of candidates) {
    if (sid === fromSurfaceId) continue;
    const r = paneRect(sid);
    if (!r) continue;
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = cx - fx;
    const dy = cy - fy;

    let inDir = false;
    let primary = 0;
    let secondary = 0;
    if (dir === "left") {
      inDir = dx < -1 && Math.abs(dx) >= Math.abs(dy);
      primary = -dx;
      secondary = Math.abs(dy);
    } else if (dir === "right") {
      inDir = dx > 1 && Math.abs(dx) >= Math.abs(dy);
      primary = dx;
      secondary = Math.abs(dy);
    } else if (dir === "up") {
      inDir = dy < -1 && Math.abs(dy) >= Math.abs(dx);
      primary = -dy;
      secondary = Math.abs(dx);
    } else {
      inDir = dy > 1 && Math.abs(dy) >= Math.abs(dx);
      primary = dy;
      secondary = Math.abs(dx);
    }
    if (!inDir) continue;
    const score = primary + secondary * 2; // favor aligned, close panes
    if (score < bestScore) {
      bestScore = score;
      best = sid;
    }
  }
  return best;
}
