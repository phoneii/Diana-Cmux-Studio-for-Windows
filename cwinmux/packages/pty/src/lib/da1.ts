/**
 * DA1 (Primary Device Attributes) query answering.
 *
 * Portions adapted from wmux (https://github.com/amirlehmam/wmux), MIT License,
 * Copyright (c) amirlehmam. See THIRD_PARTY_NOTICES.md.
 *
 * ── Why answer DA1 in the PTY-owning process ────────────────────────────────
 * oh-my-posh / PSReadLine (and many TUIs) probe the terminal with a DA1 query
 * and block briefly for the reply before drawing the prompt. xterm.js answers
 * DA1 too, but its reply travels a slow multi-process round-trip
 * (main → renderer → xterm → renderer → main → pty). That latency caused three
 * symptoms:
 *   1. the reply arriving after the prompt was drawn and leaking onto the
 *      command line as `\x1b[?62;4;9;22c`;
 *   2. once xterm's reply was suppressed to stop that leak, the probe got no
 *      reply at all — so the prompt stalled ~3-5s on the probe's timeout;
 *   3. re-render of a doubled prompt after that stall.
 *
 * Answering here, in the same process as the PTY, is effectively instant, so
 * the probe is satisfied before the prompt draws: one clean prompt, no junk,
 * no stall. xterm's own DA1 reply must be suppressed in the renderer so this is
 * the only one.
 *
 * ── What we match, and what we deliberately do NOT ──────────────────────────
 * The DA1 *query* is `\x1b[c` or `\x1b[<n>c` (CSI, optional numeric params, no
 * intermediate prefix, final byte `c`). The regex `\x1b\[\d*c` matches exactly
 * that. It deliberately does NOT match:
 *   - `\x1b[?...c`  — the DA1 *reply* form (leading `?`),
 *   - `\x1b[>...c`  — DA2 (secondary DA),
 *   - `\x1b[=...c`  — DA3 (tertiary DA).
 * So we never mistake our own reply (or a DA2/DA3 exchange) for a query and we
 * never create a reply loop. Output is forwarded to listeners unchanged; only
 * the reply is injected back onto the PTY's input.
 *
 * The reply advertises the same attributes an xterm-with-image build reports
 * (62 = VT220 service class, 4 = Sixel, 9, 22 = ANSI color), so image-capable
 * apps still detect support.
 */

// eslint-disable-next-line no-control-regex -- ESC is intentional: matches the DA1 query byte-for-byte
export const DA1_QUERY = /\x1b\[\d*c/;

export const DA1_REPLY = "\x1b[?62;4;9;22c";

// The escape introducer is the only byte common enough to warrant a cheap
// guard before running the regex scan on every chunk of PTY output.
const CSI_INTRODUCER = "\x1b[";

/**
 * True when `data` contains a DA1 query that we should answer.
 *
 * Uses the same cheap `indexOf` guard as the reference before the regex scan so
 * the common (no-escape) output path stays allocation-free.
 */
export function isDa1Query(data: string): boolean {
  return data.indexOf(CSI_INTRODUCER) !== -1 && DA1_QUERY.test(data);
}
