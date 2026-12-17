// The trainer: what it chooses from and how it chooses. The numbers it
// chooses by (each map's level on each board) are the model's; the rules in
// this file and the settings beside it are the trainer's own.
import { forgetAlikeLibrary } from "./alike";
import { invoke, isTauri } from "@tauri-apps/api/core";
import settings from "./trainer-settings.json";
import { judgeWorkers } from "./plays";
import type { Player } from "./player";

export const TRAINER = settings;

/**
 * The zone: how far above the player's level a map's level should sit, how
 * wide the zone is, and the range the fit's players show to be hard but
 * playable. These are the release's (boards.json, "trainer"), read through
 * the core by `useReleaseZone`; the values here only stand until it answers
 * (and in the example outside the desktop app).
 */
export const ZONE = { target: 150, half_width: 50, playable: [100, 300] as [number, number], from_release: false };

/** Take the zone from the loaded release. */
export function useReleaseZone(block: { zone_target_points?: number; zone_half_width_points?: number; playable_points?: [number, number] } | null | undefined) {
  if (!block) return;
  if (typeof block.zone_target_points === "number") ZONE.target = block.zone_target_points;
  if (typeof block.zone_half_width_points === "number") ZONE.half_width = block.zone_half_width_points;
  if (Array.isArray(block.playable_points) && block.playable_points.length === 2) ZONE.playable = block.playable_points;
  ZONE.from_release = true;
}

/** How a mod combination is named on screen. */
export const modName = (mods: string) => (mods === "" ? "No mod" : (mods.match(/.{2}/g) ?? [mods]).join(" "));

export interface LibraryMap {
  map_hash: string;
  beatmap_id: number | null;
  artist: string | null;
  title: string | null;
  difficulty_name: string | null;
  /** who made the map; missing or null until the library was read again after app 0.3.1, and from a lazer database that does not say */
  mapper?: string | null;
  bpm: number | null;
  length_ms: number | null;
  status: number | null;
  stars: number | null;
}

/** One map under one mod combination, as the model rates it. */
export interface Candidate {
  map_hash: string;
  mods: string;
  /** the map's level on each board, in points */
  levels: Record<string, number>;
  /** boards a full play of it would not count on */
  not_counting: string[];
  /** boards where the level is beyond what the model has seen played */
  low_confidence: string[];
}

export interface TrainerData {
  library: LibraryMap[];
  candidates: Candidate[];
  /** maps suggested in the last days */
  recent: string[];
  /** the player's highest pp plays with their maps' levels, best first */
  top_pp: PpSource[];
}

export interface Progress {
  done_now: number;
  remaining: number;
  total: number;
}

export type Mode = "weak" | "balanced" | "chosen";

export interface Pick {
  candidate: Candidate;
  /** the skill this map was chosen for */
  board: string;
}

export interface Ask {
  mode: Mode;
  /** the boards to train when the mode is "chosen" */
  chosen: string[];
  /** the mod combinations the player allows */
  mods: string[];
  count: number;
  /** a body area is at 7 or above today: easier maps */
  lighter: boolean;
  /** how far above the player's level a map's level should sit, in points (the player sets it) */
  target: number;
}

/** The zone a map's level must be in, as points above the player's level. */
export function zone(ask: { target: number; lighter: boolean }): [number, number] {
  const mid = ask.target + (ask.lighter ? TRAINER.lighter_shift_points : 0);
  return [mid - ZONE.half_width, mid + ZONE.half_width];
}

/** Which skill each of the set's maps is for, in order. */
export function focusBoards(ask: Ask, levels: Record<string, number | null>, boards: string[], rng: () => number = Math.random): string[] {
  const have = boards.filter((b) => b !== "general" && typeof levels[b] === "number");
  if (!have.length) return [];
  const shuffled = (list: string[]) => [...list].map((b) => [rng(), b] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const round = (list: string[], n: number) => {
    const out: string[] = [];
    while (list.length && out.length < n) out.push(...shuffled(list));
    return out.slice(0, n);
  };
  if (ask.mode === "chosen") {
    const picked = have.filter((b) => ask.chosen.includes(b));
    return round(picked.length ? picked : have, ask.count);
  }
  if (ask.mode === "balanced") return round(have, ask.count);
  // weak skills: about half of the maps on the lowest few skills, the rest on the others
  const byLevel = [...have].sort((a, b) => (levels[a] as number) - (levels[b] as number));
  const weak = byLevel.slice(0, TRAINER.weak_skills);
  const rest = byLevel.slice(TRAINER.weak_skills);
  const weakCount = rest.length ? Math.max(1, Math.round(ask.count * TRAINER.weak_share)) : ask.count;
  const [w, r] = [round(weak, weakCount), round(rest, ask.count - weakCount)];
  const out: string[] = [];
  while (w.length || r.length) {
    if (w.length) out.push(w.shift() as string);
    if (r.length) out.push(r.shift() as string);
  }
  return out;
}

/**
 * One map for one skill: a map whose level on that skill is inside the zone
 * around the player's target above their own level, that counts on the skill, and that isn't in
 * `not` (played or suggested lately, or already in the set). When nothing is
 * inside the zone, the zone is widened once to twice its width.
 */
export function pickFor(board: string, level: number, candidates: Candidate[], ask: Ask, not: Set<string>, rng: () => number = Math.random): Candidate | null {
  const [low, high] = zone(ask);
  for (const widen of [0, (high - low) / 2]) {
    const pool = candidates.filter((c) => {
      const lv = c.levels[board];
      if (typeof lv !== "number" || not.has(c.map_hash) || !ask.mods.includes(c.mods)) return false;
      if (c.not_counting.includes(board) || c.low_confidence.includes(board)) return false;
      return lv - level >= low - widen && lv - level <= high + widen;
    });
    if (pool.length) return pool[Math.min(pool.length - 1, Math.floor(rng() * pool.length))];
  }
  return null;
}

/** A whole set. A skill with no fitting map is left out, so the set can come back shorter than asked. */
export function buildSet(ask: Ask, levels: Record<string, number | null>, boards: string[], candidates: Candidate[], not: Set<string>, rng: () => number = Math.random): Pick[] {
  const used = new Set(not);
  const out: Pick[] = [];
  for (const board of focusBoards(ask, levels, boards, rng)) {
    const c = pickFor(board, levels[board] as number, candidates, ask, used, rng);
    if (!c) continue;
    used.add(c.map_hash);
    out.push({ candidate: c, board });
  }
  return out;
}

// ---- the pp trainer ---------------------------------------------------------------------

/** A pp total the way osu! adds one up: best first, each worth 95% of the one before. */
export function ppTotal(list: number[]): number {
  return [...list].sort((a, b) => b - a).reduce((sum, pp, i) => sum + pp * 0.95 ** i, 0);
}

/** How much a play worth `pp` on a map would add to the total, given the best pp held on each map now. */
export function ppGain(best: Map<string, number>, mapHash: string, pp: number): number {
  if (pp <= (best.get(mapHash) ?? 0)) return 0;
  const after = new Map(best);
  after.set(mapHash, pp);
  return ppTotal([...after.values()]) - ppTotal([...best.values()]);
}

/** One of the maps the player's pp comes from: a top pp play and its map's level on each board under the play's mods. */
export interface PpSource {
  replay_hash: string;
  pp: number;
  map_hash: string;
  levels: Record<string, number>;
}

/** The player's highest pp plays, one per map, at most `count` of them. */
export function ppProfile(top: PpSource[], count: number): PpSource[] {
  const seen = new Set<string>();
  const out: PpSource[] = [];
  for (const s of [...top].sort((a, b) => b.pp - a.pp)) {
    if (seen.has(s.map_hash)) continue;
    seen.add(s.map_hash);
    out.push(s);
    if (out.length >= count) break;
  }
  return out;
}

/**
 * The top pp map a candidate is most like, or null when it is like none: a
 * candidate is like a map when on every skill it asks no more than that map
 * did, plus `stretch` points. A skill the candidate doesn't count on asks
 * nothing. General is left out: it holds difficulty the skills don't explain.
 * Of the maps it is like, the one it sits closest under is returned.
 */
export function mostLike(c: Candidate, profile: PpSource[], skills: string[], stretch: number): PpSource | null {
  let best: PpSource | null = null;
  let bestRoom = Infinity;
  for (const s of profile) {
    let room = 0;
    let fits = true;
    for (const b of skills) {
      const asks = c.not_counting.includes(b) ? 0 : (c.levels[b] ?? 0);
      const shown = s.levels[b] ?? 0;
      if (asks > shown + stretch) {
        fits = false;
        break;
      }
      room += Math.max(0, shown - asks);
    }
    if (fits && room < bestRoom) [best, bestRoom] = [s, room];
  }
  return best;
}

/**
 * The maps worth working pp out for: under an allowed mod, and like one of
 * the maps the player's pp already comes from. The hardest of them (the
 * skills added up) first, at most `limit`.
 */
export function ppPool(candidates: Candidate[], profile: PpSource[], skills: string[], ask: { mods: string[]; stretch: number }, limit: number): { candidate: Candidate; like: PpSource }[] {
  const total = (c: Candidate) => skills.reduce((sum, b) => sum + (c.not_counting.includes(b) ? 0 : (c.levels[b] ?? 0)), 0);
  const out: { candidate: Candidate; like: PpSource }[] = [];
  for (const c of candidates) {
    if (!ask.mods.includes(c.mods)) continue;
    const like = mostLike(c, profile, skills, ask.stretch);
    if (like) out.push({ candidate: c, like });
  }
  return out.sort((a, b) => total(b.candidate) - total(a.candidate)).slice(0, limit);
}

export interface PpPick {
  candidate: Candidate;
  /** pp of a full combo at the accuracy asked */
  pp: number;
  /** the star rating under these mods */
  stars: number | null;
  /** what it would add to the player's local pp total */
  gain: number;
  /** the player's best pp on the map now, if any */
  held: number | null;
  /** the top pp play whose map this one is most like */
  like: PpSource;
}

/**
 * The pool as suggestions, one entry per map (its mod choice nearest the
 * target). Only maps whose pp sits around `target` are kept (between `low`
 * and `high` times it), and only if they would add to the total; the nearest
 * to the target comes first. The target is the player's top pp play unless
 * they set another: players rarely jump far past their top play, so the
 * biggest number is not what is looked for.
 */
export function rankAroundTop(pool: { candidate: Candidate; like: PpSource; pp: number | null; stars: number | null }[], best: Map<string, number>, target: number | null = null, low = TRAINER.pp_around_top_low, high = TRAINER.pp_around_top_high): PpPick[] {
  const aim = target ?? Math.max(0, ...best.values());
  const away = (pp: number) => Math.abs(pp - aim);
  const perMap = new Map<string, PpPick>();
  for (const x of pool) {
    if (typeof x.pp !== "number" || x.pp < aim * low || x.pp > aim * high) continue;
    const gain = ppGain(best, x.candidate.map_hash, x.pp);
    const was = perMap.get(x.candidate.map_hash);
    if (gain > 0 && (!was || away(x.pp) < away(was.pp))) perMap.set(x.candidate.map_hash, { candidate: x.candidate, pp: x.pp, stars: x.stars, gain, held: best.get(x.candidate.map_hash) ?? null, like: x.like });
  }
  return [...perMap.values()].sort((a, b) => away(a.pp) - away(b.pp));
}

/** pp of a full combo at `accuracy` on each map of the pool, by osu!'s formula. */
export async function mapsPp(pool: { candidate: Candidate; like: PpSource }[], accuracy: number): Promise<{ candidate: Candidate; like: PpSource; pp: number | null; stars: number | null }[]> {
  if (!pool.length) return [];
  if (!isTauri()) return pool.map((x) => ({ ...x, pp: Math.round((x.candidate.levels.general / 6) ** 1.25), stars: x.candidate.levels.general / 110 }));
  const got = (await invoke("trainer_pp", { picks: pool.map((x) => [x.candidate.map_hash, x.candidate.mods]), accuracy })) as { id: [string, string]; pp: number | null; stars?: number }[];
  const by = new Map((got ?? []).filter((r) => Array.isArray(r.id)).map((r) => [`${r.id[0]}:${r.id[1]}`, r]));
  return pool.map((x) => {
    const r = by.get(`${x.candidate.map_hash}:${x.candidate.mods}`);
    return { ...x, pp: r?.pp ?? null, stars: r?.stars ?? null };
  });
}

// ---- talking to the app ---------------------------------------------------------------

/** Bring the list of maps up to date and say how much waits to be rated under these mod choices. */
export async function librarySync(mods: string[]): Promise<Progress> {
  forgetAlikeLibrary(); // the library is read again: maps may have come or gone
  if (isTauri()) return invoke("library_sync", { mods });
  return { done_now: 0, remaining: 0, total: (demoData().candidates.length / TRAINER.mods.length) * mods.length };
}

/** Rate a few more maps, under these mod choices only, the first of them first. */
export async function libraryStep(mods: string[], limit: number): Promise<Progress> {
  const workers = judgeWorkers();
  forgetAlikeLibrary(); // more maps are being rated: the alike numbers kept for the similar map hotkey are behind
  if (isTauri()) return invoke("library_step", { mods, limit: limit * workers, workers });
  return { done_now: 0, remaining: 0, total: 0 };
}

export async function loadTrainerData(player: Player): Promise<TrainerData> {
  if (!isTauri()) return demoData();
  const got = (await invoke("trainer_data", { userId: player.user_id, recentDays: TRAINER.no_repeat_days })) as {
    library: LibraryMap[];
    maps: [string, string, Record<string, number>, string[], string[]][];
    recent: string[];
    top_pp?: [string, number, string, Record<string, number>][];
  };
  return {
    library: got.library,
    recent: got.recent,
    top_pp: (got.top_pp ?? []).map(([replay_hash, pp, map_hash, levels]) => ({ replay_hash, pp, map_hash, levels: levels ?? {} })),
    candidates: got.maps.map(([map_hash, mods, levels, not_counting, low_confidence]) => ({ map_hash, mods, levels: levels ?? {}, not_counting: not_counting ?? [], low_confidence: low_confidence ?? [] })),
  };
}

/** One board's estimate for a map, from the core. */
export interface BoardEstimate {
  counts: boolean | null;
  map_level: number;
  low_confidence: boolean;
  player_level: number;
  expected_marks_lost: number;
  value_as_expected: number | null;
  value_half_the_marks: number | null;
  value_clean: number | null;
}

/** What to expect from the chosen maps at the player's levels; `log` notes them as suggested. */
export async function estimatePicks(player: Player, picks: Pick[], levels: Record<string, number>, log: boolean): Promise<Map<string, Record<string, BoardEstimate>>> {
  const out = new Map<string, Record<string, BoardEstimate>>();
  if (!picks.length) return out;
  if (!isTauri()) {
    for (const p of picks) {
      const lv = p.candidate.levels[p.board];
      out.set(`${p.candidate.map_hash}:${p.candidate.mods}`, { [p.board]: { counts: true, map_level: lv, low_confidence: false, player_level: levels[p.board], expected_marks_lost: 12, value_as_expected: levels[p.board] - 6, value_half_the_marks: levels[p.board] + 40, value_clean: lv } });
    }
    return out;
  }
  const got = (await invoke("trainer_estimate", { userId: player.user_id, picks: picks.map((p) => [p.candidate.map_hash, p.candidate.mods]), levels, log })) as { id: [string, string]; boards: Record<string, BoardEstimate> }[];
  for (const r of got ?? []) if (Array.isArray(r.id)) out.set(`${r.id[0]}:${r.id[1]}`, r.boards ?? {});
  return out;
}

function demoData(): TrainerData {
  const boards = ["general", "aim", "aim_control", "speed", "streams", "spaced_streams", "finger_control", "reading", "slider_tech"];
  const library: LibraryMap[] = [];
  const candidates: Candidate[] = [];
  for (let i = 0; i < 120; i++) {
    const map_hash = `lib${i}`;
    library.push({ map_hash, beatmap_id: 2000 + i, artist: `Artist ${i % 17}`, title: `Song ${i}`, difficulty_name: ["Insane", "Extra", "Expert", "Another"][i % 4], bpm: 150 + (i * 7) % 110, length_ms: 60000 + ((i * 13) % 200) * 1000, status: 1, stars: 4 + (i % 30) / 10 });
    TRAINER.mods.forEach((mods, m) => {
      const levels: Record<string, number> = {};
      boards.forEach((b, k) => (levels[b] = 380 + i * 5 + m * 45 + ((i * (k + 3)) % 9) * 25));
      candidates.push({ map_hash, mods, levels, not_counting: i % 5 === 0 ? ["streams"] : [], low_confidence: [] });
    });
  }
  // the example player's pp comes from maps 40 to 64 of the example library, played without mods
  const top_pp: PpSource[] = candidates.filter((c) => c.mods === "" && Number(c.map_hash.slice(3)) >= 40 && Number(c.map_hash.slice(3)) < 65).map((c, i) => ({ replay_hash: `demo${i}`, pp: 150 + i * 4, map_hash: c.map_hash, levels: c.levels }));
  return { library, candidates, recent: [], top_pp };
}
