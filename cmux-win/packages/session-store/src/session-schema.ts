/**
 * SessionSnapshot — the serializable shape of cmux-win's restorable session.
 *
 * This is a NEW cmux-win module (not ported). It mirrors the renderer store
 * (apps/desktop/src/renderer/store/{tree,workspaceStore}.ts) STRUCTURALLY —
 * this package imports nothing from the app so it stays a leaf dependency and
 * the app depends on it, never the reverse. The schema round-trips exactly what
 * the store holds plus per-surface runtime needed to respawn PTYs, and app/OS
 * metadata for crash reporting.
 *
 * Scrollback is NOT stored inline in session.json: it can be hundreds of KB per
 * surface (xterm serialize() strings). The SessionStore writes each surface's
 * scrollback to its own sidecar file (scrollback/<surface>.txt) and records only
 * a content hash in the snapshot. `SurfaceSnapshot.scrollback` therefore carries
 * text in memory (input to save / output of load) but is stripped from the
 * persisted session.json payload — see SESSION_SCHEMA_VERSION below.
 */

/** Current on-disk schema version (bump when the shape changes incompatibly). */
export const SESSION_SCHEMA_VERSION = 1;

export type Orientation = "horizontal" | "vertical";

export interface LeafNodeSnapshot {
  type: "leaf";
  id: string;
  surfaceId: string;
}

export interface SplitNodeSnapshot {
  type: "split";
  id: string;
  orientation: Orientation;
  /** Fraction (0..1) of the split occupied by `first`. */
  ratio: number;
  first: TreeNodeSnapshot;
  second: TreeNodeSnapshot;
}

export type TreeNodeSnapshot = LeafNodeSnapshot | SplitNodeSnapshot;

/**
 * Per-surface runtime + persistence metadata. `shell`/`distro`/`cwd` are what
 * a restore needs to respawn the PTY; `title` restores the sidebar/tab label;
 * `scrollback`/`scrollbackHash` drive the sidecar scrollback file.
 */
export interface SurfaceSnapshot {
  id: string;
  /** ShellKind string ("pwsh" | "powershell" | "cmd" | "git-bash" | "wsl" | "posix" | "auto"). */
  shell: string;
  /** WSL distro name when shell === "wsl". */
  distro?: string | null;
  cwd: string | null;
  title: string | null;
  /**
   * xterm serialize() scrollback. Present in in-memory snapshots (save input /
   * load output); STRIPPED from the persisted session.json (goes to a sidecar).
   */
  scrollback?: string | null;
  /** sha1 of the persisted scrollback text; set by the store, used for change detection. */
  scrollbackHash?: string | null;
  /** M5: catalog id of the agent that was live in this surface (`claude`/…). */
  agentId?: string | null;
  /** M5: the agent's session id, so restore can re-attach the conversation. */
  agentSessionId?: string | null;
  /** M5: native resume command line to re-run on restore (`claude --resume <id>`). */
  agentResumeCommand?: string | null;
}

/**
 * M9 canvas layout: one floating pane's absolute rect (workspace-view relative,
 * CSS px). z-order is the array index in `WorkspaceSnapshot.canvasPanes`
 * (back→front), mirroring cmux's CanvasLayout.panes ordering.
 */
export interface CanvasPaneSnapshot {
  surfaceId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WorkspaceSnapshot {
  id: string;
  /** User rename overriding the auto (focused-surface) title; null = auto. */
  customTitle: string | null;
  tree: TreeNodeSnapshot;
  focusedSurfaceId: string;
  /** M9: "splits" (tiled) or "canvas" (floating). Absent → splits. */
  layoutMode?: "splits" | "canvas";
  /**
   * M9: floating-pane rects in z-order (back→front). Persisted whenever any
   * exist so positions survive toggling back to splits (cmux behavior).
   */
  canvasPanes?: CanvasPaneSnapshot[];
}

export interface SessionSnapshot {
  workspaces: WorkspaceSnapshot[];
  activeWorkspaceId: string;
  surfaces: Record<string, SurfaceSnapshot>;
  sidebarCollapsed: boolean;
  sidebarWidth: number;

  // monotonic id counters — restored so new ids never collide with saved ones.
  wsSeq: number;
  surfaceSeq: number;
  nodeSeq: number;

  // app / OS metadata (crash reporting + migration decisions).
  appVersion: string;
  /** process.platform at save time ("win32" | "linux" | "darwin" | …). */
  platform: string;
}

// ── Validation ───────────────────────────────────────────────────────────

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isTreeNode(v: unknown): v is TreeNodeSnapshot {
  if (!isObject(v)) return false;
  if (v["type"] === "leaf") {
    return typeof v["id"] === "string" && typeof v["surfaceId"] === "string";
  }
  if (v["type"] === "split") {
    return (
      typeof v["id"] === "string" &&
      (v["orientation"] === "horizontal" || v["orientation"] === "vertical") &&
      typeof v["ratio"] === "number" &&
      Number.isFinite(v["ratio"]) &&
      isTreeNode(v["first"]) &&
      isTreeNode(v["second"])
    );
  }
  return false;
}

function isSurfaceSnapshot(v: unknown): v is SurfaceSnapshot {
  if (!isObject(v)) return false;
  if (typeof v["id"] !== "string") return false;
  if (typeof v["shell"] !== "string") return false;
  if (!(v["cwd"] === null || typeof v["cwd"] === "string")) return false;
  if (!(v["title"] === null || typeof v["title"] === "string")) return false;
  if (
    "distro" in v &&
    !(v["distro"] === null || v["distro"] === undefined || typeof v["distro"] === "string")
  ) {
    return false;
  }
  if (
    "scrollback" in v &&
    !(
      v["scrollback"] === null ||
      v["scrollback"] === undefined ||
      typeof v["scrollback"] === "string"
    )
  ) {
    return false;
  }
  if (
    "scrollbackHash" in v &&
    !(
      v["scrollbackHash"] === null ||
      v["scrollbackHash"] === undefined ||
      typeof v["scrollbackHash"] === "string"
    )
  ) {
    return false;
  }
  // M5: optional agent-resume fields (string | null | absent).
  for (const key of ["agentId", "agentSessionId", "agentResumeCommand"] as const) {
    if (key in v && !(v[key] === null || v[key] === undefined || typeof v[key] === "string")) {
      return false;
    }
  }
  return true;
}

function isWorkspaceSnapshot(v: unknown): v is WorkspaceSnapshot {
  if (!isObject(v)) return false;
  if (typeof v["id"] !== "string") return false;
  if (!(v["customTitle"] === null || typeof v["customTitle"] === "string")) return false;
  if (typeof v["focusedSurfaceId"] !== "string") return false;
  if (!isTreeNode(v["tree"])) return false;
  // M9 canvas fields are optional; tolerate absent/valid, reject malformed.
  if ("layoutMode" in v && v["layoutMode"] !== "splits" && v["layoutMode"] !== "canvas") return false;
  if ("canvasPanes" in v && v["canvasPanes"] !== undefined && !Array.isArray(v["canvasPanes"])) {
    return false;
  }
  return true;
}

/**
 * Structural type guard for an untrusted parsed value. Rejects garbage so a
 * hand-edited or corrupt session.json cannot crash the restore path. Does not
 * mutate; extra unknown keys are tolerated (forward compatibility).
 */
export function validateSession(value: unknown): value is SessionSnapshot {
  if (!isObject(value)) return false;

  if (!Array.isArray(value["workspaces"])) return false;
  if (!value["workspaces"].every(isWorkspaceSnapshot)) return false;

  if (typeof value["activeWorkspaceId"] !== "string") return false;

  const surfaces = value["surfaces"];
  if (!isObject(surfaces)) return false;
  for (const key of Object.keys(surfaces)) {
    if (!isSurfaceSnapshot(surfaces[key])) return false;
  }

  if (typeof value["sidebarCollapsed"] !== "boolean") return false;
  if (typeof value["sidebarWidth"] !== "number" || !Number.isFinite(value["sidebarWidth"])) {
    return false;
  }

  for (const seq of ["wsSeq", "surfaceSeq", "nodeSeq"] as const) {
    if (typeof value[seq] !== "number" || !Number.isInteger(value[seq])) return false;
  }

  if (typeof value["appVersion"] !== "string") return false;
  if (typeof value["platform"] !== "string") return false;

  // Referential sanity: the active workspace and each focused surface exist.
  const wsIds = new Set((value["workspaces"] as WorkspaceSnapshot[]).map((w) => w.id));
  if (!wsIds.has(value["activeWorkspaceId"] as string)) return false;

  return true;
}
