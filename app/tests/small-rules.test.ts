import { describe, expect, it } from "vitest";
import { bodyBand, generalBand } from "../src/data/checkins";
import { TEXT_SIZES, nearestTextSize, stepTextSize } from "../src/data/settings";
import { mapStatus, mapStatusTag, sessionInProgress, sessions, statsPhrases, summarise, type Play } from "../src/data/plays";
import { duration } from "../src/panels/session";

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


describe("the current session", () => {
  const play = (date: number, rank: number, accuracy: number, miss: number, ur: number | null) =>
    ({ date, rank, accuracy, statistics: JSON.stringify({ miss }), stats: ur === null ? null : JSON.stringify({ judged: true, reasons: [], unstable_rate: ur, slider_breaks: 1, wrong_note_misses: 2 }) }) as unknown as Play;
  const hour = 3600;
  const list = [play(0, 5, 0.9, 3, 100), play(hour, -1, 0.8, 10, null), play(1.5 * hour, 6, 1.0, 0, 80), play(10 * hour, 5, 0.95, 1, 90)];

  it("is the latest group of plays no more than two hours apart, while its last play is recent", () => {
    const grouped = sessions(list);
    expect(grouped.map((s) => s.plays.length)).toEqual([1, 3]);
    expect(sessionInProgress(grouped[0], 10 * hour + 60)).toBe(true);
    expect(sessionInProgress(grouped[0], 12 * hour + 60)).toBe(false);
    expect(sessionInProgress(undefined, 0)).toBe(false);
  });

  it("adds up a session from what is stored for each play", () => {
    const s = summarise(list.slice(0, 3));
    expect([s.plays, s.passed, s.failed, s.misses, s.span]).toEqual([3, 2, 1, 13, 1.5 * hour]);
    expect(s.accuracy).toBeCloseTo(0.9);
    expect(s.ur).toBe(90); // only the two judged plays
    expect([s.judged, s.slider_breaks, s.wrongNoteMisses]).toEqual([2, 2, 4]);
    expect(summarise([]).ur).toBeNull();
  });

  it("says a length of time in words", () => {
    expect([duration(20), duration(35 * 60), duration(80 * 60)]).toEqual(["under a minute", "35 min", "1 h 20 min"]);
  });
});

describe("the model's numbers on the screens", () => {
  it("turns a level into points and a note's level into a miss chance, by the release's own constants", async () => {
    const { missChance, toPoints, boardValue } = await import("../src/data/plays");
    const m = { points: { per_level: 144.27, reference_level: -4.1414 } } as never;
    expect(toPoints(-4.1414, m)).toBeCloseTo(0, 6);
    expect(toPoints(0, m)).toBeCloseTo(597.48, 1);
    // a player exactly at the note's level misses it half the time; a stronger player less, a weaker one more
    expect(missChance(toPoints(1.5, m), 1.5, m)).toBeCloseTo(0.5, 9);
    expect(missChance(toPoints(2.5, m), 1.5, m)).toBeCloseTo(1 / (1 + Math.E), 9);
    expect(missChance(toPoints(0.5, m), 1.5, m)).toBeGreaterThan(0.7);
    // a board's value is shown only when the board counts the play
    const play = (counts: boolean) => ({ scored: JSON.stringify({ boards: { aim: { value: 512.3, counts } } }) }) as Play;
    expect(boardValue(play(true), "aim")).toBe(512.3);
    expect(boardValue(play(false), "aim")).toBeNull();
    expect(boardValue(play(true), "speed")).toBeNull();
    expect(boardValue({ scored: null } as Play, "aim")).toBeNull();
  });
});

describe("the leaderboard number", () => {
  it("takes the best play per map and mods, ranks them and lets each count less than the one above", async () => {
    const { boardPlays, decayingSum, decayingSumOverTime } = await import("../src/data/plays");
    const play = (id: string, date: number, map: string, mods: string, value: number, counts = true) =>
      ({ replay_hash: id, date, map_hash: map, scored: JSON.stringify({ map_key: [map, mods, ""], boards: { aim: { value, value_before_rule: value + 5, counts } } }) }) as Play;
    const plays = [
      play("a", 1, "m1", "NM", 400),
      play("b", 2, "m1", "NM", 500), // a better play of the same map and mods replaces the first
      play("c", 3, "m1", "DT", 300), // other mods: its own entry
      play("d", 4, "m2", "NM", 600),
      play("e", 5, "m3", "NM", 900, false), // the board doesn't count it
      play("f", 6, "m4", "NM", 999), // left out of levels (say, a loved map)
    ];
    const levels = { reasons: { f: ["map_status"] } } as never;
    const counted = boardPlays(plays, levels, "aim");
    expect(counted.map((p) => p.play.replay_hash)).toEqual(["a", "b", "c", "d"]);
    const rule = { decay: 0.5, best_play_per: "map_and_mods", value_field: "value" } as const;
    expect(decayingSum(counted, rule)).toBeCloseTo(600 + 500 * 0.5 + 300 * 0.25, 9);
    // one entry per map whatever the mods
    expect(decayingSum(counted, { ...rule, best_play_per: "map" })).toBeCloseTo(600 + 500 * 0.5, 9);
    // worked back over time: it never goes down, and ends at the same number
    const over = decayingSumOverTime(counted, rule).map((p) => p.sum);
    expect(over).toEqual([400, 500, 500 + 300 * 0.5, 600 + 500 * 0.5 + 300 * 0.25]);
    // the other value field
    expect(boardPlays(plays, levels, "aim", "value_before_rule")[0].value).toBe(405);
  });
});

describe("the pp / oO!ps choice", () => {
  it("names the columns for each choice and puts a play's best boards first", async () => {
    const w = await import("../src/data/worth");
    const play = { stats: JSON.stringify({ judged: true, reasons: [] }), pp: 200.4, pp_why: null, scored: JSON.stringify({ boards: {
      general: { value: 500, counts: true }, aim: { value: 640.6, counts: true }, speed: { value: 700, counts: false }, reading: { value: 610, counts: true }, streams: { value: 300, counts: true },
    } }) } as Play;
    expect(w.worthColumns().map((c) => c.label)).toEqual(["pp"]);
    w.setWorth("oops");
    expect(w.worthColumns().map((c) => c.label)).toEqual(["General"]);
    w.setOopsShow("top3");
    // Speed doesn't count this play, so it is not among the best three
    expect(w.bestBoards(play).map((x) => x.board.id)).toEqual(["aim", "reading", "general", "streams"]);
    w.setOopsShow("all");
    expect(w.worthColumns().map((c) => c.board)).toEqual(w.BOARDS.map((b) => b.id));
    expect(w.oopsText(play)).toBe("500");
    expect(w.oopsWhy(play, "speed")).toContain("too little for the Speed board");
    w.setWorth("pp");
    w.setOopsShow("general");
  });
});
