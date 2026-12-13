import { describe, expect, it } from "vitest";
import { distance, mostAlike, type Alike, type AlikeMap, type AlikeRule } from "../src/features/similar";
import made from "./similar-pairs.json";

// The pairs were worked out by the core's own alike_distance (core/oops.py) on made-up maps under release
// fit-v15-reduced; the app must agree (the release's own worked pairs live in the model's home, not here).
const rule = made.rule as unknown as AlikeRule;
const pairs = made.pairs as unknown as { a: Alike; b: Alike; distance: number }[];

describe("how alike two maps are (round 13)", () => {
  it("agrees with the core's own working of the release's rule", () => {
    for (const p of pairs) expect(distance(p.a, p.b, rule)).toBeCloseTo(p.distance, 6);
  });
  it("is the same both ways round, and zero for a map against itself", () => {
    for (const p of pairs) expect(distance(p.b, p.a, rule)).toBeCloseTo(p.distance, 9);
    expect(distance(pairs[1].a, pairs[1].a, rule)).toBe(0);
  });
  it("picks the nearest map, never the map itself, one with no number, or one to skip", () => {
    const at = (h: string, id: number | null, a: Alike): AlikeMap => ({ map_hash: h, beatmap_id: id, alike: a });
    const from = at("from", 1, pairs[2].a);
    const twin = at("twin", null, pairs[2].a); // the nearest, but osu! can't be sent it
    const near = at("near", 2, pairs[0].a);
    const far = at("far", 3, pairs[2].b);
    const lib = [from, twin, far, near];
    const want = [near, far].sort((x, y) => distance(from.alike, x.alike, rule) - distance(from.alike, y.alike, rule));
    expect(mostAlike(from, lib, rule, new Set())?.map_hash).toBe(want[0].map_hash);
    expect(mostAlike(from, lib, rule, new Set([want[0].map_hash]))?.map_hash).toBe(want[1].map_hash);
    expect(mostAlike(from, lib, rule, new Set(["near", "far"]))).toBeNull();
  });
});
