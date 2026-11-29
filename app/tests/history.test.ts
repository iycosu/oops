// Guards on the player's saved history. See fixtures/README.md.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BODY_AREAS, GENERAL, normaliseCheckins } from "../src/data/checkins";

const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));

describe("check-ins saved by earlier versions", () => {
  const file = read("../fixtures/checkins-format-1.json");
  const list = normaliseCheckins(file.checkins);

  it("all load, in date and time order", () => {
    expect(list.map((c) => c.id)).toEqual(["2026-11-25", "2026-11-25_2045", "2026-11-28"]);
  });

  it("keep every score they were saved with", () => {
    expect(list[0].scores).toMatchObject({
      tap_finger: 4, tap_wrist: 3, tap_arm: 4, tap_shoulder: 3, aim_wrist: 3, aim_arm: 3,
      general_feeling: 6, focus: 6, motivation: 6, sleep_quality: 4, caffeine: 5,
    });
    expect(list[2].scores).toMatchObject({
      tap_finger: 3, tap_wrist: 5, tap_arm: 7, tap_shoulder: 9,
      aim_finger: 6, aim_wrist: 0, aim_arm: 0, aim_shoulder: 8, energy: 7,
    });
  });

  it("turn the old fatigue score into energy, the other way up", () => {
    expect(list[0].scores.energy).toBe(6); // fatigue 4
    expect(list[1].scores.energy).toBe(10); // fatigue 0
    expect(list[2].scores.energy).toBe(7); // already energy
  });

  it("leave areas that didn't exist yet missing, not zero", () => {
    expect(list[0].scores.aim_finger).toBeUndefined();
    expect(list[0].scores.aim_shoulder).toBeUndefined();
  });

  it("keep sensations, notes and times", () => {
    expect(list[2].sensations).toEqual({ tap: ["tingling"], aim: ["ache", "stiffness"] });
    expect(list[1].notes).toBe("second sitting");
    expect(list[1].time).toBe("20:45");
    expect(list[0].at).toBe("2026-11-25T11:15:18.242Z");
  });

  it("don't change the saved items themselves", () => {
    expect(file.checkins[0].scores.energy).toBeUndefined();
    expect(file.checkins[0].scores.fatigue).toBe(4);
  });
});

describe("the names history is saved under", () => {
  it("score names never change (add new ones; don't rename)", () => {
    expect(BODY_AREAS.map((a) => a.key)).toEqual([
      "tap_finger", "tap_wrist", "tap_arm", "tap_shoulder",
      "aim_finger", "aim_wrist", "aim_arm", "aim_shoulder",
    ]);
    expect(GENERAL.map((g) => g.key)).toEqual([
      "general_feeling", "energy", "focus", "motivation", "sleep_quality", "caffeine",
    ]);
  });

  it("the app's identifier never changes (it names the data folder)", () => {
    expect(read("../src-tauri/tauri.conf.json").identifier).toBe("app.oops.desktop");
  });
});
