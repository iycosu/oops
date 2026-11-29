import { describe, expect, it } from "vitest";
import { bodyBand, generalBand } from "../src/data/checkins";
import { TEXT_SIZES, nearestTextSize, stepTextSize } from "../src/data/settings";
import { mapStatus, mapStatusTag, type Play } from "../src/data/plays";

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
