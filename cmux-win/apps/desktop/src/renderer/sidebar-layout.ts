/** Sidebar layout the owner sets by hand (owner 2026-12-09): which pane lists are open, how tall Accounts is. */

const EXPANDED_KEY = "diana.sidebar.expanded.v1";
const ACCOUNTS_HEIGHT_KEY = "diana.sidebar.accountsHeight.v1";
export const MIN_ACCOUNTS_HEIGHT = 72;
/** Projects keep at least this much room above the splitter. */
export const MIN_PROJECTS_HEIGHT = 120;

/** A project's pane list: the owner's choice, else open only for the active project; never while dragging. */
export function paneListOpen(expanded: Readonly<Record<string, boolean>>, id: string, active: boolean, dragging: boolean): boolean {
  return !dragging && (expanded[id] ?? active);
}

export function clampAccountsHeight(height: number, sidebarHeight: number): number {
  const max = Math.max(MIN_ACCOUNTS_HEIGHT, sidebarHeight - MIN_PROJECTS_HEIGHT);
  return Math.round(Math.min(max, Math.max(MIN_ACCOUNTS_HEIGHT, height)));
}

export function loadExpanded(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? "{}");
    return value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).filter(([, open]) => typeof open === "boolean")) as Record<string, boolean>
      : {};
  } catch { return {}; }
}

export function saveExpanded(value: Record<string, boolean>): void {
  try { localStorage.setItem(EXPANDED_KEY, JSON.stringify(value)); } catch { /* storage full: layout only */ }
}

/** null = no height chosen yet (CSS default). */
export function loadAccountsHeight(): number | null {
  const value = Number(localStorage.getItem(ACCOUNTS_HEIGHT_KEY));
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function saveAccountsHeight(value: number): void {
  try { localStorage.setItem(ACCOUNTS_HEIGHT_KEY, String(value)); } catch { /* storage full: layout only */ }
}
