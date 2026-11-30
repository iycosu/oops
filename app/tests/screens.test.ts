import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A tab without its screen shows a blank page (this happened to Check-in once).
describe("the app's page", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const tabs = [...html.matchAll(/data-tab="([a-z]+)"/g)].map((m) => m[1]);
  const panels = [...html.matchAll(/data-panel="([a-z]+)"/g)].map((m) => m[1]);

  it("has one screen for every tab, and one tab for every screen", () => {
    expect(tabs.length).toBeGreaterThanOrEqual(7);
    expect([...panels].sort()).toEqual([...tabs].sort());
    expect(new Set(tabs).size).toBe(tabs.length);
  });

  it("gives each built screen the id its code looks for", () => {
    for (const id of ["session", "checkin", "sessions", "inspector", "skills", "boards", "glossary", "settings"]) {
      expect(html).toMatch(new RegExp(`data-panel="${id}" id="${id}"`));
    }
  });
});

describe("the stylesheet", () => {
  it("closes every block it opens", async () => {
    // an unclosed block swallows every rule after it without any error
    const { readFileSync } = await import("node:fs");
    const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    let depth = 0;
    for (const ch of css) {
      if (ch === "{") depth++;
      if (ch === "}") depth--;
      expect(depth).toBeGreaterThanOrEqual(0);
    }
    expect(depth).toBe(0);
  });
});
