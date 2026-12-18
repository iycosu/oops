// How a prediction is drawn (iyc 2026-12-17), shared by the Play inspector, the Training cards and the Skills page.
//
// Rules from the app session's note "the prediction call (core 1.0.24)":
// - two numbers side by side, under iyc's names: "Expected at these levels" and "Predicted for this player";
// - a prediction is not a score, a level or a board, and is never shown as one;
// - the one number worked out here is "played less predicted" for a single play (a subtraction);
// - the accuracy counts notes only, so it is labelled apart from the score screen's.

import { drawShapeRadar } from "../charts";
import type { Marks, NextAttempt, OwnLearning, PlayerShape, PlayPrediction, Prediction, PredictionProgress } from "../data/predictions";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  Object.assign(node, rest);
  if (cls) node.className = cls;
  node.append(...children);
  return node;
}

export const EXPECTED = "Expected at these levels";
export const PREDICTED = "Predicted for you";
export const ACCURACY_NOTE = "Accuracy here counts notes only, not slider ends or ticks, so it sits a little apart from the score screen's.";
/** The shape's band (model session round 17, iyc 2026-12-17 16:55: the label "ok"); fit v16's 11 of 13 players. */
export const BAND_LABEL = "11 of the 13 players oO!ps was built on";
export const PP_NOTE = "The pp of the expected score is osu!'s formula run on the expected counts: it reads a little high against your average pp on the map, and like all pp here it is an estimate, not official pp.";
/** What the screens say while a player has too few plays for predictions (app session, Dec 17). */
export const TOO_FEW = "Predictions start once you have 50 complete plays.";

/** An expected count (not a whole number) or a played one. */
const count = (v: number, played = false) => (played ? String(Math.round(v)) : v.toFixed(1));
const acc = (v: number) => `${v.toFixed(2)}%`;
const minus = "\u2212";

type Row = { label: string; get: (m: Marks) => number | null; text: (v: number, played: boolean) => string; higherIsBetter?: boolean };
const ROWS: Row[] = [
  { label: "Misses", get: (m) => m.misses, text: count },
  { label: "100s", get: (m) => m.n100, text: count },
  { label: "50s", get: (m) => m.n50, text: count },
  { label: "Accuracy (notes only)", get: (m) => m.accuracy, text: (v) => acc(v), higherIsBetter: true },
  { label: "UR", get: (m) => m.ur, text: (v) => v.toFixed(1) },
  { label: "Slider ends dropped", get: (m) => m.tails_dropped, text: count },
  { label: "Slider ticks missed", get: (m) => m.ticks_missed, text: count },
  // the pp of the score the model expects (iyc 2026-12-17, "option 1 for now"): only on predictions made on demand
  { label: "pp of the expected score", get: (m) => (typeof m.pp === "number" ? m.pp : null), text: (v) => String(Math.round(v)), higherIsBetter: true },
];

/** A map without sliders has no slider rows. */
function rowsFor(sides: Marks[]): Row[] {
  const sliders = sides.some((m) => m.tails_dropped > 0 || m.ticks_missed > 0);
  const pp = sides.some((m) => typeof m.pp === "number");
  return ROWS.filter((r) => (sliders || !r.label.startsWith("Slider")) && (pp || !r.label.startsWith("pp")));
}

function difference(r: Row, played: number, predicted: number): HTMLElement {
  const d = played - predicted;
  const shown = r.label.startsWith("Accuracy") ? Math.abs(d).toFixed(2) : Math.abs(d).toFixed(1);
  if (Number(shown) === 0) return el("td", { class: "n" }, ["0"]);
  const better = r.higherIsBetter ? d > 0 : d < 0;
  return el("td", { class: `n ${better ? "pr-better" : "pr-worse"}` }, [`${d > 0 ? "+" : minus}${shown}${r.label.startsWith("Accuracy") ? "%" : ""}`]);
}

/** The two sides of a prediction, and what was played with played less predicted when the play is given. */
export function marksTable(p: Prediction, played?: PlayPrediction["played"]): HTMLElement {
  const e = p.expected_at_these_levels;
  const f = p.predicted_for_this_player;
  const against = played?.complete ? played : undefined; // a play that stopped early is not set against the prediction
  const head = [el("th", {}), el("th", { class: "n" }, [EXPECTED]), el("th", { class: "n" }, [PREDICTED])];
  if (against) head.push(el("th", { class: "n" }, ["Played"]), el("th", { class: "n" }, ["Played less predicted"]));
  const body = rowsFor([e, f]).map((r) => {
    const cells: HTMLElement[] = [el("th", { scope: "row" }, [r.label])];
    for (const m of [e, f]) {
      const v = r.get(m);
      cells.push(el("td", { class: "n" }, [v === null ? "—" : r.text(v, false)]));
    }
    if (against) {
      const v = r.get(against);
      const want = r.get(f);
      cells.push(el("td", { class: "n pr-played" }, [v === null ? "—" : r.text(v, true)]));
      cells.push(v === null || want === null ? el("td", { class: "n" }, ["—"]) : difference(r, v, want));
    }
    return el("tr", {}, cells);
  });
  return el("table", { class: "pr-table" }, [el("thead", {}, [el("tr", {}, head)]), el("tbody", {}, body)]);
}

const KIND: Record<string, string> = { "stream limit": "Stream", "jump limit": "Jump", "burst limit": "Burst" };

/** How much of the map is past the player's own tapping limits. Kinds the map does not have are left out. */
export function pastLimits(p: Prediction): HTMLElement | null {
  const lines = Object.entries(p.notes_past_limits)
    .filter(([, l]) => l.notes_of_this_kind > 0 && l.past_own_limit > 0)
    .map(([k, l]) => {
      const name = KIND[k] ?? k;
      const fastest = l.past_fastest_played
        ? el("span", { class: "pr-unsure" }, [`, ${l.past_fastest_played} faster than anything you have played (${Math.round(l.fastest_played_bpm)} BPM), where the prediction is least sure`])
        : "";
      return el("li", {}, [`${name} notes: ${l.past_own_limit} of ${l.notes_of_this_kind} are past where your limit starts (${Math.round(l.limit_starts_bpm)} BPM)`, fastest, "."]);
    });
  if (!lines.length) return null;
  return el("div", { class: "pr-limits" }, [el("span", { class: "pr-head" }, ["Past your tapping limits"]), el("ul", {}, lines)]);
}

/** "3rd play": the attempt it would be, counting the plays already behind it. */
const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"} play`;

/** The coming attempts at a map played before. Absent means nothing is shown, never a guess. */
export function nextAttempts(list: NextAttempt[] | undefined): HTMLElement | null {
  if (!list?.length) return null;
  const rows = list.map((a) =>
    el("tr", {}, [
      el("th", { scope: "row" }, [nth(a.earlier_attempts + 1)]),
      el("td", { class: "n" }, [acc(a.accuracy)]),
      el("td", { class: "n" }, [count(a.misses)]),
      el("td", { class: "n" }, [a.ur.toFixed(1)]),
    ]),
  );
  return el("div", { class: "pr-next" }, [
    el("span", { class: "pr-head" }, ["Your next attempts"]),
    el("table", { class: "pr-table" }, [
      el("thead", {}, [el("tr", {}, ["", "Accuracy", "Misses", "UR"].map((h, i) => el("th", { class: i ? "n" : "" }, [h])))]),
      el("tbody", {}, rows),
    ]),
  ]);
}

/**
 * The low confidence mark (iyc 2026-12-17: "show it with a low confidence indicator"): a prediction for mods whose
 * settings change the speed, or other mod settings, is outside what the model was built and checked on.
 */
export function lowConfidence(p: Prediction): HTMLElement | null {
  if (!p.low_confidence) return null;
  const why = p.low_confidence === "changed_speed" ? "the model was not built on plays at a changed speed, and nothing has checked its predictions there" : "the model was not built on plays with these mod settings, and nothing has checked its predictions there";
  return el("p", { class: "pr-low" }, [el("strong", {}, ["Low confidence"]), `: ${why}. Take these numbers as a rough guide.`]);
}

/** Complete plays a player needs before predictions start (app session, Dec 17). */
export const PLAYS_NEEDED = 50;

/**
 * Why predictions are not there yet, or null when they are (or the work is off). Before the own numbers exist,
 * `ready` is false both for a player with too few plays and for one whose own numbers are still to be made.
 */
export function notReadyText(g: PredictionProgress | null, short = false): string | null {
  if (!g || g.ready || g.did === "off") return null;
  // what the background work is doing (app session, Dec 17: `did`)
  if (g.did === "too_few" || (g.did === undefined && g.plays_total < PLAYS_NEEDED)) return short ? null : TOO_FEW;
  if (g.did === "waiting")
    return short ? "Predictions: waiting for judging" : "Predictions start once judging on the Plays tab has finished: your own numbers are made from your judged plays.";
  return short
    ? "Predictions: getting ready"
    : "Getting your predictions ready: your own numbers are being made from your latest plays. After that your history is worked through in the background, newest first.";
}

/** "Working through your history: 40%", or null when there is nothing to say. */
export function progressText(g: PredictionProgress | null, short = false): string | null {
  if (g && !g.ready) return notReadyText(g, short);
  if (!g?.ready || g.history_done || !g.plays_total) return null;
  const pc = Math.floor((g.plays_done / g.plays_total) * 100);
  return short ? `History: ${pc}%` : `Working through your history for predictions: ${pc}% (${g.plays_done.toLocaleString("en-US")} of ${g.plays_total.toLocaleString("en-US")} plays).`;
}

export function progressLine(g: PredictionProgress | null): HTMLElement | null {
  const t = progressText(g);
  return t ? el("p", { class: "hint pr-progress" }, [t]) : null;
}

/** The Skills page's section: misses made over misses expected per skill, and what a repeat is worth to you. */
export function shapeSection(shape: PlayerShape | null, learning: OwnLearning | null, names: Map<string, string>, g: PredictionProgress | null): HTMLElement | null {
  if (!shape && !learning) return null;
  const parts: (Node | string)[] = [el("h2", {}, ["Your shape"])];
  parts.push(el("p", { class: "hint" }, ["For predictions only: this is not a level or a score. Per skill, the misses you made over the misses your level would expect on the notes that skill claims. 1 is as your level says; on the chart, further out means fewer misses than expected. Read each skill against its band, where 11 of the 13 players oO!ps was built on sit: on Streams and Spaced streams nearly every player is over 1, so the band sits inside the dashed ring there. Getting better over time does not show here, only how uneven the skills are."]));
  if (shape) {
    const order = [...names.keys()].filter((id) => shape[id]).concat(Object.keys(shape).filter((id) => !names.has(id)));
    // the graphic (iyc 2026-12-17); drawn once the canvas is on the page
    const canvas = el("canvas", { class: "pr-shape-graph" });
    // the band most players sit in (model session round 17, iyc 2026-12-17), shown where 50 or more misses are expected
    // the data side applies the 50-misses rule: `usual` is null with `usual_too_few` where there are too few
    const bars = order.map((id) => ({ label: names.get(id) ?? id, value: shape[id].shape, usual: shape[id].usual ?? undefined, tooFew: !!shape[id].usual_too_few }));
    requestAnimationFrame(() => canvas.isConnected && drawShapeRadar(canvas, 420, bars, BAND_LABEL));
    parts.push(el("div", { class: "pr-shape-box" }, [canvas]));
    const rows = order.map((id) => {
      const s = shape[id];
      return el("tr", {}, [
        el("th", { scope: "row" }, [names.get(id) ?? id]),
        el("td", { class: "n pr-shape" }, [s.shape.toFixed(2)]),
        el("td", { class: "n" }, [Math.round(s.misses_made).toLocaleString("en-US")]),
        el("td", { class: "n" }, [s.misses_expected.toLocaleString("en-US", { maximumFractionDigits: 1 })]),
        el("td", { class: "n" }, [Math.round(s.notes_claimed).toLocaleString("en-US")]),
      ]);
    });
    parts.push(
      el("table", { class: "pr-table" }, [
        el("thead", {}, [el("tr", {}, ["Skill", "Made over expected", "Misses made", "Misses expected", "Notes"].map((h, i) => el("th", { class: i ? "n" : "" }, [h])))]),
        el("tbody", {}, rows),
      ]),
      el("p", { class: "hint" }, ["A skill with few expected misses stays near 1 whatever happens, so look at the counts beside it."]),
    );
  }
  if (learning) {
    const row = (k: string, v: number) => el("div", { class: "pi-mk-row" }, [el("span", {}, [k]), el("strong", {}, [`${v.toFixed(2)}×`])]);
    parts.push(
      el("h2", { class: "pr-learning-h" }, ["What a repeat of a map is worth to you"]),
      el("p", { class: "hint" }, [`Against the average player: 1× is the same, 2× is twice as much. From ${learning.plays_with_an_earlier_attempt.toLocaleString("en-US")} plays of maps you had played before. A description only; predictions do not use it.`]),
      el("div", { class: "pr-learning" }, [row("Accuracy", learning.accuracy), row("Misses", learning.misses), row("UR", learning.ur)]),
    );
  } else {
    const t = progressText(g);
    if (t) parts.push(el("p", { class: "hint" }, [`What a repeat of a map is worth to you shows once the whole history is worked through. ${t}`]));
  }
  return el("section", { class: "ci-sub pr-section" }, parts);
}

/**
 * A prediction by skill (iyc 2026-12-17), behind Map analysis's "By skill" switch: the marks each skill is expected
 * to lose, at these levels and for you, and how the core splits them. Every number is the core's.
 */
export function bySkillTable(p: Prediction, names: Map<string, string>): HTMLElement | null {
  const e = p.expected_at_these_levels.by_skill;
  const f = p.predicted_for_this_player.by_skill;
  if (!e || !f) return null;
  const keys = Object.keys(f);
  const order = [...[...names.keys()].filter((k) => keys.includes(k)), ...keys.filter((k) => !names.has(k) && k !== "unclaimed"), ...(keys.includes("unclaimed") ? ["unclaimed"] : [])];
  const cell = (v: { misses: number; timing: number; tails?: number; ticks?: number; marks_lost: number } | undefined, you: boolean) => {
    if (!v) return el("td", { class: "n" }, ["—"]);
    const split = v.tails !== undefined || v.ticks !== undefined ? `ends ${(v.tails ?? 0).toFixed(1)}, ticks ${(v.ticks ?? 0).toFixed(1)}` : `misses ${v.misses.toFixed(1)}, timing ${v.timing.toFixed(1)}`;
    return el("td", { class: `n${you ? " pr-you" : ""}` }, [el("span", {}, [v.marks_lost.toFixed(1)]), el("small", { class: "pr-split" }, [split])]);
  };
  const rows = order.map((k) =>
    el("tr", {}, [el("th", { scope: "row" }, [k === "unclaimed" ? "No skill's" : (names.get(k) ?? k)]), cell(e[k], false), cell(f[k], true)]),
  );
  return el("div", { class: "pr-byskill" }, [
    el("span", { class: "pr-head" }, ["Marks lost, by skill"]),
    el("table", { class: "pr-table" }, [el("thead", {}, [el("tr", {}, [el("th", {}), el("th", { class: "n" }, [EXPECTED]), el("th", { class: "n" }, [PREDICTED])])]), el("tbody", {}, rows)]),
    el("p", { class: "hint" }, ["The marks each skill is expected to lose on this map, split into misses and timing as the core counts them. \"No skill's\" is what no skill claims."]),
  ]);
}
