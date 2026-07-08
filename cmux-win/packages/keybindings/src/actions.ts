/**
 * The complete catalog of cmux keyboard-shortcut actions.
 *
 * Source of truth: upstream cmux (pinned `bd0b24b`)
 * `Sources/KeyboardShortcutSettings.swift` — `enum Action` (ids, labels,
 * `defaultShortcut`, `allowsBareFirstStroke`, `allowsChordShortcut`,
 * `usesNumberedDigitMatching`, `isPublicShortcutAction`) and
 * `Sources/KeyboardShortcutActionContext.swift` (`shortcutContext`,
 * `hasPriorityShortcutRouting`). Cross-checked against the published list in
 * `web/data/cmux-shortcuts.ts`.
 *
 * Action id strings are the Swift enum raw values VERBATIM — they are the
 * keys under `shortcuts.bindings` / `shortcuts.when` in cmux.json, so they
 * must never be renamed (note `toggleRightSidebar`'s raw value is
 * `"toggleFileExplorer"`).
 *
 * `macDefault` is the macOS default chord in cmux.json config syntax, exactly
 * as cmux's own template serializer emits it (modifier order cmd, shift, opt,
 * ctrl). `null` means unbound by default.
 */

import type { ShortcutContextId } from "./parse.js";

export type ActionGroup =
  | "app"
  | "ui"
  | "navigation"
  | "panes"
  | "canvas"
  | "fileExplorer"
  | "panels";

export interface ActionDefinition {
  /** cmux action id, verbatim (cmux.json `shortcuts.bindings` key). */
  id: string;
  /** Human-readable label (cmux's English label). */
  label: string;
  /** Section grouping, mirroring the Swift enum's comment groups. */
  group: ActionGroup;
  /** Built-in routing context (`Action.shortcutContext`), verbatim. */
  context: ShortcutContextId;
  /** macOS cmux default in cmux.json syntax; array = two-stroke chord; null = unbound. */
  macDefault: string | [string, string] | null;
  /** `Action.allowsBareFirstStroke` — modifier-less first stroke permitted. */
  allowsBareFirstStroke?: true;
  /** `Action.allowsChordShortcut == false` — two-stroke chords rejected. */
  disallowsChordShortcut?: true;
  /** `Action.usesNumberedDigitMatching` — key "1" stands for digits 1..9. */
  usesNumberedDigitMatching?: true;
  /** `Action.hasPriorityShortcutRouting` — routed before general matching. */
  hasPriorityShortcutRouting?: true;
  /** `Action.isPublicShortcutAction == false` — hidden from Settings/template. */
  isHiddenFromSettings?: true;
}

export const ACTIONS: readonly ActionDefinition[] = [
  // App / window
  { id: "openSettings", label: "Settings…", group: "app", context: "application", macDefault: "cmd+," },
  { id: "reloadConfiguration", label: "Reload Configuration", group: "app", context: "application", macDefault: "cmd+shift+," },
  { id: "showHideAllWindows", label: "Show/Hide All Windows", group: "app", context: "application", macDefault: "cmd+opt+ctrl+." },
  { id: "globalSearch", label: "Global Search", group: "app", context: "application", macDefault: "cmd+opt+f" },
  { id: "newWindow", label: "New Window", group: "app", context: "application", macDefault: "cmd+shift+n" },
  { id: "closeWindow", label: "Close Window", group: "app", context: "application", macDefault: "cmd+ctrl+w" },
  { id: "toggleFullScreen", label: "Toggle Full Screen", group: "app", context: "application", macDefault: "cmd+ctrl+f" },
  { id: "quit", label: "Quit cmux", group: "app", context: "application", macDefault: "cmd+q" },

  // Titlebar / primary UI
  { id: "toggleSidebar", label: "Toggle Left Sidebar", group: "ui", context: "application", macDefault: "cmd+b" },
  { id: "newTab", label: "New Workspace", group: "ui", context: "application", macDefault: "cmd+n" },
  { id: "newBrowserWorkspace", label: "New Browser Workspace", group: "ui", context: "application", macDefault: "cmd+opt+n" },
  { id: "saveLayoutTemplate", label: "Save Layout as Template…", group: "ui", context: "application", macDefault: "cmd+ctrl+s" },
  { id: "openFolder", label: "Open Folder", group: "ui", context: "application", macDefault: "cmd+o" },
  { id: "reopenPreviousSession", label: "Restore Previous App Launch", group: "ui", context: "application", macDefault: "cmd+shift+o" },
  { id: "goToWorkspace", label: "Go to Workspace…", group: "ui", context: "application", macDefault: "cmd+p" },
  { id: "commandPalette", label: "Command Palette…", group: "ui", context: "application", macDefault: "cmd+shift+p" },
  { id: "commandPaletteNext", label: "Command Palette: Next", group: "ui", context: "application", macDefault: "ctrl+n" },
  { id: "commandPalettePrevious", label: "Command Palette: Previous", group: "ui", context: "application", macDefault: "ctrl+p" },
  { id: "sendFeedback", label: "Send Feedback", group: "ui", context: "application", macDefault: null },
  { id: "showNotifications", label: "Show Notifications", group: "ui", context: "application", macDefault: "cmd+i" },
  { id: "jumpToUnread", label: "Jump to Latest Unread", group: "ui", context: "application", macDefault: "cmd+shift+u" },
  { id: "toggleUnread", label: "Toggle Unread", group: "ui", context: "application", macDefault: "cmd+opt+u" },
  { id: "markOldestUnreadAndJumpNext", label: "Mark as Oldest Unread and Jump to Next Latest Unread", group: "ui", context: "application", macDefault: "cmd+ctrl+u" },
  { id: "focusRightSidebar", label: "Toggle Right Sidebar Focus", group: "ui", context: "application", macDefault: "cmd+shift+e" },
  { id: "switchRightSidebarToFiles", label: "Show Sidebar Files", group: "ui", context: "rightSidebarFocus", macDefault: "ctrl+1", hasPriorityShortcutRouting: true, isHiddenFromSettings: true },
  { id: "switchRightSidebarToFind", label: "Show Sidebar Find", group: "ui", context: "rightSidebarFocus", macDefault: "ctrl+2", hasPriorityShortcutRouting: true, isHiddenFromSettings: true },
  { id: "switchRightSidebarToSessions", label: "Show Sidebar Vault", group: "ui", context: "rightSidebarFocus", macDefault: "ctrl+3", hasPriorityShortcutRouting: true, isHiddenFromSettings: true },
  { id: "switchRightSidebarToFeed", label: "Show Sidebar Feed", group: "ui", context: "rightSidebarFocus", macDefault: "ctrl+4", hasPriorityShortcutRouting: true, isHiddenFromSettings: true },
  { id: "switchRightSidebarToDock", label: "Show Sidebar Dock", group: "ui", context: "rightSidebarFocus", macDefault: "ctrl+5", hasPriorityShortcutRouting: true, isHiddenFromSettings: true },
  { id: "triggerFlash", label: "Flash Focused Panel", group: "ui", context: "application", macDefault: "cmd+shift+h" },

  // Navigation
  { id: "nextSurface", label: "Next Surface", group: "navigation", context: "application", macDefault: "cmd+shift+]" },
  { id: "prevSurface", label: "Previous Surface", group: "navigation", context: "application", macDefault: "cmd+shift+[" },
  { id: "selectSurfaceByNumber", label: "Select Surface 1…9", group: "navigation", context: "application", macDefault: "ctrl+1", usesNumberedDigitMatching: true },
  { id: "nextSidebarTab", label: "Next Workspace", group: "navigation", context: "application", macDefault: "cmd+ctrl+]" },
  { id: "prevSidebarTab", label: "Previous Workspace", group: "navigation", context: "application", macDefault: "cmd+ctrl+[" },
  { id: "focusHistoryBack", label: "Focus Back", group: "navigation", context: "application", macDefault: "cmd+[" },
  { id: "focusHistoryForward", label: "Focus Forward", group: "navigation", context: "application", macDefault: "cmd+]" },
  { id: "selectWorkspaceByNumber", label: "Select Workspace 1…9", group: "navigation", context: "application", macDefault: "cmd+1", usesNumberedDigitMatching: true },
  { id: "renameTab", label: "Rename Tab", group: "navigation", context: "nonBrowserPanel", macDefault: "cmd+r" },
  { id: "renameWorkspace", label: "Rename Workspace", group: "navigation", context: "nonBrowserPanel", macDefault: "cmd+shift+r" },
  { id: "editWorkspaceDescription", label: "Edit Workspace Description", group: "navigation", context: "application", macDefault: "cmd+opt+e" },
  { id: "closeTab", label: "Close Tab", group: "navigation", context: "application", macDefault: "cmd+w" },
  { id: "closeOtherTabsInPane", label: "Close Other Tabs in Pane", group: "navigation", context: "application", macDefault: "cmd+opt+t" },
  { id: "closeWorkspace", label: "Close Workspace", group: "navigation", context: "application", macDefault: "cmd+shift+w" },
  { id: "newWorkspaceGroup", label: "New Workspace Group", group: "navigation", context: "application", macDefault: "cmd+ctrl+g" },
  { id: "groupSelectedWorkspaces", label: "Group Selected Workspaces", group: "navigation", context: "application", macDefault: "cmd+shift+g" },
  { id: "toggleFocusedWorkspaceGroupCollapsed", label: "Toggle Focused Workspace's Group Collapse", group: "navigation", context: "application", macDefault: "cmd+ctrl+." },
  { id: "reopenClosedBrowserPanel", label: "Reopen Last Closed", group: "navigation", context: "application", macDefault: "cmd+shift+t" },
  { id: "newSurface", label: "New Surface", group: "navigation", context: "application", macDefault: "cmd+t" },
  { id: "toggleTerminalCopyMode", label: "Toggle Terminal Copy Mode", group: "navigation", context: "application", macDefault: "cmd+shift+m" },
  { id: "focusTextBoxInput", label: "Focus TextBox Input", group: "navigation", context: "application", macDefault: "cmd+shift+a" },
  { id: "cycleTextBoxSubmitAction", label: "Cycle TextBox Submit Action", group: "navigation", context: "application", macDefault: "shift+tab", disallowsChordShortcut: true },
  { id: "attachTextBoxFile", label: "Attach File to TextBox Input", group: "navigation", context: "application", macDefault: "cmd+shift+opt+a" },
  { id: "sendCtrlFToTerminal", label: "Send Ctrl-F to Terminal", group: "navigation", context: "nonBrowserPanel", macDefault: null },
  { id: "clearScreenKeepScrollback", label: "Clear Screen (Keep Scrollback)", group: "navigation", context: "nonBrowserPanel", macDefault: "cmd+shift+k" },

  // Panes / splits
  { id: "focusLeft", label: "Focus Pane Left", group: "panes", context: "application", macDefault: "cmd+opt+←" },
  { id: "focusRight", label: "Focus Pane Right", group: "panes", context: "application", macDefault: "cmd+opt+→" },
  { id: "focusUp", label: "Focus Pane Up", group: "panes", context: "application", macDefault: "cmd+opt+↑" },
  { id: "focusDown", label: "Focus Pane Down", group: "panes", context: "application", macDefault: "cmd+opt+↓" },
  { id: "splitRight", label: "Split Right", group: "panes", context: "application", macDefault: "cmd+d" },
  { id: "splitDown", label: "Split Down", group: "panes", context: "application", macDefault: "cmd+shift+d" },
  { id: "toggleSplitZoom", label: "Toggle Pane Zoom", group: "panes", context: "application", macDefault: "cmd+shift+return" },
  { id: "equalizeSplits", label: "Equalize Splits", group: "panes", context: "application", macDefault: "cmd+ctrl+=" },
  { id: "splitBrowserRight", label: "Split Browser Right", group: "panes", context: "application", macDefault: "cmd+opt+d" },
  { id: "splitBrowserDown", label: "Split Browser Down", group: "panes", context: "application", macDefault: "cmd+shift+opt+d" },

  // Canvas layout
  { id: "toggleCanvasLayout", label: "Toggle Canvas Layout", group: "canvas", context: "application", macDefault: "cmd+ctrl+c" },
  { id: "canvasRevealFocusedPane", label: "Canvas: Reveal Focused Pane", group: "canvas", context: "canvasLayout", macDefault: "cmd+ctrl+r" },
  { id: "canvasOverview", label: "Canvas: Toggle Overview", group: "canvas", context: "canvasLayout", macDefault: "cmd+ctrl+o" },
  { id: "canvasZoomIn", label: "Canvas: Zoom In", group: "canvas", context: "canvasLayout", macDefault: "cmd+opt+=" },
  { id: "canvasZoomOut", label: "Canvas: Zoom Out", group: "canvas", context: "canvasLayout", macDefault: "cmd+opt+-" },
  { id: "canvasZoomReset", label: "Canvas: Actual Size", group: "canvas", context: "canvasLayoutOutsideFocusedContent", macDefault: "cmd+0" },
  { id: "canvasTidy", label: "Canvas: Tidy Panes", group: "canvas", context: "canvasLayout", macDefault: "cmd+ctrl+t" },
  { id: "canvasAlignLeft", label: "Canvas: Align Left Edges", group: "canvas", context: "canvasLayout", macDefault: null },
  { id: "canvasAlignRight", label: "Canvas: Align Right Edges", group: "canvas", context: "canvasLayout", macDefault: null },
  { id: "canvasAlignTop", label: "Canvas: Align Top Edges", group: "canvas", context: "canvasLayout", macDefault: null },
  { id: "canvasAlignBottom", label: "Canvas: Align Bottom Edges", group: "canvas", context: "canvasLayout", macDefault: null },
  { id: "canvasEqualizeWidths", label: "Canvas: Equalize Widths", group: "canvas", context: "canvasLayout", macDefault: null },
  { id: "canvasEqualizeHeights", label: "Canvas: Equalize Heights", group: "canvas", context: "canvasLayout", macDefault: null },
  { id: "canvasDistributeHorizontally", label: "Canvas: Distribute Horizontally", group: "canvas", context: "canvasLayout", macDefault: null },
  { id: "canvasDistributeVertically", label: "Canvas: Distribute Vertically", group: "canvas", context: "canvasLayout", macDefault: null },

  // File Explorer / right sidebar
  // NOTE: Swift case is `toggleRightSidebar` but its raw value — the config
  // key — is "toggleFileExplorer".
  { id: "toggleFileExplorer", label: "Toggle Right Sidebar", group: "fileExplorer", context: "application", macDefault: "cmd+opt+b" },
  { id: "fileExplorerOpenSelection", label: "File Explorer: Open Selection", group: "fileExplorer", context: "rightSidebarFocus", macDefault: "return", allowsBareFirstStroke: true, disallowsChordShortcut: true },
  { id: "fileExplorerOpenSelectionFinderAlias", label: "File Explorer: Open Selection (Finder Alias)", group: "fileExplorer", context: "rightSidebarFocus", macDefault: "cmd+↓", allowsBareFirstStroke: true, disallowsChordShortcut: true },

  // Panels (browser / markdown / find / diff)
  { id: "saveFilePreview", label: "Save File Preview", group: "panels", context: "application", macDefault: "cmd+s" },
  { id: "openBrowser", label: "Open Browser", group: "panels", context: "application", macDefault: "cmd+shift+l" },
  { id: "focusBrowserAddressBar", label: "Focus Address Bar", group: "panels", context: "application", macDefault: "cmd+l" },
  { id: "browserBack", label: "Back", group: "panels", context: "browserPanel", macDefault: "cmd+[" },
  { id: "browserForward", label: "Forward", group: "panels", context: "browserPanel", macDefault: "cmd+]" },
  { id: "browserReload", label: "Reload Page", group: "panels", context: "browserPanel", macDefault: "cmd+r" },
  { id: "browserHardReload", label: "Hard Refresh", group: "panels", context: "browserPanel", macDefault: "cmd+shift+r" },
  { id: "browserZoomIn", label: "Zoom In", group: "panels", context: "browserOrFilePreviewTextEditor", macDefault: "cmd+=" },
  { id: "browserZoomOut", label: "Zoom Out", group: "panels", context: "browserOrFilePreviewTextEditor", macDefault: "cmd+-" },
  { id: "browserZoomReset", label: "Actual Size", group: "panels", context: "browserOrFilePreviewTextEditor", macDefault: "cmd+0" },
  { id: "markdownZoomIn", label: "Markdown Viewer: Zoom In", group: "panels", context: "markdownPanel", macDefault: "cmd+=" },
  { id: "markdownZoomOut", label: "Markdown Viewer: Zoom Out", group: "panels", context: "markdownPanel", macDefault: "cmd+-" },
  { id: "markdownZoomReset", label: "Markdown Viewer: Actual Size", group: "panels", context: "markdownPanel", macDefault: "cmd+0" },
  { id: "find", label: "Find…", group: "panels", context: "application", macDefault: "cmd+f" },
  { id: "findInDirectory", label: "Find in Directory…", group: "panels", context: "application", macDefault: "cmd+shift+f" },
  { id: "findNext", label: "Find Next", group: "panels", context: "application", macDefault: "cmd+g" },
  { id: "findPrevious", label: "Find Previous", group: "panels", context: "application", macDefault: "cmd+opt+g" },
  { id: "hideFind", label: "Hide Find Bar", group: "panels", context: "application", macDefault: "cmd+shift+opt+f" },
  { id: "useSelectionForFind", label: "Use Selection for Find", group: "panels", context: "application", macDefault: "cmd+e" },
  { id: "toggleBrowserDeveloperTools", label: "Toggle Browser Developer Tools", group: "panels", context: "browserPanel", macDefault: "cmd+opt+i" },
  { id: "showBrowserJavaScriptConsole", label: "Show Browser JavaScript Console", group: "panels", context: "browserPanel", macDefault: "cmd+opt+c" },
  { id: "toggleBrowserFocusMode", label: "Enter Browser Focus Mode", group: "panels", context: "browserPanel", macDefault: "cmd+opt+return" },
  { id: "toggleReactGrab", label: "Toggle React Grab", group: "panels", context: "application", macDefault: "cmd+shift+g" },
  { id: "openDiffViewer", label: "Open Diff Viewer", group: "panels", context: "application", macDefault: "cmd+shift+ctrl+d" },
  { id: "diffViewerScrollDown", label: "Diff Viewer: Scroll Down", group: "panels", context: "browserPanel", macDefault: "j", allowsBareFirstStroke: true },
  { id: "diffViewerScrollUp", label: "Diff Viewer: Scroll Up", group: "panels", context: "browserPanel", macDefault: "k", allowsBareFirstStroke: true },
  { id: "diffViewerScrollToBottom", label: "Diff Viewer: Scroll to Bottom", group: "panels", context: "browserPanel", macDefault: "shift+g", allowsBareFirstStroke: true },
  { id: "diffViewerScrollToTop", label: "Diff Viewer: Scroll to Top", group: "panels", context: "browserPanel", macDefault: ["g", "g"], allowsBareFirstStroke: true },
  { id: "diffViewerOpenFileSearch", label: "Diff Viewer: Open File Search", group: "panels", context: "browserPanel", macDefault: "/", allowsBareFirstStroke: true },
] as const;

const ACTION_INDEX = new Map(ACTIONS.map((action) => [action.id, action]));

export function getAction(actionId: string): ActionDefinition | undefined {
  return ACTION_INDEX.get(actionId);
}

export const ACTION_IDS: readonly string[] = ACTIONS.map((action) => action.id);
