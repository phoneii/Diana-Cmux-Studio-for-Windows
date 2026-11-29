/**
 * Minimal native application menu.
 *
 * The window is frameless with `autoHideMenuBar`, so this menu is not the
 * primary UI — but the standard Edit/View roles must exist so Windows
 * accelerators (Ctrl+C/V/X, Ctrl+A, zoom, reload, devtools, fullscreen) and
 * the OS Edit shortcuts work. App-level items (Settings, New Workspace, Quit)
 * carry accelerators from the keybindings catalog.
 */
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from "electron";

export interface AppMenuActions {
  openSettings(): void;
  newWorkspace(): void;
  quit(): void;
}

export function buildAppMenu(_win: BrowserWindow, actions: AppMenuActions): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "cmux Studio",
      submenu: [
        { label: "Settings…", accelerator: "Ctrl+,", click: () => actions.openSettings() },
        { type: "separator" },
        { label: "New Workspace", accelerator: "Ctrl+N", click: () => actions.newWorkspace() },
        { type: "separator" },
        { label: "Quit cmux Studio", accelerator: "Ctrl+Shift+Q", click: () => actions.quit() },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "close" }],
    },
  ];
  return Menu.buildFromTemplate(template);
}

/** Installs the app menu (application-wide on Windows/Linux). */
export function installAppMenu(win: BrowserWindow, actions: AppMenuActions): void {
  try {
    Menu.setApplicationMenu(buildAppMenu(win, actions));
    console.log("[cmux-win] app menu installed");
  } catch (error) {
    console.log(`[cmux-win] app menu unavailable: ${error instanceof Error ? error.message : String(error)}`);
  }
}
