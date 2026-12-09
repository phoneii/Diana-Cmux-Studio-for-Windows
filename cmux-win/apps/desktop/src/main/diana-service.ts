import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage } from "electron";
import { homedir } from "node:os";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { validateProfile } from "./diana-profile";
import { saveAccountProfiles } from "./account-registry";
import { delimiter, join } from "node:path";
import { Channels } from "../shared/ipc";
import { disposeDianaUsage, readDianaUsage } from "./diana-usage";
import { claudeProfiles, pickClaudeAccount } from "./agents/delegate";
import type { DianaContext } from "../shared/diana";
import type { ClipboardPaste } from "../shared/ipc";

function registeredProfiles(): NonNullable<DianaContext["profiles"]> {
  const path = join(app.getPath("userData"), "accounts.json");
  if (!existsSync(path)) return [];
  try {
    const values: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (!Array.isArray(values)) return [];
    return values.flatMap((value) => { try { return [validateProfile(value)]; } catch { return []; } });
  } catch { return []; }
}

export function registerDianaIpc(): void {
  app.once("will-quit", disposeDianaUsage);
  ipcMain.handle(Channels.dianaReadClipboard, (): ClipboardPaste => readClipboardForPaste());
  ipcMain.handle(Channels.dianaSaveImage, (_event, bytes: unknown, mime: unknown): string => {
    if (!(bytes instanceof Uint8Array) || typeof mime !== "string") throw new Error("Bad image");
    return savePastedImage(bytes, mime);
  });
  ipcMain.handle(Channels.dianaImageThumb, (_event, path: unknown): string | null => imageThumb(path));
  ipcMain.handle(Channels.dianaUsage, (_event, profile: unknown) => readDianaUsage(profile));
  ipcMain.handle(Channels.dianaPickAccount, async () =>
    (await pickClaudeAccount(claudeProfiles(join(app.getPath("userData"), "accounts.json")), readDianaUsage))?.profile ?? null);
  ipcMain.handle(Channels.dianaSaveProfiles, (_event, values: unknown) => saveAccountProfiles(join(app.getPath("userData"), "accounts.json"), values));
  ipcMain.handle(Channels.dianaContext, (): DianaContext => ({
    profiles: registeredProfiles(),
    cwd: process.cwd(),
    home: homedir(),
    defaultDirs: {
      claude: process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
      codex: process.env.CODEX_HOME || join(homedir(), ".codex"),
      hermes: process.env.HERMES_HOME || join(homedir(), ".hermes"),
      qwen: process.env.QWEN_CODE_HOME || join(homedir(), ".qwen"),
    },
    nativeOverrides: {
      claude: process.env.CLAUDE_CONFIG_DIR ?? null,
      codex: process.env.CODEX_HOME ?? null,
      hermes: process.env.HERMES_HOME ?? null,
      qwen: process.env.QWEN_CODE_HOME ?? null,
    },
    tools: {
      claude: hasCommand("claude"),
      codex: hasCommand("codex"),
      hermes: hasCommand("hermes"),
      qwen: hasCommand("qwen"),
    },
  }));
  ipcMain.handle(Channels.dianaPickDirectory, async (event) => {
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent) return null;
    const result = await dialog.showOpenDialog(parent, {
      title: "Choose a project or account directory",
      properties: ["openDirectory"],
    });
    return result.canceled ? null : result.filePaths[0] ?? null;
  });
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
};
const MAX_IMAGE_BYTES = 30 * 1024 * 1024;

/** Write pasted/dropped image bytes to %APPDATA%\DIANA\images and return the path. */
function savePastedImage(bytes: Uint8Array, mime: string): string {
  if (bytes.byteLength === 0) throw new Error("No image data");
  if (bytes.byteLength > MAX_IMAGE_BYTES) throw new Error("Image is larger than 30 MB");
  const extension = IMAGE_EXTENSIONS[mime];
  if (!extension) throw new Error(`Unsupported image type: ${String(mime)}`);
  // Kept under userData (not %TEMP%) so the image tray's pictures survive cleanup.
  const directory = join(app.getPath("userData"), "images");
  mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const path = join(directory, `paste-${stamp}-${Math.random().toString(36).slice(2, 6)}.${extension}`);
  writeFileSync(path, bytes);
  return path;
}

/** A small preview of an image file for the image tray, or null if it is not an image. */
export function imageThumb(path: unknown): string | null {
  if (typeof path !== "string" || !/\.(png|jpe?g|gif|webp|bmp)$/i.test(path) || !existsSync(path)) return null;
  const image = nativeImage.createFromPath(path);
  if (image.isEmpty()) return null;
  const { width } = image.getSize();
  return (width > 240 ? image.resize({ width: 240 }) : image).toDataURL();
}

/** Explorer "Copy" of files puts NUL-separated UTF-16 paths in FileNameW. */
export function parseFileNameW(buffer: Buffer): string[] {
  return buffer.toString("utf16le").split("\0").map((part) => part.trim()).filter(Boolean);
}

/** Terminal paste source of truth: text first, then copied files, then an image. */
function readClipboardForPaste(): ClipboardPaste {
  const text = clipboard.readText();
  if (text) return { kind: "text", text };
  if (process.platform === "win32") {
    try {
      const paths = parseFileNameW(clipboard.readBuffer("FileNameW"));
      if (paths.length > 0) return { kind: "paths", paths };
    } catch { /* no file list on the clipboard */ }
  }
  const image = clipboard.readImage();
  if (!image.isEmpty()) return { kind: "paths", paths: [savePastedImage(new Uint8Array(image.toPNG()), "image/png")] };
  return { kind: "none" };
}

function hasCommand(name: string): boolean {
  return (process.env.PATH ?? "").split(delimiter).some((directory) =>
    [".exe", ".cmd", ""].some((extension) => existsSync(join(directory, name + extension))));
}
