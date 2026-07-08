/**
 * @cmux-win/notifications — pure notification state machine for cmux-win.
 *
 * Ports the semantics of cmux's Swift notification stack (behavioral spec
 * pinned at upstream `bd0b24b`); coalescing/eviction mechanics also adapted
 * from wmux (openwong2kim), MIT — see ATTRIBUTION.md.
 */
export { NotificationStore } from "./store.js";
export type { NotificationStoreOptions } from "./store.js";
export {
  DEFAULT_CONFIG,
  type AddInput,
  type AddOutcome,
  type FocusContext,
  type JumpTarget,
  type Notification,
  type NotificationConfig,
  type NotificationSource,
  type NotificationView,
  type WorkspaceSummary,
} from "./types.js";
