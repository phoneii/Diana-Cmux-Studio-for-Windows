import { memo, useCallback, useRef } from "react";
import type { XtermTheme } from "../shared/ipc";
import type { SplitNode, TreeNode } from "./store/tree";
import { TerminalPane } from "./TerminalPane";
import { useWorkspaceStore } from "./store/workspaceStore";

interface NodeProps {
  node: TreeNode;
  workspaceId: string;
  focusedSurfaceId: string;
  theme: XtermTheme | null;
  onSpawned: (surfaceId: string, runtime: { pid: number; shell: string; cwd: string }) => void;
  onFocusRequest: (surfaceId: string) => void;
}

/** Recursive split-node renderer with a draggable divider. */
const SplitNodeView = memo(function SplitNodeView({
  node,
  ...rest
}: NodeProps & { node: SplitNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const setRatio = useWorkspaceStore((s) => s.setRatio);
  const horizontal = node.orientation === "horizontal";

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
      <div className="split-child" style={{ flexBasis: pct }}>
        <RenderNode {...rest} node={node.first} />
      </div>
      <div
        className={`split-divider ${node.orientation}`}
        onPointerDown={onPointerDown}
        data-divider-for={node.id}
        role="separator"
        aria-orientation={horizontal ? "vertical" : "horizontal"}
      />
      <div className="split-child grow">
        <RenderNode {...rest} node={node.second} />
      </div>
    </div>
  );
});

function RenderNode(props: NodeProps) {
  const { node } = props;
  if (node.type === "leaf") {
    return (
      <TerminalPane
        surfaceId={node.surfaceId}
        focused={node.surfaceId === props.focusedSurfaceId}
        theme={props.theme}
        onSpawned={props.onSpawned}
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
  theme: XtermTheme | null;
}

/**
 * Renders one workspace's split tree. All workspaces stay mounted (inactive
 * ones hidden) so their PTYs and scrollback survive workspace switches; only
 * the active workspace is visible.
 */
export const WorkspaceView = memo(function WorkspaceView({
  workspaceId,
  tree,
  focusedSurfaceId,
  active,
  theme,
}: WorkspaceViewProps) {
  const setSurfaceRuntime = useWorkspaceStore((s) => s.setSurfaceRuntime);
  const focusSurface = useWorkspaceStore((s) => s.focusSurface);

  const onFocusRequest = useCallback(
    (surfaceId: string) => focusSurface(workspaceId, surfaceId),
    [focusSurface, workspaceId],
  );

  return (
    <div
      className={active ? "workspace-view active" : "workspace-view"}
      data-workspace-id={workspaceId}
      aria-hidden={!active}
    >
      <RenderNode
        node={tree}
        workspaceId={workspaceId}
        focusedSurfaceId={focusedSurfaceId}
        theme={theme}
        onSpawned={setSurfaceRuntime}
        onFocusRequest={onFocusRequest}
      />
    </div>
  );
});
