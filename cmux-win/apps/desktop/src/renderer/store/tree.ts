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
