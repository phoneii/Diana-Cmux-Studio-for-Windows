/**
 * Split-tree model + pure operations. A workspace's layout is a binary tree:
 *   - leaf  = one terminal surface
 *   - split = two children laid out side-by-side (horizontal) or stacked
 *             (vertical), with `ratio` giving the fraction of the FIRST child.
 *
 * Every operation returns a NEW tree (immutable) so zustand change detection
 * and React memoization stay honest. The tree is plain JSON — no functions,
 * no class instances — so it serializes directly for M3 session restore.
 */

export type Orientation = "horizontal" | "vertical";

export interface LeafNode {
  type: "leaf";
  id: string;
  surfaceId: string;
}

export interface SplitNode {
  type: "split";
  id: string;
  orientation: Orientation;
  /** Fraction (0..1) of the split occupied by `first`. */
  ratio: number;
  first: TreeNode;
  second: TreeNode;
}

export type TreeNode = LeafNode | SplitNode;

/** Minimum fraction a pane may shrink to when dragging a divider. */
export const MIN_RATIO = 0.1;

export function leaf(id: string, surfaceId: string): LeafNode {
  return { type: "leaf", id, surfaceId };
}

/** All surface ids in the tree, in left-to-right / top-to-bottom order. */
export function collectSurfaces(node: TreeNode, out: string[] = []): string[] {
  if (node.type === "leaf") {
    out.push(node.surfaceId);
  } else {
    collectSurfaces(node.first, out);
    collectSurfaces(node.second, out);
  }
  return out;
}

export function surfaceCount(node: TreeNode): number {
  return collectSurfaces(node).length;
}

/** The first (leftmost/topmost) leaf under a node. */
export function firstLeaf(node: TreeNode): LeafNode {
  let cur = node;
  while (cur.type === "split") cur = cur.first;
  return cur;
}

/**
 * Replace the leaf that owns `targetSurfaceId` with a split of
 * [existing-leaf, new-leaf]. Returns the new tree (unchanged if not found).
 */
export function splitLeaf(
  node: TreeNode,
  targetSurfaceId: string,
  orientation: Orientation,
  newNodeId: string,
  newSurfaceId: string,
): TreeNode {
  if (node.type === "leaf") {
    if (node.surfaceId !== targetSurfaceId) return node;
    return {
      type: "split",
      id: newNodeId,
      orientation,
      ratio: 0.5,
      first: node,
      second: leaf(newNodeId + ":leaf", newSurfaceId),
    };
  }
  const first = splitLeaf(node.first, targetSurfaceId, orientation, newNodeId, newSurfaceId);
  if (first !== node.first) return { ...node, first };
  const second = splitLeaf(node.second, targetSurfaceId, orientation, newNodeId, newSurfaceId);
  if (second !== node.second) return { ...node, second };
  return node;
}

/**
 * Remove the leaf for `surfaceId`. Returns the new tree (the surviving sibling
 * subtree replaces the parent split) plus the surface to focus next (the first
 * leaf of the sibling). Returns `{ tree: null }` when the removed leaf was the
 * whole tree — the caller closes the workspace in that case.
 */
export function removeLeaf(
  node: TreeNode,
  surfaceId: string,
): { tree: TreeNode | null; focus: string | null } {
  if (node.type === "leaf") {
    return node.surfaceId === surfaceId ? { tree: null, focus: null } : { tree: node, focus: null };
  }

  // Direct child is the target -> collapse to the sibling.
  if (node.first.type === "leaf" && node.first.surfaceId === surfaceId) {
    return { tree: node.second, focus: firstLeaf(node.second).surfaceId };
  }
  if (node.second.type === "leaf" && node.second.surfaceId === surfaceId) {
    return { tree: node.first, focus: firstLeaf(node.first).surfaceId };
  }

  const inFirst = removeLeaf(node.first, surfaceId);
  if (inFirst.tree !== node.first) {
    // target lived in the first subtree
    return { tree: { ...node, first: inFirst.tree as TreeNode }, focus: inFirst.focus };
  }
  const inSecond = removeLeaf(node.second, surfaceId);
  if (inSecond.tree !== node.second) {
    return { tree: { ...node, second: inSecond.tree as TreeNode }, focus: inSecond.focus };
  }
  return { tree: node, focus: null };
}

/** Set the ratio of the split node with id `nodeId` (clamped). */
export function setRatio(node: TreeNode, nodeId: string, ratio: number): TreeNode {
  if (node.type === "leaf") return node;
  const clamped = Math.max(MIN_RATIO, Math.min(1 - MIN_RATIO, ratio));
  if (node.id === nodeId) {
    if (node.ratio === clamped) return node;
    return { ...node, ratio: clamped };
  }
  const first = setRatio(node.first, nodeId, ratio);
  if (first !== node.first) return { ...node, first };
  const second = setRatio(node.second, nodeId, ratio);
  if (second !== node.second) return { ...node, second };
  return node;
}

/** Reset every split ratio to 0.5. */
export function equalize(node: TreeNode): TreeNode {
  if (node.type === "leaf") return node;
  return {
    ...node,
    ratio: 0.5,
    first: equalize(node.first),
    second: equalize(node.second),
  };
}

/**
 * Where a dragged pane lands (owner 2026-11-29: drag panes to swap them, or
 * drop one along the bottom so it runs the full width):
 *   - "swap": trade places with the target pane,
 *   - "left" | "right" | "top" | "bottom": split the target pane on that side,
 *   - "edge-left" | ... | "edge-bottom": span the whole side of the project.
 */
export type DropZone = "swap" | "left" | "right" | "top" | "bottom" | "edge-left" | "edge-right" | "edge-top" | "edge-bottom";

function swapLeaves(node: TreeNode, a: string, b: string): TreeNode {
  if (node.type === "leaf") {
    if (node.surfaceId === a) return { ...node, surfaceId: b };
    if (node.surfaceId === b) return { ...node, surfaceId: a };
    return node;
  }
  return { ...node, first: swapLeaves(node.first, a, b), second: swapLeaves(node.second, a, b) };
}

function placeBeside(target: TreeNode, moved: LeafNode, side: "left" | "right" | "top" | "bottom", nodeId: string, ratio: number): SplitNode {
  const orientation: Orientation = side === "left" || side === "right" ? "horizontal" : "vertical";
  const movedFirst = side === "left" || side === "top";
  return {
    type: "split",
    id: nodeId,
    orientation,
    ratio: movedFirst ? 1 - ratio : ratio,
    first: movedFirst ? moved : target,
    second: movedFirst ? target : moved,
  };
}

function wrapLeaf(node: TreeNode, targetSurfaceId: string, wrap: (leaf: LeafNode) => TreeNode): TreeNode {
  if (node.type === "leaf") return node.surfaceId === targetSurfaceId ? wrap(node) : node;
  const first = wrapLeaf(node.first, targetSurfaceId, wrap);
  if (first !== node.first) return { ...node, first };
  const second = wrapLeaf(node.second, targetSurfaceId, wrap);
  return second !== node.second ? { ...node, second } : node;
}

function findLeaf(node: TreeNode, surfaceId: string): LeafNode | null {
  if (node.type === "leaf") return node.surfaceId === surfaceId ? node : null;
  return findLeaf(node.first, surfaceId) ?? findLeaf(node.second, surfaceId);
}

/** Move pane `dragged` to `zone` of pane `target` (or of the whole project). Unchanged when it makes no sense. */
export function movePane(tree: TreeNode, dragged: string, target: string | null, zone: DropZone, nodeId: string): TreeNode {
  const moved = findLeaf(tree, dragged);
  if (!moved) return tree;
  if (zone === "swap") {
    if (!target || target === dragged || !findLeaf(tree, target)) return tree;
    return swapLeaves(tree, dragged, target);
  }
  const rest = removeLeaf(tree, dragged).tree;
  if (!rest) return tree; // the only pane: nowhere to go
  if (zone.startsWith("edge-")) {
    const side = zone.slice(5) as "left" | "right" | "top" | "bottom";
    return placeBeside(rest, moved, side, nodeId, side === "bottom" || side === "top" ? 0.68 : 0.6);
  }
  if (!target || target === dragged || !findLeaf(rest, target)) return tree;
  return wrapLeaf(rest, target, (t) => placeBeside(t, moved, zone as "left" | "right" | "top" | "bottom", nodeId, 0.5));
}
