/**
 * ONE keyboard dispatch layer for cwinmux chords. Two entrypoints feed it:
 *   - terminals: attachCustomKeyEventHandler -> matchChord/dispatch, returning
 *     false to xterm for handled chords so the keystroke never reaches the PTY
 *   - window keydown: for when focus is on non-terminal chrome (sidebar, etc.)
 *
 * The keystroke path stays clean: unregistered keys fall through to xterm and
 * on to the PTY untouched. This table uses the plan's Cmd->Ctrl defaults;
 * packages/keybindings will replace it with a rebindable registry later.
 *
 * NOTE (Windows collision, per plan): Ctrl+D is split-right (cmux's Cmd+D),
 * so it is intercepted and does NOT send EOF to the shell; Ctrl+W closes the
 * focused pane rather than reaching the shell. These are the documented
 * Cmd->Ctrl translation collisions.
 */
import { useWorkspaceStore, workspaceSurfaceCount } from "../store/workspaceStore";
import { collectSurfaces } from "../store/tree";
import { directionalTarget, getPane } from "../pane-registry";

export type ChordId =
  | "new-workspace"
  | "close-workspace"
  | "close-surface"
  | "split-right"
  | "split-down"
  | "toggle-sidebar"
  | "equalize-splits"
  | "focus-left"
  | "focus-right"
  | "focus-up"
  | "focus-down"
  | `select-workspace:${number}`;

/** Classify a keyboard event into a chord id, or null if it's not a chord. */
export function matchChord(ev: KeyboardEvent): ChordId | null {
  if (ev.metaKey) return null; // leave Cmd chords alone (mac dev)
  const ctrl = ev.ctrlKey;
  const shift = ev.shiftKey;
  const alt = ev.altKey;
  const key = ev.key;
  const lower = key.length === 1 ? key.toLowerCase() : key;

  // Alt+Arrow directional focus (no ctrl).
  if (alt && !ctrl) {
    if (key === "ArrowLeft") return "focus-left";
    if (key === "ArrowRight") return "focus-right";
    if (key === "ArrowUp") return "focus-up";
    if (key === "ArrowDown") return "focus-down";
    return null;
  }

  if (!ctrl || alt) return null;

  if (shift) {
    if (lower === "w") return "close-workspace";
    if (lower === "d") return "split-down";
    if (lower === "e") return "equalize-splits";
    return null;
  }

  // Ctrl (no shift, no alt)
  if (lower === "t") return "new-workspace";
  if (lower === "w") return "close-surface";
  if (lower === "d") return "split-right";
  if (lower === "b") return "toggle-sidebar";
  if (lower >= "1" && lower <= "9") {
    return `select-workspace:${Number(lower) - 1}` as ChordId;
  }
  return null;
}

/** Focus the xterm of the active workspace's focused surface (post-mutation). */
function refocusActive(): void {
  const s = useWorkspaceStore.getState();
  const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
  if (!ws) return;
  // Defer so the pane for a freshly-created surface has mounted.
  queueMicrotask(() => getPane(ws.focusedSurfaceId)?.focus());
}

/** Run the action for a chord. Returns true if the chord was handled. */
export function dispatch(chord: ChordId): boolean {
  const store = useWorkspaceStore.getState();

  if (chord.startsWith("select-workspace:")) {
    const idx = Number(chord.slice("select-workspace:".length));
    store.selectWorkspaceByIndex(idx);
    refocusActive();
    return true;
  }

  switch (chord) {
    case "new-workspace":
      store.newWorkspace();
      refocusActive();
      return true;

    case "close-workspace": {
      const ws = store.workspaces.find((w) => w.id === store.activeWorkspaceId);
      if (!ws) return true;
      if (workspaceSurfaceCount(ws) > 1) {
        const ok =
          typeof window !== "undefined" && typeof window.confirm === "function"
            ? window.confirm(
                `Close this workspace? ${workspaceSurfaceCount(ws)} panes are running.`,
              )
            : true;
        if (!ok) return true;
      }
      store.closeWorkspace(ws.id);
      refocusActive();
      return true;
    }

    case "close-surface": {
      const ws = store.workspaces.find((w) => w.id === store.activeWorkspaceId);
      if (!ws) return true;
      store.closeSurface(ws.focusedSurfaceId);
      refocusActive();
      return true;
    }

    case "split-right":
      store.splitRight();
      refocusActive();
      return true;

    case "split-down":
      store.splitDown();
      refocusActive();
      return true;

    case "toggle-sidebar":
      store.toggleSidebar();
      return true;

    case "equalize-splits":
      store.equalizeSplits();
      return true;

    case "focus-left":
    case "focus-right":
    case "focus-up":
    case "focus-down": {
      const ws = store.workspaces.find((w) => w.id === store.activeWorkspaceId);
      if (!ws) return true;
      const dir = chord.slice("focus-".length) as "left" | "right" | "up" | "down";
      const target = directionalTarget(ws.focusedSurfaceId, collectSurfaces(ws.tree), dir);
      if (target) {
        store.focusSurface(ws.id, target);
        getPane(target)?.focus();
      }
      return true;
    }

    default:
      return false;
  }
}

/**
 * Install the window-level keydown listener (non-terminal focus). Terminals
 * call matchChord/dispatch directly from their custom key handler, so this
 * guard skips events already targeting an xterm textarea to avoid double-fire.
 * Returns an unsubscribe.
 */
export function installWindowKeybindings(): () => void {
  const onKeyDown = (ev: KeyboardEvent): void => {
    const target = ev.target as HTMLElement | null;
    // The terminal owns its own dispatch via attachCustomKeyEventHandler.
    if (target && target.closest(".xterm")) return;
    // Don't hijack typing in text inputs (e.g. the find bar, rename field).
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    ) {
      return;
    }
    const chord = matchChord(ev);
    if (chord && dispatch(chord)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
