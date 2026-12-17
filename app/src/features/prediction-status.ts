// The history's progress in the top bar of every tab (iyc 2026-12-17), while the background work runs.
// It leaves when the history is done, and never shows while predictions are not switched on.

import { currentPlayer } from "../panels/player";
import { progressText } from "../panels/prediction";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { PREDICTIONS_CHANGED } from "../data/predictions";
import { progressOf } from "./predictions";

const EVERY_MS = 60_000;

async function update() {
  const top = document.querySelector<HTMLElement>("#top-predict");
  const player = currentPlayer();
  if (!top) return;
  const g = player ? await progressOf(player).catch(() => null) : null;
  const short = progressText(g, true);
  top.hidden = !short;
  top.textContent = short ?? "";
  top.title = progressText(g) ?? "";
}

/**
 * The background work's steps arrive as a desktop event (lib.rs, prediction_watch); the screens listen on the page,
 * so each step is passed on to it as `oops:predictions-changed`.
 */
async function passStepsOn() {
  if (!isTauri()) return;
  await listen(PREDICTIONS_CHANGED, () => document.dispatchEvent(new CustomEvent(PREDICTIONS_CHANGED)));
}

export function initPredictionStatus() {
  void passStepsOn();
  void update();
  setInterval(() => void update(), EVERY_MS);
  document.addEventListener("oops:tab-shown", () => void update());
  document.addEventListener("oops:player-changed", () => void update());
  document.addEventListener(PREDICTIONS_CHANGED, () => void update()); // each step of the background work
}
