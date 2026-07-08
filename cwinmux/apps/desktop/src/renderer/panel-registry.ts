/**
 * M6: live registry of mounted panel surfaces (browser / markdown / diff),
 * keyed by surfaceId. Panels are composited by the main process as native
 * WebContentsViews positioned over each pane's content rect; this registry
 * lets the panel compositor read each panel's content-region rect without the
 * pane components subscribing to any store. Populated by PanelPane on mount.
 *
 * Kept separate from the terminal pane-registry: terminals expose
 * serialize/pid/find; panels expose only their composited content rect.
 */
export interface PanelHandle {
  /** Bounding rect of the pane's content region (where the view is placed). */
  getContentRect: () => DOMRect | null;
}

const registry = new Map<string, PanelHandle>();

export function registerPanel(surfaceId: string, handle: PanelHandle): void {
  registry.set(surfaceId, handle);
}

export function unregisterPanel(surfaceId: string): void {
  registry.delete(surfaceId);
}

export function getPanel(surfaceId: string): PanelHandle | undefined {
  return registry.get(surfaceId);
}
