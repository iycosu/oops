// The check box that lets the app rate the whole library by itself (iyc 2026-12-27), in the Training tab's
// "Your library". Off until the player ticks it. The box is one element kept between paints, so a step of
// the background work changes its line without drawing the tab again.

import { setLibraryBackground, type LibraryBackground } from "../data/library-background";
import { modName } from "../data/trainer";
import { LIBRARY_RATED, libraryBackground, libraryBackgroundLine, type Rated } from "../features/library-background";

let box: HTMLElement | null = null;
let state: LibraryBackground | null = null;
let tick: HTMLInputElement;
let order: HTMLElement;
let line: HTMLElement;
let saving = false;

function show() {
  if (!state) return;
  if (!saving) tick.checked = state.on;
  tick.disabled = saving;
  order.textContent = `Order: ${state.mods.map(modName).join(", ")}.`;
  line.textContent = libraryBackgroundLine(state) ?? "";
}

/** Read again where it stands (the tab was opened, or the library changed). */
export async function refreshLibraryBackground() {
  if (!box) return;
  try {
    state = await libraryBackground();
    show();
  } catch (err) {
    line.textContent = `How far this is can't be shown: ${err}`;
  }
}

export function libraryBackgroundBox(): HTMLElement {
  if (box) return box;
  box = document.createElement("div");
  box.className = "tr-background";
  const label = document.createElement("label");
  label.className = "tr-check";
  tick = document.createElement("input");
  tick.type = "checkbox";
  tick.disabled = true; // until the saved choice is known
  label.append(tick, " Slowly rate my whole library in the background");
  const what = document.createElement("p");
  what.className = "hint";
  what.textContent =
    "Rates every map under every mod choice, a few at a time, while oO!ps is open. It uses one processor core at the lowest priority and waits while your plays are judged or your predictions are made. A large library takes many hours; closing the app loses nothing. To rate the mods you allow sooner, use the Rate button.";
  order = document.createElement("p");
  order.className = "hint";
  line = document.createElement("p");
  line.className = "hint";
  line.setAttribute("role", "status");
  box.append(label, what, order, line);

  tick.addEventListener("change", async () => {
    const on = tick.checked;
    saving = true;
    tick.disabled = true;
    let failed = "";
    try {
      await setLibraryBackground(on);
      if (state) state.on = on;
    } catch (err) {
      failed = `That could not be saved: ${err}`;
    }
    saving = false;
    show();
    if (failed) line.textContent = failed;
    else if (on && state && state.remaining > 0) line.textContent += " It starts within a few minutes, once judging and predictions have nothing left to do.";
  });
  document.addEventListener(LIBRARY_RATED, (e) => {
    const { remaining, total } = (e as CustomEvent<Rated>).detail;
    if (!state) return;
    state = { ...state, remaining, total };
    show();
  });
  void refreshLibraryBackground();
  return box;
}
