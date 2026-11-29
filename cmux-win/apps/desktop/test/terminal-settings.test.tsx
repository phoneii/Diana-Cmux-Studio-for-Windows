import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { SettingsApp } from "../src/renderer/settings/SettingsApp";

it("offers VS Code-style font suggestions without removing free-form family entry", () => {
  const html = renderToStaticMarkup(<SettingsApp initialSection="terminal" />);
  expect(html).toMatch(/<input[^>]*type="text"[^>]*aria-label="Font family"[^>]*list="terminal-font-suggestions"/);
  expect(html).toMatch(/<datalist id="terminal-font-suggestions">.*value="Consolas".*value="Cascadia Mono".*value="JetBrains Mono".*<\/datalist>/);
});
