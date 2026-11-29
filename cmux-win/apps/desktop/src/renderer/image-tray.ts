/**
 * Image tray (owner 2026-11-29): pasting a picture straight into a terminal is
 * unreliable, so pictures go into a floating box at the bottom right first.
 * Drag files in, or Ctrl+V a screenshot, see how many there are, their paths
 * and previews, then send one or all of them to the selected pane: the path is
 * pasted into the pane (Claude Code attaches an image from a pasted path).
 *
 * The list is per machine (localStorage); the files live where they were, or
 * in %APPDATA%\DIANA\images for screenshots and pictures dragged from a browser.
 */
import { create } from "zustand";

const KEY = "cmux-win.image-tray.v1";
const MAX_ITEMS = 50;
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)$/i;

export interface TrayImage {
  path: string;
  addedAt: number;
}

/** Add paths (images only), newest first, no duplicates, capped. */
export function addToTray(list: readonly TrayImage[], paths: readonly string[], now: number): TrayImage[] {
  const fresh = paths.filter((p) => p && IMAGE_FILE.test(p));
  const seen = new Set(fresh.map((p) => p.toLowerCase()));
  return [...fresh.map((path) => ({ path, addedAt: now })), ...list.filter((i) => !seen.has(i.path.toLowerCase()))].slice(0, MAX_ITEMS);
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function load(): TrayImage[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((i): i is TrayImage => typeof i?.path === "string" && typeof i?.addedAt === "number") : [];
  } catch { return []; }
}

function save(list: TrayImage[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage off */ }
}

interface TrayState {
  items: TrayImage[];
  open: boolean;
  setOpen: (open: boolean) => void;
  add: (paths: string[]) => number;
  remove: (path: string) => void;
  clear: () => void;
}

export const useImageTray = create<TrayState>((set, get) => ({
  items: load(),
  open: false,
  setOpen: (open) => set({ open }),
  add: (paths) => {
    const before = get().items.length;
    const items = addToTray(get().items, paths, Date.now());
    save(items);
    set({ items });
    return items.length - before;
  },
  remove: (path) => { const items = get().items.filter((i) => i.path !== path); save(items); set({ items }); },
  clear: () => { save([]); set({ items: [] }); },
}));
