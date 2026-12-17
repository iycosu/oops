// The history's progress in the top bar of every tab (iyc 2026-12-17), while the background work runs.
// It leaves when the history is done, and never shows while predictions are not switched on.

import { currentPlayer } from "../panels/player";
import { progressText } from "../panels/prediction";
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

export function initPredictionStatus() {
  void update();
  setInterval(() => void update(), EVERY_MS);
  document.addEventListener("oops:tab-shown", () => void update());
  document.addEventListener("oops:player-changed", () => void update());
  document.addEventListener(PREDICTIONS_CHANGED, () => void update()); // each step of the background work
}
