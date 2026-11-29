/**
 * Pane pictures (owner 2026-11-29): every pane keeps the pictures dropped or
 * pasted into it, so it is always clear which section a picture went to. The
 * pane header shows a small picture button with the count only when that pane
 * has pictures; it opens the list with previews and paths, to send one again,
 * copy its path or take it off the list.
 *
 * The list is per machine (localStorage); the files live where they were, or
 * in %APPDATA%\DIANA\images for screenshots and pictures dragged from a browser.
 */
import { create } from "zustand";

const KEY = "cmux-win.pane-images.v2";
const MAX_PER_PANE = 30;
export const IMAGE_FILE = /\.(png|jpe?g|gif|webp|bmp)$/i;

export interface TrayImage {
  surfaceId: string;
  path: string;
  addedAt: number;
}

/** Add a pane's paths (images only), newest first, no duplicates in that pane, capped per pane. */
export function addToTray(list: readonly TrayImage[], surfaceId: string, paths: readonly string[], now: number): TrayImage[] {
  const fresh = paths.filter((p) => p && IMAGE_FILE.test(p));
  if (fresh.length === 0) return [...list];
  const seen = new Set(fresh.map((p) => p.toLowerCase()));
  const mine = [...fresh.map((path) => ({ surfaceId, path, addedAt: now })), ...list.filter((i) => i.surfaceId === surfaceId && !seen.has(i.path.toLowerCase()))].slice(0, MAX_PER_PANE);
  return [...mine, ...list.filter((i) => i.surfaceId !== surfaceId)];
}

export function paneImages(list: readonly TrayImage[], surfaceId: string): TrayImage[] {
  return list.filter((i) => i.surfaceId === surfaceId);
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

function load(): TrayImage[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((i): i is TrayImage => typeof i?.surfaceId === "string" && typeof i?.path === "string" && typeof i?.addedAt === "number") : [];
  } catch { return []; }
}

function save(list: TrayImage[]): void {
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* storage off */ }
}

interface TrayState {
  items: TrayImage[];
  add: (surfaceId: string, paths: string[]) => number;
  remove: (surfaceId: string, path: string) => void;
  clear: (surfaceId: string) => void;
}

export const useImageTray = create<TrayState>((set, get) => ({
  items: load(),
  add: (surfaceId, paths) => {
    const before = paneImages(get().items, surfaceId).length;
    const items = addToTray(get().items, surfaceId, paths, Date.now());
    save(items);
    set({ items });
    return paneImages(items, surfaceId).length - before;
  },
  remove: (surfaceId, path) => { const items = get().items.filter((i) => !(i.surfaceId === surfaceId && i.path === path)); save(items); set({ items }); },
  clear: (surfaceId) => { const items = get().items.filter((i) => i.surfaceId !== surfaceId); save(items); set({ items }); },
}));
