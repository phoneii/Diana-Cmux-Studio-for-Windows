import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import type { SplitNode, TreeNode } from "./store/tree";
import { TerminalPane } from "./TerminalPane";
import { PanelPane } from "./PanelPane";
import { CanvasView } from "./CanvasView";
import { useWorkspaceStore, type CanvasPane, type LayoutMode } from "./store/workspaceStore";
import { useDianaStore } from "./diana-state";
import { collectSurfaces } from "./store/tree";
import { PaneDropOverlay } from "./PaneDropOverlay";
import { pageOf } from "./pane-pages";

interface NodeProps {
  node: TreeNode;
  workspaceId: string;
  focusedSurfaceId: string;
  onFocusRequest: (surfaceId: string) => void;
  visibleSurfaces: ReadonlySet<string> | null;
}

/** Recursive split-node renderer with a draggable divider. */
const SplitNodeView = memo(function SplitNodeView({
  node,
  ...rest
}: NodeProps & { node: SplitNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const setRatio = useWorkspaceStore((s) => s.setRatio);
  const horizontal = node.orientation === "horizontal";
  const visible = rest.visibleSurfaces;
  const firstVisible = visible === null || collectSurfaces(node.first).some((id) => visible.has(id));
  const secondVisible = visible === null || collectSurfaces(node.second).some((id) => visible.has(id));

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      const move = (ev: PointerEvent): void => {
        const box = containerRef.current?.getBoundingClientRect();
        if (!box) return;
        const ratio = horizontal
          ? (ev.clientX - box.left) / box.width
          : (ev.clientY - box.top) / box.height;
        setRatio(rest.workspaceId, node.id, ratio);
      };
      const up = (ev: PointerEvent): void => {
        el.releasePointerCapture(ev.pointerId);
        el.removeEventListener("pointermove", move);
        el.removeEventListener("pointerup", up);
      };
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    },
    [horizontal, node.id, rest.workspaceId, setRatio],
  );

  const pct = `${(node.ratio * 100).toFixed(3)}%`;

  return (
    <div
      ref={containerRef}
      className={`split-container ${node.orientation}`}
      data-node-id={node.id}
    >
      <div className="split-child" style={{ flexBasis: secondVisible ? pct : "100%", ...(!firstVisible ? { display: "none" } : {}) }}>
        <RenderNode {...rest} node={node.first} />
      </div>
      <div
        className={`split-divider ${node.orientation}`}
        onPointerDown={onPointerDown}
        data-divider-for={node.id}
        role="separator"
        style={!firstVisible || !secondVisible ? { display: "none" } : undefined}
        aria-orientation={horizontal ? "vertical" : "horizontal"}
      />
      <div className="split-child grow" style={!secondVisible ? { display: "none" } : undefined}>
        <RenderNode {...rest} node={node.second} />
      </div>
    </div>
  );
});

/** A leaf renders a terminal or a composited panel, by its surface kind. */
const LeafPane = memo(function LeafPane({
  surfaceId,
  workspaceId,
  focused,
  onFocusRequest,
}: {
  surfaceId: string;
  workspaceId: string;
  focused: boolean;
  onFocusRequest: (surfaceId: string) => void;
}) {
  // Kind is stable per surface, but read reactively so a surface that gains a
  // kind on restore/hydrate renders the right pane on first paint.
  const kind = useWorkspaceStore((s) => s.surfaces[surfaceId]?.kind ?? "terminal");
  if (kind !== "terminal") {
    return (
      <PanelPane
        surfaceId={surfaceId}
        workspaceId={workspaceId}
        kind={kind}
        focused={focused}
        onFocusRequest={onFocusRequest}
      />
    );
  }
  return (
    <TerminalPane
      surfaceId={surfaceId}
      workspaceId={workspaceId}
      focused={focused}
      onFocusRequest={onFocusRequest}
    />
  );
});

function RenderNode(props: NodeProps) {
  const { node } = props;
  if (node.type === "leaf") {
    return (
      <LeafPane
        surfaceId={node.surfaceId}
        workspaceId={props.workspaceId}
        focused={node.surfaceId === props.focusedSurfaceId}
        onFocusRequest={props.onFocusRequest}
      />
    );
  }
  return <SplitNodeView {...props} node={node} />;
}

export interface WorkspaceViewProps {
  workspaceId: string;
  tree: TreeNode;
  focusedSurfaceId: string;
  active: boolean;
  /** M9: "canvas" renders floating panes; "splits" renders the tiled tree. */
  layoutMode: LayoutMode;
  canvasPanes: CanvasPane[];
}

/**
 * Renders one workspace's split tree. All workspaces stay mounted (inactive
 * ones hidden) so their PTYs and scrollback survive workspace switches; only
 * the active workspace is visible. Terminal instances themselves live in the
 * terminal-instance cache (see terminal-instance.ts) and survive split
 * restructures too — themes are pushed straight to the cache from App.
 */
export const WorkspaceView = memo(function WorkspaceView({
  workspaceId,
  tree,
  focusedSurfaceId,
  active,
  layoutMode,
  canvasPanes,
}: WorkspaceViewProps) {
  const focusSurface = useWorkspaceStore((s) => s.focusSurface);
  const zoomed = useDianaStore((s) => s.zoomedSurface);
  const pageIndex = useDianaStore((s) => s.panePages[workspaceId] ?? 0);
  const setPanePage = useDianaStore((s) => s.setPanePage);
  const leaves = useMemo(() => collectSurfaces(tree), [tree]);
  const { page, pages, visible } = useMemo(
    () => pageOf(leaves, focusedSurfaceId, pageIndex),
    [leaves, focusedSurfaceId, pageIndex],
  );
  const visibleSurfaces = useMemo(
    () => zoomed !== null && leaves.includes(zoomed)
      ? new Set([zoomed])
      : pages > 1 ? new Set(visible) : null,
    [zoomed, leaves, pages, visible],
  );

  useEffect(() => {
    if (page !== pageIndex) setPanePage(workspaceId, page);
  }, [workspaceId, page, pageIndex, setPanePage]);

  const onFocusRequest = useCallback(
    (surfaceId: string) => focusSurface(workspaceId, surfaceId),
    [focusSurface, workspaceId],
  );

  return (
    <div
      className={
        (active ? "workspace-view active" : "workspace-view") +
        (layoutMode === "canvas" ? " canvas" : "")
      }
      data-workspace-id={workspaceId}
      data-layout-mode={layoutMode}
      aria-hidden={!active}
    >
      {layoutMode === "canvas" ? (
        <CanvasView
          workspaceId={workspaceId}
          canvasPanes={canvasPanes}
          focusedSurfaceId={focusedSurfaceId}
          onFocusRequest={onFocusRequest}
        />
      ) : (
        <>
          <RenderNode
            node={tree}
            workspaceId={workspaceId}
            focusedSurfaceId={focusedSurfaceId}
            onFocusRequest={onFocusRequest}
            visibleSurfaces={visibleSurfaces}
          />
          <PaneDropOverlay workspaceId={workspaceId} tree={tree} />
        </>
      )}
    </div>
  );
});
