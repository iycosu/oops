import { describe, expect, it } from "vitest";
import { Attempt, attemptTotals, attemptsOn, attemptsSince, loadAttempts } from "../src/data/attempts";

const a = (started_at: number, seconds: number, more: Partial<Attempt> = {}): Attempt => ({
  started_at,
  ended_at: started_at + seconds,
  finished: false,
  closed: true,
  map_text: "A - B (c) [d]",
  map_hash: null,
  beatmap_id: null,
  replay_hash: null,
  ...more,
});

describe("plays started (attempts)", () => {
  it("are counted and added up, nothing more", () => {
    expect(attemptTotals([])).toEqual({ attempts: 0, without_replay: 0, finished: 0, seconds: 0 });
    const list = [a(100, 240, { finished: true, replay_hash: "r1", map_hash: "m1" }), a(400, 12, { map_hash: "m1" }), a(500, 30), a(600, -5)];
    expect(attemptTotals(list)).toEqual({ attempts: 4, without_replay: 3, finished: 1, seconds: 282 });
    expect(attemptsOn(list, "m1").length).toBe(2);
    // an attempt the app could not tie to a beatmap is never counted for one
    expect(attemptsOn(list, "").length).toBe(0);
  });

  it("come with made-up ones outside the desktop app, so a screen can be looked at", async () => {
    const all = await loadAttempts(0, Number.MAX_SAFE_INTEGER);
    expect(all.length).toBeGreaterThan(20);
    expect(all.every((x, i) => i === 0 || all[i - 1].ended_at <= x.started_at)).toBe(true);
    expect(all.some((x) => x.replay_hash) && all.some((x) => !x.replay_hash) && all.some((x) => !x.map_hash)).toBe(true);
    // a known map carries its number on the website, an unknown one does not
    expect(all.every((x) => (x.map_hash === null) === (x.beatmap_id === null))).toBe(true);
    expect(await attemptsSince()).toBe(all[0].started_at);
    const first = all[0].started_at;
    expect((await loadAttempts(first, first + 1)).length).toBe(1);
  });
});
