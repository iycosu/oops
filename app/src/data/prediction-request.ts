// A list of maps an AI agent would like real predictions on (iyc 2026-12-17), pasted into the app like a
// training session: the reading of the block, and the call that gets the answers.
//
// The round trip: the agent writes the block; the player pastes it (Training tab, Pasted session); the app
// asks the core for each map's prediction and writes the answers to prediction-answers.json in its data
// folder, where an agent with read access finds them. The same answers come back to the screen, for a copy
// button for agents without access. The place to paste and how the answers look are the UI session's.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Player } from "./player";
import { beatmapId, cleanMods } from "./plan";
import type { Prediction } from "./predictions";

export const PREDICTION_REQUEST_MARK = "oops_prediction_request";
/** The block's format number, written as the mark's value. Raise it when the block changes shape. */
export const PREDICTION_REQUEST_FORMAT = 1;
/** iyc 2026-12-17: "100 maps cap". The desktop side refuses more as well. */
export const PREDICTION_REQUEST_MAX = 100;

export interface PredictionAsk {
  /** the difficulty's beatmap id (osu.ppy.sh/b/<id>) */
  map: number;
  /** mod letters, upper case; "" for no mods */
  mods: string;
}

export interface PredictionAnswer extends PredictionAsk {
  /** "Artist - Title [Difficulty]" when the library knows the map */
  name: string | null;
  prediction?: Prediction;
  /**
   * Why there is no prediction: "not_in_library" (osu! does not have the map on this PC), "no_prediction"
   * (its file is gone, or the model does not score it under these mods), "not_ready" (no own numbers yet).
   */
  reason?: "not_in_library" | "no_prediction" | "not_ready";
}

export interface PredictionAnswers {
  oops_prediction_answers: number;
  /** seconds since 1970 */
  made_at: number;
  /** the model and core that made them, as the app writes it everywhere */
  model: string;
  /** false while the player has no own numbers: every map then has a reason and no prediction */
  ready: boolean;
  /** one row per map asked, in the order asked */
  maps: PredictionAnswer[];
  /** where the answers were written, for telling the player */
  file: string;
}

/** Whether pasted text is a prediction request and not a training session. */
export function isPredictionRequest(pasted: string): boolean {
  return pasted.includes(PREDICTION_REQUEST_MARK);
}

/**
 * Read a pasted prediction request: the JSON block marked "oops_prediction_request", anywhere in the text.
 * A map asked twice under the same mods is kept once. Throws with a plain message.
 */
export function parsePredictionRequest(pasted: string): PredictionAsk[] {
  const all = pasted.trim();
  if (!isPredictionRequest(all)) throw new Error("This is not a prediction request.");
  const [a, b] = [all.indexOf("{"), all.lastIndexOf("}")];
  let o: unknown = null;
  try {
    o = JSON.parse(all.slice(a, b + 1));
  } catch {
    throw new Error("The request block is cut off or damaged: copy it again, from the first { to the last }.");
  }
  const list = typeof o === "object" && o !== null ? (o as Record<string, unknown>).maps : null;
  if (!Array.isArray(list) || !list.length) throw new Error("The request has no list of maps.");
  const asks: PredictionAsk[] = [];
  list.forEach((row, i) => {
    const r = (typeof row === "object" && row !== null ? row : { map: row }) as Record<string, unknown>;
    const map = beatmapId(r.map ?? r.beatmap_id ?? r.id ?? r.link);
    if (!map) throw new Error(`Map ${i + 1} of the request has no beatmap id.`);
    const mods = cleanMods(r.mods);
    if (!asks.some((x) => x.map === map && x.mods === mods)) asks.push({ map, mods });
  });
  if (asks.length > PREDICTION_REQUEST_MAX) throw new Error(`That is ${asks.length} maps; the most one request can name is ${PREDICTION_REQUEST_MAX}.`);
  return asks;
}

/**
 * The answers to a request, also written to prediction-answers.json in the app's data folder (each request
 * replaces the one before). Null outside the desktop app. A new map costs about half a second the first time.
 */
export async function answerPredictionRequest(player: Player, asks: PredictionAsk[]): Promise<PredictionAnswers | null> {
  if (!isTauri()) return null;
  return invoke<PredictionAnswers>("prediction_request", { userId: player.user_id, maps: asks.map((x) => [x.map, x.mods]) });
}
