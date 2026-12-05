import { describe, expect, it } from "vitest";
import type { Play } from "../src/data/plays";
import { topSkills } from "../src/panels/timing";

// iyc 2026-12-05: a skill filter on the Timing page keeps plays whose map has that skill among its top 3.
describe("the Timing page's skill filter", () => {
  const skills = ["aim", "aim_control", "speed", "streams", "reading"];
  const play = (levels: Record<string, number> | null) => ({ map_level: levels ? JSON.stringify(levels) : null }) as unknown as Play;

  it("takes the map's three highest skills, General left out", () => {
    expect(topSkills(play({ general: 900, aim: 500, aim_control: 300, speed: 650, streams: 700, reading: 200 }), skills)).toEqual(["streams", "speed", "aim"]);
  });
  it("takes what there is when the map has fewer than three", () => {
    expect(topSkills(play({ general: 400, reading: 350 }), skills)).toEqual(["reading"]);
  });
  it("takes none when the map has no levels yet", () => {
    expect(topSkills(play(null), skills)).toEqual([]);
  });
});
