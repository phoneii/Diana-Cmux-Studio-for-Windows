import { useEffect, useRef, useState } from "react";
import { createReferenceWorkspace, useDianaStore } from "./diana-state";
import { PROFILE_ENV, validateAccountDraft } from "./account-form";
import { PROVIDER_LABEL, isNativeDefault } from "./AccountsPanel";
import { CheckIcon, CloseIcon } from "./icons";
import type { DianaProvider } from "../shared/diana";

export function DianaDialogs() {
  const selected = useDianaStore((s) => s.dialog);
  return selected ? <WorkspaceDialog key={selected} mode={selected} /> : null;
}

const PROVIDERS: DianaProvider[] = ["claude", "codex", "hermes"];

function WorkspaceDialog({ mode }: { mode: "project" | "accounts" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const context = useDianaStore((s) => s.context);
  const profiles = useDianaStore((s) => s.profiles);
  const [name, setName] = useState("");
  const [directory, setDirectory] = useState(mode === "project" ? context?.cwd ?? "" : "");
  const [provider, setProvider] = useState<DianaProvider>("claude");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => useDianaStore.getState().setDialog(null);
  useEffect(() => { dialog.current?.showModal(); }, []);

  async function browse() {
    try { const selected = await window.cwinmux.pickDirectory(); if (selected) { setDirectory(selected); setError(null); } }
    catch { setError("เปิดหน้าต่างเลือกโฟลเดอร์ไม่สำเร็จ ลองอีกครั้ง"); }
  }
  async function save() {
    setSuccess(null);
    const trimmedName = name.trim();
    const trimmedDirectory = directory.trim();
    if (mode === "project") {
      if (!trimmedName) { setError("กรุณาตั้งชื่อก่อน"); return; }
      if (!trimmedDirectory) { setError("เลือกโฟลเดอร์ก่อน"); return; }
    } else {
      const problem = validateAccountDraft({ name, provider, directory }, profiles);
      if (problem) { setError(problem); return; }
    }
    setBusy(true);
    try {
      const result = await window.cwinmux.readDir(trimmedDirectory);
      if (result.error) { setError("เปิดโฟลเดอร์นี้ไม่ได้ ตรวจ path หรือเลือกโฟลเดอร์ใหม่"); return; }
      if (mode === "project") {
        createReferenceWorkspace(trimmedDirectory, trimmedName);
        close();
        return;
      }
      await useDianaStore.getState().addProfile({ id: crypto.randomUUID(), name: trimmedName, provider, configDir: trimmedDirectory });
      setSuccess(`เพิ่ม “${trimmedName}” (${PROVIDER_LABEL[provider]}) แล้ว — เลือกได้ใน Add agent หรือปุ่ม เริ่ม ของแต่ละช่อง`);
      setError(null); setName(""); setDirectory("");
    } catch { setError("บันทึกไม่สำเร็จ ตรวจโฟลเดอร์แล้วลองอีกครั้ง"); }
    finally { setBusy(false); }
  }
  const isProject = mode === "project";
  const detected = context?.defaultDirs[provider];
  return (
    <dialog ref={dialog} className="diana-dialog" aria-labelledby="workspace-dialog-title" onCancel={close} onClose={close}>
      <header className="dialog-header">
        <h2 id="workspace-dialog-title">{isProject ? "เพิ่มโปรเจกต์" : "AI accounts"}</h2>
        <button type="button" className="dialog-x" aria-label="Close dialog" title="Close" onClick={close}><CloseIcon /></button>
      </header>
      {!isProject && <>
        <p className="dialog-lead">แต่ละช่องเปิด CLI จริง ระบบจดเฉพาะ <em>ชื่อ + โฟลเดอร์</em> ไม่เก็บ token หรือ API key และไม่มีหน้า login ในแอปนี้ — login ทำใน CLI เอง</p>
        <ul className="profile-list" aria-label="Accounts">{profiles.map((profile) => <li key={profile.id}>
          <div><strong className={`provider-text tone-${profile.provider}`}>{profile.name}</strong>
            <span className={isNativeDefault(profile) ? "account-badge" : "account-badge custom"}>{isNativeDefault(profile) ? "Native default" : "Custom profile"}</span>
            <span className="profile-provider">{PROVIDER_LABEL[profile.provider]}</span></div>
          <span className="profile-path">{profile.configDir ?? (context?.defaultDirs[profile.provider] ? `ใช้บัญชีที่ CLI login ไว้ · ${context.defaultDirs[profile.provider]}` : "ใช้บัญชีที่ CLI login ไว้แล้ว — ไม่ต้องคัดลอกอะไร")}</span>
        </li>)}</ul>
        <h3 className="dialog-subhead">เพิ่ม custom profile</h3>
        <p className="dialog-hint">ใช้เมื่อต้องการอีกบัญชี: เลือกโฟลเดอร์ (เปล่าได้) ที่ CLI จะใช้เก็บข้อมูลของบัญชีนั้น แล้วเริ่ม agent ด้วยบัญชีนี้และ login ภายใน terminal เอง บัญชี Native default ไม่ถูกแตะ</p>
        <label htmlFor="profile-provider">Provider</label>
        <select id="profile-provider" value={provider} onChange={(event) => { setProvider(event.target.value as DianaProvider); setError(null); }}>
          {PROVIDERS.map((item) => <option key={item} value={item}>{PROVIDER_LABEL[item]}</option>)}
        </select>
      </>}
      <label htmlFor="project-name">{isProject ? "ชื่อโปรเจกต์" : "ชื่อบัญชี"}</label>
      <input id="project-name" aria-label={isProject ? "Project name" : "Account name"} value={name} maxLength={100} autoComplete="off" onChange={(event) => { setName(event.target.value); setError(null); }} placeholder={isProject ? "เช่น PO Approval" : "เช่น Claude B"} />
      <label htmlFor="project-directory">{isProject ? "โฟลเดอร์โปรเจกต์" : `โฟลเดอร์ profile (${PROFILE_ENV[provider]})`}</label>
      <div className="directory-field"><input id="project-directory" aria-label={isProject ? "Project directory" : "Profile directory"} value={directory} autoComplete="off" spellCheck={false} onChange={(event) => { setDirectory(event.target.value); setError(null); }} placeholder={isProject ? undefined : "C:\\Accounts\\Claude B"} /><button type="button" onClick={() => void browse()}>เลือก…</button></div>
      <p className="dialog-hint">{isProject
        ? "สร้าง 4 ช่องไว้ให้ กดเริ่ม agent เอง ปิด workspace แล้วไฟล์โปรเจกต์ยังอยู่"
        : `โฟลเดอร์ต้องมีอยู่แล้ว แอปจะตั้ง ${PROFILE_ENV[provider]} เฉพาะ terminal ที่เลือกบัญชีนี้ ตัวแอปเองไม่ลบหรือแก้ไฟล์ในโฟลเดอร์นั้น${detected ? ` · ค่าเริ่มต้นของ CLI: ${detected}` : ""}`}</p>
      <div className="dialog-feedback" aria-live="polite">
        {error && <p className="dialog-error" role="alert">{error}</p>}
        {success && <p className="dialog-success" role="status"><CheckIcon /> {success}</p>}
      </div>
      <div className="dialog-actions">
        <button type="button" onClick={close}>{isProject ? "ยกเลิก" : "ปิด"}</button>
        <button type="button" className="toolbar-primary" disabled={busy} aria-label={isProject ? "Create project" : "Save account profile"} onClick={() => void save()}>{busy ? "กำลังตรวจโฟลเดอร์…" : isProject ? "สร้างโปรเจกต์" : "เพิ่มบัญชี"}</button>
      </div>
    </dialog>
  );
}
