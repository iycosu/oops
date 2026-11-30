import { describe, expect, it } from "vitest";
import { STRAIN_WARNING, limitsFrom, playStrain, type Load } from "./data/strain";

const flat = (seconds: number, tap: number, finger: number, aim: number): Load => ({ tap: Array(seconds).fill(tap), finger: Array(seconds).fill(finger), aim: Array(seconds).fill(aim) });
const limits = { tap: 12, finger: 8, aim: 1000, plays: 20 };

describe("strain", () => {
  it("says plainly what it is not", () => {
    const all = STRAIN_WARNING.join(" ").toLowerCase();
    expect(all).toContain("in no way medical advice");
    expect(all).toContain("consciously or not at all");
    expect(all).toContain("better than a count of plays");
    expect(all).toContain("only sees plays that left a replay");
    expect(all).toContain("can be much higher");
  });
  it("a minute at the limit is about ninety points; easy volume adds little", () => {
    const hard = playStrain(flat(60, 12, 6, 1000), limits);
    expect(hard.tap).toBeGreaterThan(85);
    expect(hard.tap).toBeLessThan(100);
    expect(hard.aim).toBeCloseTo(hard.tap, 5);
    expect(hard.peak_tap).toBeCloseTo(1);
    expect(hard.hard_seconds).toBe(60);
    const easy = playStrain(flat(60, 6, 3, 500), limits); // half the limit
    expect(easy.tap).toBeLessThan(hard.tap / 7);
    expect(easy.hard_seconds).toBe(0);
  });
  it("tapping takes the closer of the two limits: one finger doing all the work counts", () => {
    const single = playStrain(flat(30, 8, 8, 0), limits); // every press on one key, at that key's limit
    const shared = playStrain(flat(30, 8, 4, 0), limits); // the same presses over two keys
    expect(single.peak_tap).toBeCloseTo(1);
    expect(shared.peak_tap).toBeCloseTo(8 / 12);
    expect(single.tap).toBeGreaterThan(shared.tap * 3);
    expect(single.aim).toBe(0);
  });
  it("the same work in bursts with rests costs less than in one stretch", () => {
    const stretch = playStrain(flat(60, 12, 6, 0), limits);
    const burst: Load = { tap: [], finger: [], aim: [] };
    for (let k = 0; k < 6; k++) for (let s = 0; s < 40; s++) {
      burst.tap.push(s < 10 ? 12 : 0);
      burst.finger.push(s < 10 ? 6 : 0);
      burst.aim.push(0);
    }
    expect(playStrain(burst, limits).tap).toBeLessThan(stretch.tap * 0.85);
  });
  it("one absurd second is capped, and limits come from the busiest 1% of seconds", () => {
    expect(playStrain(flat(1, 1200, 0, 0), limits).tap).toBeLessThanOrEqual(27 * 2);
    const loads = [flat(99, 5, 3, 400), flat(1, 14, 9, 1500)];
    expect(limitsFrom(loads)).toEqual({ tap: 14, finger: 9, aim: 1500, plays: 2 });
    expect(limitsFrom([])).toBeNull();
    expect(limitsFrom([flat(10, 0, 0, 0)])).toBeNull();
  });
});
