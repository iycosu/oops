// The trainer: what it chooses from and how it chooses. The numbers it
// chooses by (each map's level on each board) are the model's; the rules in
// this file and the settings beside it are the trainer's own.
import { invoke, isTauri } from "@tauri-apps/api/core";
import settings from "./trainer-settings.json";
import { judgeWorkers } from "./plays";
import type { Player } from "./player";

export const TRAINER = settings;

/** How a mod combination is named on screen. */
export const modName = (mods: string) => (mods === "" ? "No mod" : (mods.match(/.{2}/g) ?? [mods]).join(" "));

export interface LibraryMap {
  map_hash: string;
  beatmap_id: number | null;
  artist: string | null;
  title: string | null;
  difficulty_name: string | null;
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
  return [mid - TRAINER.zone_half_width_points, mid + TRAINER.zone_half_width_points];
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

/**
 * The maps worth working pp out for: under an allowed mod, counting on
 * General, and no further above the player's General level than the top of
 * the zone. The hardest of them first, at most `limit`.
 */
export function ppPool(candidates: Candidate[], general: number, ask: { mods: string[]; target: number; lighter: boolean }, limit: number): Candidate[] {
  const top = general + zone(ask)[1];
  return candidates
    .filter((c) => ask.mods.includes(c.mods) && typeof c.levels.general === "number" && c.levels.general <= top && !c.not_counting.includes("general") && !c.low_confidence.includes("general"))
    .sort((a, b) => b.levels.general - a.levels.general)
    .slice(0, limit);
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
}

/** The pool ranked by what each map would add to the total; one entry per map (its best mod choice). */
export function rankByGain(pool: { candidate: Candidate; pp: number | null; stars: number | null }[], best: Map<string, number>): PpPick[] {
  const perMap = new Map<string, PpPick>();
  for (const x of pool) {
    if (typeof x.pp !== "number") continue;
    const gain = ppGain(best, x.candidate.map_hash, x.pp);
    const was = perMap.get(x.candidate.map_hash);
    if (gain > 0 && (!was || gain > was.gain)) perMap.set(x.candidate.map_hash, { candidate: x.candidate, pp: x.pp, stars: x.stars, gain, held: best.get(x.candidate.map_hash) ?? null });
  }
  return [...perMap.values()].sort((a, b) => b.gain - a.gain);
}

/** pp of a full combo at `accuracy` on each candidate, by osu!'s formula. */
export async function mapsPp(list: Candidate[], accuracy: number): Promise<{ candidate: Candidate; pp: number | null; stars: number | null }[]> {
  if (!list.length) return [];
  if (!isTauri()) return list.map((c) => ({ candidate: c, pp: Math.round((c.levels.general / 6) ** 1.25) / 1, stars: c.levels.general / 110 }));
  const got = (await invoke("trainer_pp", { picks: list.map((c) => [c.map_hash, c.mods]), accuracy })) as { id: [string, string]; pp: number | null; stars?: number }[];
  const by = new Map((got ?? []).filter((r) => Array.isArray(r.id)).map((r) => [`${r.id[0]}:${r.id[1]}`, r]));
  return list.map((c) => {
    const r = by.get(`${c.map_hash}:${c.mods}`);
    return { candidate: c, pp: r?.pp ?? null, stars: r?.stars ?? null };
  });
}

// ---- talking to the app ---------------------------------------------------------------

/** Bring the list of maps up to date and say how much waits to be rated under these mod choices. */
export async function librarySync(mods: string[]): Promise<Progress> {
  if (isTauri()) return invoke("library_sync", { mods });
  return { done_now: 0, remaining: 0, total: (demoData().candidates.length / TRAINER.mods.length) * mods.length };
}

/** Rate a few more maps, under these mod choices only, the first of them first. */
export async function libraryStep(mods: string[], limit: number): Promise<Progress> {
  const workers = judgeWorkers();
  if (isTauri()) return invoke("library_step", { mods, limit: limit * workers, workers });
  return { done_now: 0, remaining: 0, total: 0 };
}

export async function loadTrainerData(player: Player): Promise<TrainerData> {
  if (!isTauri()) return demoData();
  const got = (await invoke("trainer_data", { userId: player.user_id, recentDays: TRAINER.no_repeat_days })) as {
    library: LibraryMap[];
    maps: [string, string, Record<string, number>, string[], string[]][];
    recent: string[];
  };
  return {
    library: got.library,
    recent: got.recent,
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
  return { library, candidates, recent: [] };
}
