import { describe, expect, it } from "vitest";
import { toneOf } from "../src/panels/grade-tone";

// iyc 2026-12-05: S and SS gold, with Hidden or Flashlight silver, A green, B yellow, C orange, D and F red.
describe("grade colours", () => {
  it("give every grade the colour iyc chose", () => {
    const want: Record<string, string> = { SS: "gold", S: "gold", "SS+": "silver", "S+": "silver", A: "green", B: "yellow", C: "orange", D: "red", F: "red" };
    for (const [letter, tone] of Object.entries(want)) expect(toneOf(letter), letter).toBe(tone);
  });
  it("give no colour when there is no grade", () => {
    expect(toneOf("")).toBeNull();
  });
});
