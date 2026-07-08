/**
 * Distro enumeration: command builders + robust parsers for `wsl.exe -l -v`
 * and `wsl.exe --status`.
 *
 * The `-l -v` table is positional and **localizable** — the header row
 * ("NAME  STATE  VERSION") is translated on non-English Windows, and even the
 * state words ("Running"/"Stopped") localize (and can be multiple words, e.g.
 * German "Wird ausgeführt"). We therefore parse by POSITION, never by header
 * text: the first non-blank line is always the header and is skipped; each data
 * row is `[*] NAME <STATE…> VERSION`. WSL registered distro names are a single
 * token (no spaces), so NAME is the FIRST token, VERSION the trailing integer,
 * and STATE everything in between (so a multi-word localized state survives).
 * The leading `*` marks the default distro.
 *
 * State normalization is best-effort: an English "Running" (case-insensitive)
 * maps to `Running`, anything else to `Stopped`. On a localized box the raw
 * state token is preserved in `stateRaw` so callers can still show it.
 */

export type DistroState = "Running" | "Stopped";

export interface Distro {
  readonly name: string;
  readonly state: DistroState;
  /** The raw (possibly localized) state token as printed by wsl.exe. */
  readonly stateRaw: string;
  readonly version: number;
  readonly isDefault: boolean;
}

/** `wsl.exe -l -v` — the verbose distro list. */
export function buildListDistrosCommand(): { file: string; args: string[] } {
  return { file: "wsl.exe", args: ["-l", "-v"] };
}

/** `wsl.exe --status` — used to recover the default distro if `-l -v` is empty. */
export function buildStatusCommand(): { file: string; args: string[] } {
  return { file: "wsl.exe", args: ["--status"] };
}

function normalizeState(raw: string): DistroState {
  return /^running$/i.test(raw.trim()) ? "Running" : "Stopped";
}

/**
 * Parse the output of `wsl.exe -l -v` into a distro list. Robust to leading
 * BOM residue, localized headers, `*` default markers, and extra whitespace.
 * A row whose trailing token is not an integer is skipped (defensive against
 * partial/garbled lines).
 */
export function parseDistroList(text: string): Distro[] {
  const lines = text.split("\n").map((l) => l.trimEnd());
  const rows: Distro[] = [];
  let seenHeader = false;

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (!seenHeader) {
      // First non-blank line is the (possibly localized) header — skip it.
      seenHeader = true;
      continue;
    }

    // A default marker is a leading `*` (optionally already inside the trim).
    const isDefault = trimmed.startsWith("*");
    const body = (isDefault ? trimmed.slice(1) : trimmed).trim();
    const tokens = body.split(/\s+/).filter((t) => t.length > 0);
    if (tokens.length < 3) continue;

    const versionToken = tokens[tokens.length - 1]!;
    const version = Number(versionToken);
    if (!Number.isInteger(version)) continue;
    // Name is the first token (WSL names are single tokens); state is the
    // remaining middle tokens joined (survives multi-word localized states).
    const name = tokens[0]!;
    const stateRaw = tokens.slice(1, tokens.length - 1).join(" ");
    if (name.length === 0) continue;

    rows.push({
      name,
      state: normalizeState(stateRaw),
      stateRaw,
      version,
      isDefault,
    });
  }

  return rows;
}

/**
 * Best-effort default-distro name from `wsl.exe --status`. The status text
 * contains a "Default Distribution: <name>" line (localized label), so we look
 * for a line whose value looks like a distro name. Returns null when nothing
 * matches.
 */
export function parseDefaultDistroFromStatus(text: string): string | null {
  const lines = text.split("\n");
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const label = line.slice(0, idx).toLowerCase();
    const value = line.slice(idx + 1).trim();
    if (value.length === 0) continue;
    // English label match first; fall back to the first colon line whose value
    // is a single bareword (localized "Default Distribution").
    if (label.includes("default") && (label.includes("distribution") || label.includes("distro"))) {
      return value;
    }
  }
  // Fallback: some locales render the default as the sole non-numeric colon value.
  for (const line of lines) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const value = line.slice(idx + 1).trim();
    if (/^[A-Za-z][\w.-]*$/.test(value)) return value;
  }
  return null;
}
