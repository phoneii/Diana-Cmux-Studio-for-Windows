/**
 * One close path for every pane header (terminal and markdown/diff panels):
 * leave zoom if this pane is the zoomed one, drop its picture list, then close
 * the surface. Any confirm prompt belongs to the caller (only a terminal with a
 * running process asks).
 */
import { useDianaStore } from "./diana-state";
import { useImageTray } from "./image-tray";
import { useWorkspaceStore } from "./store/workspaceStore";

export function closePane(surfaceId: string): void {
  const diana = useDianaStore.getState();
  if (diana.zoomedSurface === surfaceId) diana.setZoom(null);
  useImageTray.getState().clear(surfaceId);
  useWorkspaceStore.getState().closeSurface(surfaceId);
}
