/**
 * Canvas layout view (M9) — cmux's freeform pane arrangement, on Windows. When
 * a workspace is in canvas mode, its surfaces render as absolutely-positioned
 * floating panes over a canvas background: drag the title strip to move, the
 * bottom-right corner to resize, and focusing a pane raises it (z-order = the
 * store's canvasPanes array order). The same surface leaves (TerminalPane /
 * PanelPane) mount here, so the terminal instances survive the split↔canvas
 * toggle (reparent, no respawn).
 *
 * Perf contract: during a drag we mutate the pane element's style directly (no
 * store writes); the new rect is committed to the store only on pointer-up.
 */
import { memo, useCallback, useRef } from "react";
import { TerminalPane } from "./TerminalPane";
import { PanelPane } from "./PanelPane";
import { useWorkspaceStore, type CanvasPane } from "./store/workspaceStore";

const TITLE_H = 30; // cmux CanvasPaneTitleBarView height.
const MIN_W = 200;
const MIN_H = 120; // cmux CanvasMetrics min pane size.

function LeafContent({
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
}

const FloatingPane = memo(function FloatingPane({
  pane,
  workspaceId,
  focused,
  title,
  onFocusRequest,
}: {
  pane: CanvasPane;
  workspaceId: string;
  focused: boolean;
  title: string;
  onFocusRequest: (surfaceId: string) => void;
}) {
  const elRef = useRef<HTMLDivElement>(null);
  const setCanvasPaneRect = useWorkspaceStore((s) => s.setCanvasPaneRect);
  const bringToFront = useWorkspaceStore((s) => s.bringCanvasPaneToFront);

  const beginDrag = useCallback(
    (e: React.PointerEvent<HTMLDivElement>, mode: "move" | "resize") => {
      e.preventDefault();
      e.stopPropagation();
      const el = elRef.current;
      if (!el) return;
      onFocusRequest(pane.surfaceId);
      bringToFront(workspaceId, pane.surfaceId);
      const startX = e.clientX;
      const startY = e.clientY;
      const orig = { x: pane.x, y: pane.y, width: pane.width, height: pane.height };
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add("canvas-dragging");
      let next = { ...orig };
      const move = (ev: PointerEvent): void => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (mode === "move") {
          next = { ...orig, x: Math.max(0, orig.x + dx), y: Math.max(0, orig.y + dy) };
          el.style.left = `${next.x}px`;
          el.style.top = `${next.y}px`;
        } else {
          next = {
            ...orig,
            width: Math.max(MIN_W, orig.width + dx),
            height: Math.max(MIN_H, orig.height + dy),
          };
          el.style.width = `${next.width}px`;
          el.style.height = `${next.height}px`;
        }
      };
      const up = (ev: PointerEvent): void => {
        document.body.classList.remove("canvas-dragging");
        handle.releasePointerCapture(ev.pointerId);
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        // Commit the final rect to the store (single write, on drop).
        setCanvasPaneRect(workspaceId, pane.surfaceId, next);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    },
    [bringToFront, onFocusRequest, pane, setCanvasPaneRect, workspaceId],
  );

  return (
    <div
      ref={elRef}
      className={focused ? "canvas-pane focused" : "canvas-pane"}
      data-surface-id={pane.surfaceId}
      style={{ left: pane.x, top: pane.y, width: pane.width, height: pane.height }}
      onMouseDown={() => onFocusRequest(pane.surfaceId)}
    >
      <div
        className="canvas-pane-titlebar"
        data-testid="canvas-titlebar"
        style={{ height: TITLE_H }}
        onPointerDown={(e) => beginDrag(e, "move")}
      >
        <span className="canvas-pane-title">{title}</span>
      </div>
      <div className="canvas-pane-content">
        <LeafContent
          surfaceId={pane.surfaceId}
          workspaceId={workspaceId}
          focused={focused}
          onFocusRequest={onFocusRequest}
        />
      </div>
      <div
        className="canvas-pane-resize"
        data-testid="canvas-resize"
        onPointerDown={(e) => beginDrag(e, "resize")}
      />
    </div>
  );
});

export const CanvasView = memo(function CanvasView({
  workspaceId,
  canvasPanes,
  focusedSurfaceId,
  onFocusRequest,
}: {
  workspaceId: string;
  canvasPanes: CanvasPane[];
  focusedSurfaceId: string;
  onFocusRequest: (surfaceId: string) => void;
}) {
  const surfaces = useWorkspaceStore((s) => s.surfaces);
  return (
    <div className="canvas-root" data-testid="canvas-root">
      {canvasPanes.map((pane, z) => (
        <div key={pane.surfaceId} className="canvas-pane-z" style={{ zIndex: 10 + z }}>
          <FloatingPane
            pane={pane}
            workspaceId={workspaceId}
            focused={pane.surfaceId === focusedSurfaceId}
            title={surfaces[pane.surfaceId]?.title ?? surfaces[pane.surfaceId]?.shell ?? pane.surfaceId}
            onFocusRequest={onFocusRequest}
          />
        </div>
      ))}
    </div>
  );
});
