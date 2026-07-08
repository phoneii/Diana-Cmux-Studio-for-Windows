# cmux-win keybindings

<!-- GENERATED FILE — do not edit by hand. Regenerate with `npm run doc`. -->

cmux's default keyboard shortcuts (upstream pinned `bd0b24b`, from `Sources/KeyboardShortcutSettings.swift`) translated to Windows. The base rule is Cmd→Ctrl and Option→Alt; every departure from that rule is listed with its rationale in the Divergences table. Action ids are the cmux.json `shortcuts.bindings` keys, verbatim.

Policy (in priority order):

1. **Terminal semantics.** Bindings reachable during terminal focus never shadow Ctrl+C (SIGINT), Ctrl+D (EOF), Ctrl+A/Ctrl+E (readline), Ctrl+L (clear), Ctrl+R (history search), Ctrl+[ (ESC), or Ctrl+Z. Browser/markdown/sidebar-scoped bindings may use bare Ctrl+letter (no terminal is focused when they fire).
2. **Windows/Electron conventions.** Alt+F4, F11, Ctrl+Shift+I/J devtools, Alt+Left/Right history, Ctrl+Tab tab cycling. **Ctrl+Shift+C and Ctrl+Shift+V are left unbound on purpose** — reserved for terminal copy/paste (Windows Terminal convention).
3. **Windows Terminal, then VS Code, as tie-breakers** (splits, close pane, mark mode, sidebar toggles, quick-open).

When macOS's Cmd+Ctrl and Cmd+Opt tiers fold onto the same Ctrl+Alt chord, the Cmd+Opt binding keeps the direct translation and the Cmd+Ctrl binding escalates (usually +Shift).

> AltGr caveat: Ctrl+Alt chords equal AltGr on many international layouts (AltGr+E = €). Everything here is rebindable via `shortcuts.bindings` in cmux.json.

> Syntax note: cmux-win additionally accepts a bare F-key (f1–f20) as a binding for any action (needed for F11); macOS cmux would fall back to its default for that one entry.

## Full table

| Action id | Description | Context | macOS cmux default | cmux-win Windows default | Notes |
|---|---|---|---|---|---|
| `openSettings` | Settings… | application | `cmd+,` | `ctrl+,` |  |
| `reloadConfiguration` | Reload Configuration | application | `cmd+shift+,` | `ctrl+shift+,` |  |
| `showHideAllWindows` | Show/Hide All Windows | application | `cmd+opt+ctrl+.` | `ctrl+alt+.` | Global hotkey (Electron globalShortcut). The macOS Cmd+. reservation that forced the extra Ctrl modifier does not exist on Windows. |
| `globalSearch` | Global Search | application | `cmd+opt+f` | `ctrl+alt+f` | Global hotkey (Electron globalShortcut). |
| `newWindow` | New Window | application | `cmd+shift+n` | `ctrl+shift+n` |  |
| `closeWindow` | Close Window | application | `cmd+ctrl+w` | `alt+f4` | Naive Ctrl+W is readline unix-word-rubout and is wanted for Close Tab conventions. Alt+F4 is the Windows-native close-window chord (Windows Terminal/Chrome/VS Code all defer to it). |
| `toggleFullScreen` | Toggle Full Screen | application | `cmd+ctrl+f` | `f11` | Naive Ctrl+F is Find. F11 is the universal Windows fullscreen key (Windows Terminal, browsers, VS Code). |
| `quit` | Quit cmux | application | `cmd+q` | `ctrl+shift+q` | Naive Ctrl+Q is XON (resumes terminal output after a Ctrl+S freeze) and one keyslot from Ctrl+W — too destructive to shadow app-wide in a terminal. GNOME Terminal precedent for Ctrl+Shift+Q. |
| `toggleSidebar` | Toggle Left Sidebar | application | `cmd+b` | `ctrl+b` | Shadows readline back-char and the tmux prefix during terminal focus; kept because VS Code ships the same default (arrow keys cover back-char; tmux users rebind). |
| `newTab` | New Workspace | application | `cmd+n` | `ctrl+n` | Shadows readline next-history (Down arrow covers it). |
| `newBrowserWorkspace` | New Browser Workspace | application | `cmd+opt+n` | `ctrl+alt+n` |  |
| `saveLayoutTemplate` | Save Layout as Template… | application | `cmd+ctrl+s` | `ctrl+alt+s` | Naive Ctrl+S is Save File Preview (and XOFF). macOS Cmd+Ctrl tier folds to Ctrl+Alt. |
| `openFolder` | Open Folder | application | `cmd+o` | `ctrl+o` | Windows Open convention; shadows the rarely-used readline operate-and-get-next. |
| `reopenPreviousSession` | Restore Previous App Launch | application | `cmd+shift+o` | `ctrl+shift+o` |  |
| `goToWorkspace` | Go to Workspace… | application | `cmd+p` | `ctrl+p` | Shadows readline previous-history (Up arrow covers it); matches VS Code Ctrl+P quick-open, which also fires with terminal focus. |
| `commandPalette` | Command Palette… | application | `cmd+shift+p` | `ctrl+shift+p` |  |
| `commandPaletteNext` | Command Palette: Next | commandPalette | `ctrl+n` | `ctrl+n` | Same chord as New Workspace, gated to the open palette (mirrors cmux, where the palette consumes Ctrl+N before global routing — and VS Code, where Ctrl+P cycles inside quick-open). |
| `commandPalettePrevious` | Command Palette: Previous | commandPalette | `ctrl+p` | `ctrl+p` | Same chord as Go to Workspace, gated to the open palette. |
| `sendFeedback` | Send Feedback | application | — | — |  |
| `showNotifications` | Show Notifications | application | `cmd+i` | `ctrl+i` | Ctrl+I is the Tab byte (0x09) in terminals; kept for cmux's Cmd+I mnemonic — users type the Tab key, not Ctrl+I. |
| `jumpToUnread` | Jump to Latest Unread | application | `cmd+shift+u` | `ctrl+shift+u` |  |
| `toggleUnread` | Toggle Unread | application | `cmd+opt+u` | `ctrl+alt+u` |  |
| `markOldestUnreadAndJumpNext` | Mark as Oldest Unread and Jump to Next Latest Unread | application | `cmd+ctrl+u` | `ctrl+alt+shift+u` | Naive Ctrl+U is readline kill-line. The Cmd+Ctrl (this) and Cmd+Opt (Toggle Unread) tiers both fold to Ctrl+Alt+U on Windows; Toggle Unread keeps the direct translation, this escalates with Shift. |
| `focusRightSidebar` | Toggle Right Sidebar Focus | application | `cmd+shift+e` | `ctrl+shift+e` | Matches VS Code's focus-explorer chord. |
| `switchRightSidebarToFiles` | Show Sidebar Files | rightSidebarFocus | `ctrl+1` | `ctrl+1` | Unchanged from macOS (already Ctrl). Wins over Select Workspace 1…9 only while the right sidebar is focused (priority routing, as upstream). |
| `switchRightSidebarToFind` | Show Sidebar Find | rightSidebarFocus | `ctrl+2` | `ctrl+2` |  |
| `switchRightSidebarToSessions` | Show Sidebar Vault | rightSidebarFocus | `ctrl+3` | `ctrl+3` |  |
| `switchRightSidebarToFeed` | Show Sidebar Feed | rightSidebarFocus | `ctrl+4` | `ctrl+4` |  |
| `switchRightSidebarToDock` | Show Sidebar Dock | rightSidebarFocus | `ctrl+5` | `ctrl+5` |  |
| `triggerFlash` | Flash Focused Panel | application | `cmd+shift+h` | `ctrl+shift+h` |  |
| `nextSurface` | Next Surface | application | `cmd+shift+]` | `ctrl+shift+]` |  |
| `nextSurface` | Next Surface | application | `cmd+shift+]` | `ctrl+tab` | *(additional binding)* cmux hardcodes Ctrl+Tab / Ctrl+Shift+Tab surface cycling on macOS (AppDelegate legacy route); kept as an additional binding — it is also the Windows tab-cycling convention. |
| `prevSurface` | Previous Surface | application | `cmd+shift+[` | `ctrl+shift+[` |  |
| `prevSurface` | Previous Surface | application | `cmd+shift+[` | `ctrl+shift+tab` | *(additional binding)* Sibling of the additional Ctrl+Tab binding (cmux's hardcoded macOS legacy route and the Windows convention). |
| `selectSurfaceByNumber` | Select Surface 1…9 | application | `ctrl+1` | `ctrl+alt+1` | Ctrl+1…9 (unchanged would collide) goes to Select Workspace 1…9, whose macOS Cmd+digit is the stronger 'tab by number' muscle memory (Chrome/WT Ctrl+digit). Surfaces move to Ctrl+Alt+digit — Windows Terminal's other tab-switch tier. |
| `nextSidebarTab` | Next Workspace | application | `cmd+ctrl+]` | `ctrl+alt+]` | Naive Ctrl+] is the vim jump-to-tag / telnet escape key, and its sibling Previous Workspace would land on Ctrl+[ = ESC. Cmd+Ctrl tier folds to Ctrl+Alt, keeping the pair symmetric. |
| `prevSidebarTab` | Previous Workspace | application | `cmd+ctrl+[` | `ctrl+alt+[` | Naive Ctrl+[ is ESC in every terminal (hard-protected). Pair with Next Workspace on the Ctrl+Alt tier. |
| `focusHistoryBack` | Focus Back | application | `cmd+[` | `alt+left` | Naive Ctrl+[ is ESC (hard-protected). Alt+Left is the universal Windows back chord (browsers, Explorer, VS Code); shares its chord with Browser Back exactly like Cmd+[ does on macOS. |
| `focusHistoryForward` | Focus Forward | application | `cmd+]` | `alt+right` | Pairs with Focus Back; Alt+Right is the Windows forward convention. |
| `selectWorkspaceByNumber` | Select Workspace 1…9 | application | `cmd+1` | `ctrl+1` | Ctrl+digit selects a workspace, matching Chrome/Windows Terminal tab-by-number. |
| `renameTab` | Rename Tab | nonBrowserPanel | `cmd+r` | `ctrl+f2` | Naive Ctrl+R is readline reverse history search (hard-protected; renameTab's nonBrowserPanel context is active during terminal focus). F2 is the Windows rename convention, but bare F2 belongs to TUIs (htop, Midnight Commander), so the Ctrl+F2 tier is used. |
| `renameWorkspace` | Rename Workspace | nonBrowserPanel | `cmd+shift+r` | `ctrl+shift+f2` | Sibling of Rename Tab (naive Ctrl+Shift+R belongs to Hard Refresh's browser-context convention). |
| `editWorkspaceDescription` | Edit Workspace Description | application | `cmd+opt+e` | `ctrl+alt+e` | AltGr+E types € on many European layouts; rebind if you need the euro sign in-app. |
| `closeTab` | Close Tab | application | `cmd+w` | `ctrl+shift+w` | Naive Ctrl+W is readline unix-word-rubout, heavily used in shells (cmux never shadows it on macOS because the default is Cmd+W). Windows Terminal's close-pane chord Ctrl+Shift+W is the terminal-first convention; browser muscle memory loses the tie. |
| `closeOtherTabsInPane` | Close Other Tabs in Pane | application | `cmd+opt+t` | `ctrl+alt+t` |  |
| `closeWorkspace` | Close Workspace | application | `cmd+shift+w` | `ctrl+alt+w` | Naive Ctrl+Shift+W is taken by Close Tab (WT close-pane). The workspace-level close escalates to the Ctrl+Alt tier. |
| `newWorkspaceGroup` | New Workspace Group | application | `cmd+ctrl+g` | `ctrl+alt+shift+g` | Naive Ctrl+G is Find Next (Chrome convention) and Ctrl+Alt+G is Find Previous's direct translation; the Cmd+Ctrl tier escalates with Shift. |
| `groupSelectedWorkspaces` | Group Selected Workspaces | application | `cmd+shift+g` | `ctrl+shift+g` | Deliberately shares the chord with Toggle React Grab, exactly as Cmd+Shift+G does on macOS (the group handler passes the event through when nothing is groupable). |
| `toggleFocusedWorkspaceGroupCollapsed` | Toggle Focused Workspace's Group Collapse | application | `cmd+ctrl+.` | `ctrl+.` | Ctrl+. sends nothing to terminals; the macOS Ctrl modifier was only added to dodge AppKit's Cmd+. cancel key. |
| `reopenClosedBrowserPanel` | Reopen Last Closed | application | `cmd+shift+t` | `ctrl+shift+t` | Chrome's reopen-closed-tab chord, unchanged from the naive translation. |
| `newSurface` | New Surface | application | `cmd+t` | `ctrl+t` | Shadows readline transpose-chars (rarely missed); Chrome new-tab muscle memory. |
| `toggleTerminalCopyMode` | Toggle Terminal Copy Mode | application | `cmd+shift+m` | `ctrl+shift+m` | Coincides with Windows Terminal's mark-mode chord. |
| `focusTextBoxInput` | Focus TextBox Input | application | `cmd+shift+a` | `ctrl+shift+a` |  |
| `cycleTextBoxSubmitAction` | Cycle TextBox Submit Action | application | `shift+tab` | `shift+tab` |  |
| `attachTextBoxFile` | Attach File to TextBox Input | application | `cmd+shift+opt+a` | `ctrl+alt+shift+a` |  |
| `sendCtrlFToTerminal` | Send Ctrl-F to Terminal | nonBrowserPanel | — | — | Unbound by default upstream too — the escape hatch for forwarding Ctrl+F (e.g. Claude Code force-stop) past the Find shortcut. More useful on Windows, where Find really is Ctrl+F. |
| `clearScreenKeepScrollback` | Clear Screen (Keep Scrollback) | nonBrowserPanel | `cmd+shift+k` | `ctrl+shift+k` |  |
| `focusLeft` | Focus Pane Left | application | `cmd+opt+←` | `ctrl+alt+left` |  |
| `focusRight` | Focus Pane Right | application | `cmd+opt+→` | `ctrl+alt+right` |  |
| `focusUp` | Focus Pane Up | application | `cmd+opt+↑` | `ctrl+alt+up` |  |
| `focusDown` | Focus Pane Down | application | `cmd+opt+↓` | `ctrl+alt+down` |  |
| `splitRight` | Split Right | application | `cmd+d` | `alt+shift+=` | Naive Ctrl+D is EOF (hard-protected — it would log shells out). Windows Terminal's split chords are adopted wholesale: Alt+Shift+Plus splits vertically (new pane right). |
| `splitDown` | Split Down | application | `cmd+shift+d` | `alt+shift+-` | Windows Terminal's horizontal split (new pane below); sibling of Split Right. |
| `toggleSplitZoom` | Toggle Pane Zoom | application | `cmd+shift+return` | `ctrl+shift+return` |  |
| `equalizeSplits` | Equalize Splits | application | `cmd+ctrl+=` | `ctrl+alt+shift+=` | Naive Ctrl+= is browser/markdown Zoom In (application context would shadow it in browser focus) and Ctrl+Alt+= is Canvas Zoom In's direct translation; the Cmd+Ctrl tier escalates with Shift. |
| `splitBrowserRight` | Split Browser Right | application | `cmd+opt+d` | `ctrl+alt+d` |  |
| `splitBrowserDown` | Split Browser Down | application | `cmd+shift+opt+d` | `ctrl+alt+shift+d` |  |
| `toggleCanvasLayout` | Toggle Canvas Layout | application | `cmd+ctrl+c` | `ctrl+alt+c` | Naive Ctrl+C is SIGINT (hard-protected). Cmd+Ctrl tier folds to Ctrl+Alt. |
| `canvasRevealFocusedPane` | Canvas: Reveal Focused Pane | canvasLayout | `cmd+ctrl+r` | `ctrl+alt+r` | Naive Ctrl+R is readline history search (hard-protected). Cmd+Ctrl tier folds to Ctrl+Alt. |
| `canvasOverview` | Canvas: Toggle Overview | canvasLayout | `cmd+ctrl+o` | `ctrl+alt+o` | Naive Ctrl+O is Open Folder. Cmd+Ctrl tier folds to Ctrl+Alt. |
| `canvasZoomIn` | Canvas: Zoom In | canvasLayout | `cmd+opt+=` | `ctrl+alt+=` |  |
| `canvasZoomOut` | Canvas: Zoom Out | canvasLayout | `cmd+opt+-` | `ctrl+alt+-` |  |
| `canvasZoomReset` | Canvas: Actual Size | canvasLayoutOutsideFocusedContent | `cmd+0` | `ctrl+0` |  |
| `canvasTidy` | Canvas: Tidy Panes | canvasLayout | `cmd+ctrl+t` | `ctrl+alt+shift+t` | Naive Ctrl+T is New Surface and Ctrl+Alt+T is Close Other Tabs' direct translation; the Cmd+Ctrl tier escalates with Shift. |
| `canvasAlignLeft` | Canvas: Align Left Edges | canvasLayout | — | — |  |
| `canvasAlignRight` | Canvas: Align Right Edges | canvasLayout | — | — |  |
| `canvasAlignTop` | Canvas: Align Top Edges | canvasLayout | — | — |  |
| `canvasAlignBottom` | Canvas: Align Bottom Edges | canvasLayout | — | — |  |
| `canvasEqualizeWidths` | Canvas: Equalize Widths | canvasLayout | — | — |  |
| `canvasEqualizeHeights` | Canvas: Equalize Heights | canvasLayout | — | — |  |
| `canvasDistributeHorizontally` | Canvas: Distribute Horizontally | canvasLayout | — | — |  |
| `canvasDistributeVertically` | Canvas: Distribute Vertically | canvasLayout | — | — |  |
| `toggleFileExplorer` | Toggle Right Sidebar | application | `cmd+opt+b` | `ctrl+alt+b` | Matches VS Code's secondary-sidebar toggle. |
| `fileExplorerOpenSelection` | File Explorer: Open Selection | rightSidebarFocus | `return` | `return` |  |
| `fileExplorerOpenSelectionFinderAlias` | File Explorer: Open Selection (Finder Alias) | rightSidebarFocus | `cmd+↓` | `ctrl+down` |  |
| `saveFilePreview` | Save File Preview | application | `cmd+s` | `ctrl+s` | Shadows XOFF / PSReadLine forward-search / emacs isearch during terminal focus; kept because VS Code also intercepts Ctrl+S with terminal focus (files.save is in its skip-shell list). Rebind if you live in emacs. |
| `openBrowser` | Open Browser | application | `cmd+shift+l` | `ctrl+alt+l` | Displaced: naive Ctrl+Shift+L goes to Focus Address Bar, which lost its own naive chord to the Ctrl+L clear-screen protection. |
| `focusBrowserAddressBar` | Focus Address Bar | application | `cmd+l` | `ctrl+shift+l` | Naive Ctrl+L is the shell's clear-screen (hard-protected; this action's application context reaches into terminal focus on purpose — jump-to-address-bar from anywhere). |
| `focusBrowserAddressBar` | Focus Address Bar | browserPanel | `cmd+l` | `ctrl+l` | *(additional binding)* Chrome-parity Ctrl+L, active only while a browser panel is focused (no terminal to shadow there). |
| `browserBack` | Back | browserPanel | `cmd+[` | `alt+left` | Naive Ctrl+[ is ESC (hard-protected even though this is browser-context — keeping one Back chord everywhere beats a browser-only exception). Alt+Left is the Windows back convention; shares the chord with Focus Back exactly as Cmd+[ is shared on macOS. |
| `browserForward` | Forward | browserPanel | `cmd+]` | `alt+right` | Pairs with Back; Windows forward convention. |
| `browserReload` | Reload Page | browserPanel | `cmd+r` | `ctrl+r` | Browser-context only, so the terminal's Ctrl+R history search is untouched — the browser pane owns focus when this fires. |
| `browserHardReload` | Hard Refresh | browserPanel | `cmd+shift+r` | `ctrl+shift+r` |  |
| `browserZoomIn` | Zoom In | browserOrFilePreviewTextEditor | `cmd+=` | `ctrl+=` |  |
| `browserZoomOut` | Zoom Out | browserOrFilePreviewTextEditor | `cmd+-` | `ctrl+-` |  |
| `browserZoomReset` | Actual Size | browserOrFilePreviewTextEditor | `cmd+0` | `ctrl+0` |  |
| `markdownZoomIn` | Markdown Viewer: Zoom In | markdownPanel | `cmd+=` | `ctrl+=` |  |
| `markdownZoomOut` | Markdown Viewer: Zoom Out | markdownPanel | `cmd+-` | `ctrl+-` |  |
| `markdownZoomReset` | Markdown Viewer: Actual Size | markdownPanel | `cmd+0` | `ctrl+0` |  |
| `find` | Find… | application | `cmd+f` | `ctrl+f` | Shadows readline forward-char and agent chords like Claude Code's Ctrl+F during terminal focus; VS Code's terminal Find is also Ctrl+F. Bind sendCtrlFToTerminal (or use the command palette / `send_key ctrl-f`) to forward it. |
| `findInDirectory` | Find in Directory… | application | `cmd+shift+f` | `ctrl+shift+f` |  |
| `findNext` | Find Next | application | `cmd+g` | `ctrl+g` | Chrome's find-next; shadows the rarely-used readline abort. |
| `findPrevious` | Find Previous | application | `cmd+opt+g` | `ctrl+alt+g` |  |
| `hideFind` | Hide Find Bar | application | `cmd+shift+opt+f` | `ctrl+alt+shift+f` |  |
| `useSelectionForFind` | Use Selection for Find | application | `cmd+e` | — | Naive Ctrl+E is readline end-of-line (hard-protected) and Cmd+E is a macOS-only convention with no Windows equivalent. Unbound; reachable via the find bar and command palette, rebindable in cmux.json. |
| `toggleBrowserDeveloperTools` | Toggle Browser Developer Tools | browserPanel | `cmd+opt+i` | `ctrl+shift+i` | Chrome/Edge devtools convention beats the naive Ctrl+Alt+I (Safari's chord translated). |
| `showBrowserJavaScriptConsole` | Show Browser JavaScript Console | browserPanel | `cmd+opt+c` | `ctrl+shift+j` | Chrome/Edge console convention; naive Ctrl+Alt+C would collide with Toggle Canvas Layout's fold. (Ctrl+Shift+C stays unbound: reserved for terminal copy, WT convention.) |
| `toggleBrowserFocusMode` | Enter Browser Focus Mode | browserPanel | `cmd+opt+return` | `ctrl+alt+return` |  |
| `toggleReactGrab` | Toggle React Grab | application | `cmd+shift+g` | `ctrl+shift+g` | Shares its chord with Group Selected Workspaces by design (as on macOS). |
| `openDiffViewer` | Open Diff Viewer | application | `cmd+shift+ctrl+d` | `ctrl+shift+d` | The naive fold of Cmd+Shift+Ctrl+D. macOS needed the extra Ctrl only because Cmd+Ctrl+D is reserved by the OS dictionary lookup; Windows has no such reservation, so the clean chord survives the translation. |
| `diffViewerScrollDown` | Diff Viewer: Scroll Down | browserPanel | `j` | `j` |  |
| `diffViewerScrollUp` | Diff Viewer: Scroll Up | browserPanel | `k` | `k` |  |
| `diffViewerScrollToBottom` | Diff Viewer: Scroll to Bottom | browserPanel | `shift+g` | `shift+g` |  |
| `diffViewerScrollToTop` | Diff Viewer: Scroll to Top | browserPanel | `g g` | `g g` |  |
| `diffViewerOpenFileSearch` | Diff Viewer: Open File Search | browserPanel | `/` | `/` |  |

## Divergences from plain Cmd→Ctrl

| Action id | Naive translation | cmux-win default | Rationale |
|---|---|---|---|
| `closeWindow` | `ctrl+w` | `alt+f4` | Naive Ctrl+W is readline unix-word-rubout and is wanted for Close Tab conventions. Alt+F4 is the Windows-native close-window chord (Windows Terminal/Chrome/VS Code all defer to it). |
| `toggleFullScreen` | `ctrl+f` | `f11` | Naive Ctrl+F is Find. F11 is the universal Windows fullscreen key (Windows Terminal, browsers, VS Code). |
| `quit` | `ctrl+q` | `ctrl+shift+q` | Naive Ctrl+Q is XON (resumes terminal output after a Ctrl+S freeze) and one keyslot from Ctrl+W — too destructive to shadow app-wide in a terminal. GNOME Terminal precedent for Ctrl+Shift+Q. |
| `saveLayoutTemplate` | `ctrl+s` | `ctrl+alt+s` | Naive Ctrl+S is Save File Preview (and XOFF). macOS Cmd+Ctrl tier folds to Ctrl+Alt. |
| `markOldestUnreadAndJumpNext` | `ctrl+u` | `ctrl+alt+shift+u` | Naive Ctrl+U is readline kill-line. The Cmd+Ctrl (this) and Cmd+Opt (Toggle Unread) tiers both fold to Ctrl+Alt+U on Windows; Toggle Unread keeps the direct translation, this escalates with Shift. |
| `nextSurface` | `ctrl+shift+]` | `ctrl+tab` | cmux hardcodes Ctrl+Tab / Ctrl+Shift+Tab surface cycling on macOS (AppDelegate legacy route); kept as an additional binding — it is also the Windows tab-cycling convention. |
| `prevSurface` | `ctrl+shift+[` | `ctrl+shift+tab` | Sibling of the additional Ctrl+Tab binding (cmux's hardcoded macOS legacy route and the Windows convention). |
| `selectSurfaceByNumber` | `ctrl+1` | `ctrl+alt+1` | Ctrl+1…9 (unchanged would collide) goes to Select Workspace 1…9, whose macOS Cmd+digit is the stronger 'tab by number' muscle memory (Chrome/WT Ctrl+digit). Surfaces move to Ctrl+Alt+digit — Windows Terminal's other tab-switch tier. |
| `nextSidebarTab` | `ctrl+]` | `ctrl+alt+]` | Naive Ctrl+] is the vim jump-to-tag / telnet escape key, and its sibling Previous Workspace would land on Ctrl+[ = ESC. Cmd+Ctrl tier folds to Ctrl+Alt, keeping the pair symmetric. |
| `prevSidebarTab` | `ctrl+[` | `ctrl+alt+[` | Naive Ctrl+[ is ESC in every terminal (hard-protected). Pair with Next Workspace on the Ctrl+Alt tier. |
| `focusHistoryBack` | `ctrl+[` | `alt+left` | Naive Ctrl+[ is ESC (hard-protected). Alt+Left is the universal Windows back chord (browsers, Explorer, VS Code); shares its chord with Browser Back exactly like Cmd+[ does on macOS. |
| `focusHistoryForward` | `ctrl+]` | `alt+right` | Pairs with Focus Back; Alt+Right is the Windows forward convention. |
| `renameTab` | `ctrl+r` | `ctrl+f2` | Naive Ctrl+R is readline reverse history search (hard-protected; renameTab's nonBrowserPanel context is active during terminal focus). F2 is the Windows rename convention, but bare F2 belongs to TUIs (htop, Midnight Commander), so the Ctrl+F2 tier is used. |
| `renameWorkspace` | `ctrl+shift+r` | `ctrl+shift+f2` | Sibling of Rename Tab (naive Ctrl+Shift+R belongs to Hard Refresh's browser-context convention). |
| `closeTab` | `ctrl+w` | `ctrl+shift+w` | Naive Ctrl+W is readline unix-word-rubout, heavily used in shells (cmux never shadows it on macOS because the default is Cmd+W). Windows Terminal's close-pane chord Ctrl+Shift+W is the terminal-first convention; browser muscle memory loses the tie. |
| `closeWorkspace` | `ctrl+shift+w` | `ctrl+alt+w` | Naive Ctrl+Shift+W is taken by Close Tab (WT close-pane). The workspace-level close escalates to the Ctrl+Alt tier. |
| `newWorkspaceGroup` | `ctrl+g` | `ctrl+alt+shift+g` | Naive Ctrl+G is Find Next (Chrome convention) and Ctrl+Alt+G is Find Previous's direct translation; the Cmd+Ctrl tier escalates with Shift. |
| `splitRight` | `ctrl+d` | `alt+shift+=` | Naive Ctrl+D is EOF (hard-protected — it would log shells out). Windows Terminal's split chords are adopted wholesale: Alt+Shift+Plus splits vertically (new pane right). |
| `splitDown` | `ctrl+shift+d` | `alt+shift+-` | Windows Terminal's horizontal split (new pane below); sibling of Split Right. |
| `equalizeSplits` | `ctrl+=` | `ctrl+alt+shift+=` | Naive Ctrl+= is browser/markdown Zoom In (application context would shadow it in browser focus) and Ctrl+Alt+= is Canvas Zoom In's direct translation; the Cmd+Ctrl tier escalates with Shift. |
| `toggleCanvasLayout` | `ctrl+c` | `ctrl+alt+c` | Naive Ctrl+C is SIGINT (hard-protected). Cmd+Ctrl tier folds to Ctrl+Alt. |
| `canvasRevealFocusedPane` | `ctrl+r` | `ctrl+alt+r` | Naive Ctrl+R is readline history search (hard-protected). Cmd+Ctrl tier folds to Ctrl+Alt. |
| `canvasOverview` | `ctrl+o` | `ctrl+alt+o` | Naive Ctrl+O is Open Folder. Cmd+Ctrl tier folds to Ctrl+Alt. |
| `canvasTidy` | `ctrl+t` | `ctrl+alt+shift+t` | Naive Ctrl+T is New Surface and Ctrl+Alt+T is Close Other Tabs' direct translation; the Cmd+Ctrl tier escalates with Shift. |
| `openBrowser` | `ctrl+shift+l` | `ctrl+alt+l` | Displaced: naive Ctrl+Shift+L goes to Focus Address Bar, which lost its own naive chord to the Ctrl+L clear-screen protection. |
| `focusBrowserAddressBar` | `ctrl+l` | `ctrl+shift+l` | Naive Ctrl+L is the shell's clear-screen (hard-protected; this action's application context reaches into terminal focus on purpose — jump-to-address-bar from anywhere). |
| `focusBrowserAddressBar` | `ctrl+l` | `ctrl+l` | Chrome-parity Ctrl+L, active only while a browser panel is focused (no terminal to shadow there). |
| `browserBack` | `ctrl+[` | `alt+left` | Naive Ctrl+[ is ESC (hard-protected even though this is browser-context — keeping one Back chord everywhere beats a browser-only exception). Alt+Left is the Windows back convention; shares the chord with Focus Back exactly as Cmd+[ is shared on macOS. |
| `browserForward` | `ctrl+]` | `alt+right` | Pairs with Back; Windows forward convention. |
| `useSelectionForFind` | `ctrl+e` | — | Naive Ctrl+E is readline end-of-line (hard-protected) and Cmd+E is a macOS-only convention with no Windows equivalent. Unbound; reachable via the find bar and command palette, rebindable in cmux.json. |
| `toggleBrowserDeveloperTools` | `ctrl+alt+i` | `ctrl+shift+i` | Chrome/Edge devtools convention beats the naive Ctrl+Alt+I (Safari's chord translated). |
| `showBrowserJavaScriptConsole` | `ctrl+alt+c` | `ctrl+shift+j` | Chrome/Edge console convention; naive Ctrl+Alt+C would collide with Toggle Canvas Layout's fold. (Ctrl+Shift+C stays unbound: reserved for terminal copy, WT convention.) |
