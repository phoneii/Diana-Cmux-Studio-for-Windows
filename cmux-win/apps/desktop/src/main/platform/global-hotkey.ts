/**
 * Global show/hide hotkey (Electron `globalShortcut`).
 *
 * The chord comes from the keybindings catalog's global toggle action
 * (`showHideAllWindows`), rebindable via cmux.json `shortcuts.bindings`. The
 * accelerator is derived from the effective binding; the registration rebuilds
 * on every config reload.
 *
 * Registration is guarded (headless/xvfb may reject it) and the outcome is
 * logged for the e2e test hook.
 */
import { globalShortcut } from "electron";
import { toElectronAccelerator, resolveBindings } from "@cmux-win/keybindings";
import type { JsonValue } from "@cmux-win/config";

const TOGGLE_ACTION = "showHideAllWindows";

export class GlobalHotkey {
  private current: string | null = null;
  private registeredAccelerator: string | null = null;

  constructor(private readonly onToggle: () => void) {}

  /** (Re)register the global toggle hotkey from the effective bindings. */
  apply(shortcutBindings: Record<string, JsonValue>): void {
    const effective = resolveBindings(shortcutBindings).effective[TOGGLE_ACTION] ?? null;
    const accelerator = effective ? toElectronAccelerator(effective) : null;
    if (accelerator === this.current) return; // no change
    this.unregister();
    this.current = accelerator;
    if (accelerator === null) {
      console.log("[cmux-win] global hotkey: unbound");
      return;
    }
    try {
      const ok = globalShortcut.register(accelerator, () => this.onToggle());
      this.registeredAccelerator = ok ? accelerator : null;
      console.log(
        ok
          ? `[cmux-win] global hotkey registered: ${accelerator}`
          : `[cmux-win] global hotkey registration rejected: ${accelerator}`,
      );
    } catch (error) {
      console.log(
        `[cmux-win] global hotkey unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** The accelerator currently registered (test hook), or null. */
  registered(): string | null {
    return this.registeredAccelerator;
  }

  private unregister(): void {
    if (this.registeredAccelerator !== null) {
      try {
        globalShortcut.unregister(this.registeredAccelerator);
      } catch {
        /* ignore */
      }
      this.registeredAccelerator = null;
    }
  }

  dispose(): void {
    this.unregister();
    this.current = null;
  }
}
