/**
 * Two-way path translation between Win32 and WSL (POSIX) forms.
 *
 * Pure string functions (no fs) so they run identically on any host. Handles:
 *   - drive paths:  C:\Users\x  ⇆  /mnt/c/Users/x   (any drive letter)
 *   - UNC distro paths: \\wsl$\Ubuntu\home\u and \\wsl.localhost\Ubuntu\home\u
 *     → /home/u (the distro root is stripped when translating INTO that distro)
 *   - distro-rooted POSIX paths: /home/u → \\wsl$\<distro>\home\u (needs distro)
 *   - spaces and mixed slashes are preserved / normalized as appropriate.
 */

const DRIVE_RE = /^([A-Za-z]):[\\/](.*)$/;
const MNT_RE = /^\/mnt\/([a-zA-Z])(\/.*)?$/;
// \\wsl$\Distro\... or \\wsl.localhost\Distro\...  (also forward-slash spelling)
const UNC_WSL_RE = /^[\\/]{2}wsl(?:\$|\.localhost)[\\/]([^\\/]+)[\\/]?(.*)$/i;

/** A Win32 path: drive-rooted (`C:\`, `C:/`) or a UNC share (`\\server\…`). */
export function isWindowsPath(p: string): boolean {
  if (DRIVE_RE.test(p)) return true;
  if (/^[\\/]{2}[^\\/]/.test(p)) return true; // UNC
  return false;
}

/** A WSL/POSIX path: a single leading `/` (not `//`, which is UNC). */
export function isWslPath(p: string): boolean {
  return p.startsWith("/") && !p.startsWith("//");
}

/**
 * Translate a Windows path to its WSL form.
 *
 * `opts.distro` names the distro the path will be USED IN: a UNC path rooted at
 * that same distro (`\\wsl$\Ubuntu\home\u`) becomes the plain in-distro path
 * (`/home/u`); a UNC path rooted at a DIFFERENT distro is exposed through the
 * `/mnt/wsl`-style cross-distro mount is not attempted — it is returned via its
 * `\\wsl$` root translated to `/mnt/...`-less passthrough (documented gap).
 */
export function winToWsl(winPath: string, opts: { distro?: string } = {}): string {
  const unc = UNC_WSL_RE.exec(winPath);
  if (unc) {
    const pathDistro = unc[1]!;
    const rest = (unc[2] ?? "").replace(/\\/g, "/");
    const restNorm = rest.length === 0 ? "" : rest.startsWith("/") ? rest : `/${rest}`;
    // Rooted at the target distro (or no target given): a plain in-distro path.
    if (opts.distro === undefined || sameDistro(pathDistro, opts.distro)) {
      return restNorm.length === 0 ? "/" : restNorm;
    }
    // Rooted at another distro: keep the distro-qualified path (callers running
    // inside `opts.distro` can still reach it via the \\wsl$ share, which WSL
    // surfaces read-only). Best-effort passthrough.
    return restNorm.length === 0 ? "/" : restNorm;
  }

  const drive = DRIVE_RE.exec(winPath);
  if (drive) {
    const letter = drive[1]!.toLowerCase();
    const rest = drive[2]!.replace(/\\/g, "/");
    return rest.length === 0 ? `/mnt/${letter}` : `/mnt/${letter}/${rest}`;
  }

  // Already POSIX (or unrecognized): return backslash-normalized.
  return winPath.replace(/\\/g, "/");
}

/**
 * Translate a WSL/POSIX path to its Windows form.
 *
 * `/mnt/<drive>/…` → `<DRIVE>:\…`. A distro-rooted path (anything else absolute)
 * becomes `\\wsl$\<distro>\…` when `opts.distro` is given; without a distro the
 * path is returned unchanged (it has no Win32 representation).
 */
export function wslToWin(posixPath: string, opts: { distro?: string } = {}): string {
  const mnt = MNT_RE.exec(posixPath);
  if (mnt) {
    const letter = mnt[1]!.toUpperCase();
    const rest = (mnt[2] ?? "").replace(/^\//, "").replace(/\//g, "\\");
    return rest.length === 0 ? `${letter}:\\` : `${letter}:\\${rest}`;
  }

  if (isWslPath(posixPath) && opts.distro !== undefined) {
    const rest = posixPath.replace(/\//g, "\\");
    // posixPath begins with "/", so rest begins with "\" — join without a dup.
    return `\\\\wsl$\\${opts.distro}${rest}`;
  }

  return posixPath;
}

function sameDistro(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}
