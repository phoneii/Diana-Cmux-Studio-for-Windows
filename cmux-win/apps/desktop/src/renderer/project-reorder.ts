/**
 * Drag-to-reorder for the sidebar project list, with a live preview.
 *
 * While dragging, the picked project follows the pointer and the others slide
 * out of the way to show where it will land; on release it settles into that
 * slot and the order commits through the store's one reorder path
 * (`reorderWorkspace`, persisted by session autosave). Esc cancels.
 *
 * Pointer moves write transforms straight to the DOM (no React state per
 * move); React re-renders only on start/end.
 */
import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { flushSync } from "react-dom";

const DRAG_THRESHOLD_PX = 5;
const EDGE_SCROLL_PX = 28;
const EDGE_SCROLL_STEP = 10;
const ITEM_SELECTOR = "[data-project-index]";

/** Slot the dragged item lands in: how many other items' centres are above the probe point. */
export function reorderTarget(centers: readonly number[], from: number, probeY: number): number {
  let target = 0;
  centers.forEach((center, index) => {
    if (index !== from && center < probeY) target += 1;
  });
  return target;
}

/** How far a non-dragged item slides to open the gap at `target`. */
export function previewShift(index: number, from: number, target: number, size: number): number {
  if (index === from) return 0;
  if (from < target && index > from && index <= target) return -size;
  if (from > target && index >= target && index < from) return size;
  return 0;
}

interface DragSession {
  from: number;
  target: number;
  pointerId: number;
  startY: number;
  startScroll: number;
  lastY: number;
  moved: boolean;
  items: HTMLElement[];
  centers: number[];
  size: number;
  origin: HTMLElement;
}

export interface ProjectReorder {
  /** Index being dragged (for styling), or null. */
  dragging: number | null;
  /** Spread onto the project's drag source (the row button). */
  sourceProps(index: number): {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
    onClickCapture: (event: React.MouseEvent) => void;
  };
}

export function useProjectReorder(
  scrollRef: React.RefObject<HTMLElement | null>,
  enabled: boolean,
  commit: (from: number, to: number) => void,
): ProjectReorder {
  const [dragging, setDragging] = useState<number | null>(null);
  const session = useRef<DragSession | null>(null);
  const suppressClick = useRef(false);

  const paint = useCallback(() => {
    const s = session.current;
    const container = scrollRef.current;
    if (!s || !container) return;
    const dy = s.lastY - s.startY + (container.scrollTop - s.startScroll);
    // Probe with the grab point, not the section centre: an open (taller)
    // project must land where the pointer is, not half its height later.
    s.target = reorderTarget(s.centers, s.from, s.startY + dy);
    s.items.forEach((item, index) => {
      item.style.transform = `translateY(${index === s.from ? dy : previewShift(index, s.from, s.target, s.size)}px)`;
    });
  }, [scrollRef]);

  const finish = useCallback((apply: boolean) => {
    const s = session.current;
    session.current = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    if (!s) return;
    if (s.origin.hasPointerCapture(s.pointerId)) s.origin.releasePointerCapture(s.pointerId);
    if (!s.moved) return;
    // The click that follows pointerup (if any) is dispatched before this runs.
    setTimeout(() => { suppressClick.current = false; }, 0);
    const dragged = s.items[s.from];
    const before = dragged?.getBoundingClientRect().top ?? 0;
    for (const item of s.items) {
      item.style.transition = "none";
      item.style.transform = "";
    }
    // Commit and clear transforms in one task, so no frame shows a stale order.
    flushSync(() => {
      if (apply && s.target !== s.from) commit(s.from, s.target);
      setDragging(null);
    });
    // Settle: the dropped item glides from where it was released into its slot.
    if (dragged) {
      const offset = before - dragged.getBoundingClientRect().top;
      dragged.style.transform = `translateY(${offset}px)`;
      void dragged.offsetHeight;
      dragged.style.transition = "";
      dragged.style.transform = "";
    }
    requestAnimationFrame(() => {
      for (const item of s.items) item.style.transition = "";
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commit]);

  // Window listeners are stable function identities via refs to the latest closures.
  const onMoveRef = useRef<(e: PointerEvent) => void>(() => {});
  const onMove = useRef((e: PointerEvent) => onMoveRef.current(e)).current;
  const onUp = useRef((e: PointerEvent) => { if (session.current?.pointerId === e.pointerId) finishRef.current(true); }).current;
  const onCancel = useRef(() => finishRef.current(false)).current;
  const onKey = useRef((e: KeyboardEvent) => {
    if (e.key !== "Escape" || !session.current?.moved) return;
    e.preventDefault();
    e.stopPropagation();
    finishRef.current(false);
  }).current;
  const finishRef = useRef(finish);
  finishRef.current = finish;

  onMoveRef.current = (e: PointerEvent) => {
    const s = session.current;
    const container = scrollRef.current;
    if (!s || !container || e.pointerId !== s.pointerId) return;
    s.lastY = e.clientY;
    if (!s.moved) {
      if (Math.abs(e.clientY - s.startY) < DRAG_THRESHOLD_PX) return;
      s.moved = true;
      suppressClick.current = true;
      s.origin.setPointerCapture(s.pointerId);
      setDragging(s.from);
    }
    const box = container.getBoundingClientRect();
    if (e.clientY < box.top + EDGE_SCROLL_PX) container.scrollTop -= EDGE_SCROLL_STEP;
    else if (e.clientY > box.bottom - EDGE_SCROLL_PX) container.scrollTop += EDGE_SCROLL_STEP;
    paint();
  };

  const sourceProps = (index: number) => ({
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      const container = scrollRef.current;
      if (!enabled || !container || event.button !== 0 || session.current) return;
      const items = Array.from(container.querySelectorAll<HTMLElement>(ITEM_SELECTOR));
      const gap = items.length > 1 ? Math.max(0, (items[1]!.getBoundingClientRect().top - items[0]!.getBoundingClientRect().bottom)) : 0;
      const rects = items.map((item) => item.getBoundingClientRect());
      session.current = {
        from: index,
        target: index,
        pointerId: event.pointerId,
        startY: event.clientY,
        startScroll: container.scrollTop,
        lastY: event.clientY,
        moved: false,
        items,
        centers: rects.map((r) => r.top + r.height / 2),
        size: (rects[index]?.height ?? 0) + gap,
        origin: event.currentTarget,
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
      window.addEventListener("keydown", onKey, true);
    },
    // A drag ends with a click on the source; swallow it so it doesn't select.
    onClickCapture: (event: React.MouseEvent) => {
      if (!suppressClick.current) return;
      suppressClick.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  });

  return { dragging, sourceProps };
}
