import { describe, expect, it } from "vitest";
import type { Levels } from "./data/plays";
import { sizeLines, sizeText, trimPlan } from "./data/storage";
import type { TrainerData } from "./data/trainer";

describe("data management", () => {
  const levels = { boards: { general: { level: 600 }, aim: { level: 500 }, streams: { level: null } } } as unknown as Levels;
  const map = (map_hash: string, mods: string, lv: Record<string, number>, not_counting: string[] = []) => ({ map_hash, mods, levels: lv, not_counting, low_confidence: [] });

  it("trims only maps that are out of range on every board, under every mod they were rated for", () => {
    const data = {
      library: [],
      recent: [],
      top_pp: [],
      candidates: [
        map("fits", "", { general: 750 }),
        map("far-above", "", { general: 1200, aim: 1100 }),
        map("far-below", "", { general: 300, aim: 250 }),
        map("aim-saves-it", "", { general: 1200, aim: 800 }),
        map("only-with-dt", "", { general: 350 }),
        map("only-with-dt", "DT", { general: 700 }),
        map("board-does-not-count", "", { general: 1300, aim: 600 }, ["aim"]),
        map("no-level-of-mine", "", { streams: 100 }),
      ],
    } as unknown as TrainerData;
    const plan = trimPlan(data, levels, 100, 400);
    expect(plan.rated).toBe(7);
    expect(plan.out.sort()).toEqual(["board-does-not-count", "far-above", "far-below", "no-level-of-mine"]);
    // wider bounds keep more
    expect(trimPlan(data, levels, 400, 800).out.sort()).toEqual(["no-level-of-mine"]);
  });

  it("adds the sizes up under plain names", () => {
    const { lines, total } = sizeLines({ data: [["oops.db", 100], ["oops.db-wal", 20], ["archive", 500], ["mystery", 7]], program: 50, ratings: 0, trimmed: 0 });
    expect(total).toBe(677);
    expect(lines[0]).toEqual({ what: "The app's own copies of your replays and their maps", bytes: 500 });
    expect(lines.find((l) => l.what.startsWith("Your plays"))?.bytes).toBe(120);
    expect(lines.find((l) => l.what === "Other files")?.bytes).toBe(7);
    expect([sizeText(1_530_000_000), sizeText(96_500_000), sizeText(412_000_000), sizeText(18_000)]).toEqual(["1.53 GB", "96.5 MB", "412 MB", "18 KB"]);
  });
});
