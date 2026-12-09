import { useCallback, useEffect, useRef, useState } from "react";
import { useDianaStore } from "./diana-state";
import { RefreshIcon, UserPlusIcon } from "./icons";
import type { DianaProfile, DianaUsage } from "../shared/diana";

export const PROVIDER_LABEL: Record<DianaProfile["provider"], string> = { claude: "Claude Code", codex: "Codex", hermes: "Hermes", qwen: "Qwen" };

const resetDay = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short" });
const resetClock = new Intl.DateTimeFormat("th-TH", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const resetFull = new Intl.DateTimeFormat("th-TH", { dateStyle: "short", timeStyle: "short" });

export function isNativeDefault(profile: DianaProfile): boolean {
  return profile.configDir === null;
}

export function AccountsPanel({ height = null }: { height?: number | null }) {
  const profiles = useDianaStore((s) => s.profiles);
  const [usage, setUsage] = useState<Record<string, DianaUsage>>({});
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);
  const requestVersion = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++requestVersion.current;
    setLoading(true);
    const entries = await Promise.all(profiles.filter((profile) => profile.provider !== "hermes").map(async (profile) => {
      try { return await window.cwinmux.getDianaUsage(profile); }
      catch { return { profileId: profile.id, status: "error" as const, source: "Native CLI", message: "อ่าน limit ไม่สำเร็จ กดรีเฟรชเพื่อลองใหม่", checkedAt: Date.now(), windows: [] }; }
    }));
    if (alive.current && version === requestVersion.current) {
      setUsage(Object.fromEntries(entries.map((entry) => [entry.profileId, entry])));
      setLoading(false);
    }
  }, [profiles]);
  useEffect(() => {
    alive.current = true;
    const onFocus = () => { void refresh(); };
    const timer = window.setInterval(onFocus, 60_000);
    void refresh();
    window.addEventListener("focus", onFocus);
    return () => { alive.current = false; window.clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [refresh]);

  const shown = profiles.filter((profile) => profile.provider !== "hermes").sort((a, b) => a.provider.localeCompare(b.provider));
  return (
    <section className="diana-accounts" aria-label="Accounts & limits" aria-busy={loading} style={height ? { height, maxHeight: "none" } : undefined}>
      <div className="diana-sidebar-heading"><span>Accounts <small>/ limits</small></span><div>
        <button type="button" aria-label="Refresh usage limits" title="Refresh usage limits (read-only, no model call)" disabled={loading} onClick={() => void refresh()}><RefreshIcon /></button>
        <button type="button" aria-label="Manage accounts" title="Add or review accounts" onClick={() => useDianaStore.getState().setDialog("accounts")}><UserPlusIcon /></button>
      </div></div>
      <div className="accounts-scroll">
        {shown.length === 0 && <p className="sidebar-empty">ยังไม่มีบัญชี — เพิ่มบัญชีเพื่อเริ่ม agent</p>}
        {shown.map((profile) => <AccountUsage key={profile.id} profile={profile} usage={usage[profile.id]} loading={loading} />)}
      </div>
      <button type="button" className="accounts-add" aria-label="Add account" onClick={() => useDianaStore.getState().setDialog("accounts")}><UserPlusIcon /> Add account</button>
    </section>
  );
}

export function AccountUsage({ profile, usage, loading }: { profile: DianaProfile; usage?: DianaUsage | undefined; loading: boolean }) {
  const missingTool = useDianaStore((s) => s.context?.tools[profile.provider] === false);
  const actual = usage?.windows ?? [];
  const primary = ["5H", "7D"].map((label) => actual.find((window) => window.label === label) ?? { label, usedPercent: null, resetsAt: null });
  const windows = [...primary, ...actual.filter((window) => window.label !== "5H" && window.label !== "7D")].map((window) => {
    const date = window.resetsAt === null ? null : new Date(window.resetsAt * 1000);
    return { ...window, reset: date && Number.isFinite(date.getTime()) ? date : null };
  });
  const native = isNativeDefault(profile);
  return (
    <div className={`diana-account-row tone-${profile.provider}`}>
      <div className="account-name" title={profile.configDir ?? "Native CLI environment — nothing is copied"}>
        <strong>{profile.name}</strong>
        <span className={native ? "account-badge" : "account-badge custom"}>{native ? "Native default" : "Custom profile"}</span>
      </div>
      <p className="usage-identity" title={profile.configDir ?? "Native CLI environment"}>
        {usage?.account ? <>{usage.account.email}{usage.account.plan ? ` · ${usage.account.plan}` : ""}</> : loading ? "กำลังยืนยันบัญชี…" : "ยังไม่ยืนยันบัญชี / ยังไม่ได้ login"}
      </p>
      {windows.map(({ label, usedPercent, reset }, index) => <div className="account-window" key={`${label}-${index}`}>
        <span>{label}</span><div className="usage-track" role={usedPercent === null ? undefined : "progressbar"} aria-label={`${profile.name} ${label} used`} aria-valuenow={usedPercent ?? undefined} aria-valuemin={0} aria-valuemax={100}>
          {usedPercent !== null && <i style={{ width: `${usedPercent}%` }} />}
        </div><span className="usage-percent" title={usedPercent === null ? "ไม่มีข้อมูลจาก CLI (ไม่ใช่ 0%)" : undefined}>{usedPercent === null ? "\u2014" : `${Math.round(usedPercent)}%`}</span>
        {reset && <time className="usage-reset" dateTime={reset.toISOString()} title={`${label} รีเซ็ต ${resetFull.format(reset)}`}>
          {resetDay.format(reset)} {resetClock.format(reset)}
        </time>}
      </div>)}
      {missingTool && <p className="usage-note usage-warn">ไม่พบ {PROVIDER_LABEL[profile.provider]} CLI ใน PATH</p>}
      {usage?.status !== "available" && <p className="usage-note" title={usage?.message}>{loading && !usage ? "กำลังอ่าน limit…" : usage?.message || "ยังไม่มีข้อมูล limit"}</p>}
      {usage && <details className="usage-details">
        <summary className="usage-source" title={usage.source} aria-label={`${profile.name} usage source and reset times`}>ตรวจ {new Date(usage.checkedAt).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })} · เวลารีเซ็ต</summary>
        <p className="usage-source" title={usage.message}>{usage.source}</p>
        {windows.map(({ label, reset }, index) => reset && <p key={`${label}-${index}`} className="usage-source">{label} รีเซ็ต {resetFull.format(reset)}</p>)}
      </details>}
    </div>
  );
}
