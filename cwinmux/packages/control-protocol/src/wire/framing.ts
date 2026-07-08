/**
 * Newline framing for the control socket — the TypeScript twin of upstream
 * `ControlClientLineReader.swift`.
 *
 * Contract (see PROTOCOL-NOTES.md):
 * - Lines split on bare `\n` only; CRLF is NOT a terminator upstream (the
 *   `\r` stays in the line and is later removed by the dispatcher's trim).
 * - A line that is not valid UTF-8 is dropped wholesale (the upstream reader
 *   coalesced invalid chunks to `""`).
 * - Bytes without a trailing newline stay buffered (discarded at EOF).
 * - cmux-win addition (marked OPEN-QUESTION in the notes): an oversized-line
 *   guard bounds memory; upstream has no explicit cap on request lines.
 */

const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

export const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;

export interface LineDecoderResult {
  /** Complete decoded lines, without their terminating `\n`. */
  readonly lines: string[];
  /**
   * True when the buffered (not yet newline-terminated) data exceeded the
   * guard, or a single line did. The decoder resets its buffer; the caller
   * should reject and close the connection.
   */
  readonly overflow: boolean;
}

/** Incremental newline-framed decoder with an oversized-line guard. */
export class LineDecoder {
  private pending: Buffer = Buffer.alloc(0);
  private readonly maxLineBytes: number;

  constructor(maxLineBytes: number = DEFAULT_MAX_LINE_BYTES) {
    this.maxLineBytes = maxLineBytes;
  }

  /** Feeds bytes in; returns any completed lines plus the overflow flag. */
  push(data: Buffer): LineDecoderResult {
    this.pending = this.pending.length === 0 ? data : Buffer.concat([this.pending, data]);
    const lines: string[] = [];
    let overflow = false;

    let start = 0;
    while (true) {
      const newlineIndex = this.pending.indexOf(0x0a, start);
      if (newlineIndex === -1) break;
      const lineBytes = this.pending.subarray(start, newlineIndex);
      start = newlineIndex + 1;
      if (lineBytes.length > this.maxLineBytes) {
        overflow = true;
        continue;
      }
      try {
        lines.push(fatalUtf8Decoder.decode(lineBytes));
      } catch {
        // Invalid UTF-8: dropped wholesale, mirroring the upstream reader's
        // `String(bytes:encoding:) ?? ""` coalesce.
      }
    }
    this.pending = start === 0 ? this.pending : Buffer.from(this.pending.subarray(start));

    if (this.pending.length > this.maxLineBytes) {
      overflow = true;
      this.pending = Buffer.alloc(0);
    }
    return { lines, overflow };
  }

  /** Drops any buffered partial line (EOF semantics). */
  reset(): void {
    this.pending = Buffer.alloc(0);
  }
}
