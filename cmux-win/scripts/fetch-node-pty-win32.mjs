#!/usr/bin/env node
/**
 * fetch-node-pty-win32.mjs
 *
 * Assembles everything an Electron win32-x64 app needs from node-pty, from a
 * Linux machine, with no wine/MSVC/Windows involved.
 *
 * KEY FINDING: node-pty@1.1.0's npm tarball already contains prebuilt,
 * ready-to-ship win32-x64 (and win32-arm64, darwin-x64, darwin-arm64)
 * binaries baked in at publish time. There is NO separate GitHub-release
 * download step - scripts/prebuild.js only checks whether a local
 * `prebuilds/<process.platform>-<process.arch>` folder exists (to decide
 * whether to skip `node-gyp rebuild`); it never fetches anything over the
 * network. So "fetching the Windows build from Linux" reduces to: download
 * the npm tarball (skip lifecycle scripts, since running them on Linux
 * triggers a doomed node-gyp rebuild because no linux-x64 prebuild is
 * bundled) and copy out prebuilds/win32-x64/**.
 *
 * This script:
 *   1. Downloads the node-pty tarball straight from the npm registry
 *      (no npm CLI, no install scripts executed).
 *   2. Extracts it (via the system `tar`, ubiquitous on Linux) and copies
 *      the full package tree into <out>/node_modules/node-pty - a
 *      drop-in replacement for what `npm install --ignore-scripts` would
 *      produce, safe to package for Windows.
 *   3. Verifies every win32-x64 runtime file is present and is genuinely a
 *      Windows x64 PE binary (MZ/PE\0\0 header, machine=0x8664), and that
 *      the three .node addons are N-API (napi_register_module_v1 export),
 *      which is what makes them ABI-stable across Electron versions.
 *   4. Optionally (--fallback) also assembles the @lydell/node-pty fork's
 *      win32-x64 prebuilds as a documented alternative acquisition path.
 *
 * Usage:
 *   node fetch-node-pty-win32.mjs [--out <dir>] [--version 1.1.0] [--fallback]
 *
 * Runtime layout produced (this is what node-pty's lib/utils.js
 * loadNativeModule() resolves at require time - see node_modules/node-pty
 * /lib/utils.js: it checks, relative to the package dir, in order:
 *   build/Release/, build/Debug/, prebuilds/<platform>-<arch>/
 * and for an Electron app that ships node-pty unmodified, the third one is
 * what gets used):
 *
 *   node_modules/node-pty/
 *     lib/*.js                              (required - main entry point)
 *     package.json                          (required - "main": "./lib/index.js")
 *     prebuilds/win32-x64/pty.node           winpty N-API addon (legacy path,
 *                                            used when useConpty=false or on
 *                                            Windows < build 18309)
 *     prebuilds/win32-x64/winpty.dll         loaded by pty.node
 *     prebuilds/win32-x64/winpty-agent.exe   spawned by winpty at runtime
 *     prebuilds/win32-x64/conpty.node        conpty N-API addon (main path,
 *                                            used whenever useConpty!==false
 *                                            and Windows build >= 18309)
 *     prebuilds/win32-x64/conpty_console_list.node
 *                                            forked by windowsPtyAgent to
 *                                            enumerate the console process
 *                                            list on kill()
 *     prebuilds/win32-x64/conpty/conpty.dll  ONLY required when the caller
 *                                            passes useConptyDll:true.
 *                                            conpty.cc's LoadConptyDll()
 *                                            resolves this path relative to
 *                                            conpty.node's own directory via
 *                                            GetModuleFileNameW, i.e. it MUST
 *                                            stay at "<conpty.node's dir>/conpty/conpty.dll".
 *     prebuilds/win32-x64/conpty/OpenConsole.exe
 *                                            The redistributable ConPTY host
 *                                            process. conpty.dll looks for it
 *                                            side-by-side with itself, so it
 *                                            MUST stay next to conpty.dll.
 *     prebuilds/win32-x64/*.pdb              Debug symbols only - NOT loaded
 *                                            at runtime, safe to delete to
 *                                            shrink the shipped app.
 *
 * For electron-builder, unpack the whole prebuilds tree from the asar so the
 * native loader (which uses fs/require, not asar-aware paths for some of
 * this) can find everything at real filesystem paths:
 *   "asarUnpack": ["node_modules/node-pty/prebuilds/**"]
 *
 * Electron-version constraints: all three .node files here export
 * napi_register_module_v1 (verified below), i.e. they are N-API addons, not
 * NODE_MODULE/V8-ABI addons. N-API is ABI-stable across Node.js/Electron
 * versions (Electron has supported N-API since Electron 4). This means a
 * single win32-x64 build works across current stable Electron releases
 * (checked: `npm view electron version` => 43.0.0 as of writing, bundling a
 * recent Node.js/V8 - well within N-API's stable ABI surface) - there is no
 * need to rebuild per Electron version the way you would for classic
 * NODE_MODULE addons built against node-gyp's Node ABI headers.
 */

import { mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, cpSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = { out: join(__dirname, 'fetch-out'), version: '1.1.0', fallback: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') args.out = argv[++i];
    else if (argv[i] === '--version') args.version = argv[++i];
    else if (argv[i] === '--fallback') args.fallback = true;
  }
  return args;
}

async function getTarballUrl(pkgName, version) {
  const url = `https://registry.npmjs.org/${pkgName}/${version}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Registry lookup failed for ${pkgName}@${version}: HTTP ${res.status}`);
  const meta = await res.json();
  return meta.dist.tarball;
}

async function downloadTarball(url, destFile) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed for ${url}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(destFile, buf);
  return destFile;
}

function extractTarball(tgzFile, destDir) {
  mkdirSync(destDir, { recursive: true });
  // System `tar` is used deliberately: npm tarballs can contain pax/GNU
  // long-name headers that a hand-rolled ustar parser would mishandle.
  // `tar` is present on effectively every Linux dev/CI box.
  // Windows' own bsdtar: Git Bash's GNU tar (often first on PATH) reads "D:\..." as a remote host.
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, ['xzf', tgzFile, '-C', destDir]);
}

const PE_MACHINE = { 0x8664: 'x64', 0xaa64: 'ARM64', 0x14c: 'x86', 0x1c0: 'ARM' };

function inspectPe(filePath) {
  const buf = readFileSync(filePath);
  const mz = buf.toString('ascii', 0, 2);
  if (mz !== 'MZ') return { ok: false, reason: 'missing MZ signature (not a PE/DOS binary)' };
  const peOff = buf.readUInt32LE(0x3c);
  const peSig = buf.toString('ascii', peOff, peOff + 4);
  if (peSig !== 'PE\0\0') return { ok: false, reason: 'missing PE\\0\\0 signature' };
  const machine = buf.readUInt16LE(peOff + 4);
  return { ok: true, machine: PE_MACHINE[machine] || `0x${machine.toString(16)}`, size: buf.length };
}

function isNapiAddon(filePath) {
  const buf = readFileSync(filePath);
  return buf.includes(Buffer.from('napi_register_module_v1', 'ascii'));
}

// Official node-pty ships both the legacy winpty path (for Windows builds
// older than 18309) and the modern conpty path. @lydell/node-pty's win32-x64
// package intentionally drops winpty by design (conpty-only, relies on
// modern Windows) - so its required-file set is a strict subset.
const WIN32_X64_REQUIRED_FILES_FULL = [
  'prebuilds/win32-x64/pty.node',
  'prebuilds/win32-x64/winpty.dll',
  'prebuilds/win32-x64/winpty-agent.exe',
  'prebuilds/win32-x64/conpty.node',
  'prebuilds/win32-x64/conpty_console_list.node',
  'prebuilds/win32-x64/conpty/conpty.dll',
  'prebuilds/win32-x64/conpty/OpenConsole.exe',
];
const WIN32_X64_REQUIRED_FILES_CONPTY_ONLY = [
  'prebuilds/win32-x64/conpty.node',
  'prebuilds/win32-x64/conpty_console_list.node',
  'prebuilds/win32-x64/conpty/conpty.dll',
  'prebuilds/win32-x64/conpty/OpenConsole.exe',
];
const NAPI_ADDON_FILES = [
  'prebuilds/win32-x64/pty.node',
  'prebuilds/win32-x64/conpty.node',
  'prebuilds/win32-x64/conpty_console_list.node',
];

function verifyWin32Package(pkgDir, label, requiredFiles = WIN32_X64_REQUIRED_FILES_FULL) {
  console.log(`\n=== Verifying ${label} at ${pkgDir} ===`);
  let allOk = true;
  for (const rel of requiredFiles) {
    const full = join(pkgDir, rel);
    if (!existsSync(full)) {
      console.log(`  MISSING: ${rel}`);
      allOk = false;
      continue;
    }
    const pe = inspectPe(full);
    if (!pe.ok) {
      console.log(`  BAD PE:  ${rel} (${pe.reason})`);
      allOk = false;
      continue;
    }
    const napiNote = NAPI_ADDON_FILES.includes(rel) ? (isNapiAddon(full) ? ', N-API' : ', NOT N-API (!)') : '';
    console.log(`  OK       ${rel}  [${pe.machine}, ${pe.size} bytes${napiNote}]`);
    if (NAPI_ADDON_FILES.includes(rel) && !isNapiAddon(full)) allOk = false;
    if (pe.machine !== 'x64') allOk = false;
  }
  console.log(allOk ? `  => ${label}: ALL REQUIRED FILES PRESENT AND VALID (win32-x64, N-API)` : `  => ${label}: INCOMPLETE / INVALID`);
  return allOk;
}

async function fetchNodePty(version, out) {
  console.log(`\n--- Primary path: official node-pty@${version} ---`);
  const tarballUrl = await getTarballUrl('node-pty', version);
  console.log(`Registry tarball: ${tarballUrl}`);
  const tmp = join(out, '.tmp-node-pty');
  rmSync(tmp, { recursive: true, force: true });
  const tgz = join(out, `node-pty-${version}.tgz`);
  await downloadTarball(tarballUrl, tgz);
  extractTarball(tgz, tmp);

  const destPkgDir = join(out, 'node_modules', 'node-pty');
  rmSync(destPkgDir, { recursive: true, force: true });
  mkdirSync(dirname(destPkgDir), { recursive: true });
  // extracted layout is <tmp>/package/**
  cpSync(join(tmp, 'package'), destPkgDir, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  console.log(`Assembled full node-pty package -> ${destPkgDir}`);
  return destPkgDir;
}

async function fetchLydellFallback(out) {
  console.log(`\n--- Fallback path: @lydell/node-pty (beta, for useConptyDll support) ---`);
  // 1.1.0's @lydell/node-pty-win32-x64 build does NOT include conpty.dll /
  // OpenConsole.exe (winpty was dropped and useConptyDll defaults to using
  // the OS-provided kernel32 ConPTY). The redistributable conpty.dll +
  // OpenConsole.exe pairing only reappears in the 1.2.0-beta line, which
  // also restructured the platform package to prebuilds/win32-x64/** and
  // requires a matching-version core package. So the fallback pins both to
  // the same beta.
  const CORE_VERSION = '1.2.0-beta.14';
  const corePkgName = '@lydell/node-pty';
  const platPkgName = '@lydell/node-pty-win32-x64';

  const tmp = join(out, '.tmp-lydell');
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });

  const coreUrl = await getTarballUrl(corePkgName, CORE_VERSION);
  const coreTgz = join(tmp, 'core.tgz');
  await downloadTarball(coreUrl, coreTgz);
  extractTarball(coreTgz, join(tmp, 'core'));

  const platUrl = await getTarballUrl(platPkgName, CORE_VERSION);
  const platTgz = join(tmp, 'plat.tgz');
  await downloadTarball(platUrl, platTgz);
  extractTarball(platTgz, join(tmp, 'plat'));

  const destCoreDir = join(out, 'node_modules', '@lydell', 'node-pty');
  const destPlatDir = join(out, 'node_modules', '@lydell', 'node-pty-win32-x64');
  rmSync(destCoreDir, { recursive: true, force: true });
  rmSync(destPlatDir, { recursive: true, force: true });
  mkdirSync(dirname(destCoreDir), { recursive: true });
  cpSync(join(tmp, 'core', 'package'), destCoreDir, { recursive: true });
  cpSync(join(tmp, 'plat', 'package'), destPlatDir, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });

  console.log(`Assembled @lydell/node-pty@${CORE_VERSION} core -> ${destCoreDir}`);
  console.log(`Assembled @lydell/node-pty-win32-x64@${CORE_VERSION} -> ${destPlatDir}`);

  // Re-map the required-file list: this package's layout is
  // node_modules/@lydell/node-pty-win32-x64/prebuilds/win32-x64/** (1.2.0-beta layout)
  return destPlatDir;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(args.out, { recursive: true });

  const nodePtyDir = await fetchNodePty(args.version, args.out);
  const primaryOk = verifyWin32Package(nodePtyDir, `node-pty@${args.version} (official)`);

  let fallbackOk = null;
  if (args.fallback) {
    const platDir = await fetchLydellFallback(args.out);
    // conpty-only: @lydell intentionally ships no winpty fallback path.
    fallbackOk = verifyWin32Package(platDir, '@lydell/node-pty-win32-x64@1.2.0-beta.14', WIN32_X64_REQUIRED_FILES_CONPTY_ONLY);
  }

  console.log('\n=== SUMMARY ===');
  console.log(`Primary (node-pty@${args.version}):`, primaryOk ? 'WORKS' : 'FAILED');
  if (args.fallback) console.log('Fallback (@lydell/node-pty beta):', fallbackOk ? 'WORKS' : 'FAILED');
  console.log(`\nDrop this into your Electron project as-is:`);
  console.log(`  cp -R ${join(args.out, 'node_modules', 'node-pty')} <your-app>/node_modules/node-pty`);
  console.log(`electron-builder config needed:`);
  console.log(`  "asarUnpack": ["node_modules/node-pty/prebuilds/**"]`);

  if (!primaryOk) process.exitCode = 1;
}

main().catch(err => {
  console.error('FATAL:', err);
  process.exitCode = 1;
});
