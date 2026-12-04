import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { PanelPane } from "../src/renderer/PanelPane";
import { closePane } from "../src/renderer/pane-close";
import { useDianaStore } from "../src/renderer/diana-state";
import { useWorkspaceStore } from "../src/renderer/store/workspaceStore";

const original = useWorkspaceStore.getState().closeSurface;
afterEach(() => {
  useWorkspaceStore.setState({ closeSurface: original });
  useDianaStore.getState().setZoom(null);
});

// Static render reads the store's initial state, so the label is the default one.
it.each([
  ["markdown", "Markdown"],
  ["diff", "git diff"],
] as const)("a %s pane header has a close button", (kind, label) => {
  const html = renderToStaticMarkup(
    <PanelPane surfaceId="surface:p" workspaceId="ws" kind={kind} focused={false} onFocusRequest={() => {}} />,
  );
  expect(html).toContain('class="pane-close"');
  expect(html).toContain(`aria-label="Close ${label} pane"`);
  expect(html).toContain('title="Close pane"');
});

it("a browser pane keeps its own chrome", () => {
  const html = renderToStaticMarkup(
    <PanelPane surfaceId="surface:b" workspaceId="ws" kind="browser" focused={false} onFocusRequest={() => {}} />,
  );
  expect(html).not.toContain("panel-header");
});

it("closing a pane closes that surface and leaves zoom when it was zoomed", () => {
  const closeSurface = vi.fn();
  useWorkspaceStore.setState({ closeSurface });
  useDianaStore.getState().setZoom("surface:md");
  closePane("surface:md");
  expect(closeSurface).toHaveBeenCalledWith("surface:md");
  expect(useDianaStore.getState().zoomedSurface).toBeNull();
});

it("closing another pane keeps the zoomed one zoomed", () => {
  useWorkspaceStore.setState({ closeSurface: vi.fn() });
  useDianaStore.getState().setZoom("surface:other");
  closePane("surface:md");
  expect(useDianaStore.getState().zoomedSurface).toBe("surface:other");
});
