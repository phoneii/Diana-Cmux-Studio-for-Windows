/**
 * M6: a non-terminal surface = one leaf hosting a native WebContentsView that
 * the main process composites over this pane's content rect. This React
 * component owns only the pane's DOM box + chrome:
 *   - browser: a top address-bar (BrowserChrome) + an empty content region.
 *   - markdown / diff: a thin header (file/title) + an empty content region.
 * The content region is intentionally empty in the DOM — main paints the live
 * view on top of it. On mount the pane registers its content rect so the panel
 * compositor can position the view; a ResizeObserver re-syncs on reflow.
 *
 * Panels also register a terminal-shaped PaneHandle (serialize → "", pid →
 * null, find no-ops) so directional focus, the control facade, and the e2e
 * layout hooks treat them uniformly — the terminal-only pid assertions in older
 * suites never target a panel surface.
 */
import { memo, useEffect, useRef } from "react";
import { BrowserChrome } from "./BrowserChrome";
import { registerPane, unregisterPane } from "./pane-registry";
import { registerPanel, unregisterPanel } from "./panel-registry";
import { scheduleSync } from "./panel-compositor";
import { closePane } from "./pane-close";
import { CloseIcon } from "./icons";
import { useWorkspaceStore, type SurfaceKind } from "./store/workspaceStore";

export interface PanelPaneProps {
  surfaceId: string;
  workspaceId: string;
  kind: Exclude<SurfaceKind, "terminal">;
  focused: boolean;
  onFocusRequest: (surfaceId: string) => void;
}

/** Compact basename for the markdown/diff header label. */
function labelFor(kind: SurfaceKind, filePath: string | null, title: string | null): string {
  if (title && title.trim()) return title;
  if (kind === "diff") return filePath ? `git diff · ${basename(filePath)}` : "git diff";
  if (kind === "markdown") return filePath ? basename(filePath) : "Markdown";
  return "";
}

function basename(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? p;
}

function PanelPaneImpl({ surfaceId, workspaceId, kind, focused, onFocusRequest }: PanelPaneProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const onFocusRef = useRef(onFocusRequest);
  onFocusRef.current = onFocusRequest;

  // Header label follows the surface's title/filePath (cheap narrow selector).
  const title = useWorkspaceStore((s) => s.surfaces[surfaceId]?.title ?? null);
  const filePath = useWorkspaceStore((s) => s.surfaces[surfaceId]?.filePath ?? null);
  const label = labelFor(kind, filePath, title);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;

    registerPanel(surfaceId, {
      getContentRect: () => contentRef.current?.getBoundingClientRect() ?? null,
    });
    // Terminal-shaped handle so directional focus / control facade / e2e hooks
    // treat panels uniformly (no PTY, no scrollback, no find bar).
    registerPane(surfaceId, {
      getRect: () => contentRef.current?.getBoundingClientRect() ?? null,
      focus: () => window.cwinmux.browserNavigate({ surfaceId, action: "focus" }),
      serialize: () => "",
      getPid: () => null,
      findBarOpen: () => false,
      setFindBarOpen: () => {},
    });

    // Re-composite whenever the content box changes size/position.
    const ro = new ResizeObserver(() => scheduleSync());
    ro.observe(content);
    scheduleSync();

    return () => {
      ro.disconnect();
      unregisterPanel(surfaceId);
      unregisterPane(surfaceId);
      scheduleSync();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [surfaceId]);

  return (
    <div
      className={focused ? `panel-pane ${kind} focused` : `panel-pane ${kind}`}
      data-surface-id={surfaceId}
      data-kind={kind}
      data-workspace-id={workspaceId}
      onMouseDown={() => onFocusRef.current(surfaceId)}
    >
      {kind === "browser" ? (
        <BrowserChrome surfaceId={surfaceId} />
      ) : (
        <div className="panel-header" data-testid="panel-header">
          <span className="panel-header-label">{label}</span>
          {/* A viewer has no process, so no confirm. mousedown is stopped so the
              pane being closed is not focused first. */}
          <button
            type="button"
            className="pane-close"
            aria-label={`Close ${label} pane`}
            title="Close pane"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              closePane(surfaceId);
            }}
          >
            <CloseIcon />
          </button>
        </div>
      )}
      {/* Native WebContentsView is composited over this region by main. */}
      <div className="panel-content" ref={contentRef} data-testid="panel-content" />
    </div>
  );
}

export const PanelPane = memo(PanelPaneImpl);
