/**
 * Renders KEYBINDINGS.md from the catalog + Windows defaults so the document
 * can never drift from the data (a test asserts the checked-in file matches).
 */

import { divergences, resolvedWindowsBindings } from "./windows-defaults.js";
import { formatConfigBinding, type Chord } from "./parse.js";

function displayChord(chordValue: Chord | null, style: "cmux" | "windows"): string {
  if (chordValue === null) return "—";
  const formatted = formatConfigBinding(chordValue, style);
  const text = Array.isArray(formatted) ? formatted.join(" ") : formatted;
  return `\`${text}\``;
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

export function renderKeybindingsDoc(): string {
  const lines: string[] = [];
  lines.push("# cmux-win keybindings");
  lines.push("");
  lines.push("<!-- GENERATED FILE — do not edit by hand. Regenerate with `npm run doc`. -->");
  lines.push("");
  lines.push(
    "cmux's default keyboard shortcuts (upstream pinned `bd0b24b`, from " +
      "`Sources/KeyboardShortcutSettings.swift`) translated to Windows. The " +
      "base rule is Cmd→Ctrl and Option→Alt; every departure from that rule " +
      "is listed with its rationale in the Divergences table. Action ids are " +
      "the cmux.json `shortcuts.bindings` keys, verbatim.",
  );
  lines.push("");
  lines.push("Policy (in priority order):");
  lines.push("");
  lines.push(
    "1. **Terminal semantics.** Bindings reachable during terminal focus " +
      "never shadow Ctrl+C (SIGINT), Ctrl+D (EOF), Ctrl+A/Ctrl+E (readline), " +
      "Ctrl+L (clear), Ctrl+R (history search), Ctrl+[ (ESC), or Ctrl+Z. " +
      "Browser/markdown/sidebar-scoped bindings may use bare Ctrl+letter " +
      "(no terminal is focused when they fire).",
  );
  lines.push(
    "2. **Windows/Electron conventions.** Alt+F4, F11, Ctrl+Shift+I/J " +
      "devtools, Alt+Left/Right history, Ctrl+Tab tab cycling. " +
      "**Ctrl+Shift+C and Ctrl+Shift+V are left unbound on purpose** — " +
      "reserved for terminal copy/paste (Windows Terminal convention).",
  );
  lines.push(
    "3. **Windows Terminal, then VS Code, as tie-breakers** (splits, close " +
      "pane, mark mode, sidebar toggles, quick-open).",
  );
  lines.push("");
  lines.push(
    "When macOS's Cmd+Ctrl and Cmd+Opt tiers fold onto the same Ctrl+Alt " +
      "chord, the Cmd+Opt binding keeps the direct translation and the " +
      "Cmd+Ctrl binding escalates (usually +Shift).",
  );
  lines.push("");
  lines.push(
    "> AltGr caveat: Ctrl+Alt chords equal AltGr on many international " +
      "layouts (AltGr+E = €). Everything here is rebindable via " +
      "`shortcuts.bindings` in cmux.json.",
  );
  lines.push("");
  lines.push(
    "> Syntax note: cmux-win additionally accepts a bare F-key (f1–f20) as a " +
      "binding for any action (needed for F11); macOS cmux would fall back " +
      "to its default for that one entry.",
  );
  lines.push("");

  lines.push("## Full table");
  lines.push("");
  lines.push("| Action id | Description | Context | macOS cmux default | cmux-win Windows default | Notes |");
  lines.push("|---|---|---|---|---|---|");
  for (const binding of resolvedWindowsBindings()) {
    const commentary = binding.rationale ?? binding.note ?? "";
    const extra = binding.isAdditional ? "*(additional binding)* " : "";
    lines.push(
      `| \`${binding.actionId}\` | ${escapeCell(binding.action.label)} | ${binding.contextOverride ?? binding.action.context} | ${displayChord(binding.macChord, "cmux")} | ${displayChord(binding.parsedChord, "windows")} | ${extra}${escapeCell(commentary)} |`,
    );
  }
  lines.push("");

  lines.push("## Divergences from plain Cmd→Ctrl");
  lines.push("");
  lines.push("| Action id | Naive translation | cmux-win default | Rationale |");
  lines.push("|---|---|---|---|");
  for (const binding of divergences()) {
    const rationale = binding.rationale ?? binding.note ?? "";
    lines.push(
      `| \`${binding.actionId}\` | ${displayChord(binding.naiveChord, "windows")} | ${displayChord(binding.parsedChord, "windows")} | ${escapeCell(rationale)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}
