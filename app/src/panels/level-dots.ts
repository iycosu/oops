// General value against the map's level, one dot per play (iyc 2026-12-05).
// Used by Current session (session.ts) and the session browser in Plays (sessions.ts).
//
// Across: the map's General level. Up: the play's General value as a share of that
// level. Both numbers are the core's (boardValue, mapLevel); the screen only divides
// one by the other (iyc 2026-12-08, picked over value against level, where half the
// graph could never hold a dot). The core gives a clean play (nothing lost) the map's
// level, so 100% is the most a map gives: a dashed line along the top. The closer a
// play came to it, the bigger its dot, on the same scale as up the side.

import { drawDots, type DotSpot } from "../charts";
import { type Play, boardValue, hits, mapLevel, mapLevelUnsure, mapName, modList } from "../data/plays";

const HEIGHT = 400; // iyc: at least 50% taller than the first 260

interface Plotted {
  play: Play;
  value: number;
  level: number;
  /** value as a share of level, 0 to 1 (a value over its level counts as 1) */
  share: number;
}

/** The plays that have both numbers. */
function plotted(plays: Play[]): Plotted[] {
  return plays.flatMap((play) => {
    const value = boardValue(play, "general");
    const level = mapLevel(play, "general");
    return value === null || level === null || level <= 0 ? [] : [{ play, value, level, share: Math.max(0, Math.min(1, value / level)) }];
  });
}

/** True when at least one of the plays can be drawn. */
export function hasLevelDots(plays: Play[]): boolean {
  return plotted(plays).length > 0;
}

/** The scale of the graph: lowest and highest map level, and the lowest share shown. */
export interface LevelRange {
  level: [number, number];
  /** the bottom of the share scale, a whole 10% below the lowest play (the top is always 100%) */
  floor: number;
}

/**
 * The scale over these plays: one that stays put while different groups of them
 * are shown. Null when none has both numbers.
 */
export function levelRange(plays: Play[]): LevelRange | null {
  const list = plotted(plays);
  if (!list.length) return null;
  const levels = list.map((p) => p.level);
  const lowest = Math.min(...list.map((p) => p.share));
  return { level: [Math.min(...levels), Math.max(...levels)], floor: Math.max(0, Math.floor(lowest * 10 - 1e-9) / 10) };
}

const clock = (seconds: number) => new Date(seconds * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * A canvas with the graph, drawn once it is on screen and again when its width
 * changes. `range` fixes the scale (see levelRange); without it the scale fits
 * the plays shown. Clicking a dot opens the play in the Play inspector.
 */
export function levelDots(plays: Play[], range?: LevelRange | null): HTMLCanvasElement {
  const list = plotted(plays);
  const canvas = document.createElement("canvas");
  canvas.className = "cs-dots";
  let spots: DotSpot[] = [];
  let width = -1;
  const draw = () => {
    const scale = range ?? levelRange(plays)!;
    const span = 1 - scale.floor || 1;
    spots = drawDots(
      canvas,
      HEIGHT,
      list.map((p) => {
        const unsure = mapLevelUnsure(p.play, "general");
        const mods = modList(p.play);
        return {
          x: p.level,
          y: p.share,
          size: (p.share - scale.floor) / span,
          hollow: unsure,
          title: mapName(p.play),
          rows: [
            `${clock(p.play.date)}${mods.length ? " · " + mods.join(" ") : ""}`,
            `${Math.round(p.share * 100)}% of the map's level`,
            `General value ${Math.round(p.value)}`,
            `Map level ${Math.round(p.level)}${unsure ? " (less sure)" : ""}`,
            `${p.play.accuracy === null ? "" : (p.play.accuracy * 100).toFixed(2) + "% · "}${hits(p.play).miss} misses`,
          ],
        };
      }),
      {
        x: scale.level,
        y: [scale.floor, 1],
        across: "map's General level",
        up: "General value, share of the map's level",
        ceiling: { v: 1, name: "100%: a clean play" },
        fmtX: (v) => String(Math.round(v)),
        fmtY: (v) => `${Math.round(v * 100)}%`,
      },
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
