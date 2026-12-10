// The chosen player's plays, from the app's own database.
//
// Every screen that shows plays goes through this file. The database is the
// app's record: plays are added from osu!lazer and never removed, and the app
// keeps its own copy of each play's replay and beatmap file.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Player } from "./player";

export interface Play {
  replay_hash: string;
  user_id: number;
  online_id: number | null;
  /** seconds since 1970, UTC */
  date: number;
  /** lazer's grade number */
  rank: number | null;
  /** 0 to 1 */
  accuracy: number | null;
  max_combo: number | null;
  /** lazer's own JSON */
  mods: string | null;
  /** lazer's own JSON (hit counts) */
  statistics: string | null;
  /** why the play stays off the boards and levels, or null if it counts */
  off_boards: string | null;
  /** still in osu!lazer's data at the last sync */
  in_lazer: boolean;
  /** 1 the app has its own copy of the replay, 0 not yet, -1 it was already gone */
  archived: number;
  map_hash: string | null;
  beatmap_id: number | null;
  artist: string | null;
  title: string | null;
  difficulty_name: string | null;
  bpm: number | null;
  length_ms: number | null;
  ar: number | null;
  cs: number | null;
  od: number | null;
  map_archived: number | null;
  /** the map's status on the osu! website as lazer last knew it (lazer's own number) */
  map_status: number | null;
  /** the scoring core's play header as JSON text, once the play has been judged */
  stats: string | null;
  /** the play's map key and values on the boards as JSON text, once the model has valued it */
  scored: string | null;
  /** pp by osu!'s published formula, worked out on this PC; null while not worked out, or when the play has none */
  pp: number | null;
  /** why the play has no pp: failed, mod, map, map_gone, score; null while not worked out or when it has a number */
  pp_why: string | null;
  /**
   * The level of the play's map under the play's mods on each board, as JSON text by board id, from the core
   * that valued the play; null until the play is valued. Read it with `mapLevel`.
   */
  map_level: string | null;
  /** the boards on which the core marks that level as less sure, as JSON text; null when it says nothing */
  map_level_low_confidence: string | null;
}

const mapLevels = new Map<string, Record<string, unknown> | null>();

function levelTable(text: string | null): Record<string, unknown> | null {
  if (!text) return null;
  let out = mapLevels.get(text);
  if (out === undefined) {
    try {
      const got: unknown = JSON.parse(text);
      out = got && typeof got === "object" ? (got as Record<string, unknown>) : null;
    } catch {
      out = null;
    }
    mapLevels.set(text, out);
  }
  return out;
}

/** The level of a play's map (under the play's mods) on a board, in points; null when the core gave none. */
export function mapLevel(play: Play, board: string): number | null {
  const v = levelTable(play.map_level)?.[board];
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** Whether the core marks that level as less sure on this board. */
export function mapLevelUnsure(play: Play, board: string): boolean {
  return Boolean(levelTable(play.map_level_low_confidence)?.[board]);
}

/** A play's value on one board of the model. */
export interface BoardValue {
  value: number;
  value_before_rule: number;
  marks_lost: number;
  claimed: number;
  misses: number;
  counts: boolean;
}

const valued = new Map<string, Record<string, BoardValue> | null>();

/** A play's values on the model's boards, by board id; null if it has none. */
export function boardValues(play: Play): Record<string, BoardValue> | null {
  if (!play.scored) return null;
  const known = valued.get(play.scored);
  if (known !== undefined) return known;
  let out: Record<string, BoardValue> | null = null;
  try {
    const boards = (JSON.parse(play.scored) as { boards?: Record<string, BoardValue> }).boards;
    out = boards && Object.keys(boards).length ? boards : null;
  } catch {
    out = null;
  }
  valued.set(play.scored, out);
  return out;
}

/** A play's value on a board in points, if the board counts the play. */
export function boardValue(play: Play, board: string): number | null {
  const b = boardValues(play)?.[board];
  return b && b.counts && typeof b.value === "number" ? b.value : null;
}

export interface BoardLevel {
  level: number | null;
  plays_counted: number;
  enough: boolean;
  sureness: number | null;
  /** after each counted play, in the order played: the level, and the leaderboard total when the release defines one */
  series: { replay_sha256: string; played_at_unix: number; level: number; leaderboard?: number }[];
  /** the leaderboard number (a decaying sum of the best play per map), worked out by the core; null when the release doesn't define it */
  leaderboard?: Leaderboard | null;
}

/** A board's leaderboard number as the core gives it. */
export interface Leaderboard {
  /** the number now; null with no counted play */
  total: number | null;
  /** how many maps (with their mods) are in it */
  entries: number;
  /** each play counts this much of the one ranked above it */
  decay: number;
  best_play_per: string;
  value_field: string;
  /** every entry, best first, with what it adds to the total */
  ranked: {
    rank: number;
    replay_sha256: string;
    /** the play's value: the same number the play has everywhere else (since core 1.0.20 no miss rule is applied in the lists) */
    value: number;
    weight: number;
    adds: number;
    value_before_rule?: number;
    misses?: number;
    /** only when maps that are not ranked count as well (Settings): the map's status in the core's words */
    map_status?: string | null;
    /** true when the play is here only because such maps were asked to count */
    outside_ranked?: boolean;
  }[];
}

/**
 * A play's timing against what the model expected of this player on that map at the time (core 1.0.17).
 * `ratio` is the number to draw: the play's unstable rate over the expected one (0.92 = 8% tighter than expected).
 */
export interface LevelTiming {
  replay_sha256: string;
  played_at_unix: number;
  unstable_rate: number | null;
  expected_unstable_rate: number | null;
  ratio: number | null;
  /** the expectation rests on an early level: a screen may dim the dot, not hide it */
  few_plays_before: boolean;
  /** why there is no expected rate (the play failed or stopped early, or nothing counted before it); null when there is one */
  not_compared: string | null;
}

export interface Levels {
  stamp: { model: string; core_version: string } | null;
  board_list: { id: string; name: string }[];
  min_plays: number;
  boards: Record<string, BoardLevel>;
  /** per replay, why it was left out */
  reasons: Record<string, string[]>;
  /** each play's timing against what was expected of it, oldest first (absent from levels stored by an older core) */
  timing?: LevelTiming[];
  /** the map statuses beyond ranked and approved that counted in these levels (Settings); empty when none */
  also_statuses?: string[];
  /** the statuses the model's release lets a player add */
  addable_map_statuses?: string[];
  /** every status that counted, only when some were added */
  counted_map_statuses?: string[];
}

/** What the core's trend call gives for one series of points over time (core 1.0.17). All figures are null when `enough` is false. */
export interface Trend {
  enough: boolean;
  points: number;
  days: number;
  per_month: number | null;
  at_reference: number | null;
  latest: number | null;
  best: number | null;
  best_time: number | null;
}

export interface TrendSeries {
  /** [unix seconds, value], any order */
  points: [number, number][];
  /** the time the "then" figure is read at: the start of the time range chosen on the page */
  reference_time?: number | null;
  /** false for a series where higher is better */
  lower_is_better?: boolean;
}

/**
 * Trend figures for several series at once (one start of the core for a whole page). Every figure, and whether
 * there are enough points for one, is the core's: a screen draws what comes back and nothing else.
 */
export async function loadTrends(series: Record<string, TrendSeries>): Promise<Record<string, Trend>> {
  if (isTauri()) return invoke("trend", { series });
  // outside the desktop app there is no core: say "not enough" for every series, so nothing made up is drawn as a figure
  return Object.fromEntries(Object.entries(series).map(([id, s]) => [id, { enough: false, points: s.points.length, days: 0, per_month: null, at_reference: null, latest: null, best: null, best_time: null }]));
}

/** The core's id for a board of the made-up data: its name in small letters, except the board the release renamed and kept the id of. */
function demoBoardId(name: string): string {
  return name === "Cursor control" ? "aim_control" : name.toLowerCase().replace(/ /g, "_");
}

/** The player's level on each board, from every valued play. */
export async function loadLevels(player: Player): Promise<Levels> {
  if (isTauri()) return invoke<Levels>("levels", { userId: player.user_id });
  const names = ["General", "Aim", "Cursor control", "Speed", "Streams", "Spaced streams", "Finger control", "Reading", "Slider tech"];
  const boards: Record<string, BoardLevel> = {};
  names.forEach((n, i) => {
    const count = i === 5 ? 7 : 40 + i * 9;
    let level = 380 + i * 14;
    const series = Array.from({ length: count }, (_, k) => ({ replay_sha256: `d${k}`, played_at_unix: 1.79e9 + k * 86400, level: (level += Math.sin(k * 1.7 + i) * 6 + 1.6) }));
    // a made-up leaderboard: every sixth play is a new best on its map
    const best = series.filter((_, k) => k % 6 === 0).map((p, k) => ({ replay_sha256: `demo${k * 3 + i}`, value: p.level + 120 - k * 7 }));
    best.sort((a, b) => b.value - a.value);
    const ranked = best.map((e, k) => ({ rank: k + 1, ...e, weight: 0.95 ** k, adds: e.value * 0.95 ** k }));
    const total = ranked.reduce((a, e) => a + e.adds, 0);
    const withTotal = series.map((p, k) => ({ ...p, leaderboard: (total * (k + 1)) / series.length }));
    boards[demoBoardId(n)] = {
      level: series[series.length - 1].level, plays_counted: count, enough: count >= 20, sureness: 4, series: withTotal,
      leaderboard: { total, entries: ranked.length, decay: 0.95, best_play_per: "map_and_mods", value_field: "value", ranked },
    };
  });
  return { stamp: { model: "demo", core_version: "demo" }, board_list: names.map((n) => ({ id: demoBoardId(n), name: n })), min_plays: 20, also_statuses: [], addable_map_statuses: ["edited_locally", "not_submitted", "graveyard", "wip", "pending", "qualified", "loved"], boards, reasons: { a: ["map_status"], b: ["failed"], c: ["failed"], d: ["fun_mod"] } };
}

/** One map under one mod combination as the model sees it, with what is needed to read its numbers. */
export interface MapModel {
  entry: {
    scored: boolean;
    reasons?: string[];
    error?: string;
    key: [string, string, string] | null;
    map_level?: Record<string, number>;
    map_level_low_confidence?: Record<string, boolean>;
    counts?: Record<string, boolean>;
    /** one list per field, all equally long, one entry per circle and slider */
    notes?: Record<string, (number | string | boolean | null)[]>;
  };
  /** points = per_level x (level - reference_level) */
  points: { per_level: number; reference_level: number };
  /** the kinds of miss the model tells apart, in its own order */
  kinds: string[];
  /** per board id, the kinds of miss it is about (the first is its main one) */
  kinds_of_board: Record<string, string[]>;
  board_list: { id: string; name: string }[];
  stamp: { model: string; core_version: string } | null;
}

/** The timing the model expects on a map at given levels (the core's `expected_timing`). */
export interface MapTiming {
  scored?: boolean;
  /** one list per field, one entry per scoring note */
  notes?: {
    note_idx: number[];
    /** the level, in points, the note's timing is read at */
    level_timing: number[];
    /** the spread of the hit error among hits, real ms (the note's unstable rate is 10 times this) */
    spread_ms: number[];
    /** given the note is hit */
    p_300: number[];
    p_100: number[];
    p_50: number[];
    marks: number[];
    p_miss: number[];
  };
  map?: { notes: number; expected_misses: number; expected_100s: number; expected_50s: number; expected_accuracy: number; expected_unstable_rate: number };
}

/** One skill board's row of `MapBySkill`: per note under `notes`, summed over the map under `map`. */
export interface SkillRow<T> {
  /** the player's level on this board, in points: the level the row is read at */
  level: number;
  /** the weight the board puts on a miss on the note, and on its timing, as the board uses it */
  weight_miss: T;
  weight_timing: T;
  /** per note only: the chance of a miss at `level`, read clean (no miss before it) */
  p_miss?: T;
  /** the misses this board expects to count on the note; the timing marks it expects to lose on it */
  misses: T;
  timing: T;
}

/**
 * What each skill board expects to count on every note of a map, for misses and for timing, at given levels
 * (the core's `expected_by_skill`, core 1.0.22; iyc 2026-12-10 "the core should do it"). Every number a row
 * needs is here, per note and summed over the map: a screen adds, multiplies and sums none of it.
 * Per-note lists are in the order of `notes.note_idx`. Board ids: aim, aim_control, speed, streams,
 * spaced_streams, finger_control, reading.
 */
export interface MapBySkill {
  scored?: boolean;
  reasons?: string[];
  notes?: {
    note_idx: number[];
    boards: Record<string, SkillRow<number[]>>;
    /** the whole slider; null on circles. The head is one mark, the tail half, each tick or repeat a tenth. */
    slider_tech: {
      level: number;
      weight_head: number;
      weight_tail: number;
      weight_tick: number;
      ticks_and_repeats: (number | null)[];
      p_miss: (number | null)[];
      head_misses: (number | null)[];
      head_timing: (number | null)[];
      /** marks expected lost on the tail, and on the ticks and repeats; `marks` is the four together */
      tail: (number | null)[];
      ticks: (number | null)[];
      marks: (number | null)[];
      share_of_the_head: (number | null)[];
    };
    /** what no skill board holds, read at General. A weight can be negative on a fast note: not clamped. */
    leftover: SkillRow<number[]> & {
      miss_part_tap_rate: number[];
      miss_part_floor: number[];
      timing_part_plain: number[];
      timing_part_tap_rate: number[];
      timing_part_floor: number[];
      /** Aim's second copy of Spaced streams' share */
      aim_also_holds_miss: number[];
      aim_also_holds_timing: number[];
      /** the share of a slider's head that is the slider's own */
      held_by_slider_tech_miss: number[];
    };
    /** what earlier misses add to the chance of a miss on the note, read at General */
    earlier_misses: {
      level: number;
      p_miss_clean: number[];
      /** for a player at this level playing from the start */
      p_miss_carried: number[];
      added_map: number[];
      /** given what really happened before the note in this play; null without a play */
      p_miss_given: number[] | null;
      added_play: number[] | null;
    };
  };
  /** the same, summed over the map; a board's `notes` is how many notes it holds */
  map?: Record<string, Partial<SkillRow<number>> & Record<string, number | null>>;
}

/** What the core expects on a map at given levels: the timing, and (from core 1.0.22) the rows by skill. */
export interface MapExpected {
  timing: MapTiming;
  /** null from a core without the call, and outside the desktop app */
  bySkill: MapBySkill | null;
}

/**
 * Ask the core what it expects on a play's map (or on a map alone, under mods) at `levels`: one number of
 * points for everything, or the player's own points per board. One question to the core gives both the
 * timing and the rows by skill. With a play, the rows include "earlier misses, this play".
 */
export async function loadMapExpected(target: { replayHash: string } | { mapHash: string; mods: string }, levels: number | Record<string, number>): Promise<MapExpected> {
  if (isTauri()) {
    type Got = { timing: MapTiming; by_skill?: MapBySkill };
    const text = JSON.stringify(levels);
    const got = "replayHash" in target ? await invoke<Got>("play_map_model", { replayHash: target.replayHash, levels: text }) : await invoke<Got>("map_alone", { mapHash: target.mapHash, mods: target.mods, model: true, levels: text });
    return { timing: got.timing, bySkill: got.by_skill ?? null };
  }
  return { timing: await loadMapTiming(target, levels), bySkill: null };
}

/**
 * Ask the core what timing it expects on a play's map (or on a map alone, under mods) at `levels`:
 * one number of points for everything, or the player's own points per board.
 */
export async function loadMapTiming(target: { replayHash: string } | { mapHash: string; mods: string }, levels: number | Record<string, number>): Promise<MapTiming> {
  if (isTauri()) return (await loadMapExpected(target, levels)).timing;
  // outside the app: made-up numbers in the right shape, so the screens can be looked at
  const res = await fetch("/demo-map-model.json");
  if (!res.ok) throw new Error("Map analysis needs the desktop app.");
  const idx = (((await res.json()) as MapModel).entry.notes?.note_idx ?? []) as number[];
  const at = typeof levels === "number" ? levels : (levels.general ?? 500);
  const ease = Math.max(0.5, Math.min(2, 600 / Math.max(100, at)));
  const spread = idx.map((_, i) => (9 + 7 * Math.abs(Math.sin(i / 23)) + (i % 41 < 6 ? 14 : 0)) * ease);
  const p300 = spread.map((v) => Math.max(0.05, Math.min(0.995, 1.35 - v / 28)));
  const p50 = spread.map((v, i) => Math.max(0, (1 - p300[i]) * Math.min(0.5, v / 120)));
  const miss = spread.map((_v, i) => Math.min(0.9, 0.002 + (i % 41 < 6 ? 0.08 : 0.004) * ease));
  const n = idx.length;
  return {
    scored: true,
    notes: { note_idx: idx, level_timing: idx.map(() => at), spread_ms: spread, p_300: p300, p_100: p300.map((v, i) => 1 - v - p50[i]), p_50: p50, marks: p300.map((v) => (1 - v) * 0.7), p_miss: miss },
    map: { notes: n, expected_misses: miss.reduce((a, b) => a + b, 0), expected_100s: p300.reduce((a, v, i) => a + 1 - v - p50[i], 0), expected_50s: p50.reduce((a, b) => a + b, 0), expected_accuracy: p300.reduce((a, b) => a + b, 0) / Math.max(1, n), expected_unstable_rate: 10 * Math.sqrt(spread.reduce((a, v) => a + v * v, 0) / Math.max(1, n)) },
  };
}

const mapModels = new Map<string, Promise<MapModel>>();

/** What an export holds, or would hold. */
export interface ExportResult {
  /** who decided which plays are wanted: the core's own rule, or (until it has one) the plays its levels count */
  rule: "core" | "counted_by_levels";
  plays: number;
  maps: number;
  /** wanted plays whose replay or map file is no longer on this PC */
  files_gone: number;
  /** where the zip was written; null for a count, or when there was nothing to send */
  file: string | null;
  bytes?: number;
  already_sent: number;
  /** false while the levels have not been worked out, so nothing can be chosen yet */
  levels_known: boolean;
}

/** Bundle the plays the model's fit wants into one zip in Downloads (`dry`: only count them). */
export async function exportPlays(player: Player, dry: boolean, forget = false): Promise<ExportResult> {
  if (isTauri()) return invoke("export_plays", { userId: player.user_id, dry, forget });
  return { rule: "counted_by_levels", plays: dry ? 41 : 41, maps: 17, files_gone: 1, file: dry ? null : `C:\\Users\\you\\Downloads\\oops-${player.user_id}-2026-11-30.zip`, bytes: 2_400_000, already_sent: 12, levels_known: true };
}

/** A map with no play, as the Play inspector's playfield needs it. `mods` is "" or text like "HDDT". */
export async function inspectMapAlone(mapHash: string, mods: string): Promise<Inspect> {
  if (isTauri()) return invoke<Inspect>("map_alone", { mapHash, mods, model: false });
  const res = await fetch("/demo-inspect.json");
  if (!res.ok) throw new Error("Map analysis needs the desktop app.");
  const got = (await res.json()) as Inspect;
  return { ...got, notes: [], frames: [], presses: [] };
}

/** The same map as the model sees it. */
export function loadMapModelAlone(mapHash: string, mods: string): Promise<MapModel> {
  if (isTauri()) return invoke<MapModel>("map_alone", { mapHash, mods, model: true });
  return fetch("/demo-map-model.json").then((r) => {
    if (!r.ok) throw new Error("Map analysis needs the desktop app.");
    return r.json() as Promise<MapModel>;
  });
}

/** The map of a play as the model sees it under the play's mods. Takes up to a few seconds the first time. */
export function loadMapModel(replayHash: string): Promise<MapModel> {
  let got = mapModels.get(replayHash);
  if (!got) {
    got = isTauri()
      ? invoke<MapModel>("play_map_model", { replayHash })
      : fetch("/demo-map-model.json").then((r) => {
          if (!r.ok) throw new Error("Map analysis needs the desktop app.");
          return r.json() as Promise<MapModel>;
        });
    got.catch(() => mapModels.delete(replayHash)); // a failure can be tried again
    mapModels.set(replayHash, got);
    if (mapModels.size > 12) mapModels.delete(mapModels.keys().next().value as string); // each is about a megabyte
  }
  return got;
}

/** A level of the model's own scale as points. */
export function toPoints(level: number, m: MapModel): number {
  return m.points.per_level * (level - m.points.reference_level);
}

/**
 * The chance of one kind of miss on a note for a player at `points`, read
 * clean (no carry-over from earlier mistakes): 1 / (1 + e^(v - hard)), where
 * v is the player's level on the model's scale and `hard` the note's level
 * for that kind of miss. This is the model session's own formula.
 */
export function missChance(points: number, hard: number, m: MapModel): number {
  const v = points / m.points.per_level + m.points.reference_level;
  return 1 / (1 + Math.exp(v - hard));
}

/** The core's numbers for the skill pages, per group of plays; the app draws them and defines none. */
export interface SkillStats {
  groups: { id: string; plays: number; boards: Record<string, Record<string, unknown>> }[];
  settings?: Record<string, unknown>;
}

/** One approach-rate step of a comfort curve. A cost is null where the step has too little play: draw nothing there. */
export interface ArStep {
  /** the step's AR range; null at an open end */
  low: number | null;
  high: number | null;
  notes: number;
  misses: number;
  expected_misses: number;
  hits: number;
  /** misses over what the same notes cost at the player's own middle: 1.25 is 25% more */
  miss_cost: number | null;
  miss_cost_smooth: number | null;
  /** timing spread over expected: 1.05 is 5% wider */
  timing_cost: number | null;
  timing_cost_smooth: number | null;
  in_middle: boolean;
}

/** A player's own approach-rate comfort, measured against where they play most (core 1.0.19). A measurement: it changes no value. */
export interface ArCurve {
  /** notes behind the curve; 0 means nothing to draw */
  notes: number;
  /** the comfortable range to shade; null at an open end */
  middle_low: number | null;
  middle_high: number | null;
  /** "starts to cost you below AR x" / "above AR y"; null when no step passes a bar */
  comfort_low: number | null;
  comfort_high: number | null;
  low_decided_by: "misses" | "timing" | null;
  high_decided_by: "misses" | "timing" | null;
  /** false: too little play on that side of the middle; draw nothing there and say so */
  enough_low: boolean;
  enough_high: boolean;
  by_ar: ArStep[];
}

export interface ArComfort {
  /** plays without Hidden, and plays with it: each has its own curve */
  plain: ArCurve;
  hidden: ArCurve;
  /** the bars a cost has to pass to count as "starts to cost you" */
  miss_bar: number;
  timing_bar: number;
}

/** A group's approach-rate comfort from the skill pages' numbers; null when the group has none (draw nothing). */
export function arComfort(group: SkillStats["groups"][number] | undefined): ArComfort | null {
  const c = group?.boards?.reading?.ar_comfort as ArComfort | null | undefined;
  return c && c.plain && c.hidden ? c : null;
}

/** A made-up comfort curve for the browser, so the graph can be looked at: comfortable from AR 9.2 to 9.6, costly either side. */
function demoArComfort(): ArComfort {
  const edges = [6, 7, 8, 8.4, 8.8, 9, 9.2, 9.4, 9.6, 9.8, 10, 10.3, 10.7];
  const curve = (centre: number, thinBelow: number): ArCurve => {
    const by_ar: ArStep[] = edges.map((low, i) => {
      const high = i + 1 < edges.length ? edges[i + 1] : null;
      const mid = high === null ? low + 0.2 : (low + high) / 2;
      const far = Math.abs(mid - centre);
      const notes = Math.round(60000 * Math.exp(-far * far * 2.2));
      const thin = low < thinBelow || notes < 1500;
      const cost = 1 + Math.max(0, far - 0.25) * (mid < centre ? 1.6 : 0.9);
      return {
        low,
        high,
        notes,
        misses: Math.round(notes * 0.004 * cost),
        expected_misses: Math.round(notes * 0.004),
        hits: Math.round(notes * 0.97),
        miss_cost: thin ? null : cost * (1 + 0.06 * Math.sin(i * 2.1)),
        miss_cost_smooth: thin ? null : cost,
        timing_cost: thin ? null : 1 + Math.max(0, far - 0.3) * 0.08,
        timing_cost_smooth: thin ? null : 1 + Math.max(0, far - 0.3) * 0.08,
        in_middle: far < 0.25,
      };
    });
    return { notes: by_ar.reduce((n, r) => n + r.notes, 0), middle_low: centre - 0.2, middle_high: centre + 0.2, comfort_low: centre - 0.4, comfort_high: centre + 0.6, low_decided_by: "misses", high_decided_by: "misses", enough_low: true, enough_high: true, by_ar };
  };
  return { plain: curve(9.4, 8.4), hidden: { ...curve(10.15, 9.4), comfort_high: null, enough_high: false }, miss_bar: 1.25, timing_bar: 1.05 };
}

/** The skill pages' numbers for groups of plays (one per session and one for the whole range). */
export async function loadSkillStats(player: Player, groups: { id: string; plays: string[] }[], levels: Record<string, Record<string, number>> | null): Promise<SkillStats> {
  if (isTauri()) return invoke("skill_stats", { userId: player.user_id, groups, levels });
  // outside the desktop app: one real answer, reused for every group, wobbling a little so lines are not flat
  const r = await fetch("/demo-skill-stats.json");
  if (!r.ok) throw new Error("The skill pages need the desktop app.");
  const demo = (await r.json()) as SkillStats;
  // the made-up file predates the comfort curve: add a made-up one so the graph has something to draw
  const reading = demo.groups[0]?.boards?.reading;
  if (reading && !reading.ar_comfort) reading.ar_comfort = demoArComfort();
  const wobble = (o: unknown, k: number): unknown =>
    typeof o === "number" ? o * (1 + 0.12 * Math.sin(k * 1.7)) : Array.isArray(o) ? o : o && typeof o === "object" ? Object.fromEntries(Object.entries(o).map(([key, v]) => [key, wobble(v, k)])) : o;
  return { ...demo, groups: groups.map((g, i) => ({ id: g.id, plays: g.plays.length, boards: (i ? wobble(demo.groups[0].boards, i) : demo.groups[0].boards) as SkillStats["groups"][number]["boards"] })) };
}

/** Why a play is left out of levels, in words. */
export const LEFT_OUT_REASONS: Record<string, string> = {
  failed: "failed",
  incomplete: "did not reach the end of the map",
  fun_mod: "played with a mod the model does not read",
  too_short: "map too short",
  too_few_hits: "too few notes hit",
  wrong_map: "the map was updated since the play",
  map_status: "map not ranked",
  map_status_unknown: "map's status not known yet",
  signed_out: "played while signed out",
  no_table: "the map could not be scored",
  auto_mod: "Relax, Autopilot or Auto",
  no_notes: "the map has no notes",
  not_modelled: "the map is outside what the model reads (a slider or note far beyond anything normal)",
  core_too_long: "the model never finished on this beatmap",
  core_failed: "the model stopped with an error on this play",
  mode: "not osu!standard",
  unreadable: "the files could not be read",
};

/** Why a play has no pp, in words. */
export const NO_PP_REASONS: Record<string, string> = {
  failed: "Failed plays get no pp",
  mod: "This play used a mod the app's pp calculation doesn't cover",
  map: "The app couldn't read this map's file",
  map_gone: "The map's file is no longer on this PC",
  score: "The play's numbers are incomplete",
};

/** A play's pp as shown: a whole number like the game shows, a dash when it has none, nothing while waiting. */
export function ppText(play: Play): string {
  if (typeof play.pp === "number") return String(Math.round(play.pp));
  return play.pp_why ? "—" : "";
}

/** How many of the player's plays have no pp yet. */
export async function ppWaiting(player: Player): Promise<number> {
  if (isTauri()) return invoke("pp_waiting", { userId: player.user_id });
  return 0;
}

/** Work out pp for a few more of the player's plays. Call until `remaining` is 0. */
export async function ppStep(player: Player, limit: number): Promise<{ done_now: number; remaining: number }> {
  if (isTauri()) return invoke("pp_step", { userId: player.user_id, limit });
  return { done_now: 0, remaining: 0 };
}

export interface SyncSummary {
  total: number;
  new: number;
  gone_from_lazer: number;
  to_archive: number;
  /** with "both" as the source: what was read from osu!stable beside osu!lazer */
  from_stable?: { plays: number; also_in_lazer: number; problem: string | null };
}

/** A new session starts after this long without a play. */
export const SESSION_GAP_SECONDS = 2 * 60 * 60;

const MAP_STATUS: Record<number, string> = {
  [-4]: "Edited locally",
  [-3]: "Not submitted",
  [-2]: "Graveyard",
  [-1]: "WIP",
  0: "Pending",
  1: "Ranked",
  2: "Approved",
  3: "Qualified",
  4: "Loved",
};

/** The map's status in words, or null when it isn't known. */
export function mapStatus(play: Play): string | null {
  return play.map_status === null || play.map_status === undefined ? null : (MAP_STATUS[play.map_status] ?? null);
}

/** Ranked and approved maps are the ordinary case and need no label. */
export function mapStatusTag(play: Play): string | null {
  return play.map_status === 1 || play.map_status === 2 ? null : mapStatus(play);
}

export const OFF_BOARDS_REASONS: Record<string, string> = {
  signed_out: "Played while signed out",
  guest: "Played on the guest account",
};

const GRADES: Record<number, string> = { [-1]: "F", 0: "D", 1: "C", 2: "B", 3: "A", 4: "S", 5: "S+", 6: "SS", 7: "SS+" };

/** lazer's grade as a letter. "+" marks the silver grades (Hidden or Flashlight). */
export function grade(play: Play): string {
  return play.rank === null ? "" : (GRADES[play.rank] ?? "");
}

export function failed(play: Play): boolean {
  return play.rank === -1;
}

/** Mod acronyms, with a changed speed shown (e.g. "DT 1.3x"). */
export function modList(play: Play): string[] {
  try {
    const mods = JSON.parse(play.mods || "[]") as { acronym: string; settings?: { speed_change?: number } }[];
    return mods.map((m) => (m.settings?.speed_change ? `${m.acronym} ${m.settings.speed_change}x` : m.acronym));
  } catch {
    return [];
  }
}

/** How fast the map was played: 1.5 for DT, 0.75 for HT, or the set speed. */
export function speed(play: Play): number {
  try {
    const mods = JSON.parse(play.mods || "[]") as { acronym: string; settings?: { speed_change?: number } }[];
    for (const m of mods) {
      if (m.acronym === "DT" || m.acronym === "NC") return m.settings?.speed_change ?? 1.5;
      if (m.acronym === "HT" || m.acronym === "DC") return m.settings?.speed_change ?? 0.75;
    }
  } catch {
    // fall through
  }
  return 1;
}

export interface HitCounts {
  great: number;
  ok: number;
  meh: number;
  miss: number;
}

/** 300 / 100 / 50 / miss as lazer counted them. */
export function hits(play: Play): HitCounts {
  try {
    const s = JSON.parse(play.statistics || "{}") as Record<string, number>;
    return { great: s.great ?? 0, ok: s.ok ?? 0, meh: s.meh ?? 0, miss: s.miss ?? 0 };
  } catch {
    return { great: 0, ok: 0, meh: 0, miss: 0 };
  }
}

export function mapName(play: Play): string {
  if (!play.title) return "Map no longer in osu!";
  return `${play.artist ?? "?"} - ${play.title} [${play.difficulty_name ?? "?"}]`;
}

export interface Session {
  /** plays in the order they were made */
  plays: Play[];
  start: number;
  end: number;
}

/** Group plays into sessions, newest session first. Sessions are not stored. */
export function sessions(plays: Play[]): Session[] {
  const ordered = [...plays].sort((a, b) => a.date - b.date);
  const out: Session[] = [];
  for (const p of ordered) {
    const last = out[out.length - 1];
    if (last && p.date - last.end <= SESSION_GAP_SECONDS) {
      last.plays.push(p);
      last.end = p.date;
    } else {
      out.push({ plays: [p], start: p.date, end: p.date });
    }
  }
  return out.reverse();
}

/** A session is "in progress" while its last play is no older than the gap that would start a new one. */
export function sessionInProgress(session: Session | undefined, nowSeconds: number): boolean {
  return !!session && nowSeconds - session.end <= SESSION_GAP_SECONDS;
}

/** The numbers of one session (or any list of plays), from what is stored for each play. */
export interface SessionSummary {
  plays: number;
  passed: number;
  failed: number;
  /** seconds from the first play's end to the last play's end */
  span: number;
  /** means over the plays that have the number; null when none do */
  accuracy: number | null;
  ur: number | null;
  misses: number;
  /** from judging; counted over the plays judged so far */
  judged: number;
  slider_breaks: number;
  tails_dropped: number;
  wrongNoteMisses: number;
  extra_presses: number;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function summarise(list: Play[]): SessionSummary {
  const stats = list.map(storedStats).filter((s): s is PlayStats => !!s && s.judged);
  const sum = (pick: (s: PlayStats) => number | null | undefined) => stats.reduce((a, s) => a + (pick(s) ?? 0), 0);
  const dates = list.map((p) => p.date);
  const failedCount = list.filter(failed).length;
  return {
    plays: list.length,
    passed: list.length - failedCount,
    failed: failedCount,
    span: list.length ? Math.max(...dates) - Math.min(...dates) : 0,
    accuracy: mean(list.map((p) => p.accuracy).filter((a): a is number => typeof a === "number")),
    ur: mean(stats.map((s) => s.unstable_rate).filter((u): u is number => typeof u === "number")),
    misses: list.reduce((a, p) => a + hits(p).miss, 0),
    judged: stats.length,
    slider_breaks: sum((s) => s.slider_breaks),
    tails_dropped: sum((s) => s.tails_dropped),
    wrongNoteMisses: sum((s) => s.wrong_note_misses),
    extra_presses: sum((s) => s.extra_presses),
  };
}

// ---- reading and syncing ---------------------------------------------------

/** Bring the app's record up to date with osu!lazer. */
/** Whether plays of osu!lazer's guest account are brought in as the player's own (Settings). Off unless they say so. */
export function guestPlaysOn(): boolean {
  try {
    return localStorage.getItem("oops.guests") === "on";
  } catch {
    return false;
  }
}

export function setGuestPlays(on: boolean) {
  try {
    localStorage.setItem("oops.guests", on ? "on" : "off");
  } catch {
    // it holds until the app is closed
  }
  document.dispatchEvent(new CustomEvent("oops:guests-changed"));
}

export async function syncPlays(player: Player): Promise<SyncSummary> {
  if (isTauri()) return invoke("plays_sync", { userId: player.user_id, username: player.username, guests: guestPlaysOn() });
  return { total: demoPlays().length, new: 0, gone_from_lazer: 1, to_archive: 0 };
}

/**
 * A fingerprint of osu!lazer's database file. It changes whenever lazer saves
 * anything, so comparing two of them says whether it's worth reading again.
 * Costs almost nothing to ask for. Null when the file can't be looked at.
 */
export async function lazerStamp(): Promise<string | null> {
  if (isTauri()) return invoke("lazer_stamp");
  return "demo";
}

const DEMO_SKILLS = ["aim", "aim_control", "speed", "streams", "spaced_streams", "finger_control", "reading", "slider_tech"];

/**
 * Made-up map levels on every board for the browser: General as given, and each skill somewhere under or a
 * little over it, a different three on top from one map to the next (the same map always gets the same ones).
 */
function demoMapLevels(map: number, general: number): Record<string, number> {
  const out: Record<string, number> = { general };
  DEMO_SKILLS.forEach((id, k) => {
    const place = (k * 3 + map * 5) % DEMO_SKILLS.length; // 0 is this map's strongest skill
    out[id] = Math.round((general * (1.04 - place * 0.07)) * 10) / 10;
  });
  return out;
}

/** Every play of the chosen player, newest first. */
export async function listPlays(player: Player): Promise<Play[]> {
  if (isTauri()) return invoke("plays_list", { userId: player.user_id });
  return demoPlays();
}

/** Copy a few more plays' files into the app's own store. */
export async function keepFiles(player: Player, limit: number): Promise<{ done_now: number; remaining: number }> {
  if (isTauri()) return invoke("plays_keep_files", { userId: player.user_id, limit });
  return { done_now: 0, remaining: 0 };
}

/** What judging one play by lazer's rules gives back (the scoring core's play header). */
export interface PlayStats {
  judged: boolean;
  reasons: string[];
  error?: string;
  failed?: boolean;
  notes?: number;
  notes_reached?: number;
  unstable_rate?: number | null;
  /** average hit error in ms; above zero is late */
  offset_ms?: number | null;
  /** 0 to 1 */
  share_early?: number | null;
  slider_breaks?: number | null;
  tails_dropped?: number | null;
  ticks_missed?: number | null;
  /** misses where the press landed on another visible note */
  wrong_note_misses?: number | null;
  extra_presses?: number | null;
  press_dist_mean_radii?: number | null;
}

const judged = new Map<string, PlayStats>(); // kept for as long as the window is open
const parsed = new WeakMap<Play, PlayStats | null>();

/** A play's stored judged numbers, or null if it hasn't been judged yet. */
export function storedStats(play: Play): PlayStats | null {
  if (!play.stats) return null;
  if (!parsed.has(play)) {
    let value: PlayStats | null = null;
    try {
      value = JSON.parse(play.stats) as PlayStats;
    } catch {
      value = null;
    }
    parsed.set(play, value);
  }
  return parsed.get(play) ?? null;
}

/** How many of the player's plays haven't been judged yet. */
export async function judgeWaiting(player: Player): Promise<number> {
  if (isTauri()) return invoke("judge_waiting", { userId: player.user_id });
  return 0;
}

/** The most processor cores judging may use on this PC: all but one, and never more than 16. */
export function mostJudgeWorkers(): number {
  const cores = typeof navigator !== "undefined" && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 1;
  return Math.max(1, Math.min(16, cores - 1));
}

/** How many processor cores judging uses: 1 unless the player chose more in Settings. */
export function judgeWorkers(): number {
  try {
    const v = Number(localStorage.getItem("oops.judge-workers"));
    return Number.isInteger(v) && v >= 1 ? Math.min(v, mostJudgeWorkers()) : 1;
  } catch {
    return 1;
  }
}

export function saveJudgeWorkers(n: number) {
  try {
    localStorage.setItem("oops.judge-workers", String(n));
  } catch {
    // it stays at one
  }
}

/** Judge a few more plays and store the results. */
export async function judgeStep(player: Player, limit: number): Promise<{ done_now: number; remaining: number }> {
  const workers = judgeWorkers();
  if (isTauri()) return invoke("judge_step", { userId: player.user_id, limit: limit * workers, workers });
  return { done_now: 0, remaining: 0 };
}

/** Judge one play with the scoring core. Takes a fraction of a second. */
export async function judgePlay(replayHash: string): Promise<PlayStats> {
  const known = judged.get(replayHash);
  if (known) return known;
  let stats: PlayStats;
  if (isTauri()) {
    stats = (await invoke<{ header: PlayStats }>("play_judge", { replayHash })).header;
  } else {
    stats = {
      judged: true, reasons: [], failed: false, notes: 611, notes_reached: 611, unstable_rate: 93.8, offset_ms: -2.4,
      share_early: 0.56, slider_breaks: 2, tails_dropped: 5, ticks_missed: 0, wrong_note_misses: 1, extra_presses: 4, press_dist_mean_radii: 0.41,
    };
  }
  judged.set(replayHash, stats);
  return stats;
}

// ---- the Play inspector's data ------------------------------------------------

/** One object of the map, for drawing. Times are the map's own ms; positions osu! pixels. */
export interface InspectObject {
  i: number;
  kind: "circle" | "slider" | "spinner" | string;
  t: number;
  end: number;
  x: number;
  y: number;
  slides?: number;
  path?: [number, number][];
  ticks?: [number, [number, number], string][];
  tail_t?: number;
}

/** What happened on one note in the play (the scoring core's per-note record). */
export interface InspectNote {
  note_idx: number;
  reached: number;
  judgement: number | null;
  hit_err_ms: number | null;
  off_dist: number | null;
  off_along: number | null;
  off_side: number | null;
  key: number | null;
  miss_type: string | null;
  wrong_note: number | null;
  press_err_ms: number | null;
  press_dist: number | null;
  /** hits: how long the cursor had been on the circle when the key went down, real ms */
  on_circle_ms?: number | null;
  /** hits: the cursor's top speed on the move into the note, and its speed at the press (osu! pixels per second) */
  cur_top_px?: number | null;
  cur_press_px?: number | null;
  /** hits: the hardest braking on that move (osu! pixels per second squared) */
  cur_brake_px?: number | null;
  /** hits: root mean square of the jerk on that move (osu! pixels per second cubed) */
  cur_jerk_px?: number | null;
  extra_presses: number | null;
  extra_double: number | null;
  extra_stray: number | null;
  slider_break: number | null;
  sb_cause: string | null;
  ticks: number | null;
  ticks_missed: number | null;
  tail_dropped: number | null;
}

export interface Inspect {
  header: PlayStats & Record<string, unknown>;
  map: { rate: number; radius_px: number; od_eff: number; ar_eff: number; cs_eff: number; preempt_ms: number; hard_rock: boolean } | null;
  objects: InspectObject[];
  notes: InspectNote[];
  /** the map-side measurements of every object, by name */
  facts: Record<string, number | string | null>[];
  /** the cursor: [time, x, y, keys] */
  frames: [number, number, number, number][];
  /** every key press: [time, x, y, key (1 or 2), time released] */
  presses: [number, number, number, number, number][];
}

/** The cursor's motion at every frame of one play, from the core. Lists of equal length; null where there is no value yet. */
export interface CursorTrace {
  traced: boolean;
  error?: string;
  rate: number;
  /** real milliseconds (the map's own time divided by the play's speed) */
  t_real_ms: number[];
  /** osu! pixels per second (the 512 by 384 playfield's, as the map is played) */
  speed_px: (number | null)[];
  /** osu! pixels per second squared */
  accel_px: (number | null)[];
  /** osu! pixels per second cubed */
  jerk_px: (number | null)[];
}

/** Ask the core for one play's cursor trace. About half a megabyte: made when a play is opened, and never stored. */
export async function loadCursorTrace(replayHash: string): Promise<CursorTrace> {
  if (isTauri()) return invoke<CursorTrace>("play_inspect", { replayHash, trace: true });
  // the example: a made-up trace along the example play's own cursor frames
  const res = await fetch("/demo-inspect.json");
  const frames = ((await res.json()) as Inspect).frames;
  const t = frames.map((f) => f[0]);
  const speed = frames.map((f, i) => (i ? Math.hypot(f[1] - frames[i - 1][1], f[2] - frames[i - 1][2]) / 30 / Math.max(1, f[0] - frames[i - 1][0]) * 1000 : null));
  const accel = speed.map((v, i) => (i > 1 && v !== null && speed[i - 1] !== null ? ((v - (speed[i - 1] as number)) / Math.max(1, t[i] - t[i - 1])) * 1000 : null));
  const jerk = accel.map((v, i) => (i > 2 && v !== null && accel[i - 1] !== null ? ((v - (accel[i - 1] as number)) / Math.max(1, t[i] - t[i - 1])) * 1000 : null));
  return { traced: true, rate: 1, t_real_ms: t, speed_px: speed, accel_px: accel, jerk_px: jerk };
}

/** Everything the Play inspector shows for one play. Takes up to a second or two. */
export async function inspectPlay(replayHash: string): Promise<Inspect> {
  if (isTauri()) return invoke<Inspect>("play_inspect", { replayHash });
  // Working on the screens in a plain browser: a sample file, if one was put beside the page.
  const res = await fetch("/demo-inspect.json");
  if (!res.ok) throw new Error("The Play inspector needs the desktop app.");
  return (await res.json()) as Inspect;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** A play's judged numbers as short phrases, in reading order. */
export function statsPhrases(s: PlayStats): string[] {
  if (!s.judged) {
    const why: Record<string, string> = {
      replay_gone: "the replay file is no longer on this PC",
      map_gone: "the beatmap file is no longer on this PC",
      mode: "not an osu!standard play",
      auto_mod: "played with Relax, Autopilot or Auto",
      unreadable: "the replay or beatmap could not be read",
      core_too_long: "the model never finished on this beatmap, so the app stopped it and moved on (please report the map)",
      core_failed: "the model stopped with an error on this play (please report the map)",
    };
    return [`Can't be judged: ${s.reasons.map((r) => why[r] ?? r).join(", ") || "no reason given"}`];
  }
  const out: string[] = [];
  if (typeof s.unstable_rate === "number") out.push(`UR ${s.unstable_rate.toFixed(1)}`);
  if (typeof s.offset_ms === "number") {
    const ms = Math.abs(s.offset_ms).toFixed(1);
    const side = s.offset_ms > 0.05 ? `${ms} ms late` : s.offset_ms < -0.05 ? `${ms} ms early` : "on time";
    const early = typeof s.share_early === "number" ? ` (${Math.round(s.share_early * 100)}% of hits early)` : "";
    out.push(`hits ${side} on average${early}`);
  }
  if (typeof s.slider_breaks === "number") out.push(count(s.slider_breaks, "slider break", "slider breaks"));
  if (typeof s.tails_dropped === "number") out.push(count(s.tails_dropped, "slider end dropped", "slider ends dropped"));
  if (typeof s.ticks_missed === "number") out.push(count(s.ticks_missed, "slider tick missed", "slider ticks missed"));
  if (typeof s.wrong_note_misses === "number") out.push(count(s.wrong_note_misses, "wrong-note miss", "wrong-note misses"));
  if (typeof s.extra_presses === "number") out.push(count(s.extra_presses, "extra press", "extra presses"));
  if (typeof s.press_dist_mean_radii === "number") out.push(`presses ${Math.round(s.press_dist_mean_radii * 100)}% of the way to the circle's edge on average`);
  if (s.failed && typeof s.notes_reached === "number" && typeof s.notes === "number") out.push(`failed after ${s.notes_reached} of ${s.notes} notes`);
  return out;
}

/** Is the scoring core inside this install there and answering? */
export async function checkCore(): Promise<{ format_version: number; cli_version: number; python: string; numpy?: string | null; pp_lazer_version?: string | null; stamp_text?: string | null; stamp_error?: string | null; reference_check?: { passed: boolean } | null; trainer?: { zone_target_points?: number; zone_half_width_points?: number; playable_points?: [number, number] } | null }> {
  if (isTauri()) return invoke("core_check");
  return { format_version: 1, cli_version: 1, python: "demo", numpy: "demo", pp_lazer_version: "demo", stamp_text: "demo", reference_check: null };
}

// Outside the desktop app (developing the screens in a browser): made-up plays.
function demoPlays(): Play[] {
  const maps = [
    ["Example Artist", "First Song", "Insane", 180, 95000],
    ["Another Band", "Second Track (Cut Ver.)", "Extra", 200, 62000],
    ["Someone", "A Long One", "Marathon", 172, 410000],
    ["Example Artist", "Fast Thing", "Another", 240, 121000],
  ] as const;
  const out: Play[] = [];
  let t = Math.floor(Date.UTC(2026, 10, 27, 23, 0, 0) / 1000);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 60; i++) {
    const m = maps[Math.floor(rnd() * maps.length)];
    const miss = Math.floor(rnd() * 12);
    const ok = Math.floor(rnd() * 60);
    const dt = rnd() < 0.2;
    const fail = rnd() < 0.08;
    out.push({
      replay_hash: `demo${i}`, user_id: i === 5 ? 1 : 1234567, online_id: i, date: t,
      rank: fail ? -1 : miss === 0 ? 4 : 3, accuracy: 0.99 - miss * 0.004 - ok * 0.0008, max_combo: 900 - miss * 60,
      mods: dt ? '[{"acronym":"DT"}]' : rnd() < 0.2 ? '[{"acronym":"HD"}]' : "[]",
      statistics: JSON.stringify({ great: 600 - ok, ok, meh: Math.floor(rnd() * 4), miss }),
      off_boards: i === 5 ? "signed_out" : null, in_lazer: i !== 9, archived: 1,
      map_hash: `map${m[1]}`, beatmap_id: 100 + maps.indexOf(m), artist: m[0], title: m[1], difficulty_name: m[2],
      bpm: m[3], length_ms: m[4], ar: 9.3, cs: 4, od: 8.5, map_archived: 1, map_status: i % 11 === 3 ? 4 : 1,
      scored: fail || i % 7 === 6 ? null : JSON.stringify({ map_key: [`map${m[1]}`, dt ? "DT" : "NM", ""], boards: { general: { value: Math.round(420 + m[3] * 0.6 - miss * 11 + (dt ? 90 : 0)), value_before_rule: 0, marks_lost: miss, claimed: 600, misses: miss, counts: i % 9 !== 2 } } }),
      // the map's level: what a play with nothing lost is worth, so every value above sits at or under it
      map_level: fail || i % 7 === 6 ? null : JSON.stringify(demoMapLevels(maps.indexOf(m), 420 + m[3] * 0.6 + (dt ? 90 : 0))),
      map_level_low_confidence: fail || i % 7 === 6 ? null : JSON.stringify({ general: i % 10 === 8 }),
      pp: fail || i === 4 ? null : Math.round((120 + m[3] * 0.9 - miss * 9 - ok * 0.6 + (dt ? 80 : 0)) * 100) / 100,
      pp_why: fail ? "failed" : i === 4 ? "mod" : null,
      stats: i % 7 === 6 ? null : JSON.stringify({ judged: true, reasons: [], unstable_rate: 80 + Math.floor(rnd() * 900) / 10, offset_ms: Math.floor(rnd() * 120 - 60) / 10, share_early: 0.5, slider_breaks: miss % 3, tails_dropped: miss, ticks_missed: 0, wrong_note_misses: 0, extra_presses: 3, press_dist_mean_radii: 0.4 }),
    });
    t -= i % 14 === 13 ? 9 * 3600 : 240 + Math.floor(rnd() * 300);
  }
  return out;
}
