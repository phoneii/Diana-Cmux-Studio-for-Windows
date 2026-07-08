/**
 * ONE keyboard dispatch layer for cmux-win, now driven by @cmux-win/keybindings
 * (cmux's action catalog + the Windows default chords with collision
 * resolution). Three entrypoints feed the same action executor:
 *   - terminals: attachCustomKeyEventHandler -> handleTerminalKeyEvent,
 *     returning false to xterm for handled chords so they never reach the PTY
 *   - window keydown: non-terminal chrome focus (sidebar etc.)
 *   - command palette: Enter on a row -> executeAction(actionId)
 *
 * Pass-through is the protection mechanism: only bindings for IMPLEMENTED
 * actions are loaded into the resolver, and the package's Windows defaults
 * never bind a protected terminal stroke (Ctrl+C/D/A/E/L/R/[/Z) for a
 * terminal-reachable context — so Ctrl+D is EOF again and splits live on
 * Windows Terminal's Alt+Shift+Plus/Minus chords.
 */
import {
  KeybindingResolver,
  resolveBindings,
  windowsResolverBindings,
  type KeyEventLike,
  type MatchContext,
} from "@cmux-win/keybindings";
import { useWorkspaceStore, workspaceSurfaceCount, type CanvasPane } from "../store/workspaceStore";
import { collectSurfaces } from "../store/tree";
import { directionalTarget, getPane, paneRect } from "../pane-registry";
import { useRightSidebarStore } from "../store/rightSidebarStore";
import { usePaletteStore } from "../palette-store";
import {
  dispatchNotifAction,
  navigateTo,
  useNotificationStore,
} from "../store/notificationStore";

/**
 * Actions cmux-win implements today. Everything else in the catalog stays out
 * of the resolver (keystrokes fall through to the shell) and out of the
 * palette (hidden rather than greyed, to keep the list honest).
 */
export const IMPLEMENTED_ACTIONS: ReadonlySet<string> = new Set([
  "toggleSidebar",
  "newTab",
  "newWindow",
  "newBrowserWorkspace",
  "closeTab",
  "closeWorkspace",
  "selectWorkspaceByNumber",
  "splitRight",
  "splitDown",
  "equalizeSplits",
  "focusLeft",
  "focusRight",
  "focusUp",
  "focusDown",
  "commandPalette",
  "commandPaletteNext",
  "commandPalettePrevious",
  "find",
  "hideFind",
  // M3a: notifications.
  "showNotifications",
  "jumpToUnread",
  "markOldestUnreadAndJumpNext",
  // M7: settings.
  "openSettings",
  // M9: right-sidebar Dock (toggle + mode switches), canvas, saved layouts.
  "toggleFileExplorer",
  "focusRightSidebar",
  "switchRightSidebarToFiles",
  "switchRightSidebarToSessions",
  "switchRightSidebarToFeed",
  "switchRightSidebarToDock",
  "toggleCanvasLayout",
  "saveLayoutTemplate",
]);

/** Map a right-sidebar switch action id → the cmux-win Dock panel id it shows. */
const SIDEBAR_MODE: Record<string, string> = {
  switchRightSidebarToFiles: "files",
  switchRightSidebarToSessions: "tasks",
  switchRightSidebarToFeed: "feed",
  switchRightSidebarToDock: "notifications",
};

/**
 * Seed canvas-pane rects from the live split-pane rects (cmux seedFromSplitFrames):
 * measure each surface's pane rect relative to its workspace-view container so
 * the canvas initially looks like the tiled layout.
 */
function canvasSeedRects(workspaceId: string): Record<string, CanvasPane> {
  const s = useWorkspaceStore.getState();
  const ws = s.workspaces.find((w) => w.id === workspaceId);
  if (!ws) return {};
  const container = document.querySelector(`.workspace-view[data-workspace-id="${workspaceId}"]`);
  const base = container?.getBoundingClientRect();
  const seed: Record<string, CanvasPane> = {};
  for (const sid of collectSurfaces(ws.tree)) {
    const r = paneRect(sid);
    if (!r) continue;
    seed[sid] = {
      surfaceId: sid,
      x: Math.max(0, r.left - (base?.left ?? 0)),
      y: Math.max(0, r.top - (base?.top ?? 0)),
      width: Math.max(200, r.width),
      height: Math.max(120, r.height),
    };
  }
  return seed;
}

/** Build a resolver from the given user overrides, filtered to implemented actions. */
function buildResolver(userBindings: Record<string, unknown> = {}): KeybindingResolver {
  const resolved = resolveBindings(userBindings);
  if (resolved.conflicts.length > 0) {
    console.warn(
      `[cmux-win] ${resolved.conflicts.length} shortcut conflict(s):`,
      resolved.conflicts.map((c) => `${c.chord} → ${c.actionIds.join(", ")}`).join("; "),
    );
  }
  return new KeybindingResolver(
    resolved.bindings.filter((binding) => IMPLEMENTED_ACTIONS.has(binding.actionId)),
  );
}

// One resolver for the whole window; bindings restricted to implemented
// actions so unimplemented chords keep their terminal meaning. Rebuilt on
// every cmux.json reload via onConfigChanged (O(bindings)).
let resolver = new KeybindingResolver(
  windowsResolverBindings().filter((binding) => IMPLEMENTED_ACTIONS.has(binding.actionId)),
);

let lastBindingsKey = "";

/**
 * Rebuild the resolver from user `shortcuts.bindings` on config reload. A no-op
 * when the bindings are byte-identical to the last applied set (perf: no churn
 * when an unrelated config section changed).
 */
export function onConfigChanged(
  shortcutBindings: Record<string, unknown> = {},
): void {
  const key = JSON.stringify(shortcutBindings);
  if (key === lastBindingsKey) return;
  lastBindingsKey = key;
  resolver = buildResolver(shortcutBindings);
  resolver.reset();
}

function matchContext(): MatchContext {
  return { commandPaletteVisible: usePaletteStore.getState().open };
}

/** Focus the xterm of the active workspace's focused surface (post-mutation). */
function refocusActive(): void {
  const s = useWorkspaceStore.getState();
  const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
  if (!ws) return;
  // Defer so the pane for a freshly-created surface has mounted.
  queueMicrotask(() => getPane(ws.focusedSurfaceId)?.focus());
}

function activeWorkspace() {
  const s = useWorkspaceStore.getState();
  return s.workspaces.find((w) => w.id === s.activeWorkspaceId);
}

/**
 * Runs a catalog action. Returns true when the action was handled (the
 * keystroke must not reach the shell). `digit` carries the pressed digit for
 * numbered families (selectWorkspaceByNumber).
 */
export function executeAction(actionId: string, digit?: number): boolean {
  const store = useWorkspaceStore.getState();
  const palette = usePaletteStore.getState();

  switch (actionId) {
    case "newTab": // cmux label: "New Workspace"
      store.newWorkspace();
      refocusActive();
      return true;

    case "newBrowserWorkspace": // cmux "New Browser Workspace"
      store.newWorkspace({ kind: "browser", url: "about:blank" });
      refocusActive();
      return true;

    case "newWindow": // cmux "New Window" (Ctrl+Shift+N) — a new peer window.
      window.cwinmux.newWindow();
      return true;

    case "closeWorkspace": {
      const ws = activeWorkspace();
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

    case "closeTab": {
      // cmux closes the focused tab; cmux-win's M2 model has one terminal per
      // pane, so this closes the focused surface (pane).
      const ws = activeWorkspace();
      if (!ws) return true;
      store.closeSurface(ws.focusedSurfaceId);
      refocusActive();
      return true;
    }

    case "selectWorkspaceByNumber": {
      if (digit === undefined) return true;
      store.selectWorkspaceByIndex(digit - 1);
      refocusActive();
      return true;
    }

    case "splitRight":
      store.splitRight();
      refocusActive();
      return true;

    case "splitDown":
      store.splitDown();
      refocusActive();
      return true;

    case "equalizeSplits":
      store.equalizeSplits();
      return true;

    case "toggleSidebar":
      store.toggleSidebar();
      return true;

    case "focusLeft":
    case "focusRight":
    case "focusUp":
    case "focusDown": {
      const ws = activeWorkspace();
      if (!ws) return true;
      const dir = actionId.slice("focus".length).toLowerCase() as
        | "left"
        | "right"
        | "up"
        | "down";
      const target = directionalTarget(ws.focusedSurfaceId, collectSurfaces(ws.tree), dir);
      if (target) {
        store.focusSurface(ws.id, target);
        getPane(target)?.focus();
      }
      return true;
    }

    case "commandPalette":
      palette.togglePalette();
      return true;

    case "commandPaletteNext":
      if (!palette.open) return false;
      palette.moveSelection(1);
      return true;

    case "commandPalettePrevious":
      if (!palette.open) return false;
      palette.moveSelection(-1);
      return true;

    case "find": {
      const ws = activeWorkspace();
      if (!ws) return true;
      getPane(ws.focusedSurfaceId)?.setFindBarOpen(true);
      return true;
    }

    case "hideFind": {
      const ws = activeWorkspace();
      if (!ws) return true;
      getPane(ws.focusedSurfaceId)?.setFindBarOpen(false);
      return true;
    }

    case "openSettings":
      // cmux Cmd+, / Windows Ctrl+, — open the Settings window.
      window.cwinmux.openSettings();
      return true;

    // ── M9: right-sidebar Dock ─────────────────────────────────────────────
    case "toggleFileExplorer": {
      // cmux Ctrl+Alt+B — toggle the right sidebar for the active workspace.
      useRightSidebarStore.getState().toggle(store.activeWorkspaceId);
      return true;
    }

    case "focusRightSidebar": {
      // Ctrl+Shift+E — reveal the sidebar (Files) and let it take focus.
      useRightSidebarStore.getState().showPanel(store.activeWorkspaceId, "files");
      return true;
    }

    case "switchRightSidebarToFiles":
    case "switchRightSidebarToSessions":
    case "switchRightSidebarToFeed":
    case "switchRightSidebarToDock": {
      const mode = SIDEBAR_MODE[actionId] ?? "files";
      useRightSidebarStore.getState().showPanel(store.activeWorkspaceId, mode);
      return true;
    }

    // ── M9: canvas layout ─────────────────────────────────────────────────
    case "toggleCanvasLayout": {
      const wsId = store.activeWorkspaceId;
      const ws = activeWorkspace();
      if (!ws) return true;
      // Seed from the current split rects only when entering canvas.
      const seed = ws.layoutMode === "canvas" ? undefined : canvasSeedRects(wsId);
      store.toggleCanvas(wsId, seed);
      refocusActive();
      return true;
    }

    // ── M9: saved layouts ─────────────────────────────────────────────────
    case "saveLayoutTemplate": {
      // Ctrl+Alt+S — prompt for a name, capture the active workspace's shape.
      const name =
        typeof window !== "undefined" && typeof window.prompt === "function"
          ? window.prompt("Save layout as:")
          : null;
      if (name && name.trim().length > 0) {
        void window.cwinmux.layoutSave(name.trim());
      }
      return true;
    }

    case "showNotifications":
      // cmux Cmd+I / Windows Ctrl+I — toggle the notification panel.
      useNotificationStore.getState().togglePanel();
      return true;

    case "jumpToUnread":
      // Cmd+Shift+U — navigate to the latest unread notification.
      void dispatchNotifAction({ type: "jumpToLatestUnread" }).then((target) =>
        navigateTo(target),
      );
      return true;

    case "markOldestUnreadAndJumpNext":
      // Cmd+Ctrl+U — mark the current as oldest unread, jump to the next.
      void dispatchNotifAction({ type: "markOldestUnreadAndJumpNext" }).then((target) =>
        navigateTo(target),
      );
      return true;

    default:
      return false; // not implemented — let the keystroke fall through
  }
}

/**
 * Resolver front door shared by the terminal key handler and the window
 * listener. Returns true when the keystroke was consumed.
 */
export function handleKeyEvent(ev: KeyEventLike): boolean {
  const match = resolver.handleKey(ev, matchContext());
  if (match === null) return false;
  if (match.type === "pending") return true; // armed chord prefix — swallow
  return executeAction(match.actionId, match.digit);
}

/**
 * xterm custom key handler body (keydown only). Returns true when handled —
 * the caller returns `false` to xterm so the stroke never reaches the PTY.
 */
export function handleTerminalKeyEvent(ev: KeyboardEvent): boolean {
  if (ev.type !== "keydown") return false;
  return handleKeyEvent(ev);
}

/**
 * Install the window-level keydown listener (non-terminal focus). Terminals
 * route through handleTerminalKeyEvent from their custom key handler, so this
 * guard skips events already targeting an xterm textarea to avoid double-fire.
 * Returns an unsubscribe.
 */
export function installWindowKeybindings(): () => void {
  const onKeyDown = (ev: KeyboardEvent): void => {
    const target = ev.target as HTMLElement | null;
    // The terminal owns its own dispatch via attachCustomKeyEventHandler.
    if (target && target.closest(".xterm")) return;
    // Don't hijack typing in text inputs (find bar, rename field, palette —
    // the palette input runs its own navigation keys).
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    ) {
      return;
    }
    if (handleKeyEvent(ev)) {
      ev.preventDefault();
      ev.stopPropagation();
    }
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
