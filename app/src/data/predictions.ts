// The prediction call (core 1.0.24 and later, release fit v16): the shapes the screens will get, and the calls they make.
//
// Switched on since 2026-12-17 with the sizes the model session measured (PREDICTION in core/cli.py): own
// numbers from the latest 600 complete plays, made again every 25 new plays, the history walked in blocks
// of 25, and no prediction for a play with fewer than 50 complete plays before it. A player with fewer than
// 50 complete plays has no own numbers, and every call answers null for them.
//
// Player modelling feeds predictions only: nothing here changes a score, a level or a board (iyc 2026-12-15).
// Every number is worked out by the core. A screen draws them; the one thing it may work out is "played less
// predicted" for a single play, which is a subtraction of two numbers given side by side.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Player } from "./player";

/** One side of a prediction, or what was played, in the same terms. Counts are expected counts, so not whole. */
export interface Marks {
  /** hit objects of the map */
  notes: number;
  misses: number;
  n100: number;
  n50: number;
  /** percent, from the note results only (slider ends and ticks are counted apart, below) */
  accuracy: number;
  /**
   * Since core 1.0.25: the accuracy the game itself would show, in percent, with slider ends and slider ticks
   * by the game's own weights. The one to show as "accuracy"; set played against predicted like for like
   * (`played.game_accuracy`). Null on a map with no sliders given to the call; missing on a prediction stored
   * by an older core. `next_attempts` moves `accuracy` only, not this one. Spinners are in neither.
   */
  game_accuracy?: number | null;
  /** unstable rate; null for a played play with fewer than two hits */
  ur: number | null;
  tails_dropped: number;
  ticks_missed: number;
  /**
   * Only on predictions made on demand (loadPredictions): the pp of the score the model expects. osu!'s
   * formula run on these expected counts as they are (iyc 2026-12-17: "option 1 for now"). It reads a little
   * high against the true mean pp, because a bad play loses more pp than a good one gains. Null when it can't
   * be worked out (a mod with its own settings, or one the formula here does not cover). An estimate, not official pp.
   */
  pp?: number | null;
  /** only with by_skill: the expected marks lost per skill board, plus "unclaimed" and "Slider tech" */
  by_skill?: Record<string, { misses: number; timing: number; tails?: number; ticks?: number; marks_lost: number }>;
}

/** How much of a map is past one of the player's own tapping limits. Keys: "stream limit", "jump limit", "burst limit". */
export interface PastLimit {
  notes_of_this_kind: number;
  past_own_limit: number;
  /** notes faster than anything the player has played: there the player's own parts are held at their last value */
  past_fastest_played: number;
  limit_starts_bpm: number;
  fastest_played_bpm: number;
}

/** One coming attempt at a map the player has played before. */
export interface NextAttempt {
  /** 1 = the next play, 2 = the one after */
  attempt: number;
  /** how many attempts the player would have behind them at that point */
  earlier_attempts: number;
  accuracy: number;
  misses: number;
  ur: number;
}

/** The core's answer for one map under one mod combination, before it is played. */
export interface Prediction {
  model: string;
  core_version: string;
  /** [map hash, mods as the core writes them ("NM", "HD", "HDDT"), mod settings] */
  key: [string, string, string];
  /** what a player at these levels gets: the first of the two numbers shown side by side */
  expected_at_these_levels: Marks;
  /** the same with the player's own numbers: the second */
  predicted_for_this_player: Marks;
  notes_past_limits: Record<string, PastLimit>;
  /**
   * The core's own word on how far to trust this prediction (core 1.0.25): `level` "normal" or "low", with the
   * reasons in plain text. Low means the rate of play is one the model was never fitted on; the numbers are
   * given all the same. Missing on a prediction stored by an older core.
   */
  confidence?: { level: "normal" | "low"; reasons: string[] };
  /**
   * There when the prediction is low confidence, for the indicator (iyc 2026-12-17: "show it with a low
   * confidence indicator"): "changed_speed" (the mods' settings change the speed), "mod_settings" (another
   * setting), "untested_speed" (low with no settings: under core 1.0.25 that is Half Time, which core 1.0.26
   * reads as normal). Not there for a normal prediction. A prediction at a changed speed has no pp.
   */
  low_confidence?: "changed_speed" | "mod_settings" | "untested_speed";
  /**
   * Only there once every earlier play of this map and mods has been worked through by the background work
   * (so not while the history is still being walked). A play among the player's oldest, which has no
   * prediction, is counted as an earlier attempt all the same (core 1.0.25). No earlier attempts still give the list.
   */
  next_attempts?: NextAttempt[];
}

/** A stored play: what the core predicted for it from the plays before it, and what was played. */
export interface PlayPrediction {
  replay_hash: string;
  /** without the attempts part: played less predicted is read against this one */
  predicted: Prediction;
  /** `complete` is false for a play that stopped early: its numbers cover the notes reached only */
  played: Marks & { complete: boolean };
}

/** Per skill board: misses made over misses expected on the notes the board claims. A description, not a level. */
export interface PlayerShape {
  [board: string]: {
    /** 1 = as the player's level says; over 1 = a weak side, under 1 = a strong side */
    shape: number;
    misses_made: number;
    misses_expected: number;
    notes_claimed: number;
    /**
     * The band to draw behind the bar: [low, high], the second lowest to the second highest shape among the
     * players the release was built on (for fit v16: 11 of its 13 players sit in it), each shape made as this
     * one is. Null with `usual_too_few` true where this player has too few misses expected on the board to
     * be set against it (under 50, iyc 2026-12-17). Left out altogether by a release that has no ranges.
     * On Streams and Spaced streams the band does not sit around 1: read the bar against the band there.
     */
    usual?: [number, number] | null;
    usual_too_few?: boolean;
    /** what the ranges rest on, in words: "release fit-v16, 13 players, latest 600 plays" */
    usual_from?: string | null;
  };
}

/** What a repeat of a map is worth to this player against the average player: 1 = the same, 2 = twice as much. */
export interface OwnLearning {
  plays_with_an_earlier_attempt: number;
  accuracy: number;
  misses: number;
  ur: number;
}

/** Where the background work on the player's stored plays stands. */
export interface PredictionProgress {
  /** false until the own numbers exist: nothing below means anything before that */
  ready: boolean;
  /** complete plays with a stored prediction, and all complete plays under the current model */
  plays_done: number;
  plays_total: number;
  /** the whole history is worked through: own learning is shown only then (model session 2026-12-17) */
  history_done: boolean;
  /**
   * What is going on now: "off" (switched off in the core), "waiting" (plays are still being judged; the work
   * starts after), "too_few" (fewer plays than own numbers need: 50 complete ones), "own" (the own numbers are
   * being made), "block" (the history is being worked through), "nothing" (all done).
   */
  did?: string;
}

export interface MapAsk {
  map_hash: string;
  /** "" or "HDDT", as the trainers write mods */
  mods: string;
  /**
   * For mods with their own settings (a changed speed): the settings exactly as the core's map key has them,
   * which is the third part of a stored play's `predicted.key`. Left out or "" for none.
   */
  settings?: string;
}

/** The screens hear this event (with a PredictionProgress) after each step of the background work that did something. */
export const PREDICTIONS_CHANGED = "oops:predictions-changed";

/** The key of a map in loadPredictions' answer: `${map_hash}:${mods}` as asked, with `:${settings}` after it only when settings were given. */
export const predictionKey = (m: MapAsk) => `${m.map_hash}:${m.mods}${m.settings ? `:${m.settings}` : ""}`;

/**
 * Predictions for maps, played or not: made on demand (iyc 2026-12-17). Keyed by predictionKey(),
 * `${map_hash}:${mods}` as asked. Null while there are no own numbers (and outside the desktop app); a map whose file is gone or that
 * can't be scored is left out. Ask for a trainer's candidates or an open map, not for the whole library.
 */
export async function loadPredictions(player: Player, maps: MapAsk[], bySkill = false): Promise<Map<string, Prediction> | null> {
  if (!isTauri()) return null;
  const got = await invoke<{ id: [string, string, string]; prediction?: Prediction }[] | null>("predict_maps", { userId: player.user_id, maps: maps.map((m) => [m.map_hash, m.mods, m.settings ?? ""]), bySkill });
  if (!got) return null;
  return new Map(got.filter((r) => r.prediction).map((r) => [predictionKey({ map_hash: r.id[0], mods: r.id[1], settings: r.id[2] }), r.prediction as Prediction]));
}

/** Predicted and played for stored plays, by replay hash. A play with no stored prediction is left out. Null while there are no own numbers. */
export async function loadPlayPredictions(player: Player, replayHashes: string[]): Promise<Map<string, PlayPrediction> | null> {
  if (!isTauri()) return null;
  const got = await invoke<PlayPrediction[] | null>("play_predictions", { userId: player.user_id, replayHashes });
  return got && new Map(got.map((p) => [p.replay_hash, p]));
}

/** The player's shape. Null while there are no own numbers. */
export async function loadPlayerShape(player: Player): Promise<PlayerShape | null> {
  return isTauri() ? invoke<PlayerShape | null>("player_shape", { userId: player.user_id }) : null;
}

/** What a repeat is worth to this player. Null until the whole history is worked through. */
export async function loadOwnLearning(player: Player): Promise<OwnLearning | null> {
  return isTauri() ? invoke<OwnLearning | null>("own_learning", { userId: player.user_id }) : null;
}

/** How far the background work is. `ready: false` while the core has the work switched off, and outside the desktop app. */
export async function loadPredictionProgress(player: Player): Promise<PredictionProgress> {
  if (!isTauri()) return { ready: false, plays_done: 0, plays_total: 0, history_done: false };
  return invoke<PredictionProgress>("prediction_progress", { userId: player.user_id });
}
