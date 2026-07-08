/**
 * cmux-win Windows default keybindings: cmux's macOS defaults run through a
 * Cmd→Ctrl translation with explicit, per-chord collision resolution.
 *
 * Base translation rule (`naiveWindowsChord`):
 *   Cmd → Ctrl,  Option → Alt,  Shift → Shift,  macOS-Ctrl → Ctrl (merged).
 *
 * Every binding whose chord differs from that base rule carries a `rationale`
 * (enforced by tests). The resolution policy, in priority order:
 *
 *  1. TERMINAL SEMANTICS — bindings whose context is active during terminal
 *     focus (application, nonBrowserPanel, canvas contexts) must never use a
 *     chord the shell needs. Hard-protected: Ctrl+C (SIGINT), Ctrl+D (EOF),
 *     Ctrl+A / Ctrl+E (readline line start/end), Ctrl+L (clear), Ctrl+R
 *     (history search), and Ctrl+[ (ESC). Judgment-protected (resolved per
 *     chord): Ctrl+W (unix-word-rubout), Ctrl+Q (XON), Ctrl+U (kill-line),
 *     bare F1–F10 (TUI function keys). cmux never faces this on macOS because
 *     Cmd is not Ctrl; on Windows the collision is real. Browser / markdown /
 *     sidebar-context bindings may use bare Ctrl+letter freely — a terminal is
 *     never focused when they fire (this is why browserReload keeps Ctrl+R
 *     while renameTab may not).
 *  2. WINDOWS / ELECTRON CONVENTIONS — Alt+F4 close window, F11 fullscreen,
 *     Ctrl+Shift+I / Ctrl+Shift+J devtools, Alt+Left/Right history,
 *     Ctrl+Tab tab cycling, F2 rename. Ctrl+Shift+C and Ctrl+Shift+V are
 *     deliberately left UNBOUND: they are reserved for terminal copy/paste
 *     (Windows Terminal convention).
 *  3. WINDOWS TERMINAL / VS CODE as tie-breakers — WT: Ctrl+Shift+W close
 *     pane, Ctrl+Shift+T new tab (we keep Chrome's reopen-tab instead),
 *     Alt+Shift+Plus/Minus splits, Ctrl+Shift+M mark mode, Ctrl+Alt+digit tab
 *     switch. VS Code: Ctrl+B sidebar, Ctrl+P quick open, Ctrl+Shift+P
 *     palette, Ctrl+Shift+E explorer, Ctrl+Alt+B secondary sidebar, Ctrl+F
 *     find-in-terminal, Ctrl+S save even with terminal focus.
 *
 * When cmux's two macOS modifier tiers Cmd+Ctrl and Cmd+Opt fold onto the same
 * Windows chord (both → Ctrl+Alt), the Cmd+Opt binding keeps the direct
 * translation and the Cmd+Ctrl binding escalates (usually +Shift).
 *
 * Deliberately shared chords (mirroring cmux's own same-chord designs) are
 * listed in `DELIBERATE_SHARED_CHORDS` and resolved by context/priority
 * routing, exactly as on macOS.
 *
 * Known caveat (applies to the whole Ctrl+Alt tier, as in every Windows app):
 * Ctrl+Alt == AltGr on many international layouts (e.g. AltGr+E types "€").
 * All bindings are rebindable via cmux.json `shortcuts.bindings`.
 */

import { ACTIONS, getAction } from "./actions.js";
import type { ActionDefinition } from "./actions.js";
import {
  chord,
  formatConfigBinding,
  parseConfigBinding,
  type Chord,
  type ResolvedBinding,
  type ShortcutContextId,
  type Stroke,
} from "./parse.js";

export interface WindowsBinding {
  /** cmux action id, verbatim. */
  actionId: string;
  /**
   * Windows default chord in cmux.json syntax (canonical windows style:
   * ctrl,alt,shift order, "alt", arrow words). `null` = unbound on Windows.
   */
  chord: string | [string, string] | null;
  /** Present whenever the chord differs from `naiveWindowsChord(macDefault)`. */
  rationale?: string;
  /** Non-divergence commentary worth surfacing in docs. */
  note?: string;
  /**
   * Overrides the action's built-in context for this binding only (used for
   * palette-gated Ctrl+N/Ctrl+P and the browser-scoped extra Ctrl+L).
   */
  contextOverride?: ShortcutContextId;
  /**
   * Marks an additional binding beyond the action's primary chord (excluded
   * from the one-binding-per-action accounting; mirrors cmux behaviors like
   * the hardcoded legacy Ctrl+Tab surface cycling).
   */
  isAdditional?: true;
}

export const WINDOWS_BINDINGS: readonly WindowsBinding[] = [
  // ── App / window ─────────────────────────────────────────────────────────
  { actionId: "openSettings", chord: "ctrl+," },
  { actionId: "reloadConfiguration", chord: "ctrl+shift+," },
  {
    actionId: "showHideAllWindows",
    chord: "ctrl+alt+.",
    note: "Global hotkey (Electron globalShortcut). The macOS Cmd+. reservation that forced the extra Ctrl modifier does not exist on Windows.",
  },
  { actionId: "globalSearch", chord: "ctrl+alt+f", note: "Global hotkey (Electron globalShortcut)." },
  { actionId: "newWindow", chord: "ctrl+shift+n" },
  {
    actionId: "closeWindow",
    chord: "alt+f4",
    rationale:
      "Naive Ctrl+W is readline unix-word-rubout and is wanted for Close Tab conventions. Alt+F4 is the Windows-native close-window chord (Windows Terminal/Chrome/VS Code all defer to it).",
  },
  {
    actionId: "toggleFullScreen",
    chord: "f11",
    rationale:
      "Naive Ctrl+F is Find. F11 is the universal Windows fullscreen key (Windows Terminal, browsers, VS Code).",
  },
  {
    actionId: "quit",
    chord: "ctrl+shift+q",
    rationale:
      "Naive Ctrl+Q is XON (resumes terminal output after a Ctrl+S freeze) and one keyslot from Ctrl+W — too destructive to shadow app-wide in a terminal. GNOME Terminal precedent for Ctrl+Shift+Q.",
  },

  // ── Titlebar / primary UI ────────────────────────────────────────────────
  {
    actionId: "toggleSidebar",
    chord: "ctrl+b",
    note: "Shadows readline back-char and the tmux prefix during terminal focus; kept because VS Code ships the same default (arrow keys cover back-char; tmux users rebind).",
  },
  { actionId: "newTab", chord: "ctrl+n", note: "Shadows readline next-history (Down arrow covers it)." },
  { actionId: "newBrowserWorkspace", chord: "ctrl+alt+n" },
  {
    actionId: "saveLayoutTemplate",
    chord: "ctrl+alt+s",
    rationale:
      "Naive Ctrl+S is Save File Preview (and XOFF). macOS Cmd+Ctrl tier folds to Ctrl+Alt.",
  },
  { actionId: "openFolder", chord: "ctrl+o", note: "Windows Open convention; shadows the rarely-used readline operate-and-get-next." },
  { actionId: "reopenPreviousSession", chord: "ctrl+shift+o" },
  {
    actionId: "goToWorkspace",
    chord: "ctrl+p",
    note: "Shadows readline previous-history (Up arrow covers it); matches VS Code Ctrl+P quick-open, which also fires with terminal focus.",
  },
  { actionId: "commandPalette", chord: "ctrl+shift+p" },
  {
    actionId: "commandPaletteNext",
    chord: "ctrl+n",
    contextOverride: "commandPalette",
    note: "Same chord as New Workspace, gated to the open palette (mirrors cmux, where the palette consumes Ctrl+N before global routing — and VS Code, where Ctrl+P cycles inside quick-open).",
  },
  {
    actionId: "commandPalettePrevious",
    chord: "ctrl+p",
    contextOverride: "commandPalette",
    note: "Same chord as Go to Workspace, gated to the open palette.",
  },
  { actionId: "sendFeedback", chord: null },
  {
    actionId: "showNotifications",
    chord: "ctrl+i",
    note: "Ctrl+I is the Tab byte (0x09) in terminals; kept for cmux's Cmd+I mnemonic — users type the Tab key, not Ctrl+I.",
  },
  { actionId: "jumpToUnread", chord: "ctrl+shift+u" },
  { actionId: "toggleUnread", chord: "ctrl+alt+u" },
  {
    actionId: "markOldestUnreadAndJumpNext",
    chord: "ctrl+alt+shift+u",
    rationale:
      "Naive Ctrl+U is readline kill-line. The Cmd+Ctrl (this) and Cmd+Opt (Toggle Unread) tiers both fold to Ctrl+Alt+U on Windows; Toggle Unread keeps the direct translation, this escalates with Shift.",
  },
  { actionId: "focusRightSidebar", chord: "ctrl+shift+e", note: "Matches VS Code's focus-explorer chord." },
  { actionId: "switchRightSidebarToFiles", chord: "ctrl+1", note: "Unchanged from macOS (already Ctrl). Wins over Select Workspace 1…9 only while the right sidebar is focused (priority routing, as upstream)." },
  { actionId: "switchRightSidebarToFind", chord: "ctrl+2" },
  { actionId: "switchRightSidebarToSessions", chord: "ctrl+3" },
  { actionId: "switchRightSidebarToFeed", chord: "ctrl+4" },
  { actionId: "switchRightSidebarToDock", chord: "ctrl+5" },
  { actionId: "triggerFlash", chord: "ctrl+shift+h" },

  // ── Navigation ───────────────────────────────────────────────────────────
  { actionId: "nextSurface", chord: "ctrl+shift+]" },
  {
    actionId: "nextSurface",
    chord: "ctrl+tab",
    isAdditional: true,
    note: "cmux hardcodes Ctrl+Tab / Ctrl+Shift+Tab surface cycling on macOS (AppDelegate legacy route); kept as an additional binding — it is also the Windows tab-cycling convention.",
  },
  { actionId: "prevSurface", chord: "ctrl+shift+[" },
  {
    actionId: "prevSurface",
    chord: "ctrl+shift+tab",
    isAdditional: true,
    note: "Sibling of the additional Ctrl+Tab binding (cmux's hardcoded macOS legacy route and the Windows convention).",
  },
  {
    actionId: "selectSurfaceByNumber",
    chord: "ctrl+alt+1",
    rationale:
      "Ctrl+1…9 (unchanged would collide) goes to Select Workspace 1…9, whose macOS Cmd+digit is the stronger 'tab by number' muscle memory (Chrome/WT Ctrl+digit). Surfaces move to Ctrl+Alt+digit — Windows Terminal's other tab-switch tier.",
  },
  {
    actionId: "nextSidebarTab",
    chord: "ctrl+alt+]",
    rationale:
      "Naive Ctrl+] is the vim jump-to-tag / telnet escape key, and its sibling Previous Workspace would land on Ctrl+[ = ESC. Cmd+Ctrl tier folds to Ctrl+Alt, keeping the pair symmetric.",
  },
  {
    actionId: "prevSidebarTab",
    chord: "ctrl+alt+[",
    rationale: "Naive Ctrl+[ is ESC in every terminal (hard-protected). Pair with Next Workspace on the Ctrl+Alt tier.",
  },
  {
    actionId: "focusHistoryBack",
    chord: "alt+left",
    rationale:
      "Naive Ctrl+[ is ESC (hard-protected). Alt+Left is the universal Windows back chord (browsers, Explorer, VS Code); shares its chord with Browser Back exactly like Cmd+[ does on macOS.",
  },
  {
    actionId: "focusHistoryForward",
    chord: "alt+right",
    rationale: "Pairs with Focus Back; Alt+Right is the Windows forward convention.",
  },
  { actionId: "selectWorkspaceByNumber", chord: "ctrl+1", note: "Ctrl+digit selects a workspace, matching Chrome/Windows Terminal tab-by-number." },
  {
    actionId: "renameTab",
    chord: "ctrl+f2",
    rationale:
      "Naive Ctrl+R is readline reverse history search (hard-protected; renameTab's nonBrowserPanel context is active during terminal focus). F2 is the Windows rename convention, but bare F2 belongs to TUIs (htop, Midnight Commander), so the Ctrl+F2 tier is used.",
  },
  {
    actionId: "renameWorkspace",
    chord: "ctrl+shift+f2",
    rationale: "Sibling of Rename Tab (naive Ctrl+Shift+R belongs to Hard Refresh's browser-context convention).",
  },
  { actionId: "editWorkspaceDescription", chord: "ctrl+alt+e", note: "AltGr+E types € on many European layouts; rebind if you need the euro sign in-app." },
  {
    actionId: "closeTab",
    chord: "ctrl+shift+w",
    rationale:
      "Naive Ctrl+W is readline unix-word-rubout, heavily used in shells (cmux never shadows it on macOS because the default is Cmd+W). Windows Terminal's close-pane chord Ctrl+Shift+W is the terminal-first convention; browser muscle memory loses the tie.",
  },
  { actionId: "closeOtherTabsInPane", chord: "ctrl+alt+t" },
  {
    actionId: "closeWorkspace",
    chord: "ctrl+alt+w",
    rationale: "Naive Ctrl+Shift+W is taken by Close Tab (WT close-pane). The workspace-level close escalates to the Ctrl+Alt tier.",
  },
  {
    actionId: "newWorkspaceGroup",
    chord: "ctrl+alt+shift+g",
    rationale:
      "Naive Ctrl+G is Find Next (Chrome convention) and Ctrl+Alt+G is Find Previous's direct translation; the Cmd+Ctrl tier escalates with Shift.",
  },
  {
    actionId: "groupSelectedWorkspaces",
    chord: "ctrl+shift+g",
    note: "Deliberately shares the chord with Toggle React Grab, exactly as Cmd+Shift+G does on macOS (the group handler passes the event through when nothing is groupable).",
  },
  { actionId: "toggleFocusedWorkspaceGroupCollapsed", chord: "ctrl+.", note: "Ctrl+. sends nothing to terminals; the macOS Ctrl modifier was only added to dodge AppKit's Cmd+. cancel key." },
  { actionId: "reopenClosedBrowserPanel", chord: "ctrl+shift+t", note: "Chrome's reopen-closed-tab chord, unchanged from the naive translation." },
  { actionId: "newSurface", chord: "ctrl+t", note: "Shadows readline transpose-chars (rarely missed); Chrome new-tab muscle memory." },
  { actionId: "toggleTerminalCopyMode", chord: "ctrl+shift+m", note: "Coincides with Windows Terminal's mark-mode chord." },
  { actionId: "focusTextBoxInput", chord: "ctrl+shift+a" },
  { actionId: "cycleTextBoxSubmitAction", chord: "shift+tab" },
  { actionId: "attachTextBoxFile", chord: "ctrl+alt+shift+a" },
  { actionId: "sendCtrlFToTerminal", chord: null, note: "Unbound by default upstream too — the escape hatch for forwarding Ctrl+F (e.g. Claude Code force-stop) past the Find shortcut. More useful on Windows, where Find really is Ctrl+F." },
  { actionId: "clearScreenKeepScrollback", chord: "ctrl+shift+k" },

  // ── Panes / splits ───────────────────────────────────────────────────────
  { actionId: "focusLeft", chord: "ctrl+alt+left" },
  { actionId: "focusRight", chord: "ctrl+alt+right" },
  { actionId: "focusUp", chord: "ctrl+alt+up" },
  { actionId: "focusDown", chord: "ctrl+alt+down" },
  {
    actionId: "splitRight",
    chord: "alt+shift+=",
    rationale:
      "Naive Ctrl+D is EOF (hard-protected — it would log shells out). Windows Terminal's split chords are adopted wholesale: Alt+Shift+Plus splits vertically (new pane right).",
  },
  {
    actionId: "splitDown",
    chord: "alt+shift+-",
    rationale: "Windows Terminal's horizontal split (new pane below); sibling of Split Right.",
  },
  { actionId: "toggleSplitZoom", chord: "ctrl+shift+return" },
  {
    actionId: "equalizeSplits",
    chord: "ctrl+alt+shift+=",
    rationale:
      "Naive Ctrl+= is browser/markdown Zoom In (application context would shadow it in browser focus) and Ctrl+Alt+= is Canvas Zoom In's direct translation; the Cmd+Ctrl tier escalates with Shift.",
  },
  { actionId: "splitBrowserRight", chord: "ctrl+alt+d" },
  { actionId: "splitBrowserDown", chord: "ctrl+alt+shift+d" },

  // ── Canvas layout ────────────────────────────────────────────────────────
  {
    actionId: "toggleCanvasLayout",
    chord: "ctrl+alt+c",
    rationale: "Naive Ctrl+C is SIGINT (hard-protected). Cmd+Ctrl tier folds to Ctrl+Alt.",
  },
  {
    actionId: "canvasRevealFocusedPane",
    chord: "ctrl+alt+r",
    rationale: "Naive Ctrl+R is readline history search (hard-protected). Cmd+Ctrl tier folds to Ctrl+Alt.",
  },
  {
    actionId: "canvasOverview",
    chord: "ctrl+alt+o",
    rationale: "Naive Ctrl+O is Open Folder. Cmd+Ctrl tier folds to Ctrl+Alt.",
  },
  { actionId: "canvasZoomIn", chord: "ctrl+alt+=" },
  { actionId: "canvasZoomOut", chord: "ctrl+alt+-" },
  { actionId: "canvasZoomReset", chord: "ctrl+0" },
  {
    actionId: "canvasTidy",
    chord: "ctrl+alt+shift+t",
    rationale:
      "Naive Ctrl+T is New Surface and Ctrl+Alt+T is Close Other Tabs' direct translation; the Cmd+Ctrl tier escalates with Shift.",
  },
  { actionId: "canvasAlignLeft", chord: null },
  { actionId: "canvasAlignRight", chord: null },
  { actionId: "canvasAlignTop", chord: null },
  { actionId: "canvasAlignBottom", chord: null },
  { actionId: "canvasEqualizeWidths", chord: null },
  { actionId: "canvasEqualizeHeights", chord: null },
  { actionId: "canvasDistributeHorizontally", chord: null },
  { actionId: "canvasDistributeVertically", chord: null },

  // ── File Explorer / right sidebar ────────────────────────────────────────
  { actionId: "toggleFileExplorer", chord: "ctrl+alt+b", note: "Matches VS Code's secondary-sidebar toggle." },
  { actionId: "fileExplorerOpenSelection", chord: "return" },
  { actionId: "fileExplorerOpenSelectionFinderAlias", chord: "ctrl+down" },

  // ── Panels ───────────────────────────────────────────────────────────────
  {
    actionId: "saveFilePreview",
    chord: "ctrl+s",
    note: "Shadows XOFF / PSReadLine forward-search / emacs isearch during terminal focus; kept because VS Code also intercepts Ctrl+S with terminal focus (files.save is in its skip-shell list). Rebind if you live in emacs.",
  },
  {
    actionId: "openBrowser",
    chord: "ctrl+alt+l",
    rationale: "Displaced: naive Ctrl+Shift+L goes to Focus Address Bar, which lost its own naive chord to the Ctrl+L clear-screen protection.",
  },
  {
    actionId: "focusBrowserAddressBar",
    chord: "ctrl+shift+l",
    rationale:
      "Naive Ctrl+L is the shell's clear-screen (hard-protected; this action's application context reaches into terminal focus on purpose — jump-to-address-bar from anywhere).",
  },
  {
    actionId: "focusBrowserAddressBar",
    chord: "ctrl+l",
    isAdditional: true,
    contextOverride: "browserPanel",
    note: "Chrome-parity Ctrl+L, active only while a browser panel is focused (no terminal to shadow there).",
  },
  {
    actionId: "browserBack",
    chord: "alt+left",
    rationale:
      "Naive Ctrl+[ is ESC (hard-protected even though this is browser-context — keeping one Back chord everywhere beats a browser-only exception). Alt+Left is the Windows back convention; shares the chord with Focus Back exactly as Cmd+[ is shared on macOS.",
  },
  { actionId: "browserForward", chord: "alt+right", rationale: "Pairs with Back; Windows forward convention." },
  { actionId: "browserReload", chord: "ctrl+r", note: "Browser-context only, so the terminal's Ctrl+R history search is untouched — the browser pane owns focus when this fires." },
  { actionId: "browserHardReload", chord: "ctrl+shift+r" },
  { actionId: "browserZoomIn", chord: "ctrl+=" },
  { actionId: "browserZoomOut", chord: "ctrl+-" },
  { actionId: "browserZoomReset", chord: "ctrl+0" },
  { actionId: "markdownZoomIn", chord: "ctrl+=" },
  { actionId: "markdownZoomOut", chord: "ctrl+-" },
  { actionId: "markdownZoomReset", chord: "ctrl+0" },
  {
    actionId: "find",
    chord: "ctrl+f",
    note: "Shadows readline forward-char and agent chords like Claude Code's Ctrl+F during terminal focus; VS Code's terminal Find is also Ctrl+F. Bind sendCtrlFToTerminal (or use the command palette / `send_key ctrl-f`) to forward it.",
  },
  { actionId: "findInDirectory", chord: "ctrl+shift+f" },
  { actionId: "findNext", chord: "ctrl+g", note: "Chrome's find-next; shadows the rarely-used readline abort." },
  { actionId: "findPrevious", chord: "ctrl+alt+g" },
  { actionId: "hideFind", chord: "ctrl+alt+shift+f" },
  {
    actionId: "useSelectionForFind",
    chord: null,
    rationale:
      "Naive Ctrl+E is readline end-of-line (hard-protected) and Cmd+E is a macOS-only convention with no Windows equivalent. Unbound; reachable via the find bar and command palette, rebindable in cmux.json.",
  },
  {
    actionId: "toggleBrowserDeveloperTools",
    chord: "ctrl+shift+i",
    rationale: "Chrome/Edge devtools convention beats the naive Ctrl+Alt+I (Safari's chord translated).",
  },
  {
    actionId: "showBrowserJavaScriptConsole",
    chord: "ctrl+shift+j",
    rationale:
      "Chrome/Edge console convention; naive Ctrl+Alt+C would collide with Toggle Canvas Layout's fold. (Ctrl+Shift+C stays unbound: reserved for terminal copy, WT convention.)",
  },
  { actionId: "toggleBrowserFocusMode", chord: "ctrl+alt+return" },
  { actionId: "toggleReactGrab", chord: "ctrl+shift+g", note: "Shares its chord with Group Selected Workspaces by design (as on macOS)." },
  {
    actionId: "openDiffViewer",
    chord: "ctrl+shift+d",
    note: "The naive fold of Cmd+Shift+Ctrl+D. macOS needed the extra Ctrl only because Cmd+Ctrl+D is reserved by the OS dictionary lookup; Windows has no such reservation, so the clean chord survives the translation.",
  },
  { actionId: "diffViewerScrollDown", chord: "j" },
  { actionId: "diffViewerScrollUp", chord: "k" },
  { actionId: "diffViewerScrollToBottom", chord: "shift+g" },
  { actionId: "diffViewerScrollToTop", chord: ["g", "g"] },
  { actionId: "diffViewerOpenFileSearch", chord: "/" },
] as const;

/**
 * Chord pairs deliberately bound to the same keystroke, resolved by
 * context/priority routing at runtime — each mirrors an upstream macOS design.
 */
export const DELIBERATE_SHARED_CHORDS: ReadonlyArray<readonly [string, string]> = [
  // Cmd+Shift+G shares on macOS; the group handler propagates when it no-ops.
  ["groupSelectedWorkspaces", "toggleReactGrab"],
  // Cmd+[ / Cmd+] share on macOS; browser context wins while a browser pane is focused.
  ["focusHistoryBack", "browserBack"],
  ["focusHistoryForward", "browserForward"],
  // The open command palette consumes its navigation keys before global routing.
  ["newTab", "commandPaletteNext"],
  ["goToWorkspace", "commandPalettePrevious"],
  // Sidebar mode keys win over Select Workspace only while the sidebar is
  // focused (priority routing, `hasPriorityShortcutRouting`) — the same
  // coexistence cmux ships for Ctrl+1…9 on macOS.
  ["selectWorkspaceByNumber", "switchRightSidebarToFiles"],
  ["selectWorkspaceByNumber", "switchRightSidebarToFind"],
  ["selectWorkspaceByNumber", "switchRightSidebarToSessions"],
  ["selectWorkspaceByNumber", "switchRightSidebarToFeed"],
  ["selectWorkspaceByNumber", "switchRightSidebarToDock"],
];

/** Chords with a hard-protected terminal meaning that no terminal-reachable binding may use. */
export const PROTECTED_TERMINAL_STROKES: ReadonlyArray<{ chord: string; meaning: string }> = [
  { chord: "ctrl+c", meaning: "SIGINT" },
  { chord: "ctrl+d", meaning: "EOF" },
  { chord: "ctrl+a", meaning: "readline beginning-of-line" },
  { chord: "ctrl+e", meaning: "readline end-of-line" },
  { chord: "ctrl+l", meaning: "clear screen" },
  { chord: "ctrl+r", meaning: "readline reverse history search" },
  { chord: "ctrl+[", meaning: "ESC" },
  { chord: "ctrl+z", meaning: "SIGTSTP / cmd.exe EOF" },
];

/** Contexts that can be active while a terminal pane owns keyboard focus. */
export const TERMINAL_REACHABLE_CONTEXTS: ReadonlySet<ShortcutContextId> = new Set([
  "application",
  "nonBrowserPanel",
  "canvasLayout",
  "canvasLayoutOutsideFocusedContent",
]);

function naiveStroke(stroke: Stroke): Stroke {
  return {
    key: stroke.key,
    command: false,
    shift: stroke.shift,
    option: stroke.option, // Option → Alt (same flag)
    control: stroke.control || stroke.command, // Cmd → Ctrl, macOS-Ctrl merges
  };
}

/**
 * The mechanical Cmd→Ctrl / Opt→Alt translation of a macOS chord — the
 * baseline against which divergences (and their required rationales) are
 * measured.
 */
export function naiveWindowsChord(macChord: Chord | null): Chord | null {
  if (macChord === null) return null;
  return {
    first: naiveStroke(macChord.first),
    ...(macChord.second ? { second: naiveStroke(macChord.second) } : {}),
  };
}

function parseBindingChord(binding: WindowsBinding, action: ActionDefinition): Chord | null {
  const parsed = parseConfigBinding(binding.chord, {
    allowBareFirstStroke: action.allowsBareFirstStroke ?? false,
  });
  if (parsed === undefined) {
    throw new Error(`invalid windows chord for ${binding.actionId}: ${JSON.stringify(binding.chord)}`);
  }
  return parsed;
}

export interface WindowsBindingResolved extends WindowsBinding {
  action: ActionDefinition;
  parsedChord: Chord | null;
  macChord: Chord | null;
  naiveChord: Chord | null;
  /** True when the Windows chord differs from the naive translation (or the binding is an addition). */
  diverges: boolean;
}

function resolveOne(binding: WindowsBinding): WindowsBindingResolved {
  const action = getAction(binding.actionId);
  if (!action) throw new Error(`unknown action id in windows defaults: ${binding.actionId}`);
  const parsedChord = parseBindingChord(binding, action);
  const macChord =
    action.macDefault === null
      ? null
      : (parseConfigBinding(action.macDefault, { allowBareFirstStroke: action.allowsBareFirstStroke ?? false }) ??
        null);
  if (action.macDefault !== null && macChord === null) {
    throw new Error(`unparseable mac default for ${action.id}: ${JSON.stringify(action.macDefault)}`);
  }
  const naiveChord = naiveWindowsChord(macChord);
  const diverges =
    binding.isAdditional === true ||
    formatConfigBinding(parsedChord).toString() !== formatConfigBinding(naiveChord).toString();
  return { ...binding, action, parsedChord, macChord, naiveChord, diverges };
}

let resolvedCache: readonly WindowsBindingResolved[] | null = null;

/** All Windows bindings joined with their action, parsed chords, and divergence flag. */
export function resolvedWindowsBindings(): readonly WindowsBindingResolved[] {
  if (resolvedCache === null) {
    resolvedCache = WINDOWS_BINDINGS.map(resolveOne);
  }
  return resolvedCache;
}

/** The DIVERGENCES table: every binding that departs from the plain Cmd→Ctrl rule. */
export function divergences(): readonly WindowsBindingResolved[] {
  return resolvedWindowsBindings().filter((binding) => binding.diverges);
}

/**
 * Materializes the Windows defaults as matcher-ready `ResolvedBinding`s
 * (unbound actions omitted). Feed to `KeybindingResolver`, overlaying any
 * user bindings parsed from cmux.json first.
 */
export function windowsResolverBindings(): ResolvedBinding[] {
  const out: ResolvedBinding[] = [];
  for (const binding of resolvedWindowsBindings()) {
    if (binding.parsedChord === null) continue;
    const resolved: ResolvedBinding = {
      actionId: binding.actionId,
      chord: binding.parsedChord,
      context: binding.contextOverride ?? binding.action.context,
    };
    if (binding.action.usesNumberedDigitMatching) resolved.usesNumberedDigitMatching = true;
    if (binding.action.hasPriorityShortcutRouting) resolved.priority = true;
    out.push(resolved);
  }
  return out;
}

/** Every catalog action appears in the Windows defaults exactly once (plus additions). */
export function primaryBindingFor(actionId: string): WindowsBindingResolved | undefined {
  return resolvedWindowsBindings().find((binding) => binding.actionId === actionId && !binding.isAdditional);
}

// Re-export the catalog for convenience.
export { ACTIONS };

/** Convenience: parse a chord literal (throws on invalid) — re-exported from parse. */
export { chord };
