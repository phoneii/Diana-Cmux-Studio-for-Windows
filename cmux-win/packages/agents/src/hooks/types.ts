/**
 * Hook installer types: the plan/apply contract shared by planner.ts and
 * apply.ts. A plan is a pure, serializable list of file edits (path +
 * marker-scoped mutation); applying it performs atomic, corruption-aware,
 * prototype-pollution-safe writes. Modeled on cmux's per-agent installers and
 * wmux's `setupHooks.ts` mechanics.
 */

import type { HookConfigFormat, PlatformCtx } from "../catalog.js";

/** Context needed to build an install plan for one world (Windows or a distro). */
export interface InstallContext extends PlatformCtx {
  /**
   * Absolute path to the installed bridge script IN THE TARGET WORLD. For a
   * native-Windows agent this is a Windows path under userData; for an agent
   * running inside a WSL distro this is the in-WSL `~/.cwinmux/hooks` path.
   * See `bridge.ts#defaultBridgeInstallPath`.
   */
  readonly bridgePath: string;
  /**
   * The node/runtime used to launch the bridge from a hook command
   * (default `"node"`). On Windows the app may point this at the bundled
   * Electron-as-node shim.
   */
  readonly nodeCommand?: string;
}

/** JSON `hooks` map merge (Claude settings.json, Codex hooks.json, Gemini,
 *  Copilot nested; Cursor flat). */
export interface JsonHooksMutation {
  readonly kind: "json-hooks";
  /** `nested` = Claude/Codex `{matcher, hooks:[{command}]}`; `flat` = Cursor
   *  `{command}` directly. Defaults to `nested`. */
  readonly style?: "nested" | "flat";
  /** Cursor's flat hooks.json carries a top-level `version` integer. */
  readonly version?: number;
  readonly entries: readonly {
    readonly event: string;
    readonly matcher: string;
    readonly command: string;
    /** Nested format carries a per-hook timeout; Claude/flat omit it. */
    readonly timeoutMs?: number;
  }[];
}

/** A single-key boolean flag toggled in a TOML file (Codex `hooks = true`). */
export interface TomlFlagMutation {
  readonly kind: "toml-flag";
  readonly key: string;
  readonly value: boolean;
}

/** Write (install) / delete-if-marked (remove) a whole generated file. */
export interface WriteFileMutation {
  readonly kind: "write-file";
  readonly content: string;
}

/**
 * A marker-delimited literal block appended to a text file, removed surgically
 * on uninstall. Powers TOML array-of-tables (Kimi `[[hooks]]`) and YAML
 * (Rovo Dev / Hermes) installs without a full parser: the block is fenced by
 * `<beginMarker>` / `<endMarker>` lines so re-install replaces it and uninstall
 * deletes exactly it, leaving foreign config untouched.
 */
export interface BlockMutation {
  readonly kind: "block";
  readonly beginMarker: string;
  readonly endMarker: string;
  /** The block body (between the markers), newline-joined by apply. */
  readonly body: string;
}

export type Mutation =
  | JsonHooksMutation
  | TomlFlagMutation
  | WriteFileMutation
  | BlockMutation;

/** One file the installer will edit or write. */
export interface FileEdit {
  readonly role: string;
  readonly path: string;
  readonly format: HookConfigFormat;
  readonly mutation: Mutation;
  /**
   * Stable substring that identifies cwinmux-owned content in this file, so
   * install is idempotent and remove is surgical (never touches foreign hooks).
   */
  readonly marker: string;
}

export interface InstallPlan {
  readonly agentId: string;
  readonly displayName: string;
  readonly edits: readonly FileEdit[];
  /**
   * A human note surfaced after install (e.g. "restart the session"), or a
   * required activation step. Mirrors cmux's `postInstallNote`.
   */
  readonly note?: string;
}

/** Result of applying (install or remove) one file edit. */
export interface ApplyResult {
  readonly path: string;
  readonly role: string;
  /** `installed`/`updated`/`unchanged`/`removed`/`absent`/`error`. */
  readonly status: "installed" | "updated" | "unchanged" | "removed" | "absent" | "error";
  readonly error?: string;
}

export interface ApplyOutcome {
  readonly agentId: string;
  readonly ok: boolean;
  readonly results: readonly ApplyResult[];
}

/** Minimal filesystem seam so apply.ts is testable with an in-memory FS. */
export interface HookFs {
  existsSync(path: string): boolean;
  readFileSync(path: string): string;
  writeFileSync(path: string, data: string): void;
  renameSync(from: string, to: string): void;
  mkdirSync(path: string): void;
  rmSync(path: string): void;
}
