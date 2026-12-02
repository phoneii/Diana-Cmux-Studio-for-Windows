import { describe, expect, it } from "vitest";
import { formatPathForShell, isPasteChord, pasteText } from "../src/renderer/image-input";
import { activityOf, nextDoneSet, topActivity } from "../src/renderer/project-activity";

describe("terminal paste", () => {
  it("keeps plain Windows paths and quotes ones with spaces", () => {
    expect(formatPathForShell("C:\\Temp\\cmux-win-images\\paste.png", "pwsh")).toBe("C:\\Temp\\cmux-win-images\\paste.png");
    expect(formatPathForShell("C:\\My Shots\\a.png", "pwsh")).toBe('"C:\\My Shots\\a.png"');
  });

  it("translates paths for WSL and Git Bash", () => {
    expect(formatPathForShell("C:\\Temp\\a.png", "wsl")).toBe("/mnt/c/Temp/a.png");
    expect(formatPathForShell("D:\\My Shots\\it's.png", "git-bash")).toBe("'/d/My Shots/it'\\''s.png'");
  });

  it("inserts text as-is and file paths space-separated with a trailing space", () => {
    expect(pasteText({ kind: "text", text: "hello" }, "pwsh")).toBe("hello");
    expect(pasteText({ kind: "paths", paths: ["C:\\a.png", "", "C:\\b c.png"] }, "pwsh")).toBe('C:\\a.png "C:\\b c.png" ');
    expect(pasteText({ kind: "paths", paths: [""] }, "pwsh")).toBe("");
    expect(pasteText({ kind: "none" }, "pwsh")).toBe("");
  });

  it("treats Ctrl+V and Ctrl+Shift+V as paste, not Ctrl+Alt+V", () => {
    const key = (init: Partial<KeyboardEvent>) => ({ ctrlKey: false, altKey: false, metaKey: false, key: "v", ...init }) as KeyboardEvent;
    expect(isPasteChord(key({ ctrlKey: true }))).toBe(true);
    expect(isPasteChord(key({ ctrlKey: true, key: "V" }))).toBe(true);
    expect(isPasteChord(key({ ctrlKey: true, altKey: true }))).toBe(false);
    expect(isPasteChord(key({}))).toBe(false);
  });

  it("pastes with Ctrl+V while the Thai keyboard is on (2026-12-02)", () => {
    const thai = { ctrlKey: true, altKey: false, metaKey: false, key: "อ", code: "KeyV" } as KeyboardEvent;
    expect(isPasteChord(thai)).toBe(true);
    expect(isPasteChord({ ...thai, code: "KeyC" } as KeyboardEvent)).toBe(false);
  });
});

describe("AI activity", () => {
  it("marks a pane done when its agent stops running while not viewed", () => {
    const done = nextDoneSet({ "surface:2": "running" }, { "surface:2": "idle" }, new Set(), "surface:1");
    expect([...done]).toEqual(["surface:2"]);
    expect(activityOf("idle", done.has("surface:2"))).toBe("done");
  });

  it("does not mark the viewed pane, and viewing once clears done", () => {
    expect(nextDoneSet({ a: "running" }, { a: "idle" }, new Set(), "a").size).toBe(0);
    const unseen = nextDoneSet({ a: "running" }, { a: "idle" }, new Set(), null);
    expect(unseen.has("a")).toBe(true);
    expect(nextDoneSet({ a: "idle" }, { a: "idle" }, unseen, "a").has("a")).toBe(false);
  });

  it("clears done when work resumes and maps live states", () => {
    expect(nextDoneSet({ a: "idle" }, { a: "running" }, new Set(["a"]), null).has("a")).toBe(false);
    expect(activityOf("running", true)).toBe("working");
    expect(activityOf("awaiting-input", false)).toBe("waiting");
    expect(activityOf(undefined, false)).toBeNull();
  });

  it("shows the project's most important pane: waiting > working > done", () => {
    const panes = ["s1", "s2", "s3"];
    expect(topActivity(panes, { s1: "done", s2: "working", s3: "waiting" })).toEqual({ activity: "waiting", surfaceId: "s3" });
    expect(topActivity(panes, { s1: "done", s2: "working", s3: null })).toEqual({ activity: "working", surfaceId: "s2" });
    expect(topActivity(panes, { s1: null, s2: "done", s3: "done" })).toEqual({ activity: "done", surfaceId: "s2" });
    expect(topActivity(panes, {})).toBeNull();
  });
});
