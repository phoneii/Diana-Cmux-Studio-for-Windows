/**
 * @cmux-win/config — the cmux.json config contract for cmux-win.
 *
 * Two layers:
 *   - a comment-preserving JSONC editor (`setByPath` / `removeByPath`), a
 *     faithful port of upstream cmux's `JSONCObjectEditor` so a cmux.json
 *     authored on macOS round-trips byte-identically outside the edited entry;
 *   - a tolerant reader (`parseJsonc`) + resolved schema (`resolveConfig`) that
 *     maps the cmux.json superset to the keys M7 wires to live behavior.
 */
export {
  type JsonValue,
  type JsonObject,
  isJsonObject,
  stripJsonComments,
  stripTrailingCommas,
  parseJsonc,
  getRawByPath,
  splitPath,
} from "./json.js";

export {
  setByPath,
  removeByPath,
  toJsonValueText,
  JsoncEditError,
} from "./jsonc-editor.js";

export {
  type CmuxWinConfig,
  DEFAULT_CONFIG,
  DEFAULT_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  resolveConfig,
  configsEqual,
  changedSections,
} from "./schema.js";
