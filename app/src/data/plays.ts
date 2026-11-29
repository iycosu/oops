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
  /** pp by osu!'s published formula, worked out on this PC; null while not worked out, or when the play has none */
  pp: number | null;
  /** why the play has no pp: failed, mod, map, map_gone, score; null while not worked out or when it has a number */
  pp_why: string | null;
}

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
  if (!play.title) return "Map no longer in osu!lazer";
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
  notelocks: number;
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
    notelocks: sum((s) => s.notelocks),
    extra_presses: sum((s) => s.extra_presses),
  };
}

// ---- reading and syncing ---------------------------------------------------

/** Bring the app's record up to date with osu!lazer. */
export async function syncPlays(player: Player): Promise<SyncSummary> {
  if (isTauri()) return invoke("plays_sync", { userId: player.user_id, username: player.username });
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
  notelocks?: number | null;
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

/** Judge a few more plays and store the results. */
export async function judgeStep(player: Player, limit: number): Promise<{ done_now: number; remaining: number }> {
  if (isTauri()) return invoke("judge_step", { userId: player.user_id, limit });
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
      share_early: 0.56, slider_breaks: 2, tails_dropped: 5, ticks_missed: 0, notelocks: 1, extra_presses: 4, press_dist_mean_radii: 0.41,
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
  if (typeof s.notelocks === "number") out.push(count(s.notelocks, "notelock", "notelocks"));
  if (typeof s.extra_presses === "number") out.push(count(s.extra_presses, "extra press", "extra presses"));
  if (typeof s.press_dist_mean_radii === "number") out.push(`presses ${Math.round(s.press_dist_mean_radii * 100)}% of the way to the circle's edge on average`);
  if (s.failed && typeof s.notes_reached === "number" && typeof s.notes === "number") out.push(`failed after ${s.notes_reached} of ${s.notes} notes`);
  return out;
}

/** Is the scoring core inside this install there and answering? */
export async function checkCore(): Promise<{ format_version: number; cli_version: number; python: string; numpy?: string | null; pp_lazer_version?: string | null }> {
  if (isTauri()) return invoke("core_check");
  return { format_version: 1, cli_version: 1, python: "demo", numpy: "demo", pp_lazer_version: "demo" };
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
      pp: fail || i === 4 ? null : Math.round((120 + m[3] * 0.9 - miss * 9 - ok * 0.6 + (dt ? 80 : 0)) * 100) / 100,
      pp_why: fail ? "failed" : i === 4 ? "mod" : null,
      stats: i % 7 === 6 ? null : JSON.stringify({ judged: true, reasons: [], unstable_rate: 80 + Math.floor(rnd() * 900) / 10, offset_ms: Math.floor(rnd() * 120 - 60) / 10, share_early: 0.5, slider_breaks: miss % 3, tails_dropped: miss, ticks_missed: 0, notelocks: 0, extra_presses: 3, press_dist_mean_radii: 0.4 }),
    });
    t -= i % 14 === 13 ? 9 * 3600 : 240 + Math.floor(rnd() * 300);
  }
  return out;
}
