import { describe, expect, it } from "vitest";
import { mixIn, sessionWindow } from "../src/panels/attempt-rows";
import type { Attempt } from "../src/data/attempts";

const at = (t: number): Attempt => ({ started_at: t, ended_at: t + 10, finished: false, closed: true, map_text: "x", map_hash: null, replay_hash: null });
const play = (t: number) => ({ date: t });

describe("attempts among the plays", () => {
  it("mix in by time, newest first", () => {
    const out = mixIn([play(300), play(100)], [at(50), at(200), at(400)], true, true, (p) => p.date);
    expect(out.map((x) => ("date" in x ? `p${x.date}` : `a${x.started_at}`))).toEqual(["a400", "p300", "a200", "p100", "a50"]);
  });
  it("mix in by time, oldest first", () => {
    const out = mixIn([play(100), play(300)], [at(400), at(200), at(50)], true, false, (p) => p.date);
    expect(out.map((x) => ("date" in x ? `p${x.date}` : `a${x.started_at}`))).toEqual(["a50", "p100", "a200", "p300", "a400"]);
  });
  it("follow the plays when sorted by anything else", () => {
    const out = mixIn([play(100), play(300)], [at(50), at(400)], false, true, (p) => p.date);
    expect(out.map((x) => ("date" in x ? `p${x.date}` : `a${x.started_at}`))).toEqual(["p100", "p300", "a400", "a50"]);
  });
  it("belong to a session up to two hours either side, split in the middle of a shorter gap", () => {
    const h = 3600;
    const a = { start: 0, end: h };
    const b = { start: 4 * h, end: 5 * h }; // 3 hours after a
    expect(sessionWindow([a, b], a)).toEqual([-2 * h, 2.5 * h]);
    expect(sessionWindow([a, b], b)).toEqual([2.5 * h, 7 * h]);
  });
});
