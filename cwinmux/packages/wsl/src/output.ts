/**
 * Decoding of `wsl.exe` console output.
 *
 * `wsl.exe -l -v` (and `--status`) emit **UTF-16LE with a BOM** on Windows —
 * a well-known gotcha: naive UTF-8 decoding turns every ASCII byte into a
 * `char\0` pair and the leading BOM into a stray `﻿`, so the column layout
 * a positional parser depends on is destroyed. This module is the single place
 * that normalizes that byte soup into a clean string. It is deliberately
 * tolerant: UTF-16LE (BOM or heuristically detected), UTF-8 (BOM or plain), so
 * the same code path works against real Windows buffers and hand-written test
 * fixtures.
 */

const UTF16LE_BOM = [0xff, 0xfe] as const;
const UTF8_BOM = [0xef, 0xbb, 0xbf] as const;

function startsWith(buf: Uint8Array, sig: readonly number[]): boolean {
  if (buf.length < sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[i] !== sig[i]) return false;
  }
  return true;
}

/**
 * Heuristic: a UTF-16LE ASCII stream has a zero byte in every odd position
 * (the high byte of each code unit). We sample the first bytes; if the majority
 * of odd-index bytes are 0 the buffer is UTF-16LE even without a BOM.
 */
function looksLikeUtf16Le(buf: Uint8Array): boolean {
  const sample = Math.min(buf.length, 64);
  if (sample < 4) return false;
  let zeros = 0;
  let odd = 0;
  for (let i = 1; i < sample; i += 2) {
    odd += 1;
    if (buf[i] === 0) zeros += 1;
  }
  return odd > 0 && zeros / odd > 0.7;
}

/**
 * Decode a raw `wsl.exe` output buffer to a normalized string, stripping any
 * BOM. Carriage returns are collapsed so downstream parsers can split on `\n`
 * without seeing trailing `\r`.
 */
export function decodeWslOutput(input: Buffer | Uint8Array | ArrayBuffer): string {
  const buf =
    input instanceof ArrayBuffer
      ? new Uint8Array(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input);

  let text: string;
  if (startsWith(buf, UTF16LE_BOM)) {
    text = Buffer.from(buf.subarray(2)).toString("utf16le");
  } else if (startsWith(buf, UTF8_BOM)) {
    text = Buffer.from(buf.subarray(3)).toString("utf8");
  } else if (looksLikeUtf16Le(buf)) {
    text = Buffer.from(buf).toString("utf16le");
  } else {
    text = Buffer.from(buf).toString("utf8");
  }

  // Strip any residual BOM char and normalize newlines.
  return text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
}
