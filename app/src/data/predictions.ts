// The prediction call (core 1.0.24, release fit v16): the shapes the screens will get, and the calls they make.
//
// NOT SWITCHED ON YET. Every call here answers null until the app keeps a player's own numbers, which waits on
// the model session saying how many plays the core reads for them (round 15, point 1). The shapes are the
// core's own answers, passed on as they are, so a screen can be built against them today. The project doc
// "oO!ps app session to the UI session, the prediction call (core 1.0.24)" says what each number means.
//
// Player modelling feeds predictions only: nothing here changes a score, a level or a board (iyc 2026-12-15).
// Every number is worked out by the core. A screen draws them; the one thing it may work out is "played less
// predicted" for a single play, which is a subtraction of two numbers given side by side.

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
  /** unstable rate; null for a played play with fewer than two hits */
  ur: number | null;
  tails_dropped: number;
  ticks_missed: number;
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
   * Only there when every earlier complete play of this map and mods has its played less predicted stored
   * (so not while the history is still being worked through). Empty earlier attempts still give the list.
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
}

export interface MapAsk {
  map_hash: string;
  /** "" or "HDDT", as the trainers write mods */
  mods: string;
}

/** Predictions for maps, played or not: made on demand (iyc 2026-12-17). Null while not switched on. */
export async function loadPredictions(_player: Player, _maps: MapAsk[], _bySkill = false): Promise<Map<string, Prediction> | null> {
  return null;
}

/** Predicted and played for stored plays. A play with no stored prediction is left out. Null while not switched on. */
export async function loadPlayPredictions(_player: Player, _replayHashes: string[]): Promise<Map<string, PlayPrediction> | null> {
  return null;
}

/** The player's shape. Null while not switched on. */
export async function loadPlayerShape(_player: Player): Promise<PlayerShape | null> {
  return null;
}

/** What a repeat is worth to this player. Null while not switched on and until the whole history is worked through. */
export async function loadOwnLearning(_player: Player): Promise<OwnLearning | null> {
  return null;
}

/** How far the background work is. Answers `ready: false` while not switched on. */
export async function loadPredictionProgress(_player: Player): Promise<PredictionProgress> {
  return { ready: false, plays_done: 0, plays_total: 0, history_done: false };
}
