/**
 * What a pane is called in its header and the sidebar (owner 2026-11-29: name
 * each section by what it is working on, and let people rename it).
 *
 * Order: the name the owner (or an AI via `cmux-win rename-tab`) gave it, then
 * the topic Claude writes into the terminal title ("✳ แชท cmux หายหลัง reset"),
 * then the account label ("Claude B"). The account moves to the small line so
 * it stays visible.
 */
const STATUS_GLYPH = /^[\s✳◐◑◒◓⠀-⣿·*•]+/u;
const SHELL_TITLE = /^(powershell|pwsh|cmd|bash|zsh|sh|wsl|windows powershell|administrator:.*|.*\\[^\\]+\.exe)$/i;

/** The topic in an agent's terminal title, or null for a plain shell title. */
export function titleTopic(title: string | null | undefined): string | null {
  const t = (title ?? "").replace(STATUS_GLYPH, "").trim();
  if (!t || SHELL_TITLE.test(t) || /^claude( code)?$/i.test(t)) return null;
  return t;
}

/** A pane name as typed: one line, trimmed, at most 60 characters; "" clears it. */
export function cleanPaneName(raw: string): string {
  return raw.replace(/[\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

export interface PaneNameInput {
  name?: string | null;
  title?: string | null;
  label?: string | null;
  agentName?: string | null;
  role?: string | null;
}

export function paneName(p: PaneNameInput): { title: string; sub: string | null } {
  const base = p.label?.trim() || p.agentName?.trim() || null;
  const own = p.name?.trim() || titleTopic(p.title);
  if (own) return { title: own, sub: base };
  return { title: base || p.title?.trim() || "PowerShell", sub: p.role?.trim() || null };
}
