/**
 * Terminal paste + file drop, VS Code-style, so images reach AI CLIs easily.
 *
 * Agent CLIs such as Claude Code attach an image when its file path is pasted
 * into the prompt. One paste path serves every entrypoint (Ctrl+V,
 * Ctrl+Shift+V, the Edit menu / context paste event, and drag-and-drop):
 *   - clipboard text pastes as text (bracketed paste via xterm),
 *   - files copied in Explorer paste their paths,
 *   - a screenshot/image is saved to %APPDATA%/DIANA/images and its path pasted.
 */
import type { Terminal } from "@xterm/xterm";
import type { ClipboardPaste } from "../shared/ipc";
import { useWorkspaceStore } from "./store/workspaceStore";
import { useImageTray } from "./image-tray";
import { paneName } from "./pane-name";

function paneTitle(surfaceId: string): string {
  const s = useWorkspaceStore.getState().surfaces[surfaceId];
  return paneName({ name: s?.name ?? null, title: s?.title ?? null, label: s?.diana?.label ?? null, agentName: null, role: s?.diana?.role ?? null }).title;
}

/** Render a Windows path the way the surface's shell expects it. */
export function formatPathForShell(path: string, shell: string | undefined): string {
  const drive = /^([A-Za-z]):[\\/](.*)$/.exec(path);
  if (drive?.[1] !== undefined && drive[2] !== undefined && (shell === "wsl" || shell === "git-bash" || shell === "posix")) {
    const rest = drive[2].replace(/\\/g, "/");
    const posix = `${shell === "wsl" ? "/mnt/" : "/"}${drive[1].toLowerCase()}/${rest}`;
    return /[\s'"()&;$`]/.test(posix) ? `'${posix.replace(/'/g, "'\\''")}'` : posix;
  }
  return /[\s'()&;$`]/.test(path) ? `"${path}"` : path;
}

/** The text a paste result should insert into the terminal ("" = nothing). */
export function pasteText(result: ClipboardPaste, shell: string | undefined): string {
  if (result.kind === "text") return result.text;
  if (result.kind === "paths") {
    const joined = result.paths.filter(Boolean).map((p) => formatPathForShell(p, shell)).join(" ");
    return joined ? `${joined} ` : "";
  }
  return "";
}

/**
 * Ctrl+V / Ctrl+Shift+V (Windows Terminal + VS Code paste chords). Match the
 * physical key too: with the Thai layout on, Ctrl+V reports key "อ" (2026-12-02).
 */
export function isPasteChord(ev: KeyboardEvent): boolean {
  return ev.ctrlKey && !ev.altKey && !ev.metaKey && (ev.code === "KeyV" || ev.key === "v" || ev.key === "V");
}

function insert(term: Terminal, surfaceId: string, result: ClipboardPaste): void {
  // Pictures pasted or dropped into a pane are listed on that pane's header.
  if (result.kind === "paths") useImageTray.getState().add(surfaceId, result.paths);
  const text = pasteText(result, useWorkspaceStore.getState().surfaces[surfaceId]?.shell);
  if (text) term.paste(text);
}

function reportError(term: Terminal, err: unknown): void {
  term.write(`\r\n\x1b[31m[paste failed: ${err instanceof Error ? err.message : String(err)}]\x1b[0m\r\n`);
}

/** Paste from the OS clipboard (keyboard chord entrypoint). */
export function pasteFromClipboard(term: Terminal, surfaceId: string): void {
  void window.cwinmux
    .readClipboard()
    .then((result) => insert(term, surfaceId, result))
    .catch((err: unknown) => reportError(term, err));
}

/** Disk paths for dropped files; a picture dragged from a browser is saved first. */
export async function dropPaths(files: readonly File[]): Promise<string[]> {
  const out: string[] = [];
  for (const file of files) {
    const path = window.cwinmux.pathForFile(file);
    if (path) out.push(path);
    else if (file.type.startsWith("image/")) out.push(await window.cwinmux.saveImage(new Uint8Array(await file.arrayBuffer()), file.type));
  }
  return out;
}

/** Wire paste-event and drop handling onto a terminal host element. */
export function installImageInput(hostEl: HTMLElement, term: Terminal, surfaceId: string): () => void {
  // Menu / context paste fires a DOM paste event; route images and copied files
  // through the same main-side clipboard read. Plain text stays with xterm.
  const onPaste = (event: ClipboardEvent): void => {
    const data = event.clipboardData;
    if (!data || data.getData("text/plain")) return;
    if (!Array.from(data.items).some((item) => item.kind === "file")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    pasteFromClipboard(term, surfaceId);
  };

  // Dragging files over a pane shows what a drop does (owner 2026-11-29: drop
  // pictures straight on a terminal, and make it obvious). Child elements
  // (xterm canvas) fire their own enter/leave, so count depth to avoid flicker.
  let depth = 0;
  let hint: HTMLDivElement | null = null;
  const showHint = (): void => {
    hostEl.classList.add("drop-target");
    if (hint) return;
    hint = document.createElement("div");
    hint.className = "terminal-drop-hint";
    const strong = document.createElement("strong");
    strong.textContent = `ปล่อยรูปลงช่อง “${paneTitle(surfaceId)}”`;
    const span = document.createElement("span");
    span.textContent = "path ของรูปจะใส่ในช่องนี้ แล้วกด Enter เพื่อส่งให้ AI · ดูรูปของช่องนี้ได้ที่ปุ่มรูปบนหัวช่อง";
    hint.append(strong, span);
    hostEl.appendChild(hint);
  };
  const hideHint = (): void => {
    depth = 0;
    hostEl.classList.remove("drop-target");
    hint?.remove();
    hint = null;
  };
  const isFileDrag = (event: DragEvent): boolean => Boolean(event.dataTransfer?.types.includes("Files"));
  const onDragEnter = (event: DragEvent): void => {
    if (!isFileDrag(event)) return;
    depth += 1;
    showHint();
  };
  const onDragOver = (event: DragEvent): void => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer!.dropEffect = "copy";
    showHint();
  };
  const onDragLeave = (event: DragEvent): void => {
    if (!isFileDrag(event)) return;
    depth -= 1;
    if (depth <= 0) hideHint();
  };
  const onDrop = (event: DragEvent): void => {
    hideHint();
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    void dropPaths(files).then((paths) => {
      insert(term, surfaceId, { kind: "paths", paths });
      term.focus();
    }).catch((err: unknown) => reportError(term, err));
  };

  hostEl.addEventListener("paste", onPaste, true); // capture: before xterm's textarea
  hostEl.addEventListener("dragenter", onDragEnter);
  hostEl.addEventListener("dragover", onDragOver);
  hostEl.addEventListener("dragleave", onDragLeave);
  hostEl.addEventListener("drop", onDrop);
  return () => {
    hostEl.removeEventListener("paste", onPaste, true);
    hostEl.removeEventListener("dragenter", onDragEnter);
    hostEl.removeEventListener("dragover", onDragOver);
    hostEl.removeEventListener("dragleave", onDragLeave);
    hostEl.removeEventListener("drop", onDrop);
  };
}
