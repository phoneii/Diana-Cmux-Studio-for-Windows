import { useEffect, useRef, useState } from "react";
import { useDianaStore } from "./diana-state";
import { useWorkspaceStore } from "./store/workspaceStore";
import { startAgent } from "./agent-launch";
import { PROFILE_ENV } from "./account-form";
import { PROVIDER_LABEL, isNativeDefault } from "./AccountsPanel";

/** Select value: pick the Claude account by limits when the owner presses start (owner 2026-12-09). */
const AUTO = "auto";

export function AgentLauncher({ surfaceId, onClose }: { surfaceId?: string; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelled = useRef(false);
  const profiles = useDianaStore((s) => s.profiles);
  const context = useDianaStore((s) => s.context);
  const selected = surfaceId ? useWorkspaceStore.getState().surfaces[surfaceId]?.diana?.profileId : null;
  const hasClaude = profiles.some((item) => item.provider === "claude");
  const [profileId, setProfileId] = useState(selected ?? (hasClaude ? AUTO : profiles[0]?.id ?? ""));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { cancelled.current = false; dialog.current?.showModal(); return () => { cancelled.current = true; }; }, []);
  const close = () => { cancelled.current = true; onClose(); };
  const profile = profiles.find((item) => item.id === profileId);
  const auto = profileId === AUTO;
  const missingTool = auto ? context?.tools.claude === false : profile ? context?.tools[profile.provider] === false : false;

  async function launch() {
    if (!profile && !auto) return;
    setError(null);
    setBusy(true);
    try {
      const chosen = auto ? await window.cwinmux.pickDianaAccount() : profile;
      if (!chosen) throw new Error("ยังไม่มีบัญชี Claude เพิ่มบัญชีก่อน");
      let target = surfaceId;
      if (!target) {
        const store = useWorkspaceStore.getState();
        const workspace = store.workspaces.find((item) => item.id === store.activeWorkspaceId);
        const cwd = workspace ? store.surfaces[workspace.focusedSurfaceId]?.cwd : null;
        target = store.splitSurface("horizontal", { ...(cwd ? { cwd } : {}), profile: chosen,
          diana: { label: chosen.name, provider: chosen.provider, role: "Native CLI", profileId: chosen.id } }) ?? undefined;
        const deadline = Date.now() + 10_000;
        while (target && !useWorkspaceStore.getState().surfaces[target]?.pid && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      if (!target) throw new Error("เปิด terminal ไม่สำเร็จ ลองอีกครั้ง");
      if (cancelled.current) {
        if (!surfaceId) useWorkspaceStore.getState().closeSurface(target);
        return;
      }
      startAgent(target, chosen);
      onClose();
    } catch (failure) {
      if (cancelled.current) return;
      setError(failure instanceof Error ? failure.message : "เริ่ม agent ไม่สำเร็จ");
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="diana-dialog" aria-labelledby="launch-title" aria-describedby="launch-lead" onCancel={close} onClose={close}>
      <h2 id="launch-title">เริ่ม Native agent</h2>
      <p id="launch-lead" className="dialog-lead">{surfaceId ? "เปิด CLI จริงใน terminal ช่องนี้" : "เพิ่มช่อง terminal ใหม่ข้างช่องที่เลือก แล้วเปิด CLI จริง"} — ยังไม่เริ่มจนกว่าคุณจะกดปุ่มด้านล่าง</p>
      {profiles.length === 0 ? (
        <p className="dialog-empty">ยังไม่มีบัญชี <button type="button" className="inline-link" onClick={() => { close(); useDianaStore.getState().setDialog("accounts"); }}>เพิ่มบัญชี</button></p>
      ) : <>
        <label htmlFor="agent-profile">บัญชี / Profile</label>
        <select id="agent-profile" value={profileId} disabled={busy} onChange={(event) => { setProfileId(event.target.value); setError(null); }}>
          {(["claude", "codex", "hermes"] as const).map((provider) => {
            const group = profiles.filter((item) => item.provider === provider);
            return group.length === 0 ? null : <optgroup key={provider} label={PROVIDER_LABEL[provider]}>
              {provider === "claude" && <option value={AUTO}>อัตโนมัติ — เลือกบัญชี Claude ตาม limit</option>}
              {group.map((item) => <option key={item.id} value={item.id}>{item.name} — {item.provider}{item.configDir ? " · custom profile" : " · native default"}</option>)}
            </optgroup>;
          })}
        </select>
        {auto && <dl className="launch-summary tone-claude">
          <dt>CLI</dt><dd className="provider-text">{PROVIDER_LABEL.claude}</dd>
          <dt>บัญชี</dt><dd>เลือกตอนกดเริ่ม: บัญชีที่ยังไม่ชน limit และรอบสัปดาห์จะรีเซ็ตก่อน (แบบเดียวกับ delegate)</dd>
        </dl>}
        {profile && <dl className={`launch-summary tone-${profile.provider}`}>
          <dt>CLI</dt><dd className="provider-text">{PROVIDER_LABEL[profile.provider]}</dd>
          <dt>บัญชี</dt><dd>{isNativeDefault(profile) ? "Native default — ใช้ login เดิมของ CLI ไม่ตั้งค่า environment เพิ่ม" : <>Custom profile — ตั้ง <code>{PROFILE_ENV[profile.provider]}</code> เฉพาะช่องนี้<br /><span className="profile-path">{profile.configDir}</span></>}</dd>
        </dl>}
        {missingTool && <p className="dialog-warn" role="status">ไม่พบ {PROVIDER_LABEL[profile?.provider ?? "claude"]} CLI ใน PATH — ถ้ากดเริ่ม shell จะแจ้ง command not found</p>}
      </>}
      <p className="dialog-hint">คำถาม trust / login / update จะแสดงใน terminal จริง และรอให้คุณตอบเอง แอปจะไม่ส่งโจทย์หรือกดยอมรับแทนคุณ ถ้าพื้นที่อ่านไม่พอให้กดขยายช่อง</p>
      <div className="dialog-feedback" aria-live="polite">{error && <p role="alert" className="dialog-error">{error} — กด “เริ่ม agent” เพื่อลองใหม่ หรือยกเลิก</p>}</div>
      <div className="dialog-actions"><button type="button" onClick={close}>ยกเลิก</button><button type="button" className="toolbar-primary" disabled={busy || (!profile && !auto)} onClick={() => void launch()}>{busy ? "กำลังเปิด terminal…" : "เริ่ม agent"}</button></div>
    </dialog>
  );
}
