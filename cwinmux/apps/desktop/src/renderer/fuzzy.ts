/**
 * Simple subsequence fuzzy matcher for the command palette (M2p2). cmux uses
 * a nucleo index; this is the "subsequence scorer is fine for now" stand-in —
 * same call shape (score + matched indices for highlight) so a nucleo swap
 * later is local to this file.
 */

export interface FuzzyMatch {
  /** Higher is better. */
  score: number;
  /** Indices into `text` that matched (for highlight rendering). */
  indices: number[];
}

const WORD_START_BONUS = 8;
const CONSECUTIVE_BONUS = 5;
const START_OF_TEXT_BONUS = 6;
const GAP_PENALTY = 1;

function isWordStart(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = text[index - 1]!;
  const cur = text[index]!;
  if (prev === " " || prev === "-" || prev === "_" || prev === ":" || prev === "…") return true;
  // camelCase boundary
  return prev === prev.toLowerCase() && cur === cur.toUpperCase() && /[a-z]/i.test(cur);
}

/**
 * Greedy left-to-right subsequence match with word-start / consecutive
 * bonuses. Returns null when `query` is not a subsequence of `text`
 * (case-insensitive). An empty query matches everything with score 0.
 */
export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return { score: 0, indices: [] };
  const t = text.toLowerCase();

  const indices: number[] = [];
  let score = 0;
  let ti = 0;
  let lastMatch = -2;

  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]!;
    if (ch === " ") {
      // Spaces in the query separate terms; they don't need to match.
      continue;
    }
    // Greedy FIRST occurrence — never skip ahead for a "better" (word-start)
    // hit, because that can starve later query chars (e.g. the 'w' of "new"
    // must not consume the 'W' of "Workspace" in "New Workspace").
    const found = t.indexOf(ch, ti);
    if (found === -1) return null;

    if (found === lastMatch + 1) score += CONSECUTIVE_BONUS;
    if (isWordStart(text, found)) score += WORD_START_BONUS;
    if (found === 0) score += START_OF_TEXT_BONUS;
    score -= Math.min(found - ti, 10) * GAP_PENALTY;
    score += 2; // per matched char

    indices.push(found);
    lastMatch = found;
    ti = found + 1;
  }

  // Shorter targets win ties (more of the string matched).
  score += Math.max(0, 20 - Math.floor(text.length / 4));
  return { score, indices };
}
