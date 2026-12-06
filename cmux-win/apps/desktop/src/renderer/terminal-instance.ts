/**
 * Terminal instance cache — xterm + PTY lifetime decoupled from React mounts.
 *
 * ROOT CAUSE of the ghost "[process exited with code 0]" line: splitting a
 * pane restructures the split tree, so React reconciliation replaces the leaf
 * position with a SplitNodeView and the existing TerminalPane UNMOUNTS and
 * REMOUNTS (same surfaceId, different parent element). The old mount's
 * cleanup killed the PTY; the remount respawned it; and the `term:exit` event
 * from the kill (exit code 0) arrived AFTER the remount subscribed, painting
 * the exited-line into the fresh shell — plus the split wiped scrollback and
 * churned pids as a side effect.
 *
 * FIX: terminal instances (xterm + addons + IPC subscriptions + the spawned
 * PTY) live HERE, keyed by surfaceId, for as long as the surface exists in
 * the workspace store. TerminalPane just parents the instance's DOM element
 * into its container on mount and detaches on unmount — a split now reparents
 * the same live terminal (same PTY, same scrollback, no exit round-trip).
 * Instances are destroyed by a store subscription when their surface leaves
 * the store (close pane / close workspace / CLI close), which is the only
 * moment the PTY should die.
 */
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { SerializeAddon } from "@xterm/addon-serialize";
import type { XtermTheme } from "../shared/ipc";
import { useWorkspaceStore } from "./store/workspaceStore";
import { handleTerminalKeyEvent } from "./keybindings/dispatch";
import { useDianaStore } from "./diana-state";
import { useConfigStore } from "./store/configStore";
import { terminalPreferences } from "./terminal-preferences";
import { resolveSurfaceProfile } from "./account-form";
import { installImageInput, isPasteChord, pasteFromClipboard } from "./image-input";
import { keypressOnlyText } from "./keypress-keys";
import { isCopyChord } from "./copy-chord";

/** Pre-theme fallback so the first paint isn't a white flash. */
const FALLBACK_THEME = {
  background: "#1e1e1e",
  foreground: "#d4d4d4",
  cursor: "#d4d4d4",
} as const;

/** Dim divider between restored history and live output (M3b). */
const RESTORE_DIVIDER = "\r\n\x1b[2m── session restored ──\x1b[0m\r\n";

/**
 * Per-surface restore payload, primed at boot (before render) from the session
 * snapshot. Consumed once when the surface's terminal first opens: scrollback +
 * divider are written into the fresh xterm BEFORE the PTY attaches, and the PTY
 * respawns at the saved shell/cwd/distro (INTEGRATION.md restore flow).
 */
export interface RestoreSurface {
  scrollback: string | null;
  cwd: string | null;
  shell: string;
  distro?: string | null;
  /**
   * M5: agent resume command to re-run after respawn (`claude --resume <id>`)
   * when the snapshot recorded an active agent session for this surface.
   */
  resumeCommand?: string | null;
}

const restoreData = new Map<string, RestoreSurface>();

/** Prime restore payloads keyed by surfaceId (call once, pre-render). */
export function primeRestore(map: Record<string, RestoreSurface>): void {
  for (const [id, data] of Object.entries(map)) restoreData.set(id, data);
}

export interface TerminalInstance {
  readonly surfaceId: string;
  readonly term: Terminal;
  readonly search: SearchAddon;
  /** The DOM element xterm renders into; reparented across React mounts. */
  readonly hostEl: HTMLDivElement;
  pid: number | null;
  /** Parent the terminal into a mounted container and (first time) open it. */
  attach(container: HTMLElement): void;
  /** Remove from the DOM (React unmount); the terminal stays alive. */
  detach(): void;
  applyTheme(theme: XtermTheme): void;
  serialize(): string;
  focus(): void;
  /** Re-measure and propagate the PTY size (safe when hidden: fit no-ops). */
  fit(): void;
}

interface InternalInstance extends TerminalInstance {
  opened: boolean;
  disposed: boolean;
  cleanup: Array<() => void>;
}

const instances = new Map<string, InternalInstance>();

/** Latest theme payload — applied to new instances at creation. */
let currentTheme: XtermTheme | null = null;

export function setTerminalTheme(theme: XtermTheme | null): void {
  currentTheme = theme;
  if (theme === null) return;
  for (const inst of instances.values()) {
    inst.term.options.theme = theme;
  }
}

function createInstance(surfaceId: string, workspaceId: string): InternalInstance {
  const term = new Terminal({
    theme: currentTheme ?? FALLBACK_THEME,
    ...terminalPreferences(useConfigStore.getState().config.terminal),
    cursorBlink: true,
    allowProposedApi: true,
  });

  const fit = new FitAddon();
  term.loadAddon(fit);
  const search = new SearchAddon();
  term.loadAddon(search);
  term.loadAddon(
    new WebLinksAddon((event, uri) => {
      event.preventDefault();
      window.cwinmux.openExternal(uri);
    }),
  );
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = "11";
  const serialize = new SerializeAddon();
  term.loadAddon(serialize);

  // Chord routing through the ONE dispatch layer; handled chords return false
  // to xterm so they never reach the PTY, everything else falls through.
  // Paste chords bypass xterm (which would send ^V) and use the one clipboard
  // path: text, copied files, or a saved screenshot path for AI CLIs.
  term.attachCustomKeyEventHandler((ev) => {
    // Ctrl+C with a selection (or Ctrl+Shift+C) copies instead of interrupting.
    if (isCopyChord(ev, term.hasSelection())) {
      if (ev.type === "keydown") {
        ev.preventDefault();
        const text = term.getSelection();
        if (text) void navigator.clipboard.writeText(text).catch(() => undefined);
        term.clearSelection();
      }
      return false;
    }
    if (isPasteChord(ev)) {
      if (ev.type === "keydown") {
        ev.preventDefault();
        pasteFromClipboard(term, surfaceId);
      }
      return false;
    }
    if (handleTerminalKeyEvent(ev)) return false;
    // Space and capitals go out on keydown, not on a keypress that some panes lose.
    const text = keypressOnlyText(ev);
    if (text !== null) {
      ev.preventDefault();
      term.input(text);
      return false;
    }
    return true;
  });

  // The PTY host answers DA1 locally; suppress xterm's duplicate late reply.
  const da1Handler = term.parser.registerCsiHandler({ final: "c" }, () => true);

  const hostEl = document.createElement("div");
  hostEl.className = "terminal-host";

  const cleanup: Array<() => void> = [];
  cleanup.push(() => da1Handler.dispose());
  cleanup.push(installImageInput(hostEl, term, surfaceId));

  const inst: InternalInstance = {
    surfaceId,
    term,
    search,
    hostEl,
    pid: null,
    opened: false,
    disposed: false,
    cleanup,

    attach(container: HTMLElement): void {
      if (inst.disposed) return;
      container.appendChild(hostEl);
      if (!inst.opened) {
        inst.opened = true;
        term.open(hostEl);
        try {
          const webgl = new WebglAddon();
          webgl.onContextLoss(() => webgl.dispose());
          term.loadAddon(webgl);
        } catch (err) {
          console.warn("[cmux-win] WebGL addon unavailable, using default renderer:", err);
        }
        inst.fit();
        // A fresh PTY assumes a blank viewport at row 1. Keep restored output
        // above it in scrollback so native cursor moves cannot overwrite history.
        const restore = restoreData.get(surfaceId);
        if (restore) {
          if (restore.scrollback) term.write(restore.scrollback);
          term.write(`\x1b[?1049l\x1b[!p\x1b[${term.rows};1H${RESTORE_DIVIDER}${"\r\n".repeat(term.rows)}\x1b[H`, () => {
            if (!inst.disposed) spawn();
          });
        } else spawn();
      } else {
        // Reparented (split restructure): re-measure in the new box.
        inst.fit();
      }
    },

    detach(): void {
      hostEl.remove();
    },

    applyTheme(theme: XtermTheme): void {
      term.options.theme = theme;
    },

    serialize: () => serialize.serialize(),
    focus: () => term.focus(),

    fit(): void {
      if (inst.disposed || !inst.opened) return;
      const apply = () => {
        if (inst.disposed || !hostEl.isConnected) return;
        const box = hostEl.getBoundingClientRect();
        if (box.width <= 0 || box.height <= 0) return;
        fit.fit();
        if (term.cols > 0 && term.rows > 0) window.cwinmux.resize(surfaceId, term.cols, term.rows);
      };
      if (inst.pid) term.write("", apply);
      else apply();
    },
  };


  // Renderer -> host keystrokes (thin path: onData -> IPC -> host.write).
  const dataSub = term.onData((d) => window.cwinmux.write(surfaceId, d));
  cleanup.push(() => dataSub.dispose());

  // Host -> renderer output/exit (filtered by surfaceId). Exit lines are now
  // GENUINE exits only (user `exit` / EOF / crash): remounts never kill.
  cleanup.push(
    window.cwinmux.onData((e) => {
      if (e.surfaceId === surfaceId) term.write(e.data);
    }),
  );
  cleanup.push(
    window.cwinmux.onExit((e) => {
      if (e.surfaceId === surfaceId) {
        term.write(`\r\n\x1b[90m[process exited with code ${e.exitCode}]\x1b[0m\r\n`);
      }
    }),
  );

  function spawn(): void {
    // M3b restore: respawn at the saved shell/cwd/distro when this surface was
    // restored (metadata cwd was overlaid at save time — more current than the
    // original spawn dir). M4: a fresh surface picks up the shell/distro the
    // shell picker recorded on the store's SurfaceMeta ("auto" for a plain new
    // surface, or e.g. "wsl" + distro for an "Ubuntu (WSL)" workspace).
    const restore = restoreData.get(surfaceId);
    restoreData.delete(surfaceId); // consume once
    const meta = useWorkspaceStore.getState().surfaces[surfaceId];
    const profile = resolveSurfaceProfile(meta ?? {}, useDianaStore.getState().profiles);
    if (meta?.diana?.profileId && !profile) {
      term.write("\r\n\x1b[31m[Account profile is missing. Choose a configured account in a new terminal.]\x1b[0m\r\n");
      return;
    }
    if (profile) useWorkspaceStore.getState().setSurfaceProfile(surfaceId, profile);
    const requestedShell = restore?.shell ?? meta?.shell ?? "auto";
    const requestedDistro = restore?.distro ?? meta?.distro ?? undefined;
    // M5: a fresh resume surface carries its session cwd on the store meta; a
    // restored surface carries it on the primed RestoreSurface.
    const requestedCwd = restore?.cwd ?? meta?.cwd ?? undefined;
    // M5: command to type once the shell is up — the resume command on restore,
    // or the store's transient initialInput for a freshly-spawned resume surface.
    const initialInput = restore?.resumeCommand ?? meta?.initialInput ?? null;
    const spec: Parameters<typeof window.cwinmux.spawn>[0] = {
      ...(profile ? { profile } : {}),
      shell: requestedShell as typeof spec.shell,
      surfaceId,
      workspaceId,
      cols: term.cols,
      rows: term.rows,
    };
    if (requestedCwd) spec.cwd = requestedCwd;
    if (requestedDistro) spec.distro = requestedDistro;
    void window.cwinmux
      .spawn(spec)
      .then(({ pid, shell, cwd, windowsPty }) => {
        if (inst.disposed) {
          window.cwinmux.kill(surfaceId);
          return;
        }
        inst.pid = pid;
        // ConPTY grows the viewport with blank rows instead of pulling history back.
        if (windowsPty) term.options.windowsPty = windowsPty;
        useWorkspaceStore.getState().setSurfaceRuntime(surfaceId, { pid, shell, cwd });
        // M5: type the resume/initial command into the freshly-spawned shell.
        if (initialInput) window.cwinmux.write(surfaceId, initialInput);
        // A restored chat resumed by itself: the pane is running its agent again.
        if (restore?.resumeCommand) {
          useDianaStore.getState().markLaunched(surfaceId);
          window.cwinmux.answerTrust(surfaceId); // home-folder chats ask for trust on every resume
        }
        // Focus only when this pane is the active workspace's focused surface
        // (a CLI-created background workspace must not steal the keyboard).
        const s = useWorkspaceStore.getState();
        const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
        if (ws?.focusedSurfaceId === surfaceId) term.focus();
      })
      .catch((err) => {
        term.write(`\r\n\x1b[31m[spawn failed: ${String(err)}]\x1b[0m\r\n`);
      });
  }

  // Keep the PTY sized to the pane box (splits, divider drags, window resize).
  const ro = new ResizeObserver(() => inst.fit());
  ro.observe(hostEl);
  cleanup.push(() => ro.disconnect());

  return inst;
}

/** Get-or-create the live instance for a surface. */
export function acquireInstance(surfaceId: string, workspaceId: string): TerminalInstance {
  let inst = instances.get(surfaceId);
  if (!inst) {
    inst = createInstance(surfaceId, workspaceId);
    instances.set(surfaceId, inst);
  }
  return inst;
}

export function getInstance(surfaceId: string): TerminalInstance | undefined {
  return instances.get(surfaceId);
}

function destroyInstance(surfaceId: string): void {
  const inst = instances.get(surfaceId);
  if (!inst) return;
  instances.delete(surfaceId);
  inst.disposed = true;
  for (const fn of inst.cleanup.splice(0)) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
  window.cwinmux.kill(surfaceId);
  inst.term.dispose();
  inst.hostEl.remove();
}

// The ONLY teardown trigger: the surface left the store (pane closed,
// workspace closed — via keyboard, palette, or CLI; one mutation path).
useWorkspaceStore.subscribe((state, prev) => {
  if (state.surfaces === prev.surfaces) return;
  for (const id of instances.keys()) {
    if (!(id in state.surfaces)) destroyInstance(id);
  }
});

useConfigStore.subscribe((state, previous) => {
  const next = state.config.terminal;
  const before = previous.config.terminal;
  if (next.fontFamily === before.fontFamily && next.fontSize === before.fontSize && next.scrollback === before.scrollback) return;
  for (const instance of instances.values()) {
    Object.assign(instance.term.options, terminalPreferences(next));
    instance.fit();
  }
});
