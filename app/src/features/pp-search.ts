// The pp trainer's search (iyc 2026-12-17):
// 1. maps shaped like one of the player's best pp maps, by the release's map_alike rule, and at most the stretch
//    harder overall (easier maps stay in: the pp target drops maps worth too little);
// 2. of those, the 1,000 most alike;
// 3. predicted for this player in batches, those whose full-combo pp is nearest the target first, until enough
//    land in the target range.
//
// Only choices are made here. How alike two maps are is the release's rule (features/similar.ts); levels, full
// combo pp, predictions and predicted pp are the core's.

import { isTauri } from "@tauri-apps/api/core";
import { loadAlikeLibrary, type AlikeLibrary } from "../data/alike";
import type { Player } from "../data/player";
import { predictionKey, type MapAsk } from "../data/predictions";
import { mostLike, ppGain, type Candidate, type PpPick, type PpSource } from "../data/trainer";
import { predictionsFor } from "./predictions";
import { distance, type Alike, type AlikeRule } from "./similar";

/** How many maps the search keeps after the shape fit (iyc 2026-12-17: "the 1000 most similar maps"). */
export const SHAPE_POOL = 1000;
/** How many maps are predicted at a time. */
export const PREDICT_STEP = 25;

/** A map's overall level against another's: the skills' levels added up, a skill it does not count on as 0. */
function overall(levels: Record<string, number>, skills: string[], notCounting: string[] = []): number {
  return skills.reduce((sum, b) => sum + (notCounting.includes(b) ? 0 : (levels[b] ?? 0)), 0) / Math.max(1, skills.length);
}

export interface ShapeFit {
  candidate: Candidate;
  /** the best pp map it is shaped most like */
  like: PpSource;
  /** by the release's rule; Infinity when it was fitted the old way (no alike numbers for it) */
  distance: number;
}

/**
 * Step 1 and 2. A candidate with alike numbers fits the most alike of the best pp maps that it is at most `stretch`
 * points harder than overall. One without (today: a map rated only under mods) falls back to the old rule, no
 * harder on any skill than a best pp map plus the stretch, and comes after the others.
 */
export function shapePool(candidates: Candidate[], profile: PpSource[], alike: AlikeLibrary | null, skills: string[], ask: { mods: string[]; stretch: number }, limit = SHAPE_POOL): ShapeFit[] {
  const numbers = new Map((alike?.maps ?? []).map((m) => [m.map_hash, m.alike]));
  const shaped = profile.filter((s) => numbers.has(s.map_hash));
  const out: ShapeFit[] = [];
  for (const c of candidates) {
    if (!ask.mods.includes(c.mods)) continue;
    const mine = c.mods === "" ? numbers.get(c.map_hash) : undefined;
    if (mine && alike && shaped.length) {
      let best: ShapeFit | null = null;
      for (const s of shaped) {
        if (s.map_hash === c.map_hash) continue;
        if (overall(c.levels, skills, c.not_counting) - overall(s.levels, skills) > ask.stretch) continue;
        const d = distance(mine, numbers.get(s.map_hash)!, alike.rule);
        if (!best || d < best.distance) best = { candidate: c, like: s, distance: d };
      }
      if (best) out.push(best);
      continue;
    }
    const like = mostLike(c, profile, skills, ask.stretch);
    if (like) out.push({ candidate: c, like, distance: Infinity });
  }
  return out.sort((a, b) => a.distance - b.distance).slice(0, limit);
}

/** The library's alike numbers; made-up ones outside the desktop app, so the search can be looked at. */
export async function alikeFor(candidates: Candidate[]): Promise<AlikeLibrary | null> {
  if (isTauri()) return loadAlikeLibrary();
  return demoAlike(candidates);
}

/**
 * The pp of the score predicted for this player, per map, from the core. Null for a map until the core gives it
 * (asked of the app session, Dec 17); the whole answer is null while predictions are off.
 */
export async function predictedPp(player: Player, items: { ask: MapAsk; fullComboPp: number }[]): Promise<Map<string, number | null> | null> {
  const got = await predictionsFor(player, items.map((x) => x.ask));
  if (!got) return null;
  const out = new Map<string, number | null>();
  for (const x of items) {
    const k = predictionKey(x.ask);
    const p = got.get(k);
    const pp = p?.predicted_for_this_player.pp;
    // outside the desktop app: a made-up share of the full combo's pp, to show how the list looks
    out.set(k, isTauri() ? (typeof pp === "number" ? pp : null) : p ? Math.round(x.fullComboPp * (0.7 + (seed(k) % 25) / 100)) : null);
  }
  return out;
}

// ---- made-up numbers, for the browser only ----------------------------------------

function seed(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

function demoAlike(candidates: Candidate[]): AlikeLibrary {
  const boards = ["aim", "aim_control", "speed", "streams", "spaced_streams", "finger_control", "reading"];
  const rule: AlikeRule = {
    level_boards: boards, share_boards: boards, level_spread: 60, level_missing_one: 4, share_weight: 1,
    share_spread: Object.fromEntries(boards.map((b) => [b, 0.15])), tap_spread: 30, tap_one_only: 2, notes_weight: 0.5, notes_log_spread: 0.5,
  };
  const maps = candidates.filter((c) => c.mods === "").map((c) => {
    const s = seed(c.map_hash);
    const alike: Alike = {
      levels: Object.fromEntries(boards.map((b) => [b, c.levels[b] ?? null])),
      shares: Object.fromEntries(boards.map((b, i) => [b, ((s >> i) % 10) / 20])),
      speed_tap_bpm: 160 + (s % 80),
      speed_counts: !c.not_counting.includes("speed"),
      notes: 500 + (s % 1200),
    };
    return { map_hash: c.map_hash, beatmap_id: 1000 + (s % 100000), alike };
  });
  return { rule, maps };
}

/**
 * Every predicted map, one entry per map (its mod choice nearest the target), nearest the target first. Unlike the
 * old list nothing is dropped for being outside the target range or for adding nothing to the total (iyc
 * 2026-12-17: "can you make it display whatever it finds").
 */
export function everyFound(found: { candidate: Candidate; like: PpSource; pp: number | null; stars: number | null }[], best: Map<string, number>, aim: number): PpPick[] {
  const away = (pp: number) => Math.abs(pp - aim);
  const perMap = new Map<string, PpPick>();
  for (const x of found) {
    if (typeof x.pp !== "number") continue;
    const was = perMap.get(x.candidate.map_hash);
    if (!was || away(x.pp) < away(was.pp)) perMap.set(x.candidate.map_hash, { candidate: x.candidate, pp: x.pp, stars: x.stars, gain: ppGain(best, x.candidate.map_hash, x.pp), held: best.get(x.candidate.map_hash) ?? null, like: x.like });
  }
  return [...perMap.values()].sort((a, b) => away(a.pp) - away(b.pp));
}

/**
 * The maps a search may use (iyc 2026-12-18): none hidden by Skip; with `skipPlayed`, none you already have a play
 * on; with `bestBelow`, none where your best is above that many pp. A map you have not played always stays in.
 */
export function allowedCandidates(candidates: Candidate[], best: Map<string, number>, hidden: Set<string>, limits: { skipPlayed: boolean; bestBelow: number | null }): Candidate[] {
  return candidates.filter((c) => {
    if (hidden.has(c.map_hash)) return false;
    const held = best.get(c.map_hash);
    if (held === undefined) return true;
    if (limits.skipPlayed) return false;
    return limits.bestBelow === null || held <= limits.bestBelow;
  });
}
