/**
 * Resize no-op suppression.
 *
 * Portions adapted from wmux (https://github.com/amirlehmam/wmux), MIT License,
 * Copyright (c) amirlehmam. See THIRD_PARTY_NOTICES.md.
 *
 * A same-size resize still makes the shell (PSReadLine / oh-my-posh) redraw its
 * prompt for no reason — a cause of the doubled prompt on startup. Only genuine
 * size changes should be forwarded to the PTY.
 */

export interface Size {
  cols: number;
  rows: number;
}

/** True when `next` matches `prev` exactly, so the resize can be dropped. */
export function isNoOpResize(prev: Size, next: Size): boolean {
  return prev.cols === next.cols && prev.rows === next.rows;
}
