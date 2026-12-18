// What the prediction screens ask for (iyc 2026-12-17: Play inspector, Training candidates, Skills page,
// and the history's progress on those screens and in the top bar).
//
// In the desktop app this passes the app session's calls on unchanged (data/predictions.ts): until they are
// switched on they answer nothing, and the screens then show nothing. Outside the desktop app (a plain browser,
// to look at the screens) it answers MADE-UP numbers, so the screens can be judged before the data exists.
// Nothing here works a number out: the made-up numbers stand in for the core's.

import { isTauri } from "@tauri-apps/api/core";
import type { Player } from "../data/player";
import { answerPredictionRequest, type PredictionAnswers, type PredictionAsk } from "../data/prediction-request";
import {
  loadOwnLearning,
  loadPlayerShape,
  loadPlayPredictions,
  loadPredictionProgress,
  loadPredictions,
  predictionKey,
  type MapAsk,
  type Marks,
  type OwnLearning,
  type PlayerShape,
  type PlayPrediction,
  type Prediction,
  type PredictionProgress,
} from "../data/predictions";

/** How a screen finds the answer for one map and mods (asked of the app session to confirm, Dec 17). */
export const askKey = (a: MapAsk) => predictionKey(a); // the data side's key, settings included

export async function predictionsFor(player: Player, asks: MapAsk[], bySkill = false): Promise<Map<string, Prediction> | null> {
  if (isTauri()) return loadPredictions(player, asks, bySkill);
  return new Map(asks.map((a) => [askKey(a), { ...demoPrediction(a.map_hash, a.mods, bySkill), ...(a.settings ? { low_confidence: "changed_speed" as const } : {}) }]));
}

export async function playPredictionsFor(player: Player, replayHashes: string[]): Promise<Map<string, PlayPrediction> | null> {
  if (isTauri()) return loadPlayPredictions(player, replayHashes);
  // one made-up play in four has no prediction yet, to show how that looks
  return new Map(replayHashes.filter((h) => seed(h) % 4 !== 0).map((h) => [h, demoPlay(h)]));
}

export async function shapeOf(player: Player): Promise<PlayerShape | null> {
  if (isTauri()) return loadPlayerShape(player);
  return {
    // made up; the bands are round 17's table, as the data side is expected to pass them on
    aim: { shape: 0.82, misses_made: 412, misses_expected: 502.4, notes_claimed: 61240, usual: [0.83, 1.07] },
    aim_control: { shape: 0.97, misses_made: 133, misses_expected: 137.1, notes_claimed: 22410, usual: [0.88, 1.05] },
    speed: { shape: 1.31, misses_made: 288, misses_expected: 219.8, notes_claimed: 30115, usual: [0.94, 1.11] },
    streams: { shape: 1.12, misses_made: 197, misses_expected: 175.9, notes_claimed: 25800, usual: [1.06, 1.7] },
    spaced_streams: { shape: 0.96, misses_made: 64, misses_expected: 66.7, notes_claimed: 8020, usual: [0.97, 1.63] },
    finger_control: { shape: 1.0, misses_made: 4, misses_expected: 4.2, notes_claimed: 1900, usual: null, usual_too_few: true },
    reading: { shape: 1.04, misses_made: 151, misses_expected: 145.2, notes_claimed: 40310, usual: [0.87, 1.03] },
  };
}

export async function ownLearningOf(player: Player): Promise<OwnLearning | null> {
  if (isTauri()) return loadOwnLearning(player);
  return { plays_with_an_earlier_attempt: 1834, accuracy: 1.4, misses: 0.9, ur: 1.1 };
}

export async function progressOf(player: Player): Promise<PredictionProgress> {
  if (isTauri()) return loadPredictionProgress(player);
  return { ready: true, plays_done: 1440, plays_total: 3600, history_done: false };
}

/** The answers to an AI agent's prediction request (iyc 2026-12-17); made-up ones outside the desktop app. */
export async function answerRequest(player: Player, asks: PredictionAsk[]): Promise<PredictionAnswers | null> {
  if (isTauri()) return answerPredictionRequest(player, asks);
  await new Promise((r) => setTimeout(r, 400 + asks.length * 20)); // the wait, as it looks with new maps
  return {
    oops_prediction_answers: 1,
    made_at: Math.floor(Date.now() / 1000),
    model: "fit-v16 (core 1.0.24)",
    ready: true,
    file: "C:\\Users\\you\\AppData\\Roaming\\oops\\prediction-answers.json",
    maps: asks.map((a, i) =>
      i % 7 === 5
        ? { ...a, name: null, reason: "not_in_library" as const }
        : { ...a, name: `Artist ${i} - Song ${a.map % 100} [Insane]`, prediction: demoPrediction(`map-${a.map}`, a.mods) },
    ),
  };
}

// ---- made-up numbers, for the browser only ----------------------------------------

function seed(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

function demoMarks(s: number, worse: number): Marks {
  const misses = 4 + (s % 90) / 10 + worse;
  return {
    notes: 900 + (s % 600),
    misses,
    n100: 30 + (s % 40) + worse * 3,
    n50: 1.5 + (s % 30) / 10,
    accuracy: 96.4 - misses * 0.25 - worse * 0.4,
    ur: 92 + (s % 30) + worse * 4,
    tails_dropped: (s % 5) + 0.4,
    ticks_missed: (s % 3) + 0.2,
  };
}

function demoBySkill(s: number, worse: number): NonNullable<Marks["by_skill"]> {
  const out: NonNullable<Marks["by_skill"]> = {};
  ["aim", "aim_control", "speed", "streams", "spaced_streams", "reading"].forEach((b, i) => {
    const misses = ((s >> i) % 40) / 10 + (b === "speed" ? worse : 0);
    const timing = ((s >> (i + 3)) % 30) / 10;
    out[b] = { misses, timing, marks_lost: misses + timing };
  });
  out["unclaimed"] = { misses: 1.1, timing: 0.6, marks_lost: 1.7 };
  out["Slider tech"] = { misses: 0, timing: 0, tails: 1.4, ticks: 0.2, marks_lost: 1.6 };
  return out;
}

function demoPrediction(mapHash: string, mods: string, bySkill = false): Prediction {
  const s = seed(mapHash + mods);
  const sides = bySkill
    ? { expected_at_these_levels: { ...demoMarks(s, 0), pp: 250 + (s % 150), by_skill: demoBySkill(s, 0) }, predicted_for_this_player: { ...demoMarks(s, 1.6), pp: 232 + (s % 150), by_skill: demoBySkill(s, 1.6) } }
    : null;
  return {
    model: "fit-v16",
    core_version: "1.0.24",
    key: [mapHash, mods || "NM", ""],
    expected_at_these_levels: { ...demoMarks(s, 0), pp: 250 + (s % 150) },
    predicted_for_this_player: { ...demoMarks(s, 1.6), pp: 232 + (s % 150) },
    ...(sides ?? {}),
    notes_past_limits: {
      "stream limit": { notes_of_this_kind: 170, past_own_limit: 151, past_fastest_played: 0, limit_starts_bpm: 185, fastest_played_bpm: 205 },
      "jump limit": { notes_of_this_kind: 420, past_own_limit: 0, past_fastest_played: 0, limit_starts_bpm: 240, fastest_played_bpm: 260 },
      "burst limit": { notes_of_this_kind: 36, past_own_limit: 12, past_fastest_played: 4, limit_starts_bpm: 210, fastest_played_bpm: 230 },
    },
    // a map in three has no attempts part, to show how that looks
    ...(s % 3 === 0
      ? {}
      : {
          next_attempts: [
            { attempt: 1, earlier_attempts: 2, accuracy: 92.3, misses: 9.65, ur: 118.2 },
            { attempt: 2, earlier_attempts: 3, accuracy: 92.9, misses: 8.9, ur: 115.4 },
            { attempt: 3, earlier_attempts: 4, accuracy: 93.2, misses: 8.4, ur: 113.9 },
          ],
        }),
  };
}

function demoPlay(replayHash: string): PlayPrediction {
  const s = seed(replayHash);
  const predicted = demoPrediction(`map-of-${replayHash}`, "");
  delete predicted.next_attempts;
  if (s % 5 === 1) predicted.low_confidence = "changed_speed"; // one made-up play in five, to show the mark
  delete predicted.expected_at_these_levels.pp; // not on stored plays
  delete predicted.predicted_for_this_player.pp;
  const p = predicted.predicted_for_this_player;
  return {
    replay_hash: replayHash,
    predicted,
    played: {
      ...p,
      misses: Math.max(0, Math.round(p.misses + ((s % 9) - 4))),
      n100: Math.round(p.n100 + ((s % 13) - 6)),
      n50: Math.round(p.n50),
      accuracy: p.accuracy + ((s % 21) - 10) / 10,
      ur: (p.ur ?? 100) + ((s % 17) - 8),
      tails_dropped: Math.round(p.tails_dropped),
      ticks_missed: Math.round(p.ticks_missed),
      complete: s % 7 !== 0,
    },
  };
}
