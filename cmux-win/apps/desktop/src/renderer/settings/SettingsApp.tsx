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
import { create } from "zustand";
import type { JsonValue, ThemeCatalogEntry } from "../../shared/ipc";
import { useConfigStore, installConfig } from "../store/configStore";
import { mergeProfiles, parseStoredProfiles, PROFILE_ENV } from "../account-form";
import { DEFAULT_PROFILES } from "../default-profiles";
import { PRODUCT_ATTRIBUTION, PRODUCT_CLI, PRODUCT_LICENSE, PRODUCT_NAME, PRODUCT_TAGLINE, PRODUCT_VERSION } from "../product";

const SECTIONS = [
  { id: "general", label: "General", hint: "Session, tray, appearance" },
  { id: "terminal", label: "Terminal", hint: "Font and scrollback" },
  { id: "accounts", label: "AI accounts", hint: "Native and custom profiles" },
  { id: "notifications", label: "Notifications", hint: "Banners and rings" },
  { id: "keyboard", label: "Keyboard Shortcuts", hint: "Record and reset" },
  { id: "wsl", label: "WSL", hint: "Default distro" },
  { id: "about", label: "About", hint: "Version, license, credits" },
] as const;

type SectionId = (typeof SECTIONS)[number]["id"];

/** Last write outcome, shown in a live region so every change gets visible feedback. */
const useSaveStatus = create<{ state: "idle" | "saved" | "error"; message: string; set(state: "saved" | "error", message: string): void }>((set) => ({
  state: "idle",
  message: "",
  set: (state, message) => set({ state, message }),
}));

async function writeConfig(path: string[], value: JsonValue): Promise<void> {
  try {
    const result = await window.cwinmux.setConfig(path, value);
    if (result.ok) useSaveStatus.getState().set("saved", `Saved ${path.join(".")}`);
    else {
      console.error(`[settings] set ${path.join(".")} failed: ${result.error}`);
      useSaveStatus.getState().set("error", `Could not save ${path.join(".")}: ${result.error}`);
    }
  } catch (failure) {
    useSaveStatus.getState().set("error", `Could not save ${path.join(".")}: ${failure instanceof Error ? failure.message : "unknown error"}`);
  }
}
async function clearConfig(path: string[]): Promise<void> {
  try {
    const result = await window.cwinmux.removeConfig(path);
    if (!result.ok) throw new Error(result.error);
    useSaveStatus.getState().set("saved", `Reset ${path.join(".")} to default`);
  } catch (failure) {
    useSaveStatus.getState().set("error", `Could not reset ${path.join(".")}: ${failure instanceof Error ? failure.message : "unknown error"}`);
  }
}

function SaveStatus(): ReactElement {
  const { state, message } = useSaveStatus();
  return (
    <div className={`settings-status ${state}`} role="status" aria-live="polite" data-testid="settings-save-status">
      {state === "idle" ? "Changes save automatically." : message}
    </div>
  );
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

  const configPath = useConfigStore((s) => s.configPath);
  const showSource = section !== "about" && section !== "accounts";

  return (
    <div className="settings-root" data-testid="settings-root">
      <nav className="settings-nav" aria-label="Settings sections">
        <div className="settings-nav-title">{PRODUCT_NAME} · Settings</div>
        {SECTIONS.map((s) => (
          <button
            key={s.id}
            type="button"
            data-settings-section={s.id}
            aria-current={s.id === section ? "page" : undefined}
            className={s.id === section ? "settings-nav-item active" : "settings-nav-item"}
            onClick={() => setSection(s.id)}
          >
            <span>{s.label}</span>
            <small>{s.hint}</small>
          </button>
        ))}
      </nav>
      <div className="settings-main">
        <main className="settings-content" data-testid={`settings-section-${section}`}>
          {section === "general" && <GeneralSection />}
          {section === "terminal" && <TerminalSection />}
          {section === "accounts" && <AccountsSection />}
          {section === "notifications" && <NotificationsSection />}
          {section === "keyboard" && <KeyboardSection />}
          {section === "wsl" && <WslSection />}
          {section === "about" && <AboutSection />}
        </main>
        <footer className="settings-footer">
          <SaveStatus />
          {showSource && configPath && <span className="settings-source" title={configPath}>Source: cmux.json · {configPath}</span>}
        </footer>
      </div>
    </div>
  );
}

function Row({ label, hint, note, children }: { label: string; hint?: string; note?: string; children: ReactNode }): ReactElement {
  return (
    <div className="settings-row" role="group" aria-label={label}>
      <div className="settings-row-label">
        <div className="settings-row-title">{label}</div>
        {hint && <div className="settings-row-hint">{hint}</div>}
        {note && <div className="settings-row-note" data-testid="settings-not-wired">{note}</div>}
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
      <Row label="ย้ายงานไปบัญชีที่ limit ยังเหลือ" hint="เมื่อบัญชี Claude ของช่องไหน limit หมด แอปย้ายแชตไปทำต่อบนบัญชีที่ยังมี limit ในช่องเดิมเอง ถ้าทุกบัญชีหมด จะรอแล้วทำต่อเมื่อรีเซ็ต">
        <input
          type="checkbox"
          data-testid="auto-failover"
          checked={config.app.autoFailover}
          onChange={(e) => void writeConfig(["app", "autoFailover"], e.target.checked)}
        />
      </Row>
      <Row label="พักช่อง Claude ที่ว่างนาน (นาที)" hint="ช่องที่ไม่มีใครใช้ครบเวลานี้ แอปปิด Claude ของช่องนั้นเพื่อคืนแรม แล้วบอกในช่องว่าเป็นของ section ไหน กด Enter แชตเดิมจะกลับมา 0 = ไม่พัก ว่าง = 30 นาที">
        <NumberField label="พักช่อง Claude ที่ว่างนาน (นาที)" testId="sleep-idle-minutes" value={config.app.sleepIdleMinutes} min={0} max={1440} path={["app", "sleepIdleMinutes"]} />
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
      <Row label="Font family" hint="Try Consolas for a VS Code-style look, or type an installed font. Leave blank for default.">
        <input
          type="text"
          aria-label="Font family"
          data-testid="terminal-font-family"
          list="terminal-font-suggestions"
          defaultValue={t.fontFamily ?? ""}
          placeholder="Default"
          onBlur={(e) =>
            e.target.value.trim()
              ? void writeConfig(["terminal", "fontFamily"], e.target.value.trim())
              : void clearConfig(["terminal", "fontFamily"])
          }
        />
        <datalist id="terminal-font-suggestions">
          <option value="Consolas" />
          <option value="Cascadia Mono" />
          <option value="JetBrains Mono" />
        </datalist>
      </Row>
      <Row label="Font size" hint="Terminal font size in px (6–48; empty = default).">
        <NumberField label="Font size" testId="terminal-font-size" value={t.fontSize} min={6} max={48} path={["terminal", "fontSize"]} />
      </Row>
      <Row label="Scrollback" hint="Lines to retain (0–100,000; empty = default). Lowering this discards older lines.">
        <NumberField label="Scrollback" testId="terminal-scrollback" value={t.scrollback} min={0} max={100_000} path={["terminal", "scrollback"]} />
      </Row>
    </section>
  );
}

/** Numeric setting: blank resets to default; out-of-range input is rejected with a visible message instead of being silently dropped. */
function NumberField({ label, testId, value, min, max, path }: {
  label: string;
  testId: string;
  value: number | null | undefined;
  min: number;
  max: number;
  path: string[];
}): ReactElement {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="settings-field">
      <input
        type="number"
        aria-label={label}
        aria-invalid={problem !== null}
        min={min}
        max={max}
        data-testid={testId}
        defaultValue={value ?? ""}
        onChange={() => setProblem(null)}
        onBlur={(e) => {
          const raw = e.target.value.trim();
          if (raw === "") {
            setProblem(null);
            void clearConfig(path);
            return;
          }
          const n = Number(raw);
          if (!Number.isFinite(n) || n < min || n > max) {
            setProblem(`Enter a number from ${min} to ${max}.`);
            return;
          }
          setProblem(null);
          void writeConfig(path, n);
        }}
      />
      {problem && <span className="settings-field-error" role="alert">{problem}</span>}
    </div>
  );
}

function AccountsSection(): ReactElement {
  const [custom, setCustom] = useState(() => parseStoredProfiles(localStorage.getItem("diana.profiles.v1")));
  useEffect(() => {
    const refresh = (event: StorageEvent): void => {
      if (event.key === null || event.key === "diana.profiles.v1") setCustom(parseStoredProfiles(localStorage.getItem("diana.profiles.v1")));
    };
    window.addEventListener("storage", refresh);
    return () => window.removeEventListener("storage", refresh);
  }, []);
  const label = { claude: "Claude Code", codex: "Codex", hermes: "Hermes", qwen: "Qwen" } as const;
  const profiles = mergeProfiles(DEFAULT_PROFILES, custom);
  const separate = profiles.filter((profile) => profile.configDir !== null);
  return (
    <section>
      <h2>AI accounts</h2>
      <p className="settings-lead">
        An account here is only a name and a folder. Logins and tokens stay inside each native CLI; {PRODUCT_NAME} never stores API keys
        or passwords. Add accounts from the <strong>Accounts</strong> panel in the main window.
      </p>
      <h3>Native default</h3>
      <p className="settings-row-hint">Uses the CLI&apos;s existing login and environment. Nothing is copied or overridden.</p>
      <ul className="settings-account-list" data-testid="settings-native-accounts">
        {profiles.filter((profile) => profile.configDir === null).map((profile) => (
          <li key={profile.id}><strong>{profile.name}</strong><span>{label[profile.provider]}</span></li>
        ))}
      </ul>
      <h3>Custom profiles</h3>
      {separate.length === 0 ? (
        <p className="settings-row-hint" data-testid="settings-no-custom-accounts">No custom profiles yet. Use “Add account” in the main window&apos;s Accounts panel.</p>
      ) : (
        <ul className="settings-account-list" data-testid="settings-custom-accounts">
          {separate.map((profile) => (
            <li key={profile.id}>
              <strong>{profile.name}</strong>
              <span>{label[profile.provider]} · <code>{PROFILE_ENV[profile.provider]}</code></span>
              <code className="settings-path">{profile.configDir}</code>
            </li>
          ))}
        </ul>
      )}
      <p className="settings-row-note">Renaming or removing a profile is not available yet. Removing one would only ever forget the name; it would never delete its folder.</p>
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
      <div className="settings-about">
        <div className="settings-about-name">{PRODUCT_NAME}</div>
        <div className="settings-row-hint">{PRODUCT_TAGLINE}</div>
        <p>{PRODUCT_ATTRIBUTION}</p>
        <p>
          Upstream: <strong>cmux</strong> (manaflow-ai) and the <strong>cmux-win</strong> Windows port. Third-party credits are listed in
          THIRD_PARTY_NOTICES.md in the source repository.
        </p>
        <p>License: {PRODUCT_LICENSE} (retained from upstream).</p>
      </div>
      <Row label="Version">
        <span data-testid="about-version">{PRODUCT_NAME} {PRODUCT_VERSION} (cmux-win)</span>
      </Row>
      <Row label="Command line" hint="The CLI keeps its name for compatibility.">
        <code className="settings-path">{PRODUCT_CLI}</code>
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
