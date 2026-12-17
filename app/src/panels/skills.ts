// The Skills tab: a sidebar of skills, a time range, and a page of graphs per
// skill. General's page is every skill's level over time. Every number on the
// skill pages is worked out by the model's core; this file only draws.
import type { Player } from "../data/player";
import type { OwnLearning, PlayerShape, PredictionProgress } from "../data/predictions";
import { ownLearningOf, progressOf, shapeOf } from "../features/predictions";
import { TOO_FEW, progressLine, shapeSection } from "./prediction";
import { isTauri } from "@tauri-apps/api/core";
import { PREDICTIONS_CHANGED } from "../data/predictions";
import { drawArComfort, drawLanding, drawLimit, drawRows, drawShares, drawTime, type ArChartCurve, type LimitLine, type Spot, type TimeSeries } from "../charts";
import { keepPlace, recordPlace } from "../nav";
import { css } from "../draw";
import { termLink } from "../data/glossary";
import { LEFT_OUT_REASONS, arComfort, checkCore, loadLevels, loadSkillStats, sessions, type ArCurve, type BoardLevel, type Levels, type SkillStats } from "../data/plays";
import { currentPlayer } from "./player";
import { allPlays } from "./sessions";
import { timingPage } from "./timing";

const RANGES: { id: string; label: string; days: number | null }[] = [
  { id: "2w", label: "2 weeks", days: 14 },
  { id: "4w", label: "4 weeks", days: 28 },
  { id: "3m", label: "3 months", days: 91 },
  { id: "6m", label: "6 months", days: 183 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "2y", label: "2 years", days: 730 },
  { id: "all", label: "All time", days: null },
];

type Boards = Record<string, Record<string, unknown>>;

/** What a graph is drawn from. */
interface Ctx {
  from: number;
  to: number;
  levels: Levels;
  /** the whole range's plays added together; null while loading or when there are none */
  all: Boards | null;
  /** one entry per session in the range, oldest first */
  sessions: { t: number; boards: Boards }[];
  /** one entry per stretch of four weeks in the range, oldest first, for numbers a session is too thin for */
  stretches: { t: number; boards: Boards }[];
}

interface Graph {
  id: string;
  title: string;
  /** one or two plain sentences under the graph; may depend on the numbers shown */
  note: string | ((ctx: Ctx) => (Node | string)[]);
  /** may give back where each session's point was drawn, which makes the points clickable */
  draw: (canvas: HTMLCanvasElement, height: number, ctx: Ctx) => Spot[] | void;
  /** the least height of the drawing in pixels, for a graph that holds more than one plot */
  tall?: number;
  /** takes a whole row of the page */
  wide?: boolean;
}

let root: HTMLElement;
let levels: Levels | null = null;
let stats: SkillStats | null = null;
let statsFor = ""; // what `stats` was asked for: the range and the plays at that moment
let problem = "";
let statsProblem = "";
let loading = 0;
let checked: boolean | null = null; // did this build pass the model's reference check
let page = "general";
let range = "3m";
let hidden: Record<string, string[]> = {}; // per page, the graphs the player collapsed

const SAVED = "oops.skills";
try {
  const v = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as { range?: string; hidden?: Record<string, string[]> };
  if (RANGES.some((r) => r.id === v.range)) range = v.range as string;
  if (v.hidden && typeof v.hidden === "object") hidden = v.hidden;
} catch {
  // nothing remembered
}
function remember() {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ range, hidden }));
  } catch {
    // it still holds while the app is open
  }
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) node.className = cls;
  Object.assign(node, rest);
  node.append(...children);
  return node;
}

// ---- reading the core's answer -----------------------------------------------------

/** A number somewhere inside a board's stats, by path ("streams.up_to_20.unstable_rate"); null when it isn't there. */
function at(boards: Boards | null, path: string): number | null {
  let o: unknown = boards;
  for (const key of path.split(".")) o = o && typeof o === "object" ? (o as Record<string, unknown>)[key] : undefined;
  return typeof o === "number" && Number.isFinite(o) ? o : null;
}

/** A list of rows somewhere inside a board's stats. */
function rowsAt(boards: Boards | null, path: string): Record<string, unknown>[] {
  let o: unknown = boards;
  for (const key of path.split(".")) o = o && typeof o === "object" ? (o as Record<string, unknown>)[key] : undefined;
  return Array.isArray(o) ? (o as Record<string, unknown>[]) : [];
}

const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
const A = () => css("--accent");
const COLOURS = () => [css("--accent"), css("--hit-300"), css("--hit-100"), css("--hit-50")];

// ---- kinds of graph -----------------------------------------------------------------

/** One point per session and a smoothed line, for one or more numbers of the core's answer. */
function overTime(id: string, title: string, note: string, lines: { name: string; path: string; scale?: number }[], fmt?: (v: number) => string): Graph {
  return {
    id, title, note,
    draw: (canvas, height, ctx) => {
      const colours = COLOURS();
      const series: TimeSeries[] = lines.map((line, i) => ({
        name: line.name,
        colour: colours[i % colours.length],
        smooth: true,
        points: ctx.sessions.flatMap((s) => {
          const v = at(s.boards, line.path);
          return v === null ? [] : [{ t: s.t, v: v * (line.scale ?? 1) }];
        }),
      }));
      return drawTime(canvas, height, series, ctx.from, ctx.to, fmt);
    },
  };
}

/** An approach rate as the core gives it, without trailing zeros: 9.2, 10.15. */
const arText = (v: number) => String(Number(v.toFixed(2)));

/** One comfort curve in the chart's terms, with its line of words. Every number is the core's. */
function arCurve(name: string, c: ArCurve): ArChartCurve {
  const [m0, m1] = [c.middle_low, c.middle_high];
  const middle = m0 !== null && m1 !== null ? `usual AR ${arText(m0)} to ${arText(m1)}` : m0 !== null ? `usual AR ${arText(m0)} and up` : m1 !== null ? `usual AR up to ${arText(m1)}` : "";
  const side = (enough: boolean, at: number | null, by: string | null, below: boolean) =>
    !enough ? `too little play ${below ? "below" : "above"}` : at === null ? "" : `costs you ${below ? "below" : "above"} AR ${arText(at)}${by ? ` (${by})` : ""}`;
  const says = [middle, side(c.enough_low, c.comfort_low, c.low_decided_by, true), side(c.enough_high, c.comfort_high, c.high_decided_by, false)].filter(Boolean).join(" · ");
  return {
    name,
    steps: c.notes ? c.by_ar.map((r) => ({ low: r.low, high: r.high, miss: r.miss_cost_smooth, missRaw: r.miss_cost, timing: r.timing_cost_smooth, notes: r.notes })) : [],
    middle: [m0, m1],
    costsBelow: c.enough_low ? c.comfort_low : null,
    costsAbove: c.enough_high ? c.comfort_high : null,
    enoughLow: c.enough_low,
    enoughHigh: c.enough_high,
    says,
  };
}

/** A player's own approach-rate comfort over the whole range (core 1.0.19), without and with Hidden. */
function arComfortGraph(): Graph {
  return {
    id: "ar-comfort", title: "Approach-rate comfort", tall: 380, wide: true,
    // iyc 2026-12-09: the first sentence of the model session's wording, then each curve's numbers
    note: (ctx) => {
      const c = arComfort(ctx.all ? { id: "all", plays: 0, boards: ctx.all } : undefined);
      const lines = c ? [arCurve("Without Hidden", c.plain), arCurve("With Hidden", c.hidden)].filter((x) => x.steps.length && x.says) : [];
      return ["Measured against your own usual approach rate.", ...lines.flatMap((x) => [el("br"), el("strong", {}, [`${x.name}: `]), x.says])];
    },
    draw: (canvas, height, ctx) => {
      const c = arComfort(ctx.all ? { id: "all", plays: 0, boards: ctx.all } : undefined);
      drawArComfort(canvas, height, c ? [arCurve("Without Hidden", c.plain), arCurve("With Hidden", c.hidden)] : []);
    },
  };
}

/** A number against labelled steps, from the whole range's plays added together. */
function bySteps(id: string, title: string, note: string, path: string, label: (row: Record<string, unknown>) => string, lines: { name: string; value: (row: Record<string, unknown>) => number | null }[], fmt?: (v: number) => string, least = 20, mark?: (rows: Record<string, unknown>[]) => { at: number; text: string } | null): Graph {
  return {
    id, title, note,
    draw: (canvas, height, ctx) => {
      // a step with very few notes says nothing: it is left out
      const rows = rowsAt(ctx.all, path).filter((r) => (n(r.notes) ?? least) >= least);
      const colours = COLOURS();
      drawRows(canvas, height, rows.map(label), lines.map((l, i) => ({ name: l.name, colour: colours[i % colours.length], values: rows.map(l.value) })), fmt, mark?.(rows));
    },
  };
}

/** Where "no change of speed" falls among the steps of the change-of-speed graph (between two steps when its own step is left out). */
function evenSpacing(rows: Record<string, unknown>[]): { at: number; text: string } | null {
  const d = rows.map((r) => n(r.doublings));
  if (!d.length || d.some((v) => v === null)) return null;
  const list = d as number[];
  const i = list.findIndex((v) => v >= 0);
  if (i < 0 || list[0] > 0) return null; // every step is on one side of it
  const at = list[i] === 0 || i === 0 ? i : i - 1 + (0 - list[i - 1]) / (list[i] - list[i - 1]);
  return { at, text: "even spacing" };
}

/**
 * A skill's level after each counted play in the range. Titled by the skill's name alone
 * on General's page, "Level" on the skill's own page (iyc 2026-12-09: ": current level" was
 * on every graph).
 */
function levelGraph(board: string, name: string, title = "Level"): Graph {
  return {
    id: "level", title,
    note: "", // iyc: no text under these; it was the same on every skill's graph
    draw: (canvas, height, ctx) => {
      const pts = (ctx.levels.boards[board]?.series ?? []).filter((p) => p.played_at_unix >= ctx.from).map((p) => ({ t: p.played_at_unix, v: p.level }));
      drawTime(canvas, height, [{ name, colour: A(), points: pts }], ctx.from, ctx.to, (v) => String(Math.round(v)));
    },
  };
}

/** A skill's level minus the General level at the same moment. */
function gapGraph(board: string, name: string): Graph {
  return {
    id: "gap", title: `${name} against General`,
    note: "", // iyc: no text under these; it was the same on every skill's page
    draw: (canvas, height, ctx) => {
      const general = ctx.levels.boards.general?.series ?? [];
      let g = 0;
      const pts: { t: number; v: number }[] = [];
      for (const p of ctx.levels.boards[board]?.series ?? []) {
        while (g + 1 < general.length && general[g + 1].played_at_unix <= p.played_at_unix) g++;
        if (!general.length || general[g].played_at_unix > p.played_at_unix || p.played_at_unix < ctx.from) continue;
        pts.push({ t: p.played_at_unix, v: p.level - general[g].level });
      }
      drawTime(canvas, height, [{ name: "gap", colour: A(), points: pts }], ctx.from, ctx.to, (v) => `${v > 0 ? "+" : ""}${Math.round(v)}`);
    },
  };
}

// ---- the limit graphs of the Speed page (the core's speed.limit) ----------------------

interface Limit {
  curve?: Record<string, unknown>[];
  timing_limit_bpm?: number | null;
  miss_limit_bpm?: number | null;
  timing_status?: string;
  miss_status?: string;
  fastest_bpm?: number | null;
}

function limitOf(boards: Boards | null, kind: string): Limit | null {
  const o = (boards?.speed?.limit ?? null) as Record<string, Limit> | null;
  return o && o[kind] && typeof o[kind] === "object" ? o[kind] : null;
}

/** One of a kind's two numbers in words: the BPM, or why there is none. */
function limitSays(l: Limit | null, which: "timing" | "miss"): string {
  const status = which === "timing" ? l?.timing_status : l?.miss_status;
  const v = n(which === "timing" ? l?.timing_limit_bpm : l?.miss_limit_bpm);
  if (status === "found" && v !== null) return `${Math.round(v)} BPM`;
  if (status === "not_reached") return `above ${Math.round(n(l?.fastest_bpm) ?? 0)} BPM`;
  return "too few notes";
}

/** The rule's numbers in words, from the core's answer. */
function limitRule(boards: Boards | null): { drop: string; factor: string } {
  const r = ((boards?.speed?.limit as Record<string, unknown> | undefined)?.rule ?? {}) as Record<string, unknown>;
  const [drop, factor] = [n(r.timing_drop), n(r.miss_factor)];
  return {
    drop: drop === null ? "well" : `${Math.round(drop * 100)} points`,
    factor: factor === null ? "well above" : factor === 2 ? "twice" : `${factor} times`,
  };
}

/** One kind of tapping: both keys together and each key alone, against BPM, with their limits. */
function limitGraph(kind: string, title: string, what: string, misses: boolean): Graph {
  const kinds = [{ id: kind, name: "Both keys" }, { id: `${kind}_key_1`, name: "Key 1" }, { id: `${kind}_key_2`, name: "Key 2" }];
  return {
    id: `limit-${kind}`, title, tall: misses ? 330 : 250,
    note: (ctx) => {
      const rule = limitRule(ctx.all);
      const l = limitOf(ctx.all, kind);
      const stops = l && (l.timing_status === "not_reached" || (misses && l.miss_status === "not_reached")) ? ` Your plays stop before your limit; it is above ${Math.round(n(l.fastest_bpm) ?? 0)} BPM.` : "";
      return [
        `${what} Where your timing${misses ? " and your misses fall" : " falls"} away from your own level at slower speeds. Not a hard wall: with more fast plays the number can move.${stops} Timing limit: timing kept ${rule.drop} under your slow-speed level. ${misses ? `Miss limit: ${rule.factor} your slow-speed miss rate.` : "No miss limit: misses on jumps are aim misses."} `,
        termLink("bpm-limit", "How the limits are worked out"),
      ];
    },
    draw: (canvas, height, ctx) => {
      const colours = COLOURS();
      const lines: LimitLine[] = kinds.map((k, i) => {
        const l = limitOf(ctx.all, k.id);
        return {
          name: k.name,
          colour: colours[i % colours.length],
          rows: (l?.curve ?? []).flatMap((r) => {
            const bpm = n(r.bpm);
            return bpm === null ? [] : [{ bpm, timing: n(r.timing_marks), timingLine: n(r.timing_marks_one_way), miss: n(r.miss_rate), missLine: n(r.miss_rate_one_way) }];
          }),
          timingLimit: l?.timing_status === "found" ? n(l.timing_limit_bpm) : null,
          missLimit: l?.miss_status === "found" ? n(l.miss_limit_bpm) : null,
          says: misses ? `timing ${limitSays(l, "timing")}, misses ${limitSays(l, "miss")}` : `timing ${limitSays(l, "timing")}`,
        };
      });
      drawLimit(canvas, height, lines, misses);
    },
  };
}

/** A limit of each kind of tapping, both keys together, one point per four weeks. */
function limitsOverTime(which: "timing" | "miss"): Graph {
  const kinds = [{ id: "bursts", name: "bursts" }, { id: "streams", name: "streams" }, { id: "long_streams", name: "long streams" }, ...(which === "timing" ? [{ id: "single_tap", name: "single tapping" }] : [])];
  return {
    id: `limit-time-${which}`, title: which === "timing" ? "Timing limits over time" : "Miss limits over time",
    note: `Your ${which === "timing" ? "timing" : "miss"} limit on each kind of tapping, both keys together, worked out from four weeks of plays at a time and joined by a line. A few weeks rarely hold enough notes near the limit, so expect gaps and bumps; stretches without a number are skipped. The 2-week and 4-week ranges give one point.`,
    draw: (canvas, height, ctx) => {
      const colours = COLOURS();
      const series: TimeSeries[] = kinds.map((k, i) => ({
        name: k.name,
        colour: colours[i % colours.length],
        points: ctx.stretches.flatMap((s) => {
          const l = limitOf(s.boards, k.id);
          const v = (which === "timing" ? l?.timing_status : l?.miss_status) === "found" ? n(which === "timing" ? l?.timing_limit_bpm : l?.miss_limit_bpm) : null;
          return v === null ? [] : [{ t: s.t, v }];
        }),
      }));
      drawTime(canvas, height, series, ctx.from, ctx.to, (v) => v.toFixed(0));
    },
  };
}

// ---- the graphs of each skill -------------------------------------------------------

// said once at the bottom of a skill's page, not under every graph (iyc 2026-12-08)
const usual = "Graphs with dates show one point per session, with a line through them; click a point to open that session.";
const pooled = "From every play in the time range, added together.";

function graphsOf(board: string, name: string): Graph[] {
  const first = [levelGraph(board, name), gapGraph(board, name)];
  const ur = (v: number) => v.toFixed(0);
  switch (board) {
    case "aim":
      return [
        ...first,
        overTime("offset", "Aim offset", `How far from the centre your presses land on hit notes, as a percentage of the circle's radius (100% is the edge). Lower is more centred.`, [{ name: "offset", path: "aim.offset_pct_of_radius" }], (v) => `${v.toFixed(0)}%`),
        overTime("near", "Near misses", `Aim misses where the press landed just off the note, per 1,000 notes.`, [{ name: "per 1,000 notes", path: "aim.near_misses_per_1000_notes" }], (v) => v.toFixed(1)),
        overTime("near-share", "Share of aim misses that were near misses", `Of your aim misses, how many were only just off the note.`, [{ name: "share", path: "aim.near_miss_share_of_aim_misses" }], pct),
        overTime("along", "Along the jump", `On hits after a move of at least one radius: where the press landed along the move, as a percentage of its length. Above zero is past the note, below is short of it.`, [{ name: "along", path: "aim.along_pct_of_jump" }], (v) => `${v.toFixed(1)}%`),
        overTime("on-circle", "Time on the circle before the hit", `On hits: how long the cursor had been on the circle when the key went down, in milliseconds.`, [{ name: "ms", path: "aim.on_circle_ms" }], (v) => `${v.toFixed(0)} ms`),
      ];
    case "aim_control":
      return [
        ...first,
        overTime("press-share", "Speed left at the press", `How much of the cursor's top speed on the move into a note is still there when the key goes down. Lower means the braking was done before the press.`, [{ name: "share of top speed", path: "aim_control.cursor.press_share_of_top" }], pct),
        overTime("speeds", "Cursor speed into a note", `The cursor's top speed on the move into a note and its speed when the key goes down, in osu! pixels per second (the playfield is 512 by 384).`, [{ name: "top speed", path: "aim_control.cursor.top_speed_px" }, { name: "speed at the press", path: "aim_control.cursor.press_speed_px" }], (v) => v.toFixed(0)),
        overTime("braking", "Hardest braking", `The hardest braking on the move into a note, in osu! pixels per second squared.`, [{ name: "braking", path: "aim_control.cursor.hardest_braking_px" }], (v) => v.toFixed(0)),
        bySteps("speed-change", "Aim misses after a change of speed", `Notes grouped by how the speed of the move into them compares with the move before: slower on the left, faster on the right. The dashed line is no change: the same speed as the move before, which at a steady rhythm is even spacing. ${pooled}`,
          "aim_control.by_speed_change", (r) => { const x = n(r.speed_ratio) ?? 1; return x >= 1 ? `×${x >= 10 ? x.toFixed(0) : x.toFixed(1)}` : `÷${(1 / x).toFixed(1)}`; },
          [{ name: "aim miss rate", value: (r) => n(r.aim_miss_rate) }], pct, 20, evenSpacing),
        bySteps("angle", "Aim misses by angle", `Notes grouped by the turn at the note before, in degrees: 0 is straight on, 180 is straight back. ${pooled}`,
          "aim_control.by_angle", (r) => String(n(r.low_deg) ?? ""), [{ name: "aim miss rate", value: (r) => n(r.aim_miss_rate) }], pct),
      ];
    case "speed":
      return [
        ...first,
        bySteps("miss-bpm", "Misses by BPM", `Every note in a run of fast notes, grouped by the run's BPM as played (Double Time counted). ${pooled}`, "speed.by_bpm", (r) => String(n(r.low) ?? ""), [{ name: "miss rate", value: (r) => n(r.miss_rate) }], pct),
        bySteps("timing-bpm", "Timing by BPM", `Unstable rate on the same notes, by the run's BPM. Lower is steadier. ${pooled}`, "speed.by_bpm", (r) => String(n(r.low) ?? ""), [{ name: "unstable rate", value: (r) => n(r.unstable_rate) }], ur),
        overTime("comfort", "Comfort BPM, short bursts", `The highest BPM at which your runs of 5 to 8 notes kept 85% accuracy (100s count against it). Nothing is shown where no BPM passes: the bar is meant to be high.`, [{ name: "BPM", path: "speed.comfort_bpm_bursts" }], (v) => v.toFixed(0)),
        overTime("peak", "Peak tap rate", `Your fastest five hits in a row, as a BPM, by when the keys went down.`, [{ name: "BPM", path: "speed.peak_bpm_five_hits" }], (v) => v.toFixed(0)),
        limitGraph("bursts", "Limit: bursts", "Runs of 5 to 8 notes.", true),
        limitGraph("streams", "Limit: streams", "Runs of 9 to 20 notes.", true),
        limitGraph("long_streams", "Limit: long streams", "Runs of 21 notes and more.", true),
        limitGraph("single_tap", "Limit: single tapping", "Jumps in a steady rhythm hit with the same key as the note before; the BPM is the jumps' own, so 240 means notes 125 ms apart.", false),
        limitsOverTime("timing"),
        limitsOverTime("miss"),
      ];
    case "streams":
      return [
        ...first,
        overTime("comfort", "Comfort BPM, streams", `The highest BPM at which your runs of 9 notes and more kept 85% accuracy (100s count against it). Nothing is shown where no BPM passes.`, [{ name: "BPM", path: "streams.comfort_bpm" }], (v) => v.toFixed(0)),
        bySteps("length", "Timing by stream length", `Unstable rate by the length of the run a note is in (3 notes on the left, the longest on the right). ${pooled}`, "streams.by_length", (r) => String(n(r.low) ?? ""), [{ name: "unstable rate", value: (r) => n(r.unstable_rate) }], ur),
        overTime("short", "Timing in streams of up to 20 notes", `Unstable rate on notes in runs of up to 20 notes.`, [{ name: "unstable rate", path: "streams.up_to_20.unstable_rate" }], ur),
        overTime("mid", "Timing in streams of 21 to 60 notes", `Unstable rate on notes in runs of 21 to 60 notes.`, [{ name: "unstable rate", path: "streams.from_21_to_60.unstable_rate" }], ur),
        overTime("long", "Timing in streams of 61 notes and more", `Unstable rate on notes in runs of 61 notes and more.`, [{ name: "unstable rate", path: "streams.from_61.unstable_rate" }], ur),
      ];
    case "spaced_streams":
      return [
        ...first,
        overTime("comfort", "Comfort BPM, spaced streams", `The highest BPM at which spaced stream notes (1.5 radii or more from the note before, in runs of 5 and more) kept 85% accuracy. Nothing is shown where no BPM passes.`, [{ name: "BPM", path: "spaced_streams.comfort_bpm" }], (v) => v.toFixed(0)),
        overTime("spacing", "Largest comfortable spacing", `Going up from the tightest spacing, the widest one at which stream notes still kept 85% accuracy, in circle radii. Nothing is shown where none passes.`, [{ name: "radii", path: "spaced_streams.comfort_spacing_radii" }], (v) => v.toFixed(1)),
        bySteps("spacing-miss", "Stream aim misses by spacing", `Notes in runs, grouped by the distance from the note before in radii. The rows above about 3 radii are wide fast patterns, not streams. ${pooled}`, "spaced_streams.by_spacing", (r) => String(n(r.low) ?? ""), [{ name: "stream aim miss rate", value: (r) => n(r.stream_aim_miss_rate) }], pct),
        {
          id: "miss-zone", title: "Where stream misses went",
          note: `Missed notes in runs, by where the cursor was when the nearest press came. The stream runs left to right. Under-aimed (behind): the press came with the cursor short of the note. Over-aimed (ahead): past it. Sideways: off to the side of the stream's line. ${pooled}`,
          draw: (canvas, height, ctx) => {
            const z = (k: string) => at(ctx.all, `spaced_streams.miss_zone.${k}`);
            if (z("behind") === null && z("ahead") === null) return drawShares(canvas, height, []);
            drawLanding(canvas, height, null, { behind: z("behind"), ahead: z("ahead"), side: z("side") }, 2);
          },
        },
        {
          id: "miss-rest", title: "Stream misses: all five kinds",
          note: `The same misses with the two kinds the picture can't place: "outside" is a press too far from the note to say which way it was off, "no press" is no press near the note at all. ${pooled}`,
          draw: (canvas, height, ctx) => {
            const z = (k: string) => at(ctx.all, `spaced_streams.miss_zone.${k}`);
            drawShares(canvas, height, [
              { label: "Under-aimed (behind)", share: z("behind"), colour: css("--hit-300") },
              { label: "Over-aimed (ahead)", share: z("ahead"), colour: css("--hit-50") },
              { label: "Sideways", share: z("side"), colour: css("--hit-100") },
              { label: "Outside", share: z("outside"), colour: css("--muted") },
              { label: "No press", share: z("no_press"), colour: css("--band-red") },
            ]);
          },
        },
        overTime("miss-time", "Under-aimed, over-aimed and sideways misses over time", `Each kind's share of missed notes in runs.`,
          [{ name: "under-aimed", path: "spaced_streams.miss_zone.behind" }, { name: "over-aimed", path: "spaced_streams.miss_zone.ahead" }, { name: "sideways", path: "spaced_streams.miss_zone.side" }], pct),
        {
          id: "landing", title: "Where stream hits land",
          note: `Every hit in a run, placed where the press landed around the note (the circle); brighter squares hold more hits. The stream runs left to right. Centre is within a third of a radius of the middle. ${pooled}`,
          draw: (canvas, height, ctx) => {
            const cells = rowsAt(ctx.all, "spaced_streams.hit_grid").flatMap((c) => {
              const [along, side, hits] = [n(c.along), n(c.side), n(c.hits)];
              return along === null || side === null || hits === null ? [] : [{ along, side, hits }];
            });
            const z = (k: string) => at(ctx.all, `spaced_streams.hit_landing.${k}`);
            if (!cells.length) return drawShares(canvas, height, []);
            drawLanding(canvas, height, cells, { behind: z("behind"), ahead: z("ahead"), side: z("side"), centre: z("centre") }, 1.5);
          },
        },
        overTime("landing-time", "Under-aimed, over-aimed and sideways hits over time", `Each kind's share of hits in runs; the rest landed in the centre.`,
          [{ name: "under-aimed", path: "spaced_streams.hit_landing.behind" }, { name: "over-aimed", path: "spaced_streams.hit_landing.ahead" }, { name: "sideways", path: "spaced_streams.hit_landing.side" }], pct),
      ];
    case "finger_control":
      return [
        ...first,
        overTime("funky-miss", "Misses on funky rhythms", `A funky rhythm note is one whose gap is not the same as, half of, or double the gap before it (a switch between thirds and quarters, say). Plain notes are shown beside them.`,
          [{ name: "funky", path: "finger_control.funky.miss_rate" }, { name: "plain", path: "finger_control.plain.miss_rate" }], pct),
        {
          id: "funky-timing", title: "Timing marks lost on funky rhythms",
          note: `Marks lost to 100s and 50s per note, on funky rhythm notes and on plain ones.`,
          draw: (canvas, height, ctx) => {
            const colours = COLOURS();
            const line = (name: string, key: string, i: number): TimeSeries => ({
              name, colour: colours[i], smooth: true,
              points: ctx.sessions.flatMap((s) => {
                const [lost, notes] = [at(s.boards, `finger_control.${key}.timing_marks_lost`), at(s.boards, `finger_control.${key}.notes`)];
                return lost === null || !notes ? [] : [{ t: s.t, v: lost / notes }];
              }),
            });
            return drawTime(canvas, height, [line("funky", "funky", 0), line("plain", "plain", 1)], ctx.from, ctx.to, pct);
          },
        },
      ];
    case "reading":
      return [
        ...first,
        arComfortGraph(),
        bySteps("ar", "Misses by approach rate", `Notes grouped by the approach rate as played. ${pooled}`, "reading.by_approach_rate", (r) => String(r.key ?? ""), [{ name: "miss rate", value: (r) => n(r.miss_rate) }], pct, 100),
        bySteps("clutter", "Misses by clutter", `Notes grouped by how many other notes were around when the note appeared (0 to 12). Reading misses are rare, so this is thin over short time ranges. ${pooled}`, "reading.by_clutter", (r) => String(r.key ?? ""),
          [{ name: "miss rate", value: (r) => n(r.miss_rate) }, { name: "reading miss rate", value: (r) => n(r.reading_miss_rate) }], pct),
        bySteps("difficulty", "Misses by how hard the note is", `Notes grouped by the level at which a miss on them is even odds (in points, easier on the left). Thin over short time ranges, like the graph before. ${pooled}`, "reading.by_difficulty", (r) => String(Math.round(((n(r.low_points) ?? 0) + (n(r.high_points) ?? 0)) / 2)),
          [{ name: "miss rate", value: (r) => n(r.miss_rate) }, { name: "reading miss rate", value: (r) => n(r.reading_miss_rate) }], pct),
        bySteps("overlap", "Misses by overlap", `Clear notes, notes more than a fifth covered by the note before, and stacked notes. ${pooled}`, "reading.by_overlap", (r) => String(r.key ?? ""), [{ name: "miss rate", value: (r) => n(r.miss_rate) }], pct),
        overTime("wrong-note", "Wrong-note misses", `Misses where the press landed on another note that was on screen, per 1,000 notes.`, [{ name: "per 1,000 notes", path: "reading.wrong_note_misses_per_1000_notes" }], (v) => v.toFixed(1)),
        bySteps("hidden", "Misses without and with Hidden", pooled, "reading.hidden", (r) => (String(r.key) === "1" ? "with Hidden" : "without"), [{ name: "miss rate", value: (r) => n(r.miss_rate) }], pct),
      ];
    case "slider_tech":
      return [
        ...first,
        overTime("tails", "Slider ends dropped and ticks missed", `The share of slider ends you were not holding at the last moment, and of slider ticks and repeats missed.`,
          [{ name: "ends dropped", path: "slider_tech.tails_dropped_share" }, { name: "ticks missed", path: "slider_tech.ticks_missed_share" }], pct),
        overTime("head-ur", "Slider head timing against circles", `Unstable rate on slider heads minus unstable rate on ordinary circles. Below zero: your slider heads are steadier than your circles.`, [{ name: "difference", path: "slider_tech.head_minus_circle_unstable_rate" }], (v) => `${v > 0 ? "+" : ""}${v.toFixed(0)}`),
        overTime("head-offset", "Slider head offset against circles", `Average early or late on slider heads minus the same on circles, in milliseconds. Above zero: later on slider heads.`, [{ name: "ms", path: "slider_tech.head_minus_circle_offset_ms" }], (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)} ms`),
      ];
    default:
      return first;
  }
}

// ---- the page -----------------------------------------------------------------------

function span(): { from: number; to: number } {
  const to = Date.now() / 1000;
  const days = RANGES.find((r) => r.id === range)?.days ?? null;
  if (days !== null) return { from: to - days * 86400, to };
  // all time: from the first play, or the first point of any level's history if that is earlier
  const series = Object.values(levels?.boards ?? {}).map((b) => b.series[0]?.played_at_unix ?? to);
  return { from: Math.min(...allPlays().map((p) => p.date), ...series, to - 86400), to };
}

/** A graph as a tile: its title, a button to put it away, the drawing, and its note. */
function tile(g: Graph, ctx: Ctx, onOpen?: () => void): HTMLElement {
  const canvas = el("canvas", { class: "sk-canvas" });
  const hide = el("button", { type: "button", class: "sk-hide", textContent: "Hide", title: "Put this graph away; it can be brought back from the bar at the bottom" });
  hide.addEventListener("click", (e) => {
    e.stopPropagation();
    hidden[page] = [...new Set([...(hidden[page] ?? []), g.id])];
    remember();
    paint();
  });
  const body = el("div", { class: "sk-body" }, [canvas]);
  if (g.tall) body.style.minHeight = `${g.tall}px`;
  const box = el("section", { class: g.wide ? "sk-tile sk-wide" : "sk-tile" }, [el("div", { class: "sk-tile-head" }, [el("h2", {}, [g.title]), hide]), body, ...(g.note === "" ? [] : [el("p", { class: "hint" }, typeof g.note === "string" ? [g.note] : g.note(ctx))])]);
  if (onOpen) {
    body.classList.add("sk-open");
    body.title = "Open this skill's page";
    body.addEventListener("click", onOpen);
  }
  // drawn once the tile has its size, so the graph fills the room it was given
  requestAnimationFrame(() => {
    const spots = g.draw(canvas, Math.max(170, body.clientHeight), ctx);
    if (!spots || !spots.length) return;
    // a session's point under the pointer: the nearest one within a few pixels
    const under = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect();
      const k = r.width ? canvas.clientWidth / r.width : 1; // the text-size setting scales the page
      const [x, y] = [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
      let best: Spot | null = null;
      for (const s of spots) if (Math.hypot(s.x - x, s.y - y) <= 9 && (!best || Math.hypot(s.x - x, s.y - y) < Math.hypot(best.x - x, best.y - y))) best = s;
      return best;
    };
    canvas.addEventListener("mousemove", (e) => {
      const s = under(e);
      canvas.style.cursor = s ? "pointer" : "";
      canvas.title = s ? `Open the session of ${new Date(s.t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}` : "";
    });
    canvas.addEventListener("click", (e) => {
      const s = under(e);
      if (s) document.dispatchEvent(new CustomEvent("oops:open-session", { detail: s.t }));
    });
  });
  return box;
}

function leftOut(l: Levels): HTMLElement | null {
  const counts = new Map<string, number>();
  for (const reasons of Object.values(l.reasons ?? {})) for (const r of reasons) counts.set(r, (counts.get(r) ?? 0) + 1);
  if (!counts.size) return null;
  const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([r, c]) => `${c} ${LEFT_OUT_REASONS[r] ?? r}`);
  return el("p", { class: "hint" }, [`Plays that are valued but don't move your levels: ${parts.join(" · ")}. A play can have more than one reason.`]);
}

function paint() {
  const player = currentPlayer();
  if (!player) return root.replaceChildren(el("h1", {}, ["Skills"]), el("p", { class: "empty" }, ["Choose your player first (Settings)."]));
  if (problem) return root.replaceChildren(el("h1", {}, ["Skills"]), el("p", { class: "empty" }, [`Levels can't be shown: ${problem}`]));
  if (!levels) return root.replaceChildren(el("h1", {}, ["Skills"]), el("p", { class: "empty" }, ["Working out your levels…"]));
  const l = levels;
  const skills = l.board_list.filter((b) => b.id !== "general");
  if (page !== "general" && page !== "timing" && !skills.some((b) => b.id === page)) page = "general";

  // the sidebar: General, then each skill with its level
  const side = el("nav", { class: "sk-side" });
  side.setAttribute("aria-label", "Skills");
  const entry = (id: string, name: string, b: BoardLevel | undefined, noLevel = false) => {
    const button = el("button", { type: "button", class: "sk-nav" }, [el("span", {}, [name]), el("strong", {}, [noLevel ? "" : b?.level != null ? String(Math.round(b.level)) : "—"])]);
    button.setAttribute("aria-current", String(page === id));
    button.addEventListener("click", () => open(id));
    return button;
  };
  // Timing has no level (iyc 2026-12-05)
  side.append(entry("general", "General", l.boards.general), ...skills.map((b) => entry(b.id, b.name, l.boards[b.id])), entry("timing", "Timing", undefined, true));

  // the time range
  const pick = el("div", { class: "ci-seg" }, RANGES.map((r) => {
    const b = el("button", { type: "button", textContent: r.label });
    b.setAttribute("aria-pressed", String(r.id === range));
    b.addEventListener("click", () => {
      range = r.id;
      remember();
      refreshStats();
      paint();
    });
    return b;
  }));
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "Time range");

  const { from, to } = span();
  const all = stats?.groups.find((g) => g.id === "all");
  const ctx: Ctx = {
    from, to, levels: l,
    all: all && all.plays > 0 ? all.boards : null,
    sessions: (stats?.groups ?? []).filter((g) => g.id !== "all" && !g.id.startsWith(STRETCH) && g.plays > 0).map((g) => ({ t: Number(g.id), boards: g.boards })).sort((a, b) => a.t - b.t),
    stretches: (stats?.groups ?? []).filter((g) => g.id.startsWith(STRETCH) && g.plays > 0).map((g) => ({ t: Number(g.id.slice(STRETCH.length)), boards: g.boards })).sort((a, b) => a.t - b.t),
  };

  const name = page === "general" ? "General" : page === "timing" ? "Timing" : (skills.find((b) => b.id === page)?.name ?? page);
  if (page === "timing") {
    const main = el("div", { class: "sk-main" }, [
      el("div", { class: "sb-head" }, [el("h1", {}, [name]), pick]),
      el("p", { class: "hint" }, ["How steady your timing is: every play's UR over the time range, failed plays left out. Pick skills to keep only plays on maps with those skills among their top 3. Click a dot to open the play."]),
      ...timingPage(skills, from, to, paint),
    ]);
    // timing by note type, as far as the core gives it per session today (the rest: project note on the Timing page)
    const heads = overTime("timing-heads", "UR on slider heads and circles, all plays", "", [
      { name: "slider heads", path: "slider_tech.heads.unstable_rate" },
      { name: "circles", path: "slider_tech.circles.unstable_rate" },
    ], (v) => v.toFixed(0));
    if (statsProblem) main.append(el("p", { class: "cs-warn" }, [`Timing by note type can't be shown: ${statsProblem}`]));
    else if (!stats) main.append(el("p", { class: "hint" }, ["Working out timing by note type…"]));
    else main.append(el("h2", { class: "tm-sub" }, ["Timing by note type"]), el("div", { class: "tm-tiles" }, [tile(heads, ctx)]));
    return root.replaceChildren(el("div", { class: "sk-layout" }, [side, main]));
  }
  const graphs: { g: Graph; open?: () => void }[] =
    page === "general"
      ? [{ g: levelGraph("general", "General", "General") }, ...skills.map((b) => ({ g: { ...levelGraph(b.id, b.name, b.name), id: `level-${b.id}` }, open: () => open(b.id) }))]
      : graphsOf(page, name).map((g) => ({ g }));
  const away = hidden[page] ?? [];
  const shown = graphs.filter((x) => !away.includes(x.g.id));
  const put = graphs.filter((x) => away.includes(x.g.id));

  const main = el("div", { class: "sk-main" });
  main.append(el("div", { class: "sb-head" }, [el("h1", {}, [name]), pick]));
  if (checked === false) main.append(el("p", { class: "cs-warn" }, ["This build has not been through the model's reference check, so treat these numbers as unconfirmed."]));
  // General's page has no line here (iyc 2026-12-09); a skill's page keeps its own
  if (page !== "general") main.append(
    el("p", { class: "hint" }, [
      "Graphs about this skill over the time range. Levels are in ",
      termLink("oops-level", "oO!ps points"),
      ". Graphs without dates use every play in the range added together. Every complete play counts here, whether or not it moves your levels; failed plays and No Fail plays are left out.",
    ]),
  );
  if (page !== "general") {
    if (statsProblem) main.append(el("p", { class: "cs-warn" }, [`The skill's own graphs can't be shown: ${statsProblem}`]));
    else if (!stats) main.append(el("p", { class: "hint" }, ["Working the graphs out…"]));
    else if (!ctx.all) main.append(el("p", { class: "hint" }, ["No complete plays in this time range yet, leaving out failed and No Fail plays (or they are still being judged on the Plays tab), so only the level graphs have anything to show."]));
  }
  // on General's page its own graph leads and is the largest, unless it was put away
  const lead = page === "general" && shown[0]?.g.id === "level";
  const grid = el("div", { class: lead ? "sk-tiles sk-general" : "sk-tiles" }, shown.map((x) => tile(x.g, ctx, x.open)));
  if (!shown.length) grid.append(el("p", { class: "empty" }, ["Every graph on this page is put away. Bring one back from the bar below."]));
  main.append(grid);
  if (put.length) {
    // the graphs that were put away: gone from the page, one click from coming back
    const bar = el("div", { class: "sk-away" }, [el("span", { class: "hint" }, ["Put away:"])]);
    for (const x of put) {
      const b = el("button", { type: "button", class: "sk-chip", textContent: `+ ${x.g.title}`, title: "Show this graph again" });
      b.addEventListener("click", () => {
        hidden[page] = (hidden[page] ?? []).filter((id) => id !== x.g.id);
        remember();
        paint();
      });
      bar.append(b);
    }
    main.append(bar);
  }
  if (page !== "general") main.append(el("p", { class: "hint sk-usual" }, [usual]));
  if (page === "general") {
    // the player's shape and own learning: for predictions only, not a level (iyc 2026-12-17)
    const shape = shapeSection(prediction.shape, prediction.learning, new Map(skills.map((b) => [b.id, b.name])), prediction.progress);
    if (shape) main.append(shape);
    else {
      const line = progressLine(prediction.progress);
      if (line) main.append(line);
    }
    if (prediction.progress && !prediction.progress.ready && isTauri()) main.append(el("p", { class: "hint" }, [TOO_FEW]));
    const out = leftOut(l);
    if (out) main.append(out);
    if (l.stamp) main.append(el("p", { class: "hint" }, [`Model ${l.stamp.model}, core ${l.stamp.core_version}.`]));
  }
  root.replaceChildren(el("div", { class: "sk-layout" }, [side, main]));
}

function open(id: string) {
  page = id;
  recordPlace();
  paint();
  if (page !== "general") refreshStats();
  root.scrollTop = 0;
}

const STRETCH = "stretch:"; // a group of four weeks of plays; what follows is the middle of the stretch, in seconds
const STRETCH_DAYS = 28;

/** The range cut into stretches of four weeks, counted back from now; a range shorter than that is one stretch. */
function stretches(plays: { date: number; replay_hash: string }[], from: number, to: number): { id: string; plays: string[] }[] {
  const out: { id: string; plays: string[] }[] = [];
  for (let end = to; end > from; end -= STRETCH_DAYS * 86400) {
    const start = Math.max(from, end - STRETCH_DAYS * 86400);
    const inside = plays.filter((p) => p.date >= start && p.date < end);
    if (inside.length) out.push({ id: `${STRETCH}${Math.round((start + end) / 2)}`, plays: inside.map((p) => p.replay_hash) });
  }
  return out;
}

/** Ask the core for the range's numbers: one group for the whole range, one per session, and one per four weeks. */
async function refreshStats() {
  const player = currentPlayer();
  if (!player || !levels || page === "general") return;
  const { from, to } = span();
  const inRange = allPlays().filter((p) => p.date >= from && p.stats);
  const want = `${player.user_id}:${range}:${inRange.length}:${inRange.reduce((a, p) => Math.max(a, p.date), 0)}`;
  if (want === statsFor && stats) return;
  const run = ++loading;
  const groups = [{ id: "all", plays: inRange.map((p) => p.replay_hash) }, ...sessions(inRange).map((s) => ({ id: String(s.start), plays: s.plays.map((p) => p.replay_hash) })), ...stretches(inRange, from, to + 1)];
  stats = null;
  statsProblem = "";
  paint();
  try {
    const got = await loadSkillStats(player, groups, {});
    if (run !== loading) return;
    [stats, statsFor] = [got, want];
  } catch (err) {
    if (run !== loading) return;
    statsProblem = String(err);
  }
  paint();
}

async function refresh() {
  const player = currentPlayer();
  if (!player) {
    levels = null;
    return paint();
  }
  if (!levels) paint();
  try {
    levels = await loadLevels(player);
    problem = "";
  } catch (err) {
    problem = String(err);
  }
  paint();
  refreshStats();
  refreshPrediction(player);
}

const prediction: { shape: PlayerShape | null; learning: OwnLearning | null; progress: PredictionProgress | null } = { shape: null, learning: null, progress: null };

async function refreshPrediction(player: Player) {
  try {
    const progress = await progressOf(player);
    const [shape, learning] = progress.ready ? await Promise.all([shapeOf(player), ownLearningOf(player)]) : [null, null];
    Object.assign(prediction, { shape, learning, progress });
  } catch {
    Object.assign(prediction, { shape: null, learning: null, progress: null });
  }
  paint();
}

export function initSkills(panel: HTMLElement) {
  root = panel;
  // the background work on the history moves the shape and the progress line (app session, Dec 17)
  document.addEventListener(PREDICTIONS_CHANGED, () => {
    const player = currentPlayer();
    if (player && !root.hidden) void refreshPrediction(player);
  });
  keepPlace("skills", () => page, (was) => {
    if (typeof was !== "string" || was === page) return;
    page = was;
    paint();
    refreshStats();
  });
  paint();
  checkCore()
    .then((v) => {
      checked = !!v.reference_check?.passed;
      if (!root.hidden) paint();
    })
    .catch(() => {});
  let stale = true;
  document.addEventListener("oops:tab-shown", () => {
    if (root.hidden) return;
    if (stale) {
      stale = false;
      refresh();
    } else paint(); // redraws the graphs at the current size
  });
  document.addEventListener("oops:plays-updated", () => {
    if (root.hidden) stale = true;
    else refresh();
  });
  document.addEventListener("oops:player-changed", () => {
    [levels, stats, statsFor, problem] = [null, null, "", ""];
    if (root.hidden) stale = true;
    else refresh();
  });
  document.addEventListener("oops:text-size", () => {
    if (!root.hidden) paint();
  });
  let resizing = 0;
  window.addEventListener("resize", () => {
    if (root.hidden || !levels) return;
    clearTimeout(resizing);
    resizing = window.setTimeout(paint, 150); // the graphs follow the window
  });
}
