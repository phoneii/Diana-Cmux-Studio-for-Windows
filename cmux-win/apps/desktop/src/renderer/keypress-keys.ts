/**
 * Space and Shift+letter in some panes (owner 2026-12-02, 2026-12-06).
 *
 * xterm 6 sends almost every printable key from `keydown`, but two kinds only
 * from the later `keypress` event: Space (keyCode 32 is below its printable
 * range) and capital A-Z (its macOS IME caps-lock hack). The `input` event that
 * follows cannot rescue them: xterm skips composed input while a keydown is
 * still down. So when Chromium/Windows delivers the keydown but no keypress
 * to a pane's textarea (seen with the Thai + en-US layouts installed), exactly
 * Space and Shift+letters vanish while Thai text and lowercase still type.
 *
 * Send those two kinds on keydown instead, so the terminal no longer depends
 * on keypress at all. Composition (IME), chords and AltGr stay with xterm.
 */
export function keypressOnlyText(ev: KeyboardEvent): string | null {
  if (ev.type !== "keydown" || ev.isComposing || ev.keyCode === 229) return null;
  if (ev.ctrlKey || ev.altKey || ev.metaKey) return null;
  if (ev.key === " ") return " ";
  return /^[A-Z]$/.test(ev.key) ? ev.key : null;
}
