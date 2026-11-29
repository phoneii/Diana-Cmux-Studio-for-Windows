import type { CmuxWinConfig } from "../shared/ipc";

export function terminalPreferences(config: CmuxWinConfig["terminal"]) {
  return {
    // Windows Thai fallback glyphs exceed a single Consolas line box.
    lineHeight: 1.35,
    // Wheel and scrollbar moves glide instead of jumping whole pages.
    smoothScrollDuration: 120,
    fontFamily: config.fontFamily || '"JetBrains Mono", "Cascadia Mono", Consolas, "DejaVu Sans Mono", monospace',
    fontSize: config.fontSize === null ? 13 : Math.min(48, Math.max(6, config.fontSize)),
    scrollback: config.scrollback === null ? 10_000 : Math.min(100_000, Math.max(0, Math.floor(config.scrollback))),
  };
}
