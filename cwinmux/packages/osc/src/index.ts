/**
 * @cmux-win/osc — hardened terminal OSC escape-sequence event parsing for the
 * PTY output hot path: OSC 9/777/99 desktop notifications, OSC 133 FinalTerm
 * prompt/command lifecycle, OSC 0/2 window titles.
 *
 * Portions adapted from wmux (https://github.com/openwong2kim/wmux), MIT
 * License, Copyright (c) 2025 openwong2kim. See ATTRIBUTION.md.
 */

export { OscParser } from './osc-parser.js';
export type { OscEvent, OscCallback } from './osc-parser.js';

export {
  TerminalNotificationParser,
  NOTIFICATION_OSC_CODES,
  MAX_TITLE_CHARS,
  MAX_BODY_CHARS,
  MAX_PENDING_IDS,
  MAX_PENDING_CHARS,
} from './notification.js';
export type { TerminalNotification } from './notification.js';

export { PromptEventLog, parseOsc133Payload } from './prompt-event-log.js';
export type { PromptEvent, PromptEventType } from './prompt-event-log.js';

export { sanitizeTitle, TERMINAL_TITLE_MAX } from './title.js';

export { OscEventParser } from './event-parser.js';
export type {
  OscTerminalEvent,
  OscTerminalEventCallback,
  NotificationEvent,
  PromptMarkEvent,
  TitleEvent,
  PromptMark,
  OscNotificationSource,
} from './event-parser.js';
