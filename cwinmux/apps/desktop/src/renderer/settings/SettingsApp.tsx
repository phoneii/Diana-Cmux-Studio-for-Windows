/**
 * Settings window UI — macOS-style: a left section nav + a content pane, dark
 * themed, mirroring cmux's Settings window IA (App/General, Terminal,
 * Notifications, Keyboard Shortcuts, WSL, About).
 *
 * Every write goes through main's ConfigService — the single mutation path —
 * via `window.cwinmux.setConfig(path, value)` / `removeConfig(path)`. The UI
 * reads the resolved config from the shared config store (which live-updates on
 * every reload), so a value written here is reflected the moment main
 * re-broadcasts. No local shadow copy of config state.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode, KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  shortcutCatalog,
  defaultChordFor,
  resolveBindings,
  formatConfigBinding,
  formatConfigStroke,
  normalizeEventKey,
  type Chord,
  type Stroke,
} from "@cmux-win/keybindings";
import type { JsonValue, ThemeCatalogEntry } from "../../shared/ipc";
import { useConfigStore, installConfig } from "../store/configStore";

const SECTIONS = [
  { id: "general", label: "General" },
  { id: "terminal", label: "Terminal" },
  { id: "notifications", label: "Notifications" },
  { id: "keyboard", label: "Keyboard Shortcuts" },
  { id: "wsl", label: "WSL" },
  { id: "about", label: "About" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

async function writeConfig(path: string[], value: JsonValue): Promise<void> {
  const result = await window.cwinmux.setConfig(path, value);
  if (!result.ok) console.error(`[settings] set ${path.join(".")} failed: ${result.error}`);
}
async function clearConfig(path: string[]): Promise<void> {
  await window.cwinmux.removeConfig(path);
}

export function SettingsApp({ initialSection }: { initialSection: string | null }): ReactElement {
  const [section, setSection] = useState<SectionId>(
    (SECTIONS.find((s) => s.id === initialSection)?.id ?? "general") as SectionId,
  );

  useEffect(() => installConfig(), []);
  useEffect(
    () =>
      window.cwinmux.onSettingsSection((target) => {
        const match = SECTIONS.find((s) => s.id === target);
        if (match) setSection(match.id);
      }),
    [],
  );

  return (
    <div className="settings-root" data-testid="settings-root">
      <nav className="settings-nav">
        <div className="settings-nav-title">Settings</div>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            data-settings-section={s.id}
            className={s.id === section ? "settings-nav-item active" : "settings-nav-item"}
            onClick={() => setSection(s.id)}
          >
            {s.label}
          </button>
        ))}
      </nav>
      <main className="settings-content" data-testid={`settings-section-${section}`}>
        {section === "general" && <GeneralSection />}
        {section === "terminal" && <TerminalSection />}
        {section === "notifications" && <NotificationsSection />}
        {section === "keyboard" && <KeyboardSection />}
        {section === "wsl" && <WslSection />}
        {section === "about" && <AboutSection />}
      </main>
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }): ReactElement {
  return (
    <div className="settings-row">
      <div className="settings-row-label">
        <div className="settings-row-title">{label}</div>
        {hint && <div className="settings-row-hint">{hint}</div>}
      </div>
      <div className="settings-row-control">{children}</div>
    </div>
  );
}

function GeneralSection(): ReactElement {
  const config = useConfigStore((s) => s.config);
  return (
    <section>
      <h2>General</h2>
      <Row label="Restore previous session on launch" hint="Reopen your last layout and scrollback.">
        <input
          type="checkbox"
          data-testid="restore-on-launch"
          checked={config.session.restoreOnLaunch}
          onChange={(e) => void writeConfig(["session", "restoreOnLaunch"], e.target.checked)}
        />
      </Row>
      <Row label="Keep running in the tray" hint="Stay resident when the last window closes.">
        <input
          type="checkbox"
          data-testid="close-to-tray"
          checked={config.app.closeToTray}
          onChange={(e) => void writeConfig(["app", "closeToTray"], e.target.checked)}
        />
      </Row>
      <ThemePicker />
      <Row label="Pane border color" hint="Divider between split panes (#RRGGBB).">
        <ColorControl
          value={config.paneBorderColor}
          onChange={(v) => (v === null ? clearConfig(["paneBorderColor"]) : writeConfig(["paneBorderColor"], v))}
          testId="pane-border-color"
        />
      </Row>
      <Row label="Active pane border color" hint="Border around the focused pane (#RRGGBB).">
        <ColorControl
          value={config.activePaneBorderColor}
          onChange={(v) =>
            v === null
              ? clearConfig(["activePaneBorderColor"])
              : writeConfig(["activePaneBorderColor"], v)
          }
          testId="active-pane-border-color"
        />
      </Row>
    </section>
  );
}

function ColorControl({
  value,
  onChange,
  testId,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  testId: string;
}): ReactElement {
  return (
    <div className="settings-color">
      <input
        type="color"
        data-testid={testId}
        value={value ?? "#3b82f6"}
        onChange={(e) => onChange(e.target.value)}
      />
      {value !== null && (
        <button type="button" className="settings-link" onClick={() => onChange(null)}>
          Reset
        </button>
      )}
    </div>
  );
}

function ThemePicker(): ReactElement {
  const current = useConfigStore((s) => s.config.app.theme);
  const [themes, setThemes] = useState<ThemeCatalogEntry[]>([]);
  useEffect(() => {
    let alive = true;
    void window.cwinmux.listThemes().then((list) => {
      if (alive) setThemes(list);
    });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <div className="settings-theme">
      <div className="settings-row-title">Terminal theme</div>
      <div className="settings-row-hint">
        {current ? `Override: ${current}` : "Following the OS / ghostty config."}
        {current && (
          <button type="button" className="settings-link" onClick={() => void clearConfig(["app", "theme"])}>
            Use default
          </button>
        )}
      </div>
      <div className="settings-theme-grid" data-testid="theme-grid">
        {themes.map((t) => (
          <button
            key={t.name}
            type="button"
            data-theme-name={t.name}
            className={t.name === current ? "settings-theme-swatch active" : "settings-theme-swatch"}
            onClick={() => void writeConfig(["app", "theme"], t.name)}
            title={`${t.name} (${t.type})`}
          >
            <span className="settings-theme-chip" style={{ background: t.background }} data-type={t.type} />
            <span className="settings-theme-name">{t.name}</span>
          </button>
        ))}
        {themes.length === 0 && <div className="settings-row-hint">No theme catalog found.</div>}
      </div>
    </div>
  );
}

function TerminalSection(): ReactElement {
  const t = useConfigStore((s) => s.config.terminal);
  return (
    <section>
      <h2>Terminal</h2>
      <Row label="Font family" hint="Override the terminal font (empty = theme default).">
        <input
          type="text"
          data-testid="terminal-font-family"
          defaultValue={t.fontFamily ?? ""}
          placeholder="JetBrains Mono"
          onBlur={(e) =>
            e.target.value.trim()
              ? void writeConfig(["terminal", "fontFamily"], e.target.value.trim())
              : void clearConfig(["terminal", "fontFamily"])
          }
        />
      </Row>
      <Row label="Font size" hint="Terminal font size in px.">
        <input
          type="number"
          min={6}
          max={48}
          data-testid="terminal-font-size"
          defaultValue={t.fontSize ?? ""}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n > 0) void writeConfig(["terminal", "fontSize"], n);
            else void clearConfig(["terminal", "fontSize"]);
          }}
        />
      </Row>
      <Row label="Scrollback" hint="Lines of scrollback to retain.">
        <input
          type="number"
          min={0}
          data-testid="terminal-scrollback"
          defaultValue={t.scrollback ?? ""}
          onBlur={(e) => {
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n >= 0) void writeConfig(["terminal", "scrollback"], n);
            else void clearConfig(["terminal", "scrollback"]);
          }}
        />
      </Row>
    </section>
  );
}

function NotificationsSection(): ReactElement {
  const n = useConfigStore((s) => s.config.notifications);
  return (
    <section>
      <h2>Notifications</h2>
      <Row
        label="Suppress only the focused surface"
        hint="Auto-withdraw a banner only for the exact focused surface, not the whole visible workspace."
      >
        <input
          type="checkbox"
          data-testid="suppress-only-focused-surface"
          checked={n.suppressOnlyFocusedSurface}
          onChange={(e) =>
            void writeConfig(["notifications", "suppressOnlyFocusedSurface"], e.target.checked)
          }
        />
      </Row>
    </section>
  );
}

function WslSection(): ReactElement {
  const wsl = useConfigStore((s) => s.config.wsl);
  const [distros, setDistros] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    void window.cwinmux.getShellCatalog().then((entries) => {
      if (!alive) return;
      setDistros(entries.filter((e) => e.kind === "wsl" && e.distro).map((e) => e.distro!));
    });
    return () => {
      alive = false;
    };
  }, []);
  return (
    <section>
      <h2>WSL</h2>
      <Row label="Default distro" hint="Preferred WSL distro for new WSL workspaces.">
        <select
          data-testid="wsl-default-distro"
          value={wsl.defaultDistro ?? ""}
          onChange={(e) =>
            e.target.value
              ? void writeConfig(["wsl", "defaultDistro"], e.target.value)
              : void clearConfig(["wsl", "defaultDistro"])
          }
        >
          <option value="">System default</option>
          {wsl.defaultDistro && !distros.includes(wsl.defaultDistro) && (
            <option value={wsl.defaultDistro}>{wsl.defaultDistro}</option>
          )}
          {distros.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
      </Row>
    </section>
  );
}

function AboutSection(): ReactElement {
  const configPath = useConfigStore((s) => s.configPath);
  return (
    <section>
      <h2>About</h2>
      <Row label="Version">
        <span data-testid="about-version">cmux-win 0.1.0</span>
      </Row>
      <Row label="Config file">
        <code className="settings-path" data-testid="about-config-path">
          {configPath}
        </code>
      </Row>
    </section>
  );
}

// ── Keyboard Shortcuts ──────────────────────────────────────────────────────

function chordLabel(chord: Chord | null): string {
  if (chord === null) return "Unbound";
  const formatted = formatConfigBinding(chord, "windows");
  const strokes = Array.isArray(formatted) ? formatted : [formatted];
  return strokes
    .map((s) =>
      s
        .split("+")
        .map((p) => (p.length <= 1 ? p.toUpperCase() : p[0]!.toUpperCase() + p.slice(1)))
        .join("+"),
    )
    .join(" ");
}

function KeyboardSection(): ReactElement {
  const shortcutBindings = useConfigStore((s) => s.config.shortcutBindings);
  const conflicts = useConfigStore((s) => s.conflicts);
  const [recording, setRecording] = useState<string | null>(null);

  const catalog = useMemo(() => shortcutCatalog(), []);
  const resolved = useMemo(() => resolveBindings(shortcutBindings), [shortcutBindings]);

  const conflictActions = useMemo(() => {
    const set = new Set<string>();
    for (const c of conflicts) for (const a of c.actionIds) set.add(a);
    return set;
  }, [conflicts]);

  const grouped = useMemo(() => {
    const groups = new Map<string, typeof catalog>();
    for (const entry of catalog) {
      const list = groups.get(entry.action.group) ?? [];
      list.push(entry);
      groups.set(entry.action.group, list);
    }
    return [...groups.entries()];
  }, [catalog]);

  const record = (actionId: string, ev: ReactKeyboardEvent): void => {
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.key === "Escape") {
      setRecording(null);
      return;
    }
    // Modifier-only presses keep recording.
    if (["Control", "Alt", "Shift", "Meta"].includes(ev.key)) return;
    const key = normalizeEventKey({
      key: ev.key,
      code: ev.code,
      ctrlKey: ev.ctrlKey,
      altKey: ev.altKey,
      shiftKey: ev.shiftKey,
      metaKey: ev.metaKey,
    });
    if (key === null) return;
    const stroke: Stroke = {
      key,
      control: ev.ctrlKey,
      option: ev.altKey,
      shift: ev.shiftKey,
      command: ev.metaKey,
    };
    const chordString = formatConfigStroke(stroke, "cmux");
    setRecording(null);
    void writeConfig(["shortcuts", "bindings", actionId], chordString);
  };

  return (
    <section>
      <h2>Keyboard Shortcuts</h2>
      {conflicts.length > 0 && (
        <div className="settings-conflict-banner" data-testid="conflict-banner">
          {conflicts.length} conflict{conflicts.length > 1 ? "s" : ""}:{" "}
          {conflicts.map((c) => `${c.chord}`).join(", ")}
        </div>
      )}
      {grouped.map(([group, entries]) => (
        <div key={group} className="settings-shortcut-group">
          <h3>{group}</h3>
          {entries.map((entry) => {
            const actionId = entry.action.id;
            const effective = resolved.effective[actionId] ?? entry.defaultChord;
            const overridden = Object.prototype.hasOwnProperty.call(shortcutBindings, actionId);
            const conflicted = conflictActions.has(actionId);
            return (
              <div
                key={actionId}
                className={`settings-shortcut-row${conflicted ? " conflict" : ""}`}
                data-shortcut-row={actionId}
                data-conflict={conflicted ? "true" : "false"}
              >
                <span className="settings-shortcut-label">{entry.action.label}</span>
                {recording === actionId ? (
                  <input
                    className="settings-recorder recording"
                    data-testid={`recorder-${actionId}`}
                    autoFocus
                    readOnly
                    value="Press a shortcut…"
                    onKeyDown={(e) => record(actionId, e)}
                    onBlur={() => setRecording(null)}
                  />
                ) : (
                  <button
                    type="button"
                    className="settings-recorder"
                    data-testid={`chord-${actionId}`}
                    onClick={() => setRecording(actionId)}
                  >
                    {chordLabel(effective ?? null)}
                  </button>
                )}
                {overridden && (
                  <button
                    type="button"
                    className="settings-link"
                    data-testid={`reset-${actionId}`}
                    onClick={() => void clearConfig(["shortcuts", "bindings", actionId])}
                    title={`Reset to ${chordLabel(defaultChordFor(actionId))}`}
                  >
                    Reset
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </section>
  );
}
