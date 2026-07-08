/**
 * Command-palette UI state (zustand, like the workspace store) so the
 * keyboard dispatch layer — which is not a React component — can open/close/
 * navigate the palette, and the resolver can read `commandPaletteVisible`
 * for context-gated bindings (Ctrl+N / Ctrl+P inside the open palette).
 */
import { create } from "zustand";

export interface PaletteStore {
  open: boolean;
  query: string;
  selectedIndex: number;
  /** Bumped by moveSelection so the view can clamp against its row count. */
  openPalette: () => void;
  closePalette: () => void;
  togglePalette: () => void;
  setQuery: (query: string) => void;
  setSelectedIndex: (index: number) => void;
  moveSelection: (delta: number) => void;
}

export const usePaletteStore = create<PaletteStore>((set, get) => ({
  open: false,
  query: "",
  selectedIndex: 0,

  openPalette: () => set({ open: true, query: "", selectedIndex: 0 }),
  closePalette: () => set({ open: false }),
  togglePalette: () => (get().open ? get().closePalette() : get().openPalette()),
  setQuery: (query) => set({ query, selectedIndex: 0 }),
  setSelectedIndex: (index) => set({ selectedIndex: Math.max(0, index) }),
  // The view clamps to the filtered row count; the store only keeps it >= 0.
  moveSelection: (delta) =>
    set({ selectedIndex: Math.max(0, get().selectedIndex + delta) }),
}));
