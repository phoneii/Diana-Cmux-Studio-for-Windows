/**
 * OSC (Operating System Command) sequence extraction from raw PTY output.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux), MIT
 * License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md.
 * (Original: src/main/pty/OscParser.ts.)
 *
 * Hot-path discipline (from the original): no per-character string
 * concatenation (O(n²)) — track the start index of the current non-OSC
 * segment and slice it in one go whenever an OSC starts or the data ends.
 * OSC payload accumulation also uses slice-based extraction within a chunk;
 * cross-chunk continuation carries forward via `buffer` (one slice pushed
 * per chunk, joined once on terminator).
 *
 * cmux-win hardening beyond the original: the original required the 2-byte
 * introducer (ESC ]) and 2-byte terminator (ESC \) to arrive within a single
 * chunk. PTY data chunk boundaries are arbitrary, so this port defers a bare
 * trailing ESC to the next `process()` call (`pendingEsc`), making every
 * sequence parse regardless of where the chunk boundary falls. The deferred
 * ESC is re-emitted as passthrough text on the next call when it turns out
 * not to introduce/terminate an OSC.
 */

export interface OscEvent {
  code: number;
  data: string;
}

export type OscCallback = (event: OscEvent) => void;

/** Cap on a single OSC payload; overflowing sequences are discarded whole. */
const MAX_BUFFER = 64 * 1024; // 64 KB

export class OscParser {
  private buffer: string[] = [];
  private inOsc = false;
  /** Chunk ended on a bare ESC — pair decision deferred to the next chunk. */
  private pendingEsc = false;
  private callbacks: OscCallback[] = [];

  onOsc(callback: OscCallback): void {
    this.callbacks.push(callback);
  }

  /** Drop all cross-chunk state (PTY teardown / stream reset). */
  reset(): void {
    this.buffer = [];
    this.inOsc = false;
    this.pendingEsc = false;
  }

  /**
   * Process terminal data, extract OSC sequences, return cleaned data.
   * A trailing bare ESC is withheld from the returned text until the next
   * call resolves whether it starts (ESC ]) or ends (ESC \) a sequence.
   */
  process(data: string): string {
    // Cross-chunk ESC pairs: splice the deferred ESC back in front so the
    // two-byte lookahead sees the pair. Rare path — the concat only happens
    // for chunks that ended exactly on an ESC byte.
    if (this.pendingEsc) {
      this.pendingEsc = false;
      data = '\x1b' + data;
    }
    let len = data.length;
    if (len === 0) return '';
    if (data.charCodeAt(len - 1) === 0x1b) {
      this.pendingEsc = true;
      data = data.slice(0, len - 1);
      len -= 1;
      if (len === 0) return '';
    }

    let result = '';
    let segStart = this.inOsc ? -1 : 0;     // start of current non-OSC segment in `data`
    let oscStart = this.inOsc ? 0 : -1;     // start of current OSC payload in `data`
    let i = 0;

    while (i < len) {
      const ch = data[i];

      if (this.inOsc) {
        // Look for ST (String Terminator): BEL (\x07) or ESC \ (\x1b\x5c)
        if (ch === '\x07') {
          const slice = oscStart >= 0 ? data.slice(oscStart, i) : '';
          const payload = this.buffer.length > 0 ? this.buffer.join('') + slice : slice;
          this.emitOsc(payload);
          this.buffer = [];
          this.inOsc = false;
          i++;
          oscStart = -1;
          segStart = i;
        } else if (ch === '\x1b' && i + 1 < len && data[i + 1] === '\\') {
          const slice = oscStart >= 0 ? data.slice(oscStart, i) : '';
          const payload = this.buffer.length > 0 ? this.buffer.join('') + slice : slice;
          this.emitOsc(payload);
          this.buffer = [];
          this.inOsc = false;
          i += 2;
          oscStart = -1;
          segStart = i;
        } else {
          // Still inside OSC. Cap total size to prevent unbounded growth.
          const currentRun = oscStart >= 0 ? i - oscStart + 1 : 0;
          let bufferedLen = 0;
          for (const part of this.buffer) bufferedLen += part.length;
          if (bufferedLen + currentRun > MAX_BUFFER) {
            this.buffer = [];
            this.inOsc = false;
            oscStart = -1;
            segStart = i + 1; // discard overflowed OSC; resume non-OSC after
          }
          i++;
        }
      } else if (ch === '\x1b' && i + 1 < len && data[i + 1] === ']') {
        // OSC start: ESC ] — flush pending non-OSC segment as one slice
        if (segStart >= 0 && i > segStart) {
          result += data.slice(segStart, i);
        }
        this.inOsc = true;
        this.buffer = [];
        i += 2;
        oscStart = i;
        segStart = -1;
      } else {
        i++;
      }
    }

    // End of chunk: flush any pending non-OSC tail and carry over OSC bytes
    if (!this.inOsc) {
      if (segStart >= 0 && len > segStart) {
        result += data.slice(segStart, len);
      }
    } else if (oscStart >= 0 && len > oscStart) {
      // OSC continues into next chunk — carry over bytes as a single string
      // (one slice per chunk) so eventual join() stays cheap.
      const carry = data.slice(oscStart, len);
      let bufferedLen = 0;
      for (const part of this.buffer) bufferedLen += part.length;
      if (bufferedLen + carry.length > MAX_BUFFER) {
        this.buffer = [];
        this.inOsc = false;
      } else {
        this.buffer.push(carry);
      }
    }

    return result;
  }

  private emitOsc(raw: string): void {
    // OSC format: code;data
    const semicolonIdx = raw.indexOf(';');
    if (semicolonIdx === -1) return;

    const codeStr = raw.substring(0, semicolonIdx);
    const code = parseInt(codeStr, 10);
    if (isNaN(code)) return;

    const data = raw.substring(semicolonIdx + 1);

    for (const cb of this.callbacks) {
      cb({ code, data });
    }
  }
}
