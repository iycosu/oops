// Back and forward, like a browser: the places the player has been (a tab and
// what was open in it), and the two arrows in the top bar that walk them.

interface Place {
  tab: string;
  state: unknown;
}

const keepers: Record<string, { get: () => unknown; set: (state: unknown) => void }> = {};
const places: Place[] = [];
let at = -1;
let moving = false; // while an arrow is putting an old place back, nothing new is recorded
let waiting = false;
let show: (tab: string) => void = () => {};

/** A screen says how to read and restore what it has open (a skill's page, a session, a play). */
export function keepPlace(tab: string, get: () => unknown, set: (state: unknown) => void) {
  keepers[tab] = { get, set };
}

const currentTab = () => document.querySelector<HTMLElement>('[data-tab][aria-selected="true"]')?.dataset.tab ?? "";

/** Note where the player is now. Called after anything that counts as going somewhere; several calls in one go count once. */
export function recordPlace() {
  if (waiting) return;
  waiting = true;
  queueMicrotask(() => {
    waiting = false;
    if (moving) return;
    const tab = currentTab();
    if (!tab) return;
    const place = { tab, state: keepers[tab]?.get() ?? null };
    if (at >= 0 && JSON.stringify(places[at]) === JSON.stringify(place)) return;
    places.splice(at + 1); // going somewhere new forgets the places ahead
    places.push(place);
    if (places.length > 200) places.shift();
    at = places.length - 1;
    mark();
  });
}

function go(step: number) {
  const next = at + step;
  if (next < 0 || next >= places.length) return;
  at = next;
  moving = true;
  const place = places[at];
  show(place.tab);
  try {
    keepers[place.tab]?.set(place.state);
  } catch {
    // what was open there is gone (a play removed, say): the tab itself still shows
  }
  mark();
  queueMicrotask(() => (moving = false));
}

function mark() {
  const [back, forward] = [document.querySelector<HTMLButtonElement>("#nav-back"), document.querySelector<HTMLButtonElement>("#nav-forward")];
  if (back) back.disabled = at <= 0;
  if (forward) forward.disabled = at >= places.length - 1;
}

export function initNav(showTab: (tab: string) => void) {
  show = showTab;
  document.querySelector("#nav-back")?.addEventListener("click", () => go(-1));
  document.querySelector("#nav-forward")?.addEventListener("click", () => go(1));
  // the mouse's back and forward buttons, and Alt with the left and right arrows
  window.addEventListener("mouseup", (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    go(e.button === 3 ? -1 : 1);
  });
  window.addEventListener("keydown", (e) => {
    if (!e.altKey || e.ctrlKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    go(e.key === "ArrowLeft" ? -1 : 1);
  });
  mark();
}
