// The pink "O!" that opens a map in osu! itself. One look everywhere, so the
// player learns it once; each screen that uses it shows the legend near its top.
import { beatmapInGame, openLink } from "./data/links";

// iyc 2026-12-05: the legend leaves for good once the player has used an O! three times.
const USED = "oops.osuLinkUses";
const LEARNED_AFTER = 3;

function uses(): number {
  try {
    return Number(localStorage.getItem(USED)) || 0;
  } catch {
    return 0; // storage unavailable: keep showing the legend
  }
}

function countUse() {
  const n = uses() + 1;
  try {
    localStorage.setItem(USED, String(n));
  } catch {
    // not kept; the legend just stays a while longer
  }
  if (n >= LEARNED_AFTER) document.querySelectorAll<HTMLElement>(".osu-legend").forEach((l) => (l.hidden = true));
}

/** The O! button for a map, or null when the map has no number to open it by. */
export function osuButton(beatmapId: number | null, onError?: (message: string) => void): HTMLButtonElement | null {
  const page = beatmapInGame(beatmapId);
  if (!page) return null;
  const b = document.createElement("button");
  // A screen that has its own place for messages passes onError. Elsewhere a failure still has to show:
  // a tester on Linux pressed O! and saw nothing happen (2026-12-11). The reason stays on the button
  // (its tooltip, and a mark) until it works.
  onError ??= (message) => {
    b.title = message;
    b.setAttribute("aria-label", message);
    b.classList.add("osu-open-failed");
    b.textContent = "O! ?";
  };
  b.type = "button";
  b.className = "osu-open";
  b.textContent = "O!";
  b.title = "Open this map in osu!";
  b.setAttribute("aria-label", "Open this map in osu!");
  b.addEventListener("click", (e) => {
    e.stopPropagation(); // the row around it has its own click
    countUse();
    openLink(page)
      .then(() => {
        if (b.classList.contains("osu-open-failed")) {
          b.classList.remove("osu-open-failed");
          b.textContent = "O!";
          b.title = "Open this map in osu!";
          b.setAttribute("aria-label", "Open this map in osu!");
        }
      })
      .catch((err) => onError(String(err)));
  });
  return b;
}

/** "O! opens the map in osu!", for the top of a screen that has O! buttons; hidden once the player has used an O! three times. */
export function osuLegend(): HTMLElement {
  const box = document.createElement("span");
  box.className = "osu-legend";
  box.hidden = uses() >= LEARNED_AFTER;
  const mark = document.createElement("span");
  mark.className = "osu-open osu-open-shown";
  mark.textContent = "O!";
  mark.setAttribute("aria-hidden", "true");
  box.append(mark, " opens the map in osu!");
  return box;
}
