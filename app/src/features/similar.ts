// The "similar map" hotkey (round 13; iyc 2026-12-13): on a press, the rated library map most like the one the
// player last started is sent to osu!, between plays.
//
// How alike two maps are is the model's: the core gives a few numbers per map ("alike", kept with each library
// map's rating) and the release writes the rule for the distance between two sets (boards.json, map_alike). The
// app applies that rule as written (iyc 2026-12-09 20:22, "1. yes in the app"); it holds no spreads or weights of
// its own. `distance` is checked against the core's own `alike_distance` in tests/similar.test.ts.

/** A map's numbers for how alike two maps are, as the core gives them (`score_map`'s `alike`). */
export interface Alike {
  /** the map's level per board id; null where it has none */
  levels: Record<string, number | null>;
  /** per skill board id, the board's claims over the map's number of notes */
  shares: Record<string, number>;
  /** the tap rate of the notes Speed claims, in BPM as 1/4 notes; null when Speed claims nothing */
  speed_tap_bpm: number | null;
  /** whether a full play would count on Speed */
  speed_counts: boolean;
  notes: number;
}

/** The release's rule (boards.json, `map_alike`), read as it is. */
export interface AlikeRule {
  level_boards: string[];
  share_boards: string[];
  level_spread: number;
  level_missing_one: number;
  share_weight: number;
  share_spread: Record<string, number>;
  tap_spread: number;
  tap_one_only: number;
  notes_weight: number;
  notes_log_spread: number;
}

/** How far apart two maps are by the release's rule; smaller is more alike. */
export function distance(a: Alike, b: Alike, r: AlikeRule): number {
  let d = 0;
  for (const q of r.level_boards) {
    const x = a.levels[q] ?? null;
    const y = b.levels[q] ?? null;
    d += x === null && y === null ? 0 : x === null || y === null ? r.level_missing_one : ((x - y) / r.level_spread) ** 2;
  }
  for (const q of r.share_boards) d += r.share_weight * (((a.shares[q] ?? 0) - (b.shares[q] ?? 0)) / r.share_spread[q]) ** 2;
  if (a.speed_counts && b.speed_counts && a.speed_tap_bpm !== null && b.speed_tap_bpm !== null) d += ((a.speed_tap_bpm - b.speed_tap_bpm) / r.tap_spread) ** 2;
  else if (a.speed_counts || b.speed_counts) d += r.tap_one_only;
  d += r.notes_weight * ((Math.log(Math.max(a.notes, 1)) - Math.log(Math.max(b.notes, 1))) / r.notes_log_spread) ** 2;
  return Math.sqrt(d);
}

/** One rated library map, as the search needs it. */
export interface AlikeMap {
  map_hash: string;
  beatmap_id: number | null;
  /** "Artist - Title [difficulty]", for the notice; null when the library does not say */
  name?: string | null;
  alike: Alike;
}

/**
 * The map most like `from`, leaving out `from` itself, maps with no number to send to osu!, and the maps in
 * `skip` (sent by this key already, or played recently). Other difficulties of the same song are allowed
 * (iyc 2026-12-09). Null when nothing is left.
 */
export function mostAlike(from: AlikeMap, library: AlikeMap[], rule: AlikeRule, skip: Set<string>): AlikeMap | null {
  let best: AlikeMap | null = null;
  let bestD = Infinity;
  for (const m of library) {
    if (m.map_hash === from.map_hash || m.beatmap_id === null || skip.has(m.map_hash)) continue;
    const d = distance(from.alike, m.alike, rule);
    if (d < bestD) [best, bestD] = [m, d];
  }
  return best;
}
