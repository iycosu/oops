import { describe, expect, it } from "vitest";
import { bodyBand, generalBand } from "../src/data/checkins";
import { TEXT_SIZES, nearestTextSize, stepTextSize } from "../src/data/settings";
import { mapStatus, mapStatusTag, statsPhrases, type Play } from "../src/data/plays";

describe("check-in colours", () => {
  it("body: 0-4 green, 5-6 yellow, 7-8 orange, 9-10 red", () => {
    expect([0, 4, 5, 6, 7, 8, 9, 10].map(bodyBand)).toEqual(["green", "green", "yellow", "yellow", "orange", "orange", "red", "red"]);
  });
  it("general: 3 and below red, 7 and up green, between neither", () => {
    expect([0, 3, 4, 5, 6, 7, 10].map(generalBand)).toEqual(["red", "red", null, null, null, "green", "green"]);
  });
});

describe("text size", () => {
  it("steps through the sizes and stops at the ends", () => {
    expect(stepTextSize(100, 1)).toBe(110);
    expect(stepTextSize(100, -1)).toBe(90);
    expect(stepTextSize(TEXT_SIZES[0], -1)).toBe(TEXT_SIZES[0]);
    expect(stepTextSize(TEXT_SIZES[TEXT_SIZES.length - 1], 1)).toBe(TEXT_SIZES[TEXT_SIZES.length - 1]);
  });
  it("turns a damaged saved value into a usable size", () => {
    expect(nearestTextSize("huge")).toBe(100);
    expect(nearestTextSize(NaN)).toBe(100);
    expect(nearestTextSize(5000)).toBe(180);
    expect(nearestTextSize(123)).toBe(125);
  });
});



describe("map status", () => {
  const play = (map_status: number | null) => ({ map_status }) as Play;
  it("labels every status except the ordinary ones", () => {
    expect(mapStatusTag(play(1))).toBeNull();
    expect(mapStatusTag(play(2))).toBeNull();
    expect(mapStatusTag(play(4))).toBe("Loved");
    expect(mapStatusTag(play(-2))).toBe("Graveyard");
    expect(mapStatusTag(play(null))).toBeNull();
    expect(mapStatus(play(1))).toBe("Ranked");
    expect(mapStatus(play(77))).toBeNull();
  });
});


describe("a play's judged numbers", () => {
  it("reads early and late the right way round", () => {
    const base = { judged: true, reasons: [] };
    expect(statsPhrases({ ...base, offset_ms: 2.4, share_early: 0.441 })).toEqual(["hits 2.4 ms late on average (44% of hits early)"]);
    expect(statsPhrases({ ...base, offset_ms: -3 })).toEqual(["hits 3.0 ms early on average"]);
    expect(statsPhrases({ ...base, unstable_rate: 93.84, slider_breaks: 1, tails_dropped: 2 })).toEqual(["UR 93.8", "1 slider break", "2 slider ends dropped"]);
  });
  it("says why a play can't be judged", () => {
    expect(statsPhrases({ judged: false, reasons: ["auto_mod"] })[0]).toContain("Relax");
    expect(statsPhrases({ judged: false, reasons: ["something_new"] })[0]).toContain("something_new");
  });
});
