import { describe, expect, it } from "vitest";
import { beatmapId, matchPlays, parsePlan, tryCounts } from "./data/plan";

describe("a pasted training session", () => {
  it("reads the JSON block, wherever it sits in the pasted text", () => {
    const p = parsePlan(`Here is today's set:\n\`\`\`json\n{"oops_training_session": 1, "title": "Dec 1 #2", "note": "Top to bottom.",
      "tries": [{"map": 1876015, "role": "warm-up", "repeat": 2}, {"map": "https://osu.ppy.sh/b/2153914", "mods": "hd", "role": "streams", "note": "Streams +230"}, 808848]}\n\`\`\`\nHave fun`);
    expect(p.title).toBe("Dec 1 #2");
    expect(p.tries.map((t) => t.map)).toEqual([1876015, 1876015, 2153914, 808848]);
    expect(p.tries[2]).toMatchObject({ mods: "HD", role: "streams", note: "Streams +230" });
    expect(tryCounts(p.tries).map((c) => `${c.n}/${c.of}`)).toEqual(["1/2", "2/2", "1/1", "1/1"]);
  });

  it("reads plain lines of links or ids, with a title, mods and repeats", () => {
    const p = parsePlan("Evening set\nhttps://osu.ppy.sh/beatmapsets/123#osu/4777711 aim x2\nosu://b/5869838 +HDDT - cursor control\n1527979 push\n");
    expect(p.title).toBe("Evening set");
    expect(p.tries.map((t) => [t.map, t.mods, t.role])).toEqual([[4777711, "", "aim"], [4777711, "", "aim"], [5869838, "HDDT", "cursor control"], [1527979, "", "push"]]);
  });

  it("says plainly what is wrong", () => {
    expect(() => parsePlan("")).toThrow("Nothing was pasted");
    expect(() => parsePlan("just some words")).toThrow("No maps found");
    expect(() => parsePlan("https://osu.ppy.sh/beatmapsets/123")).toThrow("not a link to one difficulty");
    expect(() => parsePlan('{"oops_training_session": 1, "tries": [{"role": "aim"}]}')).toThrow("Try 1 has no beatmap id");
    expect(() => parsePlan('{"oops_training_session": 1, "tries": [1,2')).toThrow("cut off");
    expect(beatmapId("NM")).toBeNull();
  });

  it("gives each try the play made for it, in order, and only plays since the session was loaded", () => {
    const tries = parsePlan("111111 x2\n222222\n111111").tries;
    const plays = [{ beatmap_id: 111111, date: 50 }, { beatmap_id: 111111, date: 300 }, { beatmap_id: 111111, date: 200 }, { beatmap_id: 333333, date: 250 }];
    expect(matchPlays(tries, plays, 100).map((p) => p?.date ?? null)).toEqual([200, 300, null, null]);
  });
});
