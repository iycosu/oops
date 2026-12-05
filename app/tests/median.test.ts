import { describe, expect, it } from "vitest";
import { median, weekStart, weeklyMedians } from "../src/panels/median";

describe("count and median in a screen", () => {
  it("takes the middle value, or the mean of the two middle ones", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBeNull();
  });
  it("puts a moment in the week that starts on its Monday", () => {
    const wed = new Date(2026, 11, 2, 15, 30).getTime() / 1000; // Wed Dec 2, 2026
    expect(new Date(weekStart(wed) * 1000)).toEqual(new Date(2026, 10, 30, 0, 0)); // Mon Nov 30
  });
  it("keeps only weeks with at least 3 plays", () => {
    const day = (d: number) => new Date(2026, 10, d, 12).getTime() / 1000;
    // Nov 9-15: three plays; Nov 16-22: two plays
    const out = weeklyMedians([{ t: day(9), v: 100 }, { t: day(10), v: 200 }, { t: day(12), v: 150 }, { t: day(16), v: 90 }, { t: day(17), v: 80 }]);
    expect(out.map((w) => [w.v, w.n])).toEqual([[150, 3]]);
  });
});
