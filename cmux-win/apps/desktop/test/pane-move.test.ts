import { describe, expect, it } from "vitest";
import { collectSurfaces, leaf, movePane, type TreeNode } from "../src/renderer/store/tree";
import { pickZone } from "../src/renderer/PaneDropOverlay";

// A | B   (A left, B right; B split into B over C)
const tree: TreeNode = {
  type: "split", id: "n1", orientation: "horizontal", ratio: 0.5,
  first: leaf("l1", "A"),
  second: { type: "split", id: "n2", orientation: "vertical", ratio: 0.5, first: leaf("l2", "B"), second: leaf("l3", "C") },
};

describe("drag panes to rearrange (owner 2026-11-29)", () => {
  it("swaps two panes", () => {
    expect(collectSurfaces(movePane(tree, "A", "C", "swap", "n9"))).toEqual(["C", "B", "A"]);
  });

  it("drops a pane along the whole bottom, full width", () => {
    const out = movePane(tree, "A", null, "edge-bottom", "n9");
    expect(out).toMatchObject({ type: "split", orientation: "vertical", first: { id: "n2" }, second: { surfaceId: "A" } });
    expect(collectSurfaces(out)).toEqual(["B", "C", "A"]);
  });

  it("splits beside another pane", () => {
    const out = movePane(tree, "C", "A", "left", "n9");
    expect(collectSurfaces(out)).toEqual(["C", "A", "B"]);
    expect(out).toMatchObject({ first: { type: "split", orientation: "horizontal", first: { surfaceId: "C" } } });
  });

  it("leaves the layout alone for a pointless drop", () => {
    expect(movePane(tree, "A", "A", "swap", "n9")).toBe(tree);
    expect(movePane(leaf("x", "A"), "A", null, "edge-bottom", "n9")).toEqual(leaf("x", "A"));
    expect(movePane(tree, "Z", "A", "swap", "n9")).toBe(tree);
  });

  it("reads the drop zone from the pointer", () => {
    const panes = [{ id: "A", box: { left: 0, top: 0, width: 500, height: 600 } }, { id: "B", box: { left: 500, top: 0, width: 500, height: 600 } }];
    expect(pickZone(750, 300, 1000, 600, panes, "A")?.zone).toBe("swap");
    expect(pickZone(520, 300, 1000, 600, panes, "A")).toMatchObject({ zone: "left", target: "B" });
    expect(pickZone(500, 590, 1000, 600, panes, "A")).toMatchObject({ zone: "edge-bottom", target: null });
    expect(pickZone(250, 300, 1000, 600, panes, "A")).toBeNull();
  });
});
