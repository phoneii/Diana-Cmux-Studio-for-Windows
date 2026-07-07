/**
 * OscEventParser — stateful, typed terminal-event extraction for the PTY
 * output hot path. Feed it raw PTY output via `write(chunk)`; it emits:
 *
 *   { kind: 'notification', title, body, source: 'osc9'|'osc777'|'osc99' }
 *   { kind: 'prompt-mark',  mark: 'A'|'B'|'C'|'D', exitCode? }
 *   { kind: 'title',        title }
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux), MIT
 * License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md.
 * (Routing modeled on the OSC dispatch in src/daemon/DaemonPTYBridge.ts and
 * src/main/pty/PTYBridge.ts: OSC 0/2 → title, 9/99/777 → notification,
 * 133 → prompt/command lifecycle. OSC 1 (icon-only) is ignored.)
 *
 * This parser only observes — xterm.js renders the raw stream separately, so
 * no cleaned passthrough is surfaced here (OscParser still computes it; see
 * OscParser.process if a consumer ever needs stripped output).
 *
 * Hot-path discipline: a single routing closure is registered at
 * construction (no per-write or per-byte closures); the per-write event
 * array is allocated lazily only on the rare writes that actually contain a
 * completed sequence, and a shared frozen empty array is returned otherwise.
 * All hostile-input bounds are inherited from the ported parsers: 64 KB OSC
 * payload cap, MAX_PENDING_IDS / MAX_PENDING_CHARS OSC 99 assembly caps,
 * title/body length caps, control-character sanitization.
 */

import { OscParser, type OscEvent } from './osc-parser.js';
import {
  TerminalNotificationParser,
  type TerminalNotification,
} from './notification.js';
import { parseOsc133Payload } from './prompt-event-log.js';
import { sanitizeTitle } from './title.js';

export type OscNotificationSource = TerminalNotification['source'];

/** FinalTerm OSC 133 marks: A prompt-start, B command-start (prompt end),
 *  C output-start, D command-done (with optional exit code). */
export type PromptMark = 'A' | 'B' | 'C' | 'D';

export interface NotificationEvent {
  kind: 'notification';
  source: OscNotificationSource;
  /** Sanitized title, null when the sequence carried no separate title. */
  title: string | null;
  /** Sanitized body; never empty. */
  body: string;
}

export interface PromptMarkEvent {
  kind: 'prompt-mark';
  mark: PromptMark;
  /** Only present on 'D' when the shell reported a numeric exit code. */
  exitCode?: number;
}

export interface TitleEvent {
  kind: 'title';
  /** Sanitized, non-empty window/tab title (OSC 0 or OSC 2). */
  title: string;
}

export type OscTerminalEvent = NotificationEvent | PromptMarkEvent | TitleEvent;

export type OscTerminalEventCallback = (event: OscTerminalEvent) => void;

const NO_EVENTS: readonly OscTerminalEvent[] = Object.freeze([]);

export class OscEventParser {
  private readonly osc = new OscParser();
  private readonly notifications = new TerminalNotificationParser();
  private readonly callback: OscTerminalEventCallback | null;
  /** Events completed during the current write(); lazily allocated. */
  private collected: OscTerminalEvent[] | null = null;
  /** Cumulative chars fed so far (byteOffset source for OSC 133 parsing). */
  private totalChars = 0;

  constructor(onEvent?: OscTerminalEventCallback) {
    this.callback = onEvent ?? null;
    this.osc.onOsc(this.route);
  }

  /**
   * Feed one PTY output chunk (chunk boundaries are arbitrary — sequences
   * split anywhere, including inside ESC ] / ESC \ pairs, reassemble).
   * Returns the typed events completed by this chunk, in stream order; the
   * constructor callback (if any) is invoked once per event as well.
   */
  write(chunk: string): readonly OscTerminalEvent[] {
    this.osc.process(chunk);
    this.totalChars += chunk.length;
    const events = this.collected;
    this.collected = null;
    return events ?? NO_EVENTS;
  }

  /** Drop all cross-chunk state: mid-sequence OSC bytes, deferred trailing
   *  ESC, and in-flight OSC 99 assembly (PTY teardown / stream reset). */
  reset(): void {
    this.osc.reset();
    this.notifications.reset();
    this.collected = null;
  }

  // Bound method (arrow) so exactly one closure exists per parser instance.
  private readonly route = (event: OscEvent): void => {
    const code = event.code;
    if (code === 0 || code === 2) {
      // OSC 0/2 window title (e.g. Claude Code `/rename`). OSC 1 (icon-only)
      // is ignored. Sanitized here so downstream payloads are already safe.
      const title = sanitizeTitle(event.data);
      if (title) this.emit({ kind: 'title', title });
      return;
    }
    if (code === 9 || code === 99 || code === 777) {
      const notification = this.notifications.handle(code, event.data);
      if (notification) {
        this.emit({
          kind: 'notification',
          source: notification.source,
          title: notification.title,
          body: notification.body,
        });
      }
      return;
    }
    if (code === 133) {
      const parsed = parseOsc133Payload(event.data, Date.now(), this.totalChars);
      if (!parsed) return;
      if (parsed.type === 'command_end') {
        if (parsed.exitCode !== undefined) {
          this.emit({ kind: 'prompt-mark', mark: 'D', exitCode: parsed.exitCode });
        } else {
          this.emit({ kind: 'prompt-mark', mark: 'D' });
        }
      } else if (parsed.type === 'prompt_start') {
        this.emit({ kind: 'prompt-mark', mark: 'A' });
      } else if (parsed.type === 'prompt_end') {
        this.emit({ kind: 'prompt-mark', mark: 'B' });
      } else {
        this.emit({ kind: 'prompt-mark', mark: 'C' });
      }
    }
    // All other codes (7 cwd, 52 clipboard, 7727 git branch, ...) are not
    // this parser's concern; dedicated consumers subscribe to OscParser.
  };

  private emit(event: OscTerminalEvent): void {
    (this.collected ??= []).push(event);
    if (this.callback) this.callback(event);
  }
}
