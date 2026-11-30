// The pink "O!" that opens a map in osu! itself. One look everywhere, so the
// player learns it once; each screen that uses it shows the legend near its top.
import { beatmapInGame, openLink } from "./data/links";

/** The O! button for a map, or null when the map has no number to open it by. */
export function osuButton(beatmapId: number | null, onError: (message: string) => void = () => {}): HTMLButtonElement | null {
  const page = beatmapInGame(beatmapId);
  if (!page) return null;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "osu-open";
  b.textContent = "O!";
  b.title = "Open this map in osu!";
  b.setAttribute("aria-label", "Open this map in osu!");
  b.addEventListener("click", (e) => {
    e.stopPropagation(); // the row around it has its own click
    openLink(page).catch((err) => onError(String(err)));
  });
  return b;
}

/** "O! opens the map in osu!", for the top of a screen that has O! buttons. */
export function osuLegend(): HTMLElement {
  const box = document.createElement("span");
  box.className = "osu-legend";
  const mark = document.createElement("span");
  mark.className = "osu-open osu-open-shown";
  mark.textContent = "O!";
  mark.setAttribute("aria-hidden", "true");
  box.append(mark, " opens the map in osu!");
  return box;
}
