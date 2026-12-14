import { memo, useCallback, useEffect, useRef, useState } from "react";
import { FindBar } from "./FindBar";
import { NotificationRing } from "./NotificationRing";
import { AgentPaneIndicator } from "./AgentPaneIndicator";
import { TerminalPaneHeader } from "./TerminalPaneHeader";
import { SleepingPane } from "./SleepingPane";
import { registerPane, unregisterPane } from "./pane-registry";
import { acquireInstance, getInstance } from "./terminal-instance";

export interface TerminalPaneProps {
  /** Stable surface id (`surface:<n>`) — one PTY per surface. */
  surfaceId: string;
  /** Owning workspace id (`workspace:<n>`) — stamped into the spawn env. */
  workspaceId: string;
  /** Whether this pane holds focus within its workspace (border styling). */
  focused: boolean;
  /** User focused this pane (click / xterm focus) — store should follow. */
  onFocusRequest: (surfaceId: string) => void;
}

/** Search-match decoration colors (overview ruler colors are required). */
const SEARCH_DECORATIONS = {
  matchBackground: "#3f638b",
  matchOverviewRuler: "#3f638b",
  activeMatchBackground: "#cdac08",
  activeMatchColorOverviewRuler: "#cdac08",
} as const;

/**
 * One terminal surface = one leaf in a workspace's split tree. The xterm
 * instance + PTY live OUTSIDE React in the terminal-instance cache (keyed by
 * surfaceId, destroyed only when the surface leaves the store); this
 * component just parents the live terminal element into its container on
 * mount and detaches on unmount. Splitting restructures the React tree and
 * remounts this component, but the terminal survives the reparent: same PTY,
 * same pid, same scrollback, and no ghost "[process exited]" line (the fix
 * for the split spawn/remount artifact — see terminal-instance.ts).
 *
 * Keystroke path stays thin and off React: xterm.onData -> IPC -> host.write
 * inside the instance; chords route through the shared dispatch layer.
 */
function TerminalPaneImpl({ surfaceId, workspaceId, focused, onFocusRequest }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  // Stable callback via ref so the attach effect stays keyed on surfaceId only.
  const onFocusRef = useRef(onFocusRequest);
  onFocusRef.current = onFocusRequest;

  const [findOpen, setFindOpen] = useState(false);
  const findOpenRef = useRef(false);
  findOpenRef.current = findOpen;
  const queryRef = useRef("");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const inst = acquireInstance(surfaceId, workspaceId);
    inst.attach(container);

    registerPane(surfaceId, {
      getRect: () => containerRef.current?.getBoundingClientRect() ?? null,
      focus: () => inst.focus(),
      serialize: () => inst.serialize(),
      getPid: () => getInstance(surfaceId)?.pid ?? null,
      findBarOpen: () => findOpenRef.current,
      setFindBarOpen: (open) => setFindOpen(open),
    });

    // Any focus landing inside this pane makes it the workspace's focused pane.
    const onFocusIn = (): void => onFocusRef.current(surfaceId);
    container.addEventListener("focusin", onFocusIn);
    const onMouseDown = (): void => onFocusRef.current(surfaceId);
    container.addEventListener("mousedown", onMouseDown);

    return () => {
      container.removeEventListener("focusin", onFocusIn);
      container.removeEventListener("mousedown", onMouseDown);
      unregisterPane(surfaceId);
      inst.detach(); // terminal + PTY stay alive; store removal destroys them
    };
    // A surface's owning workspace never changes; keyed on surfaceId only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceId]);

  const doQuery = useCallback(
    (q: string) => {
      queryRef.current = q;
      const search = getInstance(surfaceId)?.search;
      if (!q) {
        search?.clearDecorations();
        return;
      }
      search?.findNext(q, { incremental: true, decorations: SEARCH_DECORATIONS });
    },
    [surfaceId],
  );

  const doNext = useCallback(() => {
    if (queryRef.current) {
      getInstance(surfaceId)?.search.findNext(queryRef.current, {
        decorations: SEARCH_DECORATIONS,
      });
    }
  }, [surfaceId]);

  const doPrev = useCallback(() => {
    if (queryRef.current) {
      getInstance(surfaceId)?.search.findPrevious(queryRef.current, {
        decorations: SEARCH_DECORATIONS,
      });
    }
  }, [surfaceId]);

  const doClose = useCallback(() => {
    setFindOpen(false);
    queryRef.current = "";
    const inst = getInstance(surfaceId);
    inst?.search.clearDecorations();
    inst?.focus();
  }, [surfaceId]);

  return (
    <div
      className={focused ? "terminal-pane focused" : "terminal-pane"}
      data-surface-id={surfaceId}
    >
      <TerminalPaneHeader surfaceId={surfaceId} workspaceId={workspaceId} />
      {/* The instance's .terminal-host element is appended here on mount. */}
      <div className="terminal-slot" ref={containerRef} />
      {/* M3a: attention ring — a sibling overlay that subscribes to the notif
          store itself, so notification changes never re-render the terminal. */}
      <NotificationRing surfaceId={surfaceId} />
      {/* M5: subtle agent-status dot in the pane corner (active agents only). */}
      <AgentPaneIndicator surfaceId={surfaceId} />
      <SleepingPane surfaceId={surfaceId} />
      {findOpen && (
        <FindBar onQuery={doQuery} onNext={doNext} onPrev={doPrev} onClose={doClose} />
      )}
    </div>
  );
}

/**
 * Memoized: a pane only re-renders when its own `focused` changes — not when
 * a sibling splits, a divider drags, or a workspace title updates. Guards
 * against churn on the typing-latency path.
 */
export const TerminalPane = memo(TerminalPaneImpl);
