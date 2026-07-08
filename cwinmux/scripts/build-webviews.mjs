// build-webviews.mjs — assemble the reused cmux panel viewers into
// apps/desktop/resources/webviews (build OUTPUT under apps/desktop; the
// upstream Resources/markdown-viewer source tree is read-only and untouched).
//
// Markdown viewer: cmux ships a self-contained WKWebView template
// (Resources/markdown-viewer/shell.html) with `{{...}}` placeholders the native
// side fills before load. We substitute the sibling prebuilt libraries/CSS
// (marked, highlight.js + its light/dark themes, github-markdown-css) and an
// empty localized-strings map to produce a standalone markdown.html the
// PanelService loads into a WebContentsView and drives via
// window.__cmuxRenderMarkdown. This is a genuine reuse of cmux's markdown panel
// — no re-render of its logic.
//
// The diff viewer page (diff.html) is authored in apps/desktop/resources/webviews
// directly (committed), themed through the same window.cmuxAgentBridge contract.
//
// Decision (reported in M6): we do NOT run the upstream `webviews/` bun +
// TanStack-router toolchain here. Its diff bundle fetches its file data lazily
// through the agentSession native message handler (an undocumented, minified
// contract), so wiring it faithfully is follow-up work; the panel + bridge
// plumbing is identical, so dropping the upstream bundle in later is a
// page-swap, not a rearchitecture.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const monorepo = resolve(scriptDir, "..");
const repoRoot = resolve(monorepo, "..");
const mdSrc = join(repoRoot, "Resources", "markdown-viewer");
const outDir = join(monorepo, "apps", "desktop", "resources", "webviews");

mkdirSync(outDir, { recursive: true });

function read(name) {
  return readFileSync(join(mdSrc, name), "utf8");
}

const shellPath = join(mdSrc, "shell.html");
if (!existsSync(shellPath)) {
  console.error(`[build-webviews] missing upstream markdown shell: ${shellPath}`);
  process.exit(1);
}

let markdown = read("shell.html");
const substitutions = {
  "{{markedJS}}": read("marked.min.js"),
  "{{highlightJS}}": read("highlight.min.js"),
  "{{githubMarkdownCSS}}": read("github-markdown.css"),
  "{{highlightLightCSS}}": read("highlight-github.css"),
  "{{highlightDarkCSS}}": read("highlight-github-dark.css"),
  "{{localizedStringsJSON}}": "{}",
};
for (const [token, value] of Object.entries(substitutions)) {
  markdown = markdown.split(token).join(value);
}

const leftover = markdown.match(/\{\{[a-zA-Z]+\}\}/g);
if (leftover) {
  console.warn(`[build-webviews] unresolved placeholders remain: ${[...new Set(leftover)].join(", ")}`);
}

writeFileSync(join(outDir, "markdown.html"), markdown, "utf8");
console.log(`[build-webviews] wrote markdown.html (${(markdown.length / 1024) | 0} KB) -> ${outDir}`);
