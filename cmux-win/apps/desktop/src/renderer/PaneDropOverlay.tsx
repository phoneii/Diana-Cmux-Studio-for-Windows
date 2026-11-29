/**
 * Drag a pane by the grip in its header and drop it (owner 2026-11-29):
 * middle of a pane = swap, a pane's side = split there, the project's outer
 * edge = span that whole side (e.g. full width along the bottom).
 */
import { useState, type DragEvent, type ReactElement } from "react";
import { create } from "zustand";
import type { DropZone, TreeNode } from "./store/tree";
import { collectSurfaces } from "./store/tree";
import { paneRect } from "./pane-registry";
import { useWorkspaceStore } from "./store/workspaceStore";

export const PANE_MIME = "application/x-cmux-pane";
const EDGE_PX = 28;

export const usePaneDrag = create<{ dragging: { surfaceId: string; workspaceId: string } | null; set: (d: { surfaceId: string; workspaceId: string } | null) => void }>((set) => ({
  dragging: null,
  set: (dragging) => set({ dragging }),
}));

interface Box { left: number; top: number; width: number; height: number }
export interface DropPick { zone: DropZone; target: string | null; box: Box; label: string }

const LABEL: Record<DropZone, string> = {
  swap: "สลับตำแหน่งกับช่องนี้",
  left: "วางทางซ้ายของช่องนี้",
  right: "วางทางขวาของช่องนี้",
  top: "วางด้านบนของช่องนี้",
  bottom: "วางด้านล่างของช่องนี้",
  "edge-left": "วางซ้ายสุด (สูงเต็มจอ)",
  "edge-right": "วางขวาสุด (สูงเต็มจอ)",
  "edge-top": "วางบนสุด (กว้างเต็มจอ)",
  "edge-bottom": "วางล่างสุด (กว้างเต็มจอ)",
};

/** Which zone the pointer (x, y, relative to the project area w×h) is over. Pure for tests. */
export function pickZone(x: number, y: number, w: number, h: number, panes: ReadonlyArray<{ id: string; box: Box }>, dragged: string): DropPick | null {
  const edge: [DropZone, boolean, Box][] = [
    ["edge-bottom", y > h - EDGE_PX, { left: 0, top: h * 0.68, width: w, height: h * 0.32 }],
    ["edge-top", y < EDGE_PX, { left: 0, top: 0, width: w, height: h * 0.32 }],
    ["edge-left", x < EDGE_PX, { left: 0, top: 0, width: w * 0.4, height: h }],
    ["edge-right", x > w - EDGE_PX, { left: w * 0.6, top: 0, width: w * 0.4, height: h }],
  ];
  for (const [zone, hit, box] of edge) if (hit) return { zone, target: null, box, label: LABEL[zone] };
  const pane = panes.find((p) => x >= p.box.left && x < p.box.left + p.box.width && y >= p.box.top && y < p.box.top + p.box.height);
  if (!pane) return null;
  const { left, top, width, height } = pane.box;
  const fx = (x - left) / width;
  const fy = (y - top) / height;
  if (pane.id === dragged) return null;
  if (fx > 0.3 && fx < 0.7 && fy > 0.3 && fy < 0.7) return { zone: "swap", target: pane.id, box: pane.box, label: LABEL.swap };
  const side = ([["left", fx], ["right", 1 - fx], ["top", fy], ["bottom", 1 - fy]] as const).reduce((a, b) => (b[1] < a[1] ? b : a))[0];
  const box =
    side === "left" ? { left, top, width: width / 2, height } :
    side === "right" ? { left: left + width / 2, top, width: width / 2, height } :
    side === "top" ? { left, top, width, height: height / 2 } :
    { left, top: top + height / 2, width, height: height / 2 };
  return { zone: side, target: pane.id, box, label: LABEL[side] };
}

export function PaneDropOverlay({ workspaceId, tree }: { workspaceId: string; tree: TreeNode }): ReactElement | null {
  const dragging = usePaneDrag((s) => s.dragging);
  const [pick, setPick] = useState<DropPick | null>(null);
  if (!dragging || dragging.workspaceId !== workspaceId) return null;

  const compute = (event: DragEvent<HTMLDivElement>): DropPick | null => {
    const area = event.currentTarget.getBoundingClientRect();
    const panes = collectSurfaces(tree).flatMap((id) => {
      const r = paneRect(id);
      return r ? [{ id, box: { left: r.left - area.left, top: r.top - area.top, width: r.width, height: r.height } }] : [];
    });
    return pickZone(event.clientX - area.left, event.clientY - area.top, area.width, area.height, panes, dragging.surfaceId);
  };

  return (
    <div className="pane-drop-overlay"
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = "move"; const p = compute(e); if (p?.zone !== pick?.zone || p?.target !== pick?.target) setPick(p); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setPick(null); }}
      onDrop={(e) => {
        e.preventDefault();
        const p = compute(e);
        usePaneDrag.getState().set(null);
        setPick(null);
        if (p) useWorkspaceStore.getState().movePane(workspaceId, dragging.surfaceId, p.target, p.zone);
      }}>
      {pick && <div className="pane-drop-target" style={{ left: pick.box.left, top: pick.box.top, width: pick.box.width, height: pick.box.height }}><span>{pick.label}</span></div>}
      {!pick && <div className="pane-drop-hint">ลากไปกลางช่อง = สลับ · ขอบช่อง = แบ่งข้าง · ขอบจอ = เต็มด้าน</div>}
    </div>
  );
}
