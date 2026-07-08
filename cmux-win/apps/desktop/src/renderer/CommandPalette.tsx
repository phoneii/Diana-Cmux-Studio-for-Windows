/**
 * Command palette overlay (Ctrl+Shift+P), styled after cmux's
 * CommandPaletteOverlay.swift / ContentView.swift:
 *   - centered top overlay: width min(560, viewport-260), 40px below the top,
 *     8px radius, window-background fill, 1px separator stroke, soft shadow
 *   - search field row (9px/7px padding) over a divider, then 24px rows
 *   - rows: 13px title with matched-char highlight, kbd hint chip on the
 *     right (11px, secondary, 8% primary bg, 4px radius)
 *   - selection = accent @ 12%, hover = primary @ 8%
 *
 * Rows come from the @cmux-win/keybindings action catalog, filtered to the
 * actions cmux-win actually implements (unimplemented ones are hidden, not
 * greyed). Enter executes through the same dispatch layer as the keyboard
 * (shared behavior policy); Escape closes; Arrow / Ctrl+N / Ctrl+P navigate.
 * Fuzzy filtering is a subsequence scorer (nucleo later).
 */
import { useEffect, useMemo, useRef } from "react";
import {
  ACTIONS,
  formatConfigBinding,
  primaryBindingFor,
  type ActionDefinition,
} from "@cmux-win/keybindings";
import { usePaletteStore } from "./palette-store";
import { executeAction, IMPLEMENTED_ACTIONS } from "./keybindings/dispatch";
import { useWorkspaceStore } from "./store/workspaceStore";
import { useShellCatalogStore } from "./store/shellCatalogStore";
import { useAgentSessionStore, formatAge, resumeSession } from "./store/agentSessionStore";
import { getPane } from "./pane-registry";
import { fuzzyMatch } from "./fuzzy";
import { useState } from "react";
import type { SavedLayoutInfo } from "../shared/ipc";

/** Palette-hidden implemented actions (need runtime args / palette-internal). */
const PALETTE_EXCLUDED = new Set([
  "commandPaletteNext",
  "commandPalettePrevious",
  "selectWorkspaceByNumber", // needs a digit
  "commandPalette", // the palette itself
]);

const GROUP_LABELS: Record<ActionDefinition["group"], string> = {
  app: "Application",
  ui: "Workspace",
  navigation: "Navigation",
  panes: "Panes",
  canvas: "Canvas",
  fileExplorer: "File Explorer",
  panels: "Panels",
};

/** A runnable palette command: catalog actions + M4 dynamic shell entries. */
interface Command {
  id: string;
  label: string;
  group: ActionDefinition["group"];
  hint: string | null;
  run: () => void;
}

interface FilteredRow extends Command {
  indices: number[];
  score: number;
}

function prettyChord(actionId: string): string | null {
  const binding = primaryBindingFor(actionId);
  if (!binding || binding.parsedChord === null) return null;
  const formatted = formatConfigBinding(binding.parsedChord, "windows");
  const strokes = Array.isArray(formatted) ? formatted : [formatted];
  return strokes
    .map((stroke) =>
      stroke
        .split("+")
        .map((part) =>
          part.length === 1 ? part.toUpperCase() : part[0]!.toUpperCase() + part.slice(1),
        )
        .join("+"),
    )
    .join(" ");
}

/** The static catalog subset the palette lists (implemented actions only). */
const ACTION_COMMANDS: Command[] = ACTIONS.filter(
  (def) => IMPLEMENTED_ACTIONS.has(def.id) && !PALETTE_EXCLUDED.has(def.id),
).map((def) => ({
  id: def.id,
  label: def.label,
  group: def.group,
  hint: prettyChord(def.id),
  run: () => executeAction(def.id),
}));

function refocusTerminal(): void {
  const s = useWorkspaceStore.getState();
  const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
  if (ws) queueMicrotask(() => getPane(ws.focusedSurfaceId)?.focus());
}

export function CommandPalette() {
  const open = usePaletteStore((s) => s.open);
  const query = usePaletteStore((s) => s.query);
  const selectedIndex = usePaletteStore((s) => s.selectedIndex);
  const setQuery = usePaletteStore((s) => s.setQuery);
  const setSelectedIndex = usePaletteStore((s) => s.setSelectedIndex);
  const closePalette = usePaletteStore((s) => s.closePalette);

  const inputRef = useRef<HTMLInputElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);

  // M4: dynamic "New Workspace with <shell>" commands from the shell catalog,
  // listed first so they surface prominently in the (empty-query) palette.
  const catalog = useShellCatalogStore((s) => s.entries);
  const newWorkspace = useWorkspaceStore((s) => s.newWorkspace);

  // M5: "Resume agent session…" — recent Claude/Codex sessions for the active
  // workspace's cwd, refreshed each time the palette opens.
  const sessions = useAgentSessionStore((s) => s.entries);
  const refreshSessions = useAgentSessionStore((s) => s.refresh);
  useEffect(() => {
    if (open) void refreshSessions();
  }, [open, refreshSessions]);

  // M9: saved layouts — "New Workspace from Layout: <name>" entries, refreshed
  // each time the palette opens.
  const [layouts, setLayouts] = useState<SavedLayoutInfo[]>([]);
  useEffect(() => {
    if (open) void window.cwinmux.layoutList().then(setLayouts).catch(() => setLayouts([]));
  }, [open]);

  const commands: Command[] = useMemo(() => {
    // M6: composited panel surfaces (browser / markdown / diff) as splits in
    // the active workspace. Markdown opens a native file picker; diff targets
    // the focused surface's cwd.
    const panelCommands: Command[] = [
      {
        id: "panel:new-browser",
        label: "New Browser Pane",
        group: "panes",
        hint: null,
        run: () => {
          useWorkspaceStore.getState().splitSurface("horizontal", {
            kind: "browser",
            url: "about:blank",
          });
        },
      },
      {
        id: "panel:markdown",
        label: "Open Markdown File…",
        group: "panels",
        hint: null,
        run: () => {
          void window.cwinmux.pickMarkdownFile().then((file) => {
            if (file) {
              useWorkspaceStore.getState().splitSurface("horizontal", {
                kind: "markdown",
                filePath: file,
              });
            }
          });
        },
      },
      {
        id: "panel:diff",
        label: "Show Git Diff",
        group: "panels",
        hint: null,
        run: () => {
          const s = useWorkspaceStore.getState();
          const ws = s.workspaces.find((w) => w.id === s.activeWorkspaceId);
          const cwd = ws ? s.surfaces[ws.focusedSurfaceId]?.cwd ?? undefined : undefined;
          s.splitSurface("horizontal", {
            kind: "diff",
            ...(cwd ? { filePath: cwd } : {}),
          });
        },
      },
    ];
    const shellCommands: Command[] = catalog.map((entry) => ({
      id: `new-workspace:${entry.id}`,
      label: `New Workspace with ${entry.label}`,
      group: "ui",
      hint: null,
      run: () => newWorkspace(entry.distro !== undefined ? { shell: entry.shell, distro: entry.distro } : { shell: entry.shell }),
    }));
    const resumeCommands: Command[] = sessions.map((entry) => {
      const label =
        `Resume agent session: ${entry.agent}` +
        (entry.title ? ` · ${entry.title}` : "") +
        ` · ${formatAge(entry.ageMs)}`;
      return {
        id: `resume:${entry.id}`,
        label,
        group: "navigation",
        hint: null,
        run: () => resumeSession(entry),
      };
    });
    const layoutCommands: Command[] = layouts.map((l) => ({
      id: `layout:open:${l.name}`,
      label: `New Workspace from Layout: ${l.name}` + (l.paneCount ? ` · ${l.paneCount} panes` : ""),
      group: "ui",
      hint: null,
      run: () => void window.cwinmux.layoutOpen(l.name),
    }));
    return [
      ...resumeCommands,
      ...shellCommands,
      ...layoutCommands,
      ...panelCommands,
      ...ACTION_COMMANDS,
    ];
  }, [catalog, newWorkspace, sessions, layouts]);

  const rows: FilteredRow[] = useMemo(() => {
    const trimmed = query.trim();
    const matched: FilteredRow[] = [];
    for (const cmd of commands) {
      const match = fuzzyMatch(trimmed, cmd.label);
      if (match === null) continue;
      matched.push({ ...cmd, indices: match.indices, score: match.score });
    }
    if (trimmed.length > 0) {
      matched.sort((a, b) => b.score - a.score);
    }
    return matched;
  }, [query, commands]);

  const clampedIndex = rows.length === 0 ? 0 : Math.min(selectedIndex, rows.length - 1);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  useEffect(() => {
    selectedRef.current?.scrollIntoView({ block: "nearest" });
  }, [clampedIndex, rows]);

  if (!open) return null;

  const run = (row: FilteredRow): void => {
    closePalette();
    row.run();
    refocusTerminal();
  };

  const close = (): void => {
    closePalette();
    refocusTerminal();
  };

  const onKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>): void => {
    const ctrlOnly = ev.ctrlKey && !ev.altKey && !ev.metaKey;
    if (ev.key === "Escape") {
      ev.preventDefault();
      close();
      return;
    }
    if (ev.key === "Enter") {
      ev.preventDefault();
      const row = rows[clampedIndex];
      if (row) run(row);
      return;
    }
    if (ev.key === "ArrowDown" || (ctrlOnly && !ev.shiftKey && (ev.key === "n" || ev.key === "N"))) {
      ev.preventDefault();
      setSelectedIndex(Math.min(clampedIndex + 1, Math.max(0, rows.length - 1)));
      return;
    }
    if (ev.key === "ArrowUp" || (ctrlOnly && !ev.shiftKey && (ev.key === "p" || ev.key === "P"))) {
      ev.preventDefault();
      setSelectedIndex(Math.max(clampedIndex - 1, 0));
      return;
    }
    if (ctrlOnly && ev.shiftKey && (ev.key === "p" || ev.key === "P")) {
      // Ctrl+Shift+P toggles the palette closed again (cmux behavior).
      ev.preventDefault();
      close();
    }
  };

  const showGroups = query.trim().length === 0;
  let lastGroup: ActionDefinition["group"] | null = null;

  return (
    <div className="command-palette-backdrop" onMouseDown={close}>
      <div
        className="command-palette"
        role="dialog"
        aria-label="Command Palette"
        onMouseDown={(ev) => ev.stopPropagation()}
      >
        <div className="cp-search-row">
          <input
            ref={inputRef}
            className="cp-search"
            type="text"
            placeholder="Type a command…"
            value={query}
            onChange={(ev) => setQuery(ev.target.value)}
            onKeyDown={onKeyDown}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
          />
        </div>
        <div className="cp-divider" />
        <div className="cp-list">
          {rows.length === 0 && <div className="cp-empty">No matching commands</div>}
          {rows.map((row, index) => {
            const header =
              showGroups && row.group !== lastGroup ? (
                <div className="cp-group" key={`group:${row.group}`}>
                  {GROUP_LABELS[row.group]}
                </div>
              ) : null;
            lastGroup = row.group;
            const selected = index === clampedIndex;
            return (
              <div key={row.id}>
                {header}
                <div
                  ref={selected ? selectedRef : null}
                  className={selected ? "cp-row selected" : "cp-row"}
                  data-action-id={row.id}
                  onMouseMove={() => {
                    if (!selected) setSelectedIndex(index);
                  }}
                  onClick={() => run(row)}
                >
                  <span className="cp-title">
                    {row.label.split("").map((ch, i) =>
                      row.indices.includes(i) ? (
                        <span key={i} className="cp-hl">
                          {ch}
                        </span>
                      ) : (
                        <span key={i}>{ch}</span>
                      ),
                    )}
                  </span>
                  {row.hint !== null && <kbd className="cp-kbd">{row.hint}</kbd>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
