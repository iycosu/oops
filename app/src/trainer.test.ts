import { describe, expect, it } from "vitest";
import { TRAINER, buildSet, focusBoards, pickFor, mostLike, ppGain, ppPool, ppProfile, ppTotal, rankByGain, zone, type Ask, type Candidate, type PpSource } from "./data/trainer";

const boards = ["general", "aim", "aim_control", "speed", "streams", "spaced_streams", "finger_control", "reading", "slider_tech"];
const levels: Record<string, number | null> = { general: 600, aim: 500, aim_control: 520, speed: 540, streams: 700, spaced_streams: 710, finger_control: 720, reading: 730, slider_tech: 740 };
const ask = (more: Partial<Ask> = {}): Ask => ({ mode: "weak", chosen: [], mods: [""], count: 6, lighter: false, target: 150, ...more });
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
  const [low, high] = zone(ask());
  const mid = 500 + (low + high) / 2;
  it("the zone sits around the target the player set", () => {
    expect(zone(ask({ target: 150 }))).toEqual([150 - TRAINER.zone_half_width_points, 150 + TRAINER.zone_half_width_points]);
    expect(zone(ask({ target: 300 }))[0]).toBe(300 - TRAINER.zone_half_width_points);
    expect(zone(ask({ lighter: true }))[0]).toBe(low + TRAINER.lighter_shift_points);
  });
  it("takes a map inside the zone above the player's level, under an allowed mod", () => {
    const list = [cand("easy", "", 500 + low - 300), cand("fits", "", mid), cand("hard", "", 500 + high + 400), cand("dt", "DT", mid)];
    for (let i = 0; i < 20; i++) expect(pickFor("aim", 500, list, ask(), new Set(), rng(i + 1))?.map_hash).toBe("fits");
    expect(pickFor("aim", 500, list, ask({ mods: ["DT"] }), new Set(), rng())?.map_hash).toBe("dt");
    expect(pickFor("aim", 500, list, ask({ target: 150 + 400 }), new Set(), rng())?.map_hash).toBe("hard");
  });
  it("skips maps that don't count on the skill, low-confidence levels, and maps played or suggested lately", () => {
    const list = [cand("a", "", mid, { not_counting: ["aim"] }), cand("b", "", mid, { low_confidence: ["aim"] }), cand("c", "", mid), cand("d", "", mid)];
    expect(pickFor("aim", 500, list, ask(), new Set(["c"]), rng())?.map_hash).toBe("d");
    expect(pickFor("aim", 500, list, ask(), new Set(["c", "d"]), rng())).toBeNull();
  });
  it("widens the zone once when nothing is inside it, and goes easier on a sore day", () => {
    const width = high - low;
    const near = cand("near", "", 500 + high + width / 4);
    const far = cand("far", "", 500 + high + width * 2);
    expect(pickFor("aim", 500, [near, far], ask(), new Set(), rng())?.map_hash).toBe("near");
    expect(pickFor("aim", 500, [far], ask(), new Set(), rng())).toBeNull();
    const lowMap = cand("low", "", 500 + low + TRAINER.lighter_shift_points + 1);
    expect(pickFor("aim", 500, [lowMap], ask({ lighter: true }), new Set(), rng())?.map_hash).toBe("low");
  });
  it("a set never holds the same map twice, even under another mod", () => {
    const list = [cand("only", "", 650), cand("only", "HD", 660), cand("other", "", 650)];
    const all = Object.fromEntries(boards.map((b) => [b, 500]));
    const set = buildSet(ask({ mode: "balanced", mods: ["", "HD"], count: 6 }), all, boards, list, new Set(), rng());
    expect(set.map((p) => p.candidate.map_hash).sort()).toEqual(["only", "other"]);
  });
});

describe("the pp trainer", () => {
  it("adds pp up like osu!: best first, each worth 95% of the one before", () => {
    expect(ppTotal([100, 200])).toBeCloseTo(200 + 95);
    expect(ppTotal([])).toBe(0);
  });
  it("a play adds what the total rises by, and nothing when the map already holds more", () => {
    const best = new Map([["a", 200], ["b", 100]]);
    expect(ppGain(best, "b", 90)).toBe(0);
    expect(ppGain(best, "b", 150)).toBeCloseTo(50 * 0.95);
    expect(ppGain(best, "c", 300)).toBeCloseTo(300 + 190 + 90.25 - 295);
  });
  const skills = boards.filter((b) => b !== "general");
  const src = (hash: string, pp: number, levels: Record<string, number>): PpSource => ({ replay_hash: `r-${hash}`, pp, map_hash: hash, levels: { ...Object.fromEntries(boards.map((b) => [b, 300])), ...levels } });
  it("the profile is the highest pp plays, one per map", () => {
    const got = ppProfile([src("a", 100, {}), src("b", 300, {}), src("a", 250, {}), src("c", 50, {})], 2);
    expect(got.map((s) => [s.map_hash, s.pp])).toEqual([["b", 300], ["a", 250]]);
  });
  it("a map is like a top pp map when no skill asks more than that map did, plus the stretch; General is not looked at", () => {
    const jumps = src("jumps", 300, { aim: 800, aim_control: 700 });
    const streams = src("streams", 280, { streams: 800, speed: 750 });
    const like = (levels: Record<string, number>, more: Partial<Candidate> = {}) => mostLike({ ...cand("x", "", 300), levels: { ...cand("x", "", 300).levels, ...levels }, ...more }, [jumps, streams], skills, 30)?.map_hash ?? null;
    expect(like({ aim: 790, aim_control: 650 })).toBe("jumps");
    expect(like({ streams: 820, speed: 700 })).toBe("streams"); // 20 over, inside the stretch
    expect(like({ streams: 840 })).toBeNull(); // 40 over
    expect(like({ aim: 790, streams: 790 })).toBeNull(); // each within a top map, but no one top map has both
    expect(like({ aim: 790, general: 2000 })).toBe("jumps");
    expect(like({ aim: 790, reading: 900 }, { not_counting: ["reading"] })).toBe("jumps"); // a skill it doesn't count on asks nothing
  });
  it("the pool: allowed mods only, the hardest like-maps first", () => {
    const top = [src("t", 300, { aim: 800 })];
    const list = [cand("soft", "", 200), { ...cand("hard", "", 300), levels: { ...cand("hard", "", 300).levels, aim: 800 } }, cand("dt", "DT", 250), cand("over", "", 400)];
    expect(ppPool(list, top, skills, { mods: [""], stretch: 30 }, 10).map((x) => x.candidate.map_hash)).toEqual(["hard", "soft"]);
    expect(ppPool(list, top, skills, { mods: ["", "DT"], stretch: 30 }, 1).map((x) => x.candidate.map_hash)).toEqual(["hard"]);
    expect(ppPool(list, [], skills, { mods: [""], stretch: 30 }, 10)).toEqual([]);
  });
  it("ranks by what each map would add, one entry per map", () => {
    const best = new Map([["held", 250]]);
    const like = src("t", 300, {});
    const got = rankByGain([{ candidate: cand("held", "", 700), like, pp: 240, stars: 6 }, { candidate: cand("new", "", 700), like, pp: 200, stars: 6 }, { candidate: cand("new", "HD", 710), like, pp: 220, stars: 6.3 }, { candidate: cand("bad", "", 700), like, pp: null, stars: null }], best);
    expect(got.map((p) => [p.candidate.map_hash, p.candidate.mods])).toEqual([["new", "HD"]]);
    expect(got[0].gain).toBeCloseTo(220 * 0.95);
  });
});
