// General value against the map's level, one dot per play (iyc 2026-12-05).
// Used by Current session (session.ts) and the session browser in Plays (sessions.ts).
//
// Across: the map's General level. Up: the play's General value. Both numbers are the
// core's (boardValue, mapLevel). The core gives a clean play (nothing lost) the map's
// level, so the dashed line where value = level is the most a map gives. The closer a
// play came to it, the bigger its dot: the size only ranks the plays shown by how far
// each sat below its map's level.

import { drawDots, type DotSpot } from "../charts";
import { type Play, boardValue, hits, mapLevel, mapLevelUnsure, mapName, modList } from "../data/plays";

const HEIGHT = 400; // iyc: at least 50% taller than the first 260

interface Plotted {
  play: Play;
  value: number;
  level: number;
}

/** The plays that have both numbers. */
function plotted(plays: Play[]): Plotted[] {
  return plays.flatMap((play) => {
    const value = boardValue(play, "general");
    const level = mapLevel(play, "general");
    return value === null || level === null ? [] : [{ play, value, level }];
  });
}

/** True when at least one of the plays can be drawn. */
export function hasLevelDots(plays: Play[]): boolean {
  return plotted(plays).length > 0;
}

/**
 * The lowest and highest number (value or level) over these plays: a scale that
 * stays put while different groups of them are shown. Null when none has both.
 */
export function levelRange(plays: Play[]): [number, number] | null {
  const all = plotted(plays).flatMap((p) => [p.value, p.level]);
  return all.length ? [Math.min(...all), Math.max(...all)] : null;
}

const clock = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * A canvas with the graph, drawn once it is on screen and again when its width
 * changes. `range` fixes the scale (see levelRange); without it the scale fits
 * the plays shown. Clicking a dot opens the play in the Play inspector.
 */
export function levelDots(plays: Play[], range?: [number, number] | null): HTMLCanvasElement {
  const list = plotted(plays);
  const canvas = document.createElement("canvas");
  canvas.className = "cs-dots";
  let spots: DotSpot[] = [];
  let width = -1;
  const draw = () => {
    const below = list.map((p) => Math.max(0, p.level - p.value)); // a value over its level counts as on the line
    const [least, most] = [Math.min(...below), Math.max(...below)];
    spots = drawDots(
      canvas,
      HEIGHT,
      list.map((p, i) => {
        const unsure = mapLevelUnsure(p.play, "general");
        const mods = modList(p.play);
        return {
          x: p.level,
          y: p.value,
          size: most === least ? 1 : 1 - (below[i] - least) / (most - least),
          hollow: unsure,
          title: mapName(p.play),
          rows: [
            `${clock(p.play.date)}${mods.length ? " · " + mods.join(" ") : ""}`,
            `General value ${Math.round(p.value)}`,
            `Map level ${Math.round(p.level)}${unsure ? " (less sure)" : ""}`,
            `${p.play.accuracy === null ? "" : (p.play.accuracy * 100).toFixed(2) + "% · "}${hits(p.play).miss} misses`,
          ],
        };
      }),
      { across: "map's General level", up: "General value", equal: "dashed: a clean play (value = map level)" },
      (v) => String(Math.round(v)),
      range ?? undefined,
    );
  };
  // drawn when it gets a width (shown, window resized, text size changed); stops once replaced
  const watch = new ResizeObserver(() => {
    if (!canvas.isConnected) return watch.disconnect();
    if (canvas.clientWidth === 0 || canvas.clientWidth === width) return;
    width = canvas.clientWidth;
    draw();
  });
  watch.observe(canvas);
  canvas.addEventListener("click", (e) => {
    const r = canvas.getBoundingClientRect();
    const k = r.width ? canvas.clientWidth / r.width : 1; // the text-size setting scales the page
    const [x, y] = [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
    const hit = spots.find((s) => Math.hypot(s.x - x, s.y - y) <= s.r + 3);
    if (hit) canvas.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: list[hit.index].play }));
  });
  return canvas;
}
