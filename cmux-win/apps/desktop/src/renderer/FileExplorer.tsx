/**
 * File-explorer panel (M9) — the "Files" tab of the right sidebar. A lazy tree
 * rooted at the active workspace's cwd: dirs expand/collapse, `.md` files open a
 * markdown pane, other files insert their (shell-escaped) path into the focused
 * terminal (cmux FileExplorerTerminalPathInsertion semantics), and a search
 * field filters the loaded tree by name. Keyboard nav: ↑/↓ move, →/← expand/
 * collapse, Enter opens the selection.
 */
import { memo, useCallback, useEffect, useRef } from "react";
import {
  selectVisibleRows,
  useFileExplorerStore,
  type ExplorerRow,
} from "./store/fileExplorerStore";
import { useWorkspaceStore } from "./store/workspaceStore";
import { getPane } from "./pane-registry";

const MARKDOWN_EXT = /\.(md|markdown|mkd|mdx)$/i;

/**
 * cmux terminalShellEscaped: newline-bearing paths are single-quoted; otherwise
 * each shell-special char (incl. space) is backslash-escaped. No trailing space.
 */
export function escapeShellPath(path: string): string {
  if (/[\n\r]/.test(path)) {
    return `'${path.replace(/'/g, "'\\''")}'`;
  }
  return path.replace(/[\\ ()[\]{}<>"'`!#$&;|*?\t]/g, (ch) => `\\${ch}`);
}

/** Open a tree row: dir → toggle; .md → markdown pane; else → insert path. */
export function openExplorerRow(row: ExplorerRow): void {
  const store = useFileExplorerStore.getState();
  if (row.isDir) {
    store.toggle(row.path);
    return;
  }
  const ws = useWorkspaceStore.getState();
  if (MARKDOWN_EXT.test(row.name)) {
    ws.splitSurface("horizontal", { kind: "markdown", filePath: row.path });
    return;
  }
  // Insert the shell-escaped path into the active workspace's focused terminal.
  const active = ws.workspaces.find((w) => w.id === ws.activeWorkspaceId);
  if (!active) return;
  const focused = active.focusedSurfaceId;
  const meta = ws.surfaces[focused];
  if (meta && meta.kind === "terminal") {
    window.cwinmux.write(focused, escapeShellPath(row.path));
    queueMicrotask(() => getPane(focused)?.focus());
  }
}

function Row({ row, selected }: { row: ExplorerRow; selected: boolean }) {
  const select = useFileExplorerStore((s) => s.select);
  return (
    <div
      className={selected ? "fx-row selected" : "fx-row"}
      data-path={row.path}
      data-is-dir={row.isDir ? "1" : "0"}
      style={{ paddingLeft: 6 + row.depth * 14 }}
      onMouseDown={() => select(row.path)}
      onDoubleClick={() => openExplorerRow(row)}
      title={row.path}
    >
      <span className="fx-twisty" aria-hidden>
        {row.isDir ? (row.expanded ? "▾" : "▸") : ""}
      </span>
      <span className="fx-icon" aria-hidden>
        {row.isDir ? "📁" : "📄"}
      </span>
      <span className="fx-name">{row.name}</span>
    </div>
  );
}

function FileExplorerImpl() {
  const root = useFileExplorerStore((s) => s.root);
  const query = useFileExplorerStore((s) => s.query);
  const setQuery = useFileExplorerStore((s) => s.setQuery);
  const selectedPath = useFileExplorerStore((s) => s.selectedPath);
  // Recompute rows when any tree-shaping field changes.
  const childrenByPath = useFileExplorerStore((s) => s.childrenByPath);
  const expanded = useFileExplorerStore((s) => s.expanded);
  const rows = selectVisibleRows({ ...useFileExplorerStore.getState(), childrenByPath, expanded, query, root });

  const listRef = useRef<HTMLDivElement>(null);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const store = useFileExplorerStore.getState();
      const current = rows.find((r) => r.path === store.selectedPath);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        store.moveSelection(1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        store.moveSelection(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        if (current?.isDir && !current.expanded) store.expand(current.path);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        if (current?.isDir && current.expanded) store.collapse(current.path);
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (current) openExplorerRow(current);
      }
    },
    [rows],
  );

  useEffect(() => {
    listRef.current?.querySelector(".fx-row.selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedPath]);

  return (
    <div className="fx-panel" data-testid="file-explorer">
      <div className="fx-search-row">
        <input
          className="fx-search"
          type="text"
          placeholder="Search files…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
          data-testid="file-explorer-search"
        />
      </div>
      <div className="fx-list" ref={listRef} tabIndex={0} onKeyDown={onKeyDown} role="tree">
        {root === null ? (
          <div className="fx-empty">No working directory</div>
        ) : rows.length === 0 ? (
          <div className="fx-empty">{query ? "No matches" : "Empty"}</div>
        ) : (
          rows.map((row) => <Row key={row.path} row={row} selected={row.path === selectedPath} />)
        )}
      </div>
    </div>
  );
}

export const FileExplorer = memo(FileExplorerImpl);
