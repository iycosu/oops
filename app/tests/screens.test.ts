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
    const { readFileSync, readdirSync } = await import("node:fs");
    const folder = new URL("../src/styles/", import.meta.url);
    const files = readdirSync(folder).filter((f) => f.endsWith(".css"));
    // styles.css only lists the files, and lists every one of them
    const index = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
    const listed = [...index.matchAll(/@import "\.\/styles\/([^"]+)";/g)].map((m) => m[1]);
    expect([...listed].sort()).toEqual([...files].sort());
    expect(index.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@import "[^"]+";/g, "").trim()).toBe("");
    for (const file of files) {
      const css = readFileSync(new URL(file, folder), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
      let depth = 0;
      for (const ch of css) {
        if (ch === "{") depth++;
        if (ch === "}") depth--;
        expect(depth, file).toBeGreaterThanOrEqual(0);
      }
      expect(depth, file).toBe(0);
    }
  });
});

describe("board names", () => {
  it("shows the core's aim_control board as Cursor control everywhere", async () => {
    const { loadLevels } = await import("../src/data/plays");
    const { BOARDS } = await import("../src/data/worth");
    const levels = await loadLevels({ user_id: 1, username: "x" } as never);
    expect(levels.board_list.find((b) => b.id === "aim_control")?.name).toBe("Cursor control");
    expect(BOARDS.find((b) => b.id === "aim_control")?.name).toBe("Cursor control");
    // nothing a player reads still says the old name
    for (const file of ["../src/data/glossary.ts", "../src/data/agent-prompts.ts", "../src/panels/skills.ts", "../src/panels/inspector.ts", "../src/panels/training.ts"]) {
      expect(readFileSync(new URL(file, import.meta.url), "utf8"), file).not.toMatch(/aim control/i);
    }
  });
});

describe("the map's level with each play", () => {
  it("comes with the made-up plays, and a play's value never passes it", async () => {
    const { listPlays, mapLevel, mapLevelUnsure, boardValue } = await import("../src/data/plays");
    const plays = await listPlays({ user_id: 1234567, username: "x" } as never);
    const with_level = plays.filter((p) => mapLevel(p, "general") !== null);
    expect(with_level.length).toBeGreaterThan(10);
    for (const p of plays) {
      const level = mapLevel(p, "general");
      if (!p.scored) expect(level).toBeNull();
      const value = boardValue(p, "general");
      if (level !== null && value !== null) expect(value).toBeLessThanOrEqual(level + 0.5);
      expect(mapLevel(p, "no_such_board")).toBeNull();
    }
    expect(plays.some((p) => mapLevelUnsure(p, "general"))).toBe(true);
    // every skill has a level too, and which skills lead differs from map to map (so filters by a map's top skills can be looked at)
    const { BOARDS } = await import("../src/data/worth");
    const skills = BOARDS.map((b) => b.id).filter((id) => id !== "general");
    const leaders = new Set<string>();
    for (const p of with_level) {
      for (const id of skills) expect(mapLevel(p, id), id).not.toBeNull();
      leaders.add([...skills].sort((a, b) => (mapLevel(p, b) as number) - (mapLevel(p, a) as number))[0]);
    }
    expect(leaders.size).toBeGreaterThan(3);
  });
});
