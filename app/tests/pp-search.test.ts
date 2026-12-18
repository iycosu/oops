import { describe, expect, it } from "vitest";
import type { AlikeLibrary } from "../src/data/alike";
import type { Candidate, PpSource } from "../src/data/trainer";
import { allowedCandidates, shapePool } from "../src/features/pp-search";
import type { Alike, AlikeRule } from "../src/features/similar";

const skills = ["aim", "speed"];
const rule: AlikeRule = { level_boards: skills, share_boards: skills, level_spread: 50, level_missing_one: 4, share_weight: 1, share_spread: { aim: 0.1, speed: 0.1 }, tap_spread: 30, tap_one_only: 2, notes_weight: 0, notes_log_spread: 1 };
const alike = (aim: number, speed: number, aimShare: number): Alike => ({ levels: { aim, speed }, shares: { aim: aimShare, speed: 1 - aimShare }, speed_tap_bpm: null, speed_counts: false, notes: 800 });
const cand = (h: string, aim: number, speed: number, mods = ""): Candidate => ({ map_hash: h, mods, levels: { aim, speed }, not_counting: [], low_confidence: [] });
const best: PpSource[] = [{ replay_hash: "r", pp: 300, map_hash: "best", levels: { aim: 600, speed: 500 } }];

describe("the pp trainer's shape fit (iyc 2026-12-17)", () => {
  const lib: AlikeLibrary = {
    rule,
    maps: [
      { map_hash: "best", beatmap_id: 1, alike: alike(600, 500, 0.7) },
      { map_hash: "same", beatmap_id: 2, alike: alike(610, 510, 0.7) },
      { map_hash: "other", beatmap_id: 3, alike: alike(610, 510, 0.2) },
      { map_hash: "easy", beatmap_id: 4, alike: alike(450, 350, 0.7) },
      { map_hash: "hard", beatmap_id: 5, alike: alike(700, 600, 0.7) },
    ],
  };
  const cands = [cand("same", 610, 510), cand("other", 610, 510), cand("easy", 450, 350), cand("hard", 700, 600), cand("best", 600, 500)];
  const got = shapePool(cands, best, lib, skills, { mods: [""], stretch: 30 });
  it("puts the most alike first and keeps easier maps", () => {
    expect(got.map((x) => x.candidate.map_hash)).toEqual(["same", "easy", "other"]);
  });
  it("drops a map more than the stretch harder overall, and the best map itself", () => {
    expect(got.some((x) => x.candidate.map_hash === "hard" || x.candidate.map_hash === "best")).toBe(false);
  });
  it("keeps at most the limit", () => {
    expect(shapePool(cands, best, lib, skills, { mods: [""], stretch: 30 }, 1)).toHaveLength(1);
  });
  it("falls back to the old rule, after the others, for a map with no alike numbers", () => {
    const withMod = shapePool([...cands, cand("dt", 590, 520, "DT")], best, lib, skills, { mods: ["", "DT"], stretch: 30 });
    expect(withMod.at(-1)?.candidate.map_hash).toBe("dt");
    expect(withMod.at(-1)?.distance).toBe(Infinity);
  });
});

describe("the pp trainer's limits on your best (iyc 2026-12-18)", () => {
  const maps = [cand("new", 1, 1), cand("low", 1, 1), cand("high", 1, 1), cand("skipped", 1, 1)];
  const best = new Map([["low", 150], ["high", 290]]);
  const hidden = new Set(["skipped"]);
  const names = (l: Candidate[]) => l.map((c) => c.map_hash);
  it("keeps every map but the skipped ones with no limit", () => {
    expect(names(allowedCandidates(maps, best, hidden, { skipPlayed: false, bestBelow: null }))).toEqual(["new", "low", "high"]);
  });
  it("leaves out maps whose best is above the limit, never unplayed ones", () => {
    expect(names(allowedCandidates(maps, best, hidden, { skipPlayed: false, bestBelow: 200 }))).toEqual(["new", "low"]);
  });
  it("leaves out every played map when asked", () => {
    expect(names(allowedCandidates(maps, best, hidden, { skipPlayed: true, bestBelow: 200 }))).toEqual(["new"]);
  });
});
