/**
 * Copy from a terminal pane (owner 2026-12-06: "Ctrl+C cancels, I can't copy").
 *
 * Windows Terminal convention: Ctrl+C copies when text is selected (and sends
 * no ^C), otherwise it is the usual interrupt; Ctrl+Shift+C always copies.
 */
export function isCopyChord(ev: KeyboardEvent, hasSelection: boolean): boolean {
  if (!ev.ctrlKey || ev.altKey || ev.metaKey) return false;
  if (ev.code !== "KeyC" && ev.key !== "c" && ev.key !== "C") return false;
  return ev.shiftKey || hasSelection;
}
