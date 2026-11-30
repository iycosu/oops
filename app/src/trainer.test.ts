import { describe, expect, it } from "vitest";
import { TRAINER, buildSet, focusBoards, pickFor, type Ask, type Candidate } from "./data/trainer";

const boards = ["general", "aim", "aim_control", "speed", "streams", "spaced_streams", "finger_control", "reading", "slider_tech"];
const levels: Record<string, number | null> = { general: 600, aim: 500, aim_control: 520, speed: 540, streams: 700, spaced_streams: 710, finger_control: 720, reading: 730, slider_tech: 740 };
const ask = (more: Partial<Ask> = {}): Ask => ({ mode: "weak", chosen: [], mods: [""], count: 6, lighter: false, ...more });
// a random number source that repeats, so a test gives the same answer every time
const rng = (seed = 7) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const cand = (hash: string, mods: string, level: number, more: Partial<Candidate> = {}): Candidate => ({ map_hash: hash, mods, levels: Object.fromEntries(boards.map((b) => [b, level])), not_counting: [], low_confidence: [], ...more });

describe("the trainer's choice of skills", () => {
  it("weak skills: about half of the set is on the three lowest skills, and General is never a focus", () => {
    const got = focusBoards(ask({ count: 6 }), levels, boards, rng());
    expect(got).toHaveLength(6);
    expect(got).not.toContain("general");
    expect(got.filter((b) => ["aim", "aim_control", "speed"].includes(b))).toHaveLength(3);
  });
  it("balanced: no skill twice before every skill once", () => {
    const got = focusBoards(ask({ mode: "balanced", count: 8 }), levels, boards, rng());
    expect(new Set(got).size).toBe(8);
  });
  it("chosen skills: only those; a skill without a level is left out", () => {
    expect(new Set(focusBoards(ask({ mode: "chosen", chosen: ["reading", "streams"], count: 6 }), levels, boards, rng()))).toEqual(new Set(["reading", "streams"]));
    expect(focusBoards(ask({ mode: "balanced", count: 9 }), { ...levels, reading: null }, boards, rng())).not.toContain("reading");
  });
});

describe("the trainer's choice of a map", () => {
  const zoneMid = 500 + (TRAINER.zone_low_points + TRAINER.zone_high_points) / 2;
  it("takes a map inside the zone above the player's level, under an allowed mod", () => {
    const list = [cand("easy", "", 500 + TRAINER.zone_low_points - 300), cand("fits", "", zoneMid), cand("hard", "", 500 + TRAINER.zone_high_points + 400), cand("dt", "DT", zoneMid)];
    for (let i = 0; i < 20; i++) expect(pickFor("aim", 500, list, ask(), new Set(), rng(i + 1))?.map_hash).toBe("fits");
    expect(pickFor("aim", 500, list, ask({ mods: ["DT"] }), new Set(), rng())?.map_hash).toBe("dt");
  });
  it("skips maps that don't count on the skill, low-confidence levels, and maps played or suggested lately", () => {
    const list = [cand("a", "", zoneMid, { not_counting: ["aim"] }), cand("b", "", zoneMid, { low_confidence: ["aim"] }), cand("c", "", zoneMid), cand("d", "", zoneMid)];
    expect(pickFor("aim", 500, list, ask(), new Set(["c"]), rng())?.map_hash).toBe("d");
    expect(pickFor("aim", 500, list, ask(), new Set(["c", "d"]), rng())).toBeNull();
  });
  it("widens the zone once when nothing is inside it, and goes easier on a sore day", () => {
    const width = TRAINER.zone_high_points - TRAINER.zone_low_points;
    const near = cand("near", "", 500 + TRAINER.zone_high_points + width / 4);
    const far = cand("far", "", 500 + TRAINER.zone_high_points + width * 2);
    expect(pickFor("aim", 500, [near, far], ask(), new Set(), rng())?.map_hash).toBe("near");
    expect(pickFor("aim", 500, [far], ask(), new Set(), rng())).toBeNull();
    const low = cand("low", "", 500 + TRAINER.zone_low_points + TRAINER.lighter_shift_points + 1);
    expect(pickFor("aim", 500, [low], ask({ lighter: true }), new Set(), rng())?.map_hash).toBe("low");
  });
  it("a set never holds the same map twice, even under another mod", () => {
    const list = [cand("only", "", 700), cand("only", "HD", 720), cand("other", "", 700)];
    const all = Object.fromEntries(boards.map((b) => [b, 500]));
    const set = buildSet(ask({ mode: "balanced", mods: ["", "HD"], count: 6 }), all, boards, list, new Set(), rng());
    expect(set.map((p) => p.candidate.map_hash).sort()).toEqual(["only", "other"]);
  });
});
