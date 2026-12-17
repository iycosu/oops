// The Play inspector: one play, note by note, with the cursor and every key press.
//
// Opened by clicking a play in Plays. The layout follows the model work's Note
// Inspector (a timeline along the map, the playfield around one note, every
// value of that note), filled with what happened in this play.

import { mapPredictionBox, playPredictionBox } from "./prediction-boxes";
import { similarBox } from "./similar-maps";
import type { AlikeMap } from "../features/similar";
import {
  Inspect,
  InspectNote,
  InspectObject,
  Levels,
  MapModel,
  MapTiming,
  Play,
  grade,
  hits,
  inspectPlay,
  loadLevels,
  loadMapModel,
  loadMapExpected,
  type MapBySkill,
  loadCursorTrace,
  type CursorTrace,
  loadMapModelAlone,
  inspectMapAlone,
  mapName,
  missChance,
  modList,
  ppText,
  storedStats,
  toPoints,
} from "../data/plays";
import { currentPlayer } from "./player";
import { css, fit, zoom } from "../draw";
import { setProbe } from "../charts";
import { allPlays } from "./sessions";
import { osuButton } from "../osu-link";
import { recordPlace } from "../nav";
import { labelWith } from "./icons";
import { ADDING_UP, bySkillOn, bySkillSwitch, noteRows as skillNoteRows, stripRows } from "./by-skill";
import { toneClass } from "./grade-tone";

let root: HTMLElement;
let play: Play | null = null;
let data: Inspect | null = null;
let targets: InspectObject[] = []; // circles and sliders, in order
let noteOf = new Map<number, InspectNote>();
let mistakes: number[] = []; // positions in `targets`
let sel = 0;
let span = 3;
let loading = 0;
// The cursor trace of the play that is open, and of no other: it is about half a megabyte, so only one is ever
// held, it is dropped the moment another play is opened, and nothing of it is written to disk.
let trace: CursorTrace | null = null;
let traceFor = ""; // the play the trace belongs to (or is being fetched for)
let traceProblem = "";
let aloneMods = ""; // that map's mods, as text ("" or "HDDT")
let mapOnly = false; // a map opened with no play (from the trainer): only Map analysis has anything to show
let sub: "play" | "map" = "play"; // which of the inspector's two views is showing
let tlZoom = 1; // how far the whole-play strip is zoomed in: 1 shows the whole play
let tlStart = 0; // the map time at the strip's left edge when zoomed
let keyZoom = 1; // how far the key strip is zoomed in around the selected note
let model: MapModel | null = null; // the open play's map as the model sees it (Map analysis)
let modelProblem = "";
let modelRow = new Map<number, number>(); // an object's index in the map -> its row in the model's per-note lists
let myLevels: Levels | null = null; // the player's levels, for the miss chances
let levelFrom: "mine" | "ref" = "mine"; // miss chances at the player's own levels, or at one reference level
let refLevel = 500; // the reference level, in points
let showWhat: "miss" | "timing" | "both" = "both"; // what Map analysis draws on the notes and the strip
let timing: MapTiming | null = null; // the timing the model expects on each note at the chosen levels
let timingRow = new Map<number, number>(); // an object's index in the map -> its row in the timing lists
let bySkill: MapBySkill | null = null; // misses and timing by skill (core 1.0.22), with the timing
let bySkillRow = new Map<number, number>(); // an object's index in the map -> its row in the by-skill lists
let timingKey = ""; // which map and levels `timing` is for (or is being asked for)
let timingProblem = "";
let timingTimer: number | null = null;
let tlGrab: number | null = null; // while the strip's scroll bar is dragged: how far into the view it was grabbed
let tlDragged = false;
let missesOnly = true; // the mistakes list shows misses only, or every mistake
let playing = false; // the play is running in the playfield
let playT = 0; // where playback is, in the map's own ms
let playSpeed = 1; // 1 is the speed the play was made at (DT and HT included)
let resumeT: number | null = null; // where playback was paused; null once another note is picked
let playFrame = 0; // the pending animation frame
let playStamp = 0; // the clock at the last frame
const SPEEDS = [0.25, 0.5, 1, 1.5, 2];
const TL_ZOOM_MAX = 64;
const KEY_ZOOM_MAX = 16;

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

const maybe = <T extends HTMLElement>(s: string) => root.querySelector<T>(s);
const pad = (n: number) => String(n).padStart(2, "0");
const rate = () => data?.map?.rate ?? 1;

/** A map time as m:ss.ss of real time. */
function clockAt(t: number): string {
  const s = Math.max(0, t / rate() / 1000);
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(2).padStart(5, "0")}`;
}

const JUDGE_VAR: Record<number, string> = { 300: "--hit-300", 100: "--hit-100", 50: "--hit-50", 0: "--band-red" };
const judgeColour = (j: number | null) => css(JUDGE_VAR[j ?? -1] ?? "--muted");

const MISS_KINDS: Record<string, string> = {
  n: "pressed in time, just outside the circle",
  N: "pressed in time, just past the circle (overshot)",
  f: "pressed in time, far from the circle",
  F: "pressed in time, far past the circle (overshot)",
  t: "cursor was on the note, but the press was too early or too late",
  d: "cursor was on the note, but no key was pressed",
  s: "no press, and the cursor was somewhere else",
  u: "unclear",
  m: "in a stream: no press for this note",
  o: "in a stream: the press landed ahead of the note",
  b: "in a stream: the press landed behind the note",
  w: "in a stream: the press landed off to the side",
};

function isMistake(n: InspectNote | undefined): boolean {
  if (!n || !n.reached) return false;
  return n.judgement !== 300 || !!n.slider_break || !!n.tail_dropped || (n.ticks_missed ?? 0) > 0 || !!n.wrong_note;
}

/** What went wrong on a note, in a few words. */
function mistakeText(n: InspectNote): string {
  const parts: string[] = [];
  if (n.judgement === 0) parts.push("miss");
  else if (n.judgement !== 300 && n.judgement !== null) parts.push(String(n.judgement));
  if (n.slider_break) parts.push("slider break");
  if ((n.ticks_missed ?? 0) > 0) parts.push(`${n.ticks_missed} tick${n.ticks_missed === 1 ? "" : "s"} missed`);
  if (n.tail_dropped) parts.push("slider end dropped");
  if (n.wrong_note) parts.push("pressed another note");
  return parts.join(", ");
}

// ---- drawing helpers ---------------------------------------------------------


/** Where the cursor was at time t (between two recorded frames). */
function cursorAt(t: number): [number, number] | null {
  const f = data!.frames;
  if (!f.length) return null;
  let lo = 0;
  let hi = f.length - 1;
  if (t <= f[0][0]) return [f[0][1], f[0][2]];
  if (t >= f[hi][0]) return [f[hi][1], f[hi][2]];
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (f[mid][0] <= t) lo = mid;
    else hi = mid;
  }
  const [t0, x0, y0] = f[lo];
  const [t1, x1, y1] = f[hi];
  const k = t1 === t0 ? 0 : (t - t0) / (t1 - t0);
  return [x0 + (x1 - x0) * k, y0 + (y1 - y0) * k];
}

/** The press that was judged for a note: the one at the note's time plus its hit error. */
function pressFor(o: InspectObject, n: InspectNote | undefined): Inspect["presses"][number] | null {
  if (!n || n.hit_err_ms === null) return null;
  const t = o.t + n.hit_err_ms * rate();
  let best: Inspect["presses"][number] | null = null;
  for (const p of data!.presses) {
    if (Math.abs(p[0] - t) <= 3 && (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t))) best = p;
  }
  return best;
}

/** Hit windows in the map's own ms: [300, 100, 50]. */
function windows(): [number, number, number] {
  const od = data?.map?.od_eff ?? 8;
  const r = rate();
  return [(80 - 6 * od) * r, (140 - 8 * od) * r, (200 - 10 * od) * r];
}

// ---- the timeline along the whole map -----------------------------------------

/** The play from its first note to the end of its last, in the map's own ms. */
function playSpan(): [number, number] {
  const t0 = targets[0].t;
  return [t0, Math.max(targets[targets.length - 1].end, t0 + 1)];
}

/** The part of the play the whole-play strip shows: all of it, or a window when zoomed in. */
function tlView(): [number, number] {
  const [m0, m1] = playSpan();
  if (tlZoom <= 1) return [m0, m1];
  const len = (m1 - m0) / tlZoom;
  tlStart = Math.max(m0, Math.min(m1 - len, tlStart));
  return [tlStart, tlStart + len];
}

/** Zoom the strip by a factor, keeping the map time `at` at the same share of its width. */
function zoomTimeline(factor: number, at?: number, share = 0.5) {
  if (!targets.length) return;
  const [m0, m1] = playSpan();
  const next = Math.max(1, Math.min(TL_ZOOM_MAX, tlZoom * factor));
  if (next === tlZoom) return;
  tlZoom = next;
  tlStart = (at ?? targets[sel].t) - share * ((m1 - m0) / tlZoom);
  drawTimeline();
}

/** Move the zoomed strip by a share of what it shows. */
function panTimeline(share: number) {
  const [t0, t1] = tlView();
  tlStart = t0 + share * (t1 - t0);
  drawTimeline();
}

/** When zoomed in, keep the selected note in sight. */
function followSelection() {
  if (tlZoom <= 1 || !targets.length) return;
  const [t0, t1] = tlView();
  const t = targets[sel].t;
  const edge = (t1 - t0) * 0.04;
  if (t < t0 + edge || t > t1 - edge) tlStart = t - (t1 - t0) / 2;
}

/** The note nearest a map time. */
function nearestNote(t: number): number {
  let best = 0;
  targets.forEach((o, i) => {
    if (Math.abs(o.t - t) < Math.abs(targets[best].t - t)) best = i;
  });
  return best;
}

function drawTimeline() {
  const canvas = maybe<HTMLCanvasElement>("#pi-tl");
  if (!canvas) return;
  const rows = ["Result", "Early / late", "Sliders"];
  const rh = 26;
  const lw = 92;
  const { g, W } = fit(canvas, rows.length * rh + (tlZoom > 1 ? 34 : 20));
  if (!targets.length) return;
  const [m0, m1] = playSpan();
  const [t0, t1] = tlView(); // the part of the play the strip shows
  const X = (t: number) => lw + ((t - t0) / (t1 - t0)) * (W - lw - 4);
  const inView = targets.filter((o) => o.end >= t0 && o.t <= t1).length;
  const cell = Math.max(1.5, Math.min(14, (W - lw) / Math.max(1, inView)));
  const [, w100] = windows(); // the Early / late row is full height at the edge of the 100 window
  g.font = "12px sans-serif";
  g.textBaseline = "middle";
  rows.forEach((name, r) => {
    g.fillStyle = css("--muted");
    g.fillText(name, 4, r * rh + rh / 2);
    g.fillStyle = css("--hover");
    g.fillRect(lw, r * rh + 2, W - lw - 4, rh - 4);
  });
  g.strokeStyle = css("--line");
  g.beginPath();
  g.moveTo(lw, rh + rh / 2);
  g.lineTo(W - 4, rh + rh / 2);
  g.stroke();
  g.save();
  g.beginPath();
  g.rect(lw, 0, W - lw - 4, rows.length * rh);
  g.clip(); // when zoomed in, nothing spills over the row names
  for (const o of targets) {
    const n = noteOf.get(o.i);
    if (!n || !n.reached || o.t < t0 - 2000 || o.t > t1 + 2000) continue;
    const x = X(o.t);
    // row 1: the result
    g.globalAlpha = n.judgement === 300 ? 0.35 : 1;
    g.fillStyle = judgeColour(n.judgement);
    g.fillRect(x - cell / 2, 3, cell, rh - 6);
    g.globalAlpha = 1;
    // row 2: early (down) or late (up), as a share of the 100 window
    if (n.hit_err_ms !== null) {
      const h = Math.max(-1, Math.min(1, (n.hit_err_ms * rate()) / w100)) * (rh / 2 - 3);
      g.fillStyle = judgeColour(n.judgement);
      g.fillRect(x - cell / 2, rh + rh / 2 - Math.max(0, h), cell, Math.abs(h) || 1);
    }
    // row 3: slider trouble
    if (n.slider_break || n.tail_dropped || (n.ticks_missed ?? 0) > 0) {
      g.fillStyle = n.slider_break ? css("--band-red") : (n.ticks_missed ?? 0) > 0 ? css("--hit-50") : css("--text");
      g.fillRect(x - Math.max(cell, 2) / 2, 2 * rh + 3, Math.max(cell, 2), rh - 6);
    }
  }
  // the selected note
  const sx = X(targets[sel].t);
  g.strokeStyle = css("--pi-selected");
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(sx, 0);
  g.lineTo(sx, rows.length * rh);
  g.stroke();
  g.restore();
  // time axis, in real time
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "top";
  const real = (t1 - t0) / rate();
  const step = real > 240_000 ? 60_000 : real > 90_000 ? 30_000 : real > 40_000 ? 15_000 : real > 15_000 ? 5_000 : real > 6_000 ? 2_000 : 1_000;
  for (let s = Math.ceil(t0 / rate() / step) * step; s * rate() <= t1; s += step) {
    if (s < 0) continue;
    g.fillText(`${Math.floor(s / 60000)}:${pad(Math.floor(s / 1000) % 60)}`, X(s * rate()), rows.length * rh + 4);
  }
  // when zoomed in: a thin bar showing which part of the play this is
  if (tlZoom > 1) {
    const y = rows.length * rh + 21;
    const full = W - lw - 4;
    g.fillStyle = css("--hover");
    g.fillRect(lw, y, full, 9);
    g.fillStyle = css("--accent");
    g.fillRect(lw + ((t0 - m0) / (m1 - m0)) * full, y, Math.max(8, ((t1 - t0) / (m1 - m0)) * full), 9);
  }
  // The bar works like a scroll bar: drag it, or click beside it to bring that part into view.
  const barTop = rows.length * rh + 16;
  const place = (e: PointerEvent) => {
    const b = canvas.getBoundingClientRect();
    return { x: ((e.clientX - b.left) / b.width) * W, y: ((e.clientY - b.top) / b.height) * (rows.length * rh + 34) };
  };
  canvas.onpointerdown = (e) => {
    const at = place(e);
    if (tlZoom <= 1 || at.y < barTop) return;
    const full = W - lw - 4;
    const [v0, v1] = tlView();
    const grabbed = m0 + ((at.x - lw) / full) * (m1 - m0);
    // grabbing the bar keeps the grabbed spot under the pointer; clicking the track centres the view there
    tlGrab = grabbed >= v0 && grabbed <= v1 ? grabbed - v0 : (v1 - v0) / 2;
    tlStart = grabbed - tlGrab;
    canvas.setPointerCapture(e.pointerId);
    drawTimeline();
  };
  canvas.onpointermove = (e) => {
    const at = place(e);
    if (tlGrab === null) {
      canvas.style.cursor = tlZoom > 1 && at.y >= barTop ? "grab" : "pointer";
      return;
    }
    tlStart = m0 + ((at.x - lw) / (W - lw - 4)) * (m1 - m0) - tlGrab;
    drawTimeline();
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    if (tlGrab !== null) tlDragged = true; // the click that ends a drag doesn't also pick a note
    tlGrab = null;
  };
  // with the pointer: the note under it, its number and time, and what happened on it
  setProbe(canvas, (x) => {
    if (x < lw || x > W - 4 || tlGrab !== null) return null;
    const i = nearestNote(t0 + ((x - lw) / (W - lw - 4)) * (t1 - t0));
    const n = noteOf.get(targets[i].i);
    const said: string[] = [];
    if (n?.reached) {
      said.push(n.judgement === 0 ? "miss" : `${n.judgement}${typeof n.hit_err_ms === "number" ? `, ${Math.abs(n.hit_err_ms).toFixed(0)} ms ${n.hit_err_ms < 0 ? "early" : "late"}` : ""}`);
      if (n.slider_break) said.push("slider break");
      else if ((n.ticks_missed ?? 0) > 0) said.push("missed tick");
      else if (n.tail_dropped) said.push("slider end dropped");
    } else said.push("not reached");
    return { x: X(targets[i].t), top: 0, bottom: rows.length * rh, title: `Note ${i + 1} of ${targets.length} · ${clockAt(targets[i].t)}`, rows: said.map((text) => ({ text })) };
  });
  const label = maybe("#pi-tl-zoom");
  if (label) label.textContent = tlZoom > 1 ? `×${tlZoom}` : "whole play";
  canvas.onwheel = (e) => {
    // Shift + wheel zooms around the pointer; a sideways scroll moves along the play
    const b = canvas.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, (((e.clientX - b.left) / b.width) * W - lw) / (W - lw - 4)));
    if (e.shiftKey) {
      e.preventDefault();
      zoomTimeline((e.deltaY || e.deltaX) < 0 ? 2 : 0.5, t0 + share * (t1 - t0), share);
    } else if (tlZoom > 1 && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      e.preventDefault();
      tlStart = t0 + (e.deltaX / (W - lw)) * (t1 - t0);
      drawTimeline();
    }
  };
  canvas.onclick = (e) => {
    if (tlDragged) {
      tlDragged = false;
      return;
    }
    // the click is measured as a share of the canvas, so it is right at any text size
    const b = canvas.getBoundingClientRect();
    if (tlZoom > 1 && ((e.clientY - b.top) / b.height) * (rows.length * rh + 34) >= barTop) return; // the scroll bar
    const x = ((e.clientX - b.left) / b.width) * W;
    const t = t0 + ((x - lw) / (W - lw - 4)) * (t1 - t0);
    let best = 0;
    targets.forEach((o, i) => {
      if (Math.abs(o.t - t) < Math.abs(targets[best].t - t)) best = i;
    });
    select(best);
  };
}

// ---- the playfield around the selected note -----------------------------------

const KEY_VAR = { 1: "--hit-300", 2: "--accent" } as const;

function drawPlayfield(id: string, withCursor: boolean) {
  const canvas = maybe<HTMLCanvasElement>(id);
  if (!canvas) return;
  const M = 48; // room around the playfield, in osu! pixels: the cursor leaves it
  // As wide as its column, but never taller than about 60% of the window, so
  // the whole playfield stays on screen at any text size.
  const column = canvas.parentElement?.clientWidth || 600;
  const room = (window.innerHeight / zoom()) * 0.6;
  const Wc = Math.max(240, Math.min(column, (room * (512 + 2 * M)) / (384 + 2 * M)));
  canvas.style.width = `${Wc}px`;
  const sc = Wc / (512 + 2 * M);
  const { g } = fit(canvas, Math.round((384 + 2 * M) * sc));
  if (!targets.length || !data?.map) return;
  const X = (x: number) => (x + M) * sc;
  const Y = (y: number) => (y + M) * sc;
  const R = data.map.radius_px * sc;
  const o = targets[sel];
  const n = noteOf.get(o.i);
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.strokeRect(X(0), Y(0), 512 * sc, 384 * sc);

  const lo = Math.max(0, sel - span);
  const hi = Math.min(targets.length - 1, sel + span);
  // the selected note in yellow (iyc 2026-12-08), so it stands apart from the orange key-2 presses
  const colourOf = (d: number) => (d === 0 ? css("--pi-selected") : d < 0 ? css("--muted") : css("--hit-300"));
  const fade = (d: number) => (d === 0 ? 1 : Math.max(0.3, 1 - Math.abs(d) / (span + 1)));

  // slider bodies first, so circles sit on top
  for (let i = lo; i <= hi; i++) {
    const s = targets[i];
    if (!s.path || s.path.length < 2) continue;
    const d = i - sel;
    g.save();
    g.lineCap = "round";
    g.lineJoin = "round";
    g.strokeStyle = colourOf(d);
    g.beginPath();
    s.path.forEach(([x, y], k) => (k ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
    g.globalAlpha = fade(d) * 0.2;
    g.lineWidth = 2 * R;
    g.stroke();
    g.globalAlpha = fade(d) * 0.9;
    g.lineWidth = 1.5;
    g.stroke();
    const [ex, ey] = s.path[s.path.length - 1];
    g.beginPath();
    g.arc(X(ex), Y(ey), R, 0, 7);
    g.stroke();
    if ((s.slides ?? 1) > 1) {
      g.fillStyle = colourOf(d);
      g.font = `600 ${Math.max(10, R * 0.6)}px sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(`↺${(s.slides ?? 1) - 1}`, X(ex), Y(ey));
    }
    for (const [, [tx, ty]] of s.ticks ?? []) {
      g.beginPath();
      g.arc(X(tx), Y(ty), Math.max(2, R * 0.12), 0, 7);
      g.fillStyle = colourOf(d);
      g.fill();
    }
    g.restore();
  }

  // the circles, numbered from the selected note
  const order: number[] = [];
  for (let i = lo; i <= hi; i++) if (i !== sel) order.push(i);
  order.sort((x, y) => Math.abs(y - sel) - Math.abs(x - sel)); // farthest first
  order.push(sel); // the selected note on top
  for (const i of order) {
    const c = targets[i];
    const d = i - sel;
    const cn = noteOf.get(c.i);
    g.globalAlpha = fade(d);
    g.beginPath();
    g.arc(X(c.x), Y(c.y), R, 0, 7);
    g.fillStyle = css("--panel");
    g.fill();
    if (sub === "map" && !withCursor) {
      // Map analysis: the fill is the timing the model expects on the note, a red ring its chance of a miss
      const tm = showTiming() ? noteTiming(i) : null;
      if (tm) {
        g.globalAlpha = fade(d) * (tm.miss > 0.5 ? 0.25 : 0.6);
        g.fillStyle = timingColour(tm);
        g.fill();
      }
      const risk = showMiss() ? noteChances(i)?.any ?? null : null;
      if (risk !== null && risk >= 0.003) {
        g.globalAlpha = fade(d) * riskSolid(risk);
        g.lineWidth = 2 + Math.min(1, risk / 0.3) * Math.max(3, R * 0.22);
        g.strokeStyle = riskColour();
        g.beginPath();
        g.arc(X(c.x), Y(c.y), R + g.lineWidth / 2 + 2.5, 0, 7);
        g.stroke();
        g.beginPath();
        g.arc(X(c.x), Y(c.y), R, 0, 7);
      }
      g.globalAlpha = fade(d);
    }
    g.lineWidth = d === 0 ? 3 : 2;
    g.strokeStyle = d === 0 ? css("--pi-selected") : cn && cn.reached ? judgeColour(cn.judgement) : css("--muted");
    g.stroke();
    g.fillStyle = css("--text");
    g.font = `600 ${Math.max(10, R * 0.55)}px sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(d === 0 ? "●" : d > 0 ? `+${d}` : String(d), X(c.x), Y(c.y));
    g.globalAlpha = 1;
  }

  if (!withCursor) return;

  // The cursor: where it WAS (solid, fading into the past), where it IS at the
  // note's exact time (the target mark), and where it WILL BE (dashed).
  const r = rate();
  const from = (sel > 0 ? Math.min(targets[sel - 1].t, o.t - 300 * r) : o.t - 400 * r) - 40 * r;
  const to = Math.max(o.end, o.t) + 160 * r;
  const at = cursorAt(o.t);
  const before = data.frames.filter((f) => f[0] >= from && f[0] < o.t).map((f) => [f[0], f[1], f[2]] as [number, number, number]);
  const after = data.frames.filter((f) => f[0] > o.t && f[0] <= to).map((f) => [f[0], f[1], f[2]] as [number, number, number]);
  if (at) {
    before.push([o.t, at[0], at[1]]);
    after.unshift([o.t, at[0], at[1]]);
  }
  g.lineCap = "round";
  g.lineJoin = "round";
  // was
  g.strokeStyle = css("--cursor-past");
  g.lineWidth = 2.5;
  for (let i = 1; i < before.length; i++) {
    g.globalAlpha = 0.3 + 0.7 * ((before[i][0] - from) / (o.t - from || 1));
    g.beginPath();
    g.moveTo(X(before[i - 1][1]), Y(before[i - 1][2]));
    g.lineTo(X(before[i][1]), Y(before[i][2]));
    g.stroke();
  }
  g.globalAlpha = 1;
  // will be
  if (after.length > 1) {
    g.strokeStyle = css("--cursor-next");
    g.lineWidth = 2;
    g.setLineDash([2, 5]);
    g.beginPath();
    after.forEach(([, x, y], i) => (i ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
    g.stroke();
    g.setLineDash([]);
    // an arrowhead where the stretch shown ends
    const [, x1, y1] = after[after.length - 1];
    const back = after.slice().reverse().find(([, x, y]) => Math.hypot(x - x1, y - y1) > 4);
    if (back) {
      const a = Math.atan2(Y(y1) - Y(back[2]), X(x1) - X(back[1]));
      g.fillStyle = css("--cursor-next");
      g.beginPath();
      g.moveTo(X(x1), Y(y1));
      g.lineTo(X(x1) - 9 * Math.cos(a - 0.45), Y(y1) - 9 * Math.sin(a - 0.45));
      g.lineTo(X(x1) - 9 * Math.cos(a + 0.45), Y(y1) - 9 * Math.sin(a + 0.45));
      g.fill();
    }
  }

  // every key press in that stretch; the one judged for this note stands out
  const judged = pressFor(o, n);
  for (const p of data.presses) {
    if (p[0] < from || p[0] > to) continue;
    const mine = p === judged;
    g.fillStyle = css(KEY_VAR[p[3] as 1 | 2] ?? "--text");
    g.strokeStyle = css("--bg");
    g.lineWidth = 1;
    g.beginPath();
    g.arc(X(p[1]), Y(p[2]), mine ? 5.5 : 3.5, 0, 7);
    g.fill();
    g.stroke();
    if (mine) {
      g.strokeStyle = css(KEY_VAR[p[3] as 1 | 2] ?? "--text");
      g.setLineDash([3, 3]);
      g.beginPath();
      g.moveTo(X(p[1]), Y(p[2]));
      g.lineTo(X(o.x), Y(o.y));
      g.stroke();
      g.setLineDash([]);
    }
  }

  // is: a target mark at the cursor's place at the note's exact time, drawn last so nothing hides it
  if (at) {
    const [cx, cy] = [X(at[0]), Y(at[1])];
    for (const [colour, width] of [[css("--bg"), 5], [css("--cursor-now"), 2.2]] as [string, number][]) {
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.beginPath();
      g.arc(cx, cy, 8, 0, 7);
      g.moveTo(cx - 14, cy);
      g.lineTo(cx - 4, cy);
      g.moveTo(cx + 4, cy);
      g.lineTo(cx + 14, cy);
      g.moveTo(cx, cy - 14);
      g.lineTo(cx, cy - 4);
      g.moveTo(cx, cy + 4);
      g.lineTo(cx, cy + 14);
      g.stroke();
    }
  }
}

// ---- playback: the play running at the speed it was made -------------------------

/**
 * How long before its time a note appears, in the map's own ms. This is the
 * map's approach rate as played (Hard Rock, Easy and Difficulty Adjust
 * included). DT and HT don't change it here: they run the whole map faster
 * or slower, which shortens or stretches it in real time by itself.
 */
const preempt = () => data?.map?.preempt_ms ?? 600;
const hidden = () => (play ? modList(play).includes("HD") : false);

/** A point a share of the way along a slider's path (0 its start, 1 its end). */
function alongPath(path: [number, number][], share: number): [number, number] {
  const lens = [0];
  for (let i = 1; i < path.length; i++) lens.push(lens[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]));
  const want = Math.max(0, Math.min(1, share)) * lens[lens.length - 1];
  let i = 1;
  while (i < path.length - 1 && lens[i] < want) i++;
  const k = lens[i] === lens[i - 1] ? 0 : (want - lens[i - 1]) / (lens[i] - lens[i - 1]);
  return [path[i - 1][0] + (path[i][0] - path[i - 1][0]) * k, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * k];
}

/** Where a slider's ball is at a time: back and forth along the path, once per slide. */
function ballAt(o: InspectObject, t: number): [number, number] {
  if (!o.path || o.path.length < 2 || o.end <= o.t) return [o.x, o.y];
  const slides = o.slides ?? 1;
  const run = Math.max(0, Math.min(1, (t - o.t) / (o.end - o.t))) * slides;
  const whole = Math.min(slides - 1, Math.floor(run));
  const part = run - whole;
  return alongPath(o.path, whole % 2 === 0 ? part : 1 - part);
}

/** When a note was settled, in the map's own ms: the judged press, or the end of its hit window for a miss. */
function settledAt(o: InspectObject, n: InspectNote | undefined): number {
  if (n && n.hit_err_ms !== null) return o.t + n.hit_err_ms * rate();
  return o.t + windows()[2];
}

/** The playfield as it was at one moment of the play. */
function drawPlaying(now: number) {
  const mapOnly = sub === "map"; // Map analysis: the map alone, with no cursor and no results
  const canvas = maybe<HTMLCanvasElement>(mapOnly ? "#pi-map-pf" : "#pi-pf");
  if (!canvas || !data?.map) return;
  const M = 48;
  const column = canvas.parentElement?.clientWidth || 600;
  const room = (window.innerHeight / zoom()) * 0.6;
  const Wc = Math.max(240, Math.min(column, (room * (512 + 2 * M)) / (384 + 2 * M)));
  canvas.style.width = `${Wc}px`;
  const sc = Wc / (512 + 2 * M);
  const { g } = fit(canvas, Math.round((384 + 2 * M) * sc));
  const X = (x: number) => (x + M) * sc;
  const Y = (y: number) => (y + M) * sc;
  const R = data.map.radius_px * sc;
  const r = rate();
  const pre = preempt();
  const hd = hidden();
  const linger = 260 * r; // how long a settled note's result stays on screen
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.strokeRect(X(0), Y(0), 512 * sc, 384 * sc);

  // a spinner in progress
  for (const o of data.objects) {
    if (o.kind !== "spinner" || now < o.t || now > o.end) continue;
    g.strokeStyle = css("--muted");
    g.lineWidth = 2;
    g.beginPath();
    g.arc(X(256), Y(192), 150 * sc * (1 - 0.6 * ((now - o.t) / (o.end - o.t || 1))), 0, 7);
    g.stroke();
    g.fillStyle = css("--muted");
    g.font = "600 14px sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("spinner", X(256), Y(192));
  }

  // the notes on screen now, latest first so the next one to hit is on top
  const shown: number[] = [];
  for (let i = 0; i < targets.length; i++) {
    const o = targets[i];
    if (o.t - pre > now) break;
    if (now <= Math.max(o.end, mapOnly ? o.t : settledAt(o, noteOf.get(o.i))) + linger) shown.push(i);
  }
  for (const i of shown.reverse()) {
    const o = targets[i];
    const n = mapOnly ? undefined : noteOf.get(o.i);
    const settled = mapOnly ? o.t : settledAt(o, n);
    // Map analysis: a note leaves in the colour of how likely a miss on it is at the chosen level
    // and, with timing shown, filled in the colour of the timing the model expects on it
    const risk = mapOnly && showMiss() ? noteChances(i)?.any ?? null : null;
    const tm = mapOnly && showTiming() ? noteTiming(i) : null;
    const colour = mapOnly ? (tm ? timingColour(tm) : risk === null ? css("--muted") : riskColour()) : n && n.reached ? judgeColour(n.judgement) : css("--muted");
    // how solid the note is: it fades in as it appears; with Hidden it fades out again before its time
    // These follow osu!lazer's own code (DrawableHitCircle, OsuHitObject, OsuModHidden):
    // a circle fades in over 400 ms (less above AR 10); with Hidden it fades in over
    // the first 40% of its approach time and out over the next 30%.
    const age = (now - (o.t - pre)) / pre; // 0 as it appears, 1 at its time
    const fadeIn = (400 * Math.min(1, pre / 450)) / pre; // lazer's fade-in time, as a share of the approach time
    let alpha = Math.min(1, age / fadeIn);
    if (hd) alpha = age < 0.4 ? age / 0.4 : Math.max(0, 1 - (age - 0.4) / 0.3);
    const isSlider = !!o.path && o.path.length >= 2 && o.end > o.t;
    const headDone = now >= settled;

    if (isSlider && now <= o.end) {
      // with Hidden a slider's body stays a little longer than its head, fading as it runs
      // with Hidden a slider's body fades in as usual, then fades out all the way to its end, quickly at first
      const fadeStart = o.t - pre + fadeIn * pre;
      const gone = Math.max(0, Math.min(1, (now - fadeStart) / (o.end - fadeStart || 1)));
      const body = hd ? Math.min(1, age / fadeIn) * (1 - gone) ** 2 : alpha;
      g.save();
      g.lineCap = "round";
      g.lineJoin = "round";
      g.strokeStyle = css("--text");
      g.beginPath();
      o.path!.forEach(([x, y], k) => (k ? g.lineTo(X(x), Y(y)) : g.moveTo(X(x), Y(y))));
      g.globalAlpha = body * 0.16;
      g.lineWidth = 2 * R;
      g.stroke();
      g.globalAlpha = body * 0.8;
      g.lineWidth = 1.5;
      g.stroke();
      if ((o.slides ?? 1) > 1) {
        const [ex, ey] = o.path![o.path!.length - 1];
        g.fillStyle = css("--text");
        g.font = `600 ${Math.max(10, R * 0.6)}px sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText("↺", X(ex), Y(ey));
      }
      for (const [tt, [tx, ty]] of o.ticks ?? []) {
        if (tt < now) continue; // a tick is gone once the ball has passed it
        g.beginPath();
        g.arc(X(tx), Y(ty), Math.max(2, R * 0.12), 0, 7);
        g.fillStyle = css("--text");
        g.fill();
      }
      g.restore();
      if (now >= o.t) {
        // the ball, and the ring the cursor has to stay inside
        const [bx, by] = ballAt(o, now);
        g.globalAlpha = 0.9;
        g.strokeStyle = n?.slider_break ? css("--band-red") : css("--accent");
        g.lineWidth = 2;
        g.beginPath();
        g.arc(X(bx), Y(by), R * 2.4, 0, 7);
        g.stroke();
        g.beginPath();
        g.arc(X(bx), Y(by), R * 0.9, 0, 7);
        g.fillStyle = css("--accent");
        g.globalAlpha = 0.5;
        g.fill();
        g.globalAlpha = 1;
      }
    }

    if (!headDone) {
      // the circle itself
      g.globalAlpha = alpha;
      g.beginPath();
      g.arc(X(o.x), Y(o.y), R, 0, 7);
      g.fillStyle = css("--panel");
      g.fill();
      if (tm) {
        // Map analysis: the fill is the timing expected (the game's result colours, mixed)
        g.globalAlpha = alpha * (tm.miss > 0.5 ? 0.25 : 0.6);
        g.fillStyle = timingColour(tm);
        g.fill();
        g.globalAlpha = alpha;
      }
      g.lineWidth = 2.5;
      g.strokeStyle = css("--text");
      g.stroke();
      if (risk !== null && risk >= 0.003) {
        // and a red ring around it for the chance of a miss: thicker and more solid as the chance rises
        g.globalAlpha = alpha * riskSolid(risk);
        g.lineWidth = 2 + Math.min(1, risk / 0.3) * Math.max(3, R * 0.22);
        g.strokeStyle = riskColour();
        g.beginPath();
        g.arc(X(o.x), Y(o.y), R + g.lineWidth / 2 + 1.5, 0, 7);
        g.stroke();
        g.globalAlpha = alpha;
      }
      // the approach circle closes on the note as its time comes (none with Hidden)
      if (!hd && now < o.t) {
        // lazer: from 4 times the circle's size down to 1 over the approach time, fading in to 90%
        g.globalAlpha = 0.9 * Math.min(1, age / Math.min(1, fadeIn * 2));
        g.lineWidth = 2;
        g.strokeStyle = css("--hit-300");
        g.beginPath();
        g.arc(X(o.x), Y(o.y), R * (1 + 3 * ((o.t - now) / pre)), 0, 7);
        g.stroke();
      }
      g.globalAlpha = 1;
    } else if (now <= settled + linger) {
      // just settled: a ring in the colour of the result, growing a little as it fades
      const k = (now - settled) / linger;
      g.globalAlpha = 1 - k;
      g.lineWidth = 3;
      g.strokeStyle = colour;
      g.beginPath();
      g.arc(X(o.x), Y(o.y), R * (1 + 0.25 * k), 0, 7);
      g.stroke();
      if (n && n.reached && n.judgement !== 300) {
        g.fillStyle = colour;
        g.font = `700 ${Math.max(11, R * 0.6)}px sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(n.judgement === 0 ? "miss" : String(n.judgement), X(o.x), Y(o.y));
      }
      if (mapOnly && risk !== null && risk >= 0.02) {
        g.fillStyle = riskColour();
        g.font = `700 ${Math.max(11, R * 0.5)}px sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(percent(risk), X(o.x), Y(o.y));
      }
      g.globalAlpha = 1;
    }
  }
  if (mapOnly) {
    g.fillStyle = css("--muted");
    g.font = "12px ui-monospace, monospace";
    g.textAlign = "left";
    g.textBaseline = "top";
    g.fillText(`${clockAt(now)}  ·  ${Math.round(playSpeed * 100)}%  ·  AR ${fmt(data.map.ar_eff)} (notes appear ${Math.round(pre / r)} ms ahead)`, 8, 8);
    return;
  }

  // the cursor: a short trail, then the cursor itself, filled while a key is down
  const trail = data.frames.filter((f) => f[0] >= now - 140 * r && f[0] <= now);
  const at = cursorAt(now);
  if (at) trail.push([now, at[0], at[1], 0]);
  g.lineCap = "round";
  g.strokeStyle = css("--cursor-past");
  g.lineWidth = 2.5;
  for (let i = 1; i < trail.length; i++) {
    g.globalAlpha = 0.15 + 0.6 * (i / trail.length);
    g.beginPath();
    g.moveTo(X(trail[i - 1][1]), Y(trail[i - 1][2]));
    g.lineTo(X(trail[i][1]), Y(trail[i][2]));
    g.stroke();
  }
  g.globalAlpha = 1;
  // where each recent press landed
  for (const p of data.presses) {
    if (p[0] > now || p[0] < now - 220 * r) continue;
    g.globalAlpha = 1 - (now - p[0]) / (220 * r);
    g.fillStyle = css(KEY_VAR[p[3] as 1 | 2] ?? "--text");
    g.beginPath();
    g.arc(X(p[1]), Y(p[2]), 4.5, 0, 7);
    g.fill();
  }
  g.globalAlpha = 1;
  if (at) {
    const down = data.presses.find((p) => p[0] <= now && p[4] >= now);
    g.beginPath();
    g.arc(X(at[0]), Y(at[1]), 7, 0, 7);
    g.fillStyle = down ? css(KEY_VAR[down[3] as 1 | 2] ?? "--text") : css("--bg");
    g.fill();
    g.lineWidth = 2.2;
    g.strokeStyle = css("--cursor-now");
    g.stroke();
  }
  // the time, in a corner
  g.fillStyle = css("--muted");
  g.font = "12px ui-monospace, monospace";
  g.textAlign = "left";
  g.textBaseline = "top";
  g.fillText(`${clockAt(now)}  ·  ${Math.round(playSpeed * 100)}%  ·  AR ${fmt(data.map.ar_eff)} (notes appear ${Math.round(pre / r)} ms ahead)`, 8, 8);
}

/** One frame of playback: move the clock on, draw, and keep the rest of the screen on the current note. */
function playTick(stamp: number) {
  if (!playing || !data || root.hidden || !maybe(sub === "map" ? "#pi-map-pf" : "#pi-pf")) return stopPlaying();
  const passed = Math.min(100, stamp - playStamp); // a long stall (a hidden window) doesn't jump the play forward
  playStamp = stamp;
  playT += passed * rate() * playSpeed;
  const end = playSpan()[1] + 600 * rate();
  // the note the rest of the screen is about: the last one whose time has come
  let at = sel;
  while (at < targets.length - 1 && targets[at + 1].t <= playT) at++;
  while (at > 0 && targets[at].t > playT) at--;
  if (at !== sel) {
    sel = at;
    followSelection();
    drawTimeline();
    drawRisk();
    drawVersus();
    drawNotePanel();
  }
  drawPlaying(playT);
  drawKeys();
  drawCursor();
  if (playT >= end) return stopPlaying();
  playFrame = requestAnimationFrame(playTick);
}

function showPlayButton() {
  const b = maybe("#pi-play");
  if (b) labelWith(b, playing ? "pause" : "play", playing ? " Pause" : " Play");
}

function startPlaying() {
  if (!data || !targets.length || playing) return;
  if (resumeT !== null && resumeT < playSpan()[1]) {
    playT = resumeT; // carry on from exactly where it was paused
  } else {
    // from just before the selected note appears; from the start again if the play had run out
    const last = sel >= targets.length - 1;
    if (last) sel = 0;
    playT = targets[sel].t - preempt();
  }
  playing = true;
  playStamp = performance.now();
  showPlayButton();
  playFrame = requestAnimationFrame(playTick);
}

function stopPlaying() {
  if (!playing) return;
  playing = false;
  resumeT = playT;
  cancelAnimationFrame(playFrame);
  showPlayButton();
  if (data && targets.length && !root.hidden) drawAll(); // back to the still view of the note it stopped on
}

/** Jump back or forward by seconds of the play as it was played. Works playing or still. */
function skip(seconds: number) {
  if (!data || !targets.length) return;
  const [m0, m1] = playSpan();
  const from = playing ? playT : targets[sel].t;
  const t = Math.max(m0 - preempt(), Math.min(m1, from + seconds * 1000 * rate()));
  if (playing) {
    playT = t; // the next frame carries on from here
    return;
  }
  let best = 0;
  targets.forEach((o, i) => {
    if (Math.abs(o.t - t) < Math.abs(targets[best].t - t)) best = i;
  });
  select(best);
}

function speedPicker(): HTMLElement {
  const pick = el("select", { id: "pi-speed" });
  pick.setAttribute("aria-label", "Playback speed");
  for (const v of SPEEDS) pick.append(el("option", { value: String(v), textContent: `${v * 100}%`, selected: v === playSpeed }));
  pick.addEventListener("change", () => {
    playSpeed = Number(pick.value) || 1;
  });
  return pick;
}

// ---- the keys around the selected note -----------------------------------------

function drawKeys() {
  const canvas = maybe<HTMLCanvasElement>("#pi-keys");
  if (!canvas) return;
  const rows = ["Notes", "Key 1", "Key 2"];
  const rh = 24;
  const lw = 60;
  const { g, W } = fit(canvas, rows.length * rh + 20);
  if (!targets.length) return;
  const r = rate();
  const head = playing ? playT : null; // where playback is, drawn as a line across the rows
  // Still: the ± notes window around the selected note, narrowed when zoomed in.
  // Playing: a window of fixed length that slides along with the playback line
  // in its middle, so the rows move smoothly instead of jumping from note to note.
  let mark = sel; // the note whose hit windows are drawn
  if (head !== null) {
    while (mark < targets.length - 1 && Math.abs(targets[mark + 1].t - head) <= Math.abs(targets[mark].t - head)) mark++;
    while (mark > 0 && Math.abs(targets[mark - 1].t - head) < Math.abs(targets[mark].t - head)) mark--;
  }
  const o = targets[mark];
  const centre = head ?? o.t;
  const from = head !== null ? head - (1000 * r) / keyZoom : o.t - (o.t - (targets[Math.max(0, sel - span)].t - 150 * r)) / keyZoom;
  const to =
    head !== null
      ? head + (1000 * r) / keyZoom
      : o.t + (Math.max(...targets.slice(sel, Math.min(targets.length, sel + span + 1)).map((t) => t.end)) + 150 * r - o.t) / keyZoom;
  const X = (t: number) => lw + ((t - from) / (to - from)) * (W - lw - 4);
  const label = maybe("#pi-keys-zoom");
  if (label) label.textContent = `×${keyZoom}`;
  canvas.onwheel = (e) => {
    if (!e.shiftKey) return;
    e.preventDefault();
    zoomKeys((e.deltaY || e.deltaX) < 0 ? 2 : 0.5);
  };
  g.font = "12px sans-serif";
  g.textBaseline = "middle";
  rows.forEach((name, i) => {
    g.fillStyle = css("--muted");
    g.fillText(name, 4, i * rh + rh / 2);
    g.fillStyle = css("--hover");
    g.fillRect(lw, i * rh + 2, W - lw - 4, rh - 4);
  });
  // the selected note's hit windows: 50, 100, 300 from the outside in
  const [w300, w100, w50] = windows();
  // Each band is its own colour and they don't overlap: blue where a press
  // scores 300, green 100, orange 50. A red line ends the range on each side:
  // a press beyond it is a miss.
  const H = rows.length * rh;
  // Still: the bands sit on the selected note (where a press scores what).
  // Playing: they sit on the playback line (what a press right now would
  // score on a note inside each band), so they glide instead of jumping.
  const mid = head ?? o.t;
  const band = (from: number, to: number, colour: string) => {
    g.fillStyle = css(colour);
    g.fillRect(X(mid + from), 0, X(mid + to) - X(mid + from), H);
  };
  g.globalAlpha = 0.3;
  band(-w300, w300, "--hit-300");
  band(-w100, -w300, "--hit-100");
  band(w300, w100, "--hit-100");
  band(-w50, -w100, "--hit-50");
  band(w100, w50, "--hit-50");
  g.globalAlpha = 1;
  g.fillStyle = css("--band-red");
  g.fillRect(X(mid - w50) - 2, 0, 2, H);
  g.fillRect(X(mid + w50), 0, 2, H);
  g.save();
  g.beginPath();
  g.rect(lw, 0, W - lw - 4, H);
  g.clip();
  // notes: a bar for a slider's length, and a thin line at the note's exact time
  // down through both key rows, so a press can be compared with it by eye
  const gaps: { x0: number; x1: number; row: number; colour: string; text: string | null }[] = [];
  const reach = head !== null ? 80 : span + 2; // while playing, every note in the window
  for (let i = Math.max(0, mark - reach); i <= Math.min(targets.length - 1, mark + reach); i++) {
    const t = targets[i];
    if (t.end < from || t.t > to) continue;
    const n = noteOf.get(t.i);
    const colour = i === mark ? css("--pi-selected") : n && n.reached ? judgeColour(n.judgement) : css("--muted");
    g.fillStyle = colour;
    if (t.end > t.t) {
      g.globalAlpha = 0.45;
      g.fillRect(X(t.t), rh / 2 - 3, X(t.end) - X(t.t), 6);
      g.globalAlpha = 1;
    }
    g.fillRect(X(t.t) - 1.25, 3, 2.5, rh - 6);
    g.globalAlpha = i === mark ? 1 : 0.75;
    g.fillRect(X(t.t) - 0.5, rh, 1, H - rh);
    g.globalAlpha = 1;
    const press = pressFor(t, n);
    if (press && n && n.hit_err_ms !== null && (head === null || press[0] <= head)) {
      const ms = n.hit_err_ms;
      gaps.push({
        x0: X(t.t), x1: X(press[0]), row: press[3] === 1 ? 1 : 2, colour,
        text: i === mark ? (Math.abs(ms) < 0.5 ? "on time" : `${Math.abs(ms).toFixed(0)} ms ${ms > 0 ? "late" : "early"}`) : null,
      });
    }
  }
  // keys: a bar from the press to the release
  for (const p of data!.presses) {
    if (p[4] < from || p[0] > to) continue;
    if (head !== null && p[0] > head) continue; // not pressed yet
    const row = p[3] === 1 ? 1 : 2;
    const x0 = Math.max(lw, X(p[0]));
    const x1 = Math.min(W - 4, X(head !== null ? Math.min(p[4], head) : p[4]));
    g.fillStyle = css(KEY_VAR[p[3] as 1 | 2] ?? "--text");
    g.globalAlpha = 0.55;
    g.fillRect(x0, row * rh + 5, Math.max(1, x1 - x0), rh - 10);
    g.globalAlpha = 1;
    if (p[0] >= from) g.fillRect(X(p[0]) - 1, row * rh + 3, 2, rh - 6); // the moment it went down
  }
  if (head !== null && head >= from && head <= to) {
    g.fillStyle = css("--text");
    g.fillRect(X(head) - 1, 0, 2, H);
  }
  // how far each judged press was from its note: a bar from the note's line to the press
  for (const gap of gaps) {
    g.fillStyle = gap.colour;
    g.fillRect(Math.min(gap.x0, gap.x1), gap.row * rh + 1, Math.max(1, Math.abs(gap.x1 - gap.x0)), 3);
    if (gap.text) {
      g.font = "11px sans-serif";
      g.textBaseline = "middle";
      const w = g.measureText(gap.text).width;
      const right = Math.max(gap.x0, gap.x1) + 6;
      const x = right + w < W - 6 ? right : Math.min(gap.x0, gap.x1) - 6 - w;
      g.fillStyle = css("--text");
      g.fillText(gap.text, x, gap.row * rh + rh / 2);
    }
  }
  g.restore();
  // axis: real ms from the selected note
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "top";
  g.textAlign = "center";
  const realSpan = (to - from) / r;
  const step = realSpan > 3000 ? 500 : realSpan > 1200 ? 200 : realSpan > 500 ? 100 : realSpan > 200 ? 50 : realSpan > 80 ? 20 : 10;
  // from the selected note when still; from the playback line when playing
  for (let ms = -Math.floor(((centre - from) / r) / step) * step; centre + ms * r <= to; ms += step) {
    g.fillText(ms === 0 ? (head !== null ? "now" : "0 ms") : `${ms > 0 ? "+" : ""}${ms}`, X(centre + ms * r), rows.length * rh + 4);
  }
  g.textAlign = "left";
}

function zoomKeys(factor: number) {
  const next = Math.max(1, Math.min(KEY_ZOOM_MAX, keyZoom * factor));
  if (next === keyZoom) return;
  keyZoom = next;
  drawKeys();
}

// ---- how early or late every hit was --------------------------------------------

/** The play's hits counted by how early or late they were, like osu!lazer's results screen. */
function drawTiming() {
  const canvas = maybe<HTMLCanvasElement>("#pi-hist");
  if (!canvas) return;
  const height = 150;
  const { g, W } = fit(canvas, height);
  const hits = data!.notes.filter((n) => n.reached && n.hit_err_ms !== null);
  const od = data?.map?.od_eff ?? 8;
  const limit = Math.max(40, Math.ceil((200 - 10 * od) / 10) * 10); // out to the edge of the 50 window, in real ms
  const bin = Math.max(1, Math.round(limit / 50));
  const half = Math.ceil(limit / bin);
  // per bin: how many 300s, 100s, 50s and misses
  const kinds = [300, 100, 50, 0];
  const counts = Array.from({ length: half * 2 + 1 }, () => [0, 0, 0, 0]);
  for (const n of hits) {
    const at = Math.max(-half, Math.min(half, Math.round(n.hit_err_ms! / bin))) + half;
    counts[at][Math.max(0, kinds.indexOf(n.judgement ?? 0))]++;
  }
  const most = Math.max(1, ...counts.map((c) => c[0] + c[1] + c[2] + c[3]));
  const base = height - 22;
  const top = 10;
  const X = (ms: number) => 6 + ((ms + half * bin) / (half * 2 * bin)) * (W - 12);
  const bw = Math.max(1, (W - 12) / (half * 2 + 1) - 1);
  g.fillStyle = css("--line");
  g.fillRect(6, base, W - 12, 1);
  counts.forEach((c, i) => {
    const x = X((i - half) * bin) - bw / 2;
    let y = base;
    c.forEach((count, k) => {
      if (!count) return;
      const h = Math.max(2, (count / most) * (base - top));
      g.fillStyle = judgeColour(kinds[k]);
      g.fillRect(x, y - h, bw, h);
      y -= h;
    });
  });
  // exactly on time, and the average
  g.fillStyle = css("--text");
  g.fillRect(X(0) - 0.5, top - 4, 1, base - top + 4);
  const h = data!.header as Record<string, unknown>;
  const mean = typeof h.offset_ms === "number" ? h.offset_ms : hits.length ? hits.reduce((a, n) => a + n.hit_err_ms!, 0) / hits.length : null;
  if (mean !== null) {
    g.fillStyle = css("--accent");
    g.beginPath();
    g.arc(X(Math.max(-half * bin, Math.min(half * bin, mean))), top - 5, 3, 0, Math.PI * 2);
    g.fill();
  }
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "top";
  g.textAlign = "center";
  const step = limit > 120 ? 50 : 20;
  for (let ms = -Math.floor((half * bin) / step) * step; ms <= half * bin; ms += step) {
    if (X(ms) < 18 || X(ms) > W - 18) continue; // a label at the very edge would be cut off
    g.fillText(ms === 0 ? "0" : `${ms > 0 ? "+" : ""}${ms}`, X(ms), base + 5);
  }
  g.textAlign = "left";
  const line = maybe("#pi-hist-line");
  if (line) {
    const ur = typeof h.unstable_rate === "number" ? h.unstable_rate.toFixed(2) : "—";
    const avg = mean === null ? "—" : `${Math.abs(mean).toFixed(2)} ms ${mean > 0 ? "late" : "early"}`;
    line.replaceChildren(
      el("span", {}, ["Average hit error ", el("strong", {}, [avg])]),
      el("span", {}, ["Unstable rate ", el("strong", {}, [ur])]),
    );
  }
}

// ---- the tables ----------------------------------------------------------------

function fmt(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return Number.isInteger(v) ? v.toLocaleString("en-US") : String(+v.toFixed(3));
  return String(v);
}

function rowsTable(rows: [string, string][]): HTMLElement {
  return el("table", { class: "pi-table" }, [el("tbody", {}, rows.map(([k, v]) => el("tr", {}, [el("td", { class: "k" }, [k]), el("td", { class: "v" }, [v])])))]);
}

function noteRows(o: InspectObject, n: InspectNote | undefined): [string, string][] {
  const LABELS = ["Timing", "Pressed with", "Press landed", "… along the approach", "… to the side", "Slider break", "Slider end", "Ticks and repeats", "Why it was missed", "Nearest press", "… landed", "Wrong note", "Extra presses"];
  const only = (result: string): [string, string][] => [["Result", result], ...LABELS.map((k) => [k, "—"] as [string, string])];
  if (!n) return only("not judged");
  if (!n.reached) return only("not reached (the play ended before this note)");
  const out: [string, string][] = [];
  out.push(["Result", n.judgement === 0 ? "miss" : String(n.judgement)]);
  // these rows are always there, in the same order, so nothing jumps about from note to note
  const none = n.judgement === 0 ? "missed" : "—";
  out.push(["Timing", n.hit_err_ms !== null ? (n.hit_err_ms === 0 ? "exactly on time" : `${Math.abs(n.hit_err_ms)} ms ${n.hit_err_ms > 0 ? "late" : "early"}`) : none]);
  out.push(["Pressed with", n.key !== null ? `key ${n.key}` : none]);
  out.push(["Press landed", n.off_dist !== null ? `${Math.round(n.off_dist * 100)}% of the way from the centre to the edge` : none]);
  out.push(["… along the approach", n.off_along !== null ? `${fmt(n.off_along)} radii (+ is past the note)` : none]);
  out.push(["… to the side", n.off_side !== null ? `${fmt(n.off_side)} radii` : none]);
  if (o.kind === "slider") {
    out.push(["Slider break", n.slider_break ? (n.sb_cause === "k" ? "yes, the key was let go" : n.sb_cause === "a" ? "yes, the cursor left the ball" : "yes") : "no"]);
    out.push(["Slider end", n.tail_dropped ? "dropped" : "held"]);
  } else {
    out.push(["Slider break", "not a slider"]);
    out.push(["Slider end", "not a slider"]);
  }
  // every note has every row, with a dash where a row doesn't apply, so nothing below this table ever moves
  const dash = "—";
  out.push(["Ticks and repeats", o.kind === "slider" && (n.ticks ?? 0) > 0 ? `${n.ticks_missed ?? 0} missed of ${n.ticks}` : dash]);
  const missed = n.judgement === 0;
  out.push(["Why it was missed", missed ? (n.miss_type ? (MISS_KINDS[n.miss_type] ?? `kind "${n.miss_type}"`) : dash) : dash]);
  out.push(["Nearest press", missed && n.press_err_ms !== null ? `${Math.abs(n.press_err_ms)} ms ${n.press_err_ms > 0 ? "late" : n.press_err_ms < 0 ? "early" : "on time"}` : dash]);
  out.push(["… landed", missed && n.press_dist !== null ? `${fmt(n.press_dist)} radii from the centre (1 is the edge)` : dash]);
  out.push(["Wrong note", n.wrong_note ? "the press landed on another note that was on screen" : dash]);
  out.push(["Extra presses", (n.extra_presses ?? 0) > 0 ? `${n.extra_presses} (${n.extra_double ?? 0} doubled, ${n.extra_stray ?? 0} stray)` : dash]);
  return out;
}

/** Fetch the open play's cursor trace, once. The one held before is dropped first, so only one is ever in memory. */
function wantTrace() {
  if (!play || mapOnly || !play.replay_hash) return;
  const hash = play.replay_hash;
  if (traceFor === hash) return;
  [trace, traceFor, traceProblem] = [null, hash, ""];
  loadCursorTrace(hash)
    .then((got) => {
      if (traceFor !== hash) return; // another play was opened meanwhile: this one is not kept
      if (got.traced) trace = got;
      else traceProblem = got.error ?? "the core could not trace this play";
      drawCursor();
    })
    .catch((err) => {
      if (traceFor !== hash) return;
      traceProblem = String(err);
      drawCursor();
    });
}

/** The first index of a sorted list that is not below a value. */
function firstAtLeast(list: number[], v: number): number {
  let [lo, hi] = [0, list.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The cursor's speed, acceleration and jerk around the selected note (or the playback line), and the note's own cursor numbers. */
function drawCursor() {
  const canvas = maybe<HTMLCanvasElement>("#pi-cursor");
  const rowsBox = maybe<HTMLElement>("#pi-cursor-rows");
  if (!canvas || !rowsBox || !data || !targets.length) return;
  wantTrace();
  // the note's own numbers; always the same rows, so nothing jumps
  const n = noteOf.get(targets[sel].i);
  // the cursor's numbers come from the core in osu! pixels
  const show = (v: number | null | undefined, unit: string) => (typeof v === "number" ? `${Math.round(v).toLocaleString("en-US")} ${unit}` : "—");
  const rows: [string, string][] = [
    ["On the circle before the press", show(n?.on_circle_ms, "ms")],
    ["Top speed on the way in", show(n?.cur_top_px, "osu!px/s")],
    ["Speed at the press", show(n?.cur_press_px, "osu!px/s")],
    ["Hardest braking", show(n?.cur_brake_px, "osu!px/s²")],
  ];
  rowsBox.replaceChildren(rowsTable(rows));

  const bands = [
    { name: "speed", list: trace?.speed_px, signed: false },
    { name: "acceleration", list: trace?.accel_px, signed: true },
    { name: "jerk", list: trace?.jerk_px, signed: true },
  ];
  const bh = 64;
  const { g, W } = fit(canvas, bands.length * bh + 16);
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "middle";
  if (!trace) {
    g.fillStyle = css("--muted");
    g.textAlign = "center";
    g.fillText(traceProblem ? `The cursor could not be traced: ${traceProblem}`.slice(0, 90) : mapOnly ? "No play, so no cursor" : "Tracing the cursor…", W / 2, (bands.length * bh) / 2);
    return;
  }
  const r = rate();
  const centre = (playing ? playT : targets[sel].t) / r; // real ms
  const [from, to] = [centre - 1000, centre + 1000];
  const lw = 92;
  const X = (t: number) => lw + ((t - from) / (to - from)) * (W - lw - 4);
  const [i0, i1] = [Math.max(0, firstAtLeast(trace.t_real_ms, from) - 1), Math.min(trace.t_real_ms.length, firstAtLeast(trace.t_real_ms, to) + 1)];
  const [s0, s1] = [firstAtLeast(trace.t_real_ms, centre - 10000), firstAtLeast(trace.t_real_ms, centre + 10000)];
  bands.forEach((band, b) => {
    const top = b * bh + 2;
    const h = bh - 8;
    g.fillStyle = css("--bg");
    g.fillRect(lw, top, W - lw - 4, h);
    const list = band.list ?? [];
    // the scale is set by the bulk of the values (19 in 20), so one spike doesn't flatten everything else; a spike runs off the edge
    // ... and it is read from 20 seconds around the moment shown, not only the 2 seconds drawn, so it holds steady from note to note
    const sizes: number[] = [];
    for (let i = s0; i < s1; i++) if (typeof list[i] === "number") sizes.push(Math.abs(list[i] as number));
    sizes.sort((a, b) => a - b);
    const peak = (sizes.length ? sizes[Math.min(sizes.length - 1, Math.floor(sizes.length * 0.95))] * 1.25 : 0) || 1;
    const Y = (v: number) => (band.signed ? top + h / 2 - (v / peak) * (h / 2 - 2) : top + h - 2 - (v / peak) * (h - 4));
    // the notes' exact times, the selected one bright
    for (let k = 0; k < targets.length; k++) {
      const x = X(targets[k].t / r);
      if (x < lw || x > W - 4) continue;
      g.strokeStyle = k === sel ? css("--pi-selected") : css("--line");
      g.lineWidth = k === sel ? 1.5 : 1;
      g.beginPath();
      g.moveTo(x, top);
      g.lineTo(x, top + h);
      g.stroke();
    }
    if (band.signed) {
      g.strokeStyle = css("--muted");
      g.lineWidth = 0.5;
      g.beginPath();
      g.moveTo(lw, top + h / 2);
      g.lineTo(W - 4, top + h / 2);
      g.stroke();
    }
    g.save();
    g.beginPath();
    g.rect(lw, top, W - lw - 4, h);
    g.clip();
    g.strokeStyle = css("--hit-300");
    g.lineWidth = 1.3;
    g.beginPath();
    let pen = false;
    for (let i = i0; i < i1; i++) {
      const v = list[i];
      if (typeof v !== "number") {
        pen = false;
        continue;
      }
      const [x, y] = [X(trace!.t_real_ms[i]), Y(v)];
      if (pen) g.lineTo(x, y);
      else g.moveTo(x, y);
      pen = true;
    }
    g.stroke();
    if (playing) {
      g.strokeStyle = css("--text");
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(X(centre), top);
      g.lineTo(X(centre), top + h);
      g.stroke();
    }
    g.restore();
    g.fillStyle = css("--text");
    g.textAlign = "left";
    g.fillText(band.name, 0, top + 10);
    g.fillStyle = css("--muted");
    const shown = peak; // in osu! pixels
    const size = shown >= 1e9 ? `${(shown / 1e9).toFixed(1)}B` : shown >= 1e6 ? `${(shown / 1e6).toFixed(1)}M` : shown >= 1000 ? `${Math.round(shown / 1000)}k` : shown.toFixed(shown < 10 ? 1 : 0);
    g.fillText(`${band.signed ? "±" : "0 to "}${size}`, 0, top + 26);
  });
  g.fillStyle = css("--muted");
  g.textAlign = "center";
  for (const ms of [-1000, -500, 0, 500, 1000]) g.fillText(ms === 0 ? "0 ms" : `${ms > 0 ? "+" : ""}${ms}`, Math.min(W - 22, Math.max(lw + 14, X(centre + ms))), bands.length * bh + 8);
}

function drawNotePanel() {
  const o = targets[sel];
  const n = noteOf.get(o.i);
  const head = maybe("#pi-note-head");
  if (head) head.textContent = `Note ${sel + 1} of ${targets.length} · ${o.kind} · ${clockAt(o.t)}`;
  maybe("#pi-note")?.replaceChildren(rowsTable(noteRows(o, n)));
  const facts = data!.facts.find((f) => f.note_idx === o.i) ?? {};
  maybe("#pi-facts")?.replaceChildren(rowsTable(Object.entries(facts).map(([k, v]) => [k, fmt(v)] as [string, string])));
  root.querySelectorAll<HTMLElement>("#pi-mistakes tr").forEach((tr) => tr.classList.toggle("current", Number(tr.dataset.at) === sel));
  const slider = maybe<HTMLInputElement>("#pi-seek");
  if (slider) slider.value = String(sel);
  drawModelNote();
}

function drawAll() {
  if (!data || !targets.length) return;
  drawTimeline();
  if (playing) drawPlaying(playT);
  else {
    drawPlayfield("#pi-pf", true);
    drawPlayfield("#pi-map-pf", false);
  }
  drawRisk();
  drawVersus();
  drawKeys();
  drawTiming();
  drawNotePanel();
  drawCursor();
}

/** Pick a note. While playing, playback carries on from just before it, or with `exact` from the note's own moment. */
function select(i: number, exact = false) {
  sel = Math.max(0, Math.min(targets.length - 1, i));
  resumeT = null; // a note was picked: Play starts from that note, not from where it was paused
  // `exact` is for the arrow keys: playback then stands on the picked note, so the next press moves on from it
  if (playing) playT = targets[sel].t - (exact ? 0 : preempt());
  followSelection();
  drawAll();
}

function stepMistake(direction: 1 | -1, exact = false) {
  const next = direction > 0 ? mistakes.find((m) => m > sel) : [...mistakes].reverse().find((m) => m < sel);
  if (next !== undefined) select(next, exact);
}

// ---- building the screen -------------------------------------------------------

function summary(): HTMLElement {
  const h = data!.header as Record<string, unknown>;
  const p = play!;
  const lazer = hits(p);
  const num = (k: string) => (typeof h[k] === "number" ? (h[k] as number) : null);
  const cards: [string, (Node | string)[]][] = [
    ["Mods", [modList(p).join(" ") || "None"]],
    ["BPM", [p.bpm === null ? "—" : String(Math.round(p.bpm * rate()))]],
    ["Grade", [el("span", { class: toneClass(p) }, [grade(p) || "—"])]], // grade colours as on Plays (iyc 2026-12-05)
    ["Accuracy", [el("span", { class: toneClass(p) }, [p.accuracy === null ? "—" : `${(p.accuracy * 100).toFixed(2)}%`])]],
    ["Combo", [p.max_combo === null ? "—" : `${p.max_combo}x`]],
    [
      "300 / 100 / 50 / miss",
      [el("span", { class: "h300" }, [String(lazer.great)]), " / ", el("span", { class: "h100" }, [String(lazer.ok)]), " / ", el("span", { class: "h50" }, [String(lazer.meh)]), " / ", el("span", { class: "sb-miss" }, [String(lazer.miss)])],
    ],
    ["pp", [typeof p.pp === "number" ? p.pp.toFixed(1) : "—"]],
    ["UR", [num("unstable_rate")?.toFixed(1) ?? "—"]],
    ["Average timing", [num("offset_ms") === null ? "—" : `${Math.abs(num("offset_ms")!).toFixed(1)} ms ${num("offset_ms")! > 0 ? "late" : "early"}`]],
    // Hits that were early, press distance, slider breaks, ends and ticks, wrong-note misses,
    // extra presses, notes reached and speed are no longer cards (iyc 2026-12-08)
  ];
  return el("div", { class: "pi-cards" }, cards.map(([k, v]) => el("div", { class: "pi-card" }, [el("span", { class: "pi-k" }, [k]), el("strong", {}, v)])));
}

/**
 * Mistakes by kind (iyc 2026-12-08), under the key presses where the column had room: the misses
 * counted by why they were missed, and the play's other mistakes. The totals are the
 * core's; the misses by why are a count of the core's notes.
 */
function mistakeKinds(): HTMLElement {
  const h = data!.header as Record<string, unknown>;
  const row = (label: string, n: number | string) => el("div", { class: "pi-mk-row" }, [el("span", {}, [label]), el("strong", {}, [String(n)])]);
  const why = new Map<string, number>();
  for (const n of data!.notes) {
    if (!n.reached || n.judgement !== 0) continue;
    const kind = n.miss_type ? (MISS_KINDS[n.miss_type] ?? `kind "${n.miss_type}"`) : "not known";
    why.set(kind, (why.get(kind) ?? 0) + 1);
  }
  const missRows = [...why].sort((a, b) => b[1] - a[1]).map(([k, n]) => row(k, n));
  return el("div", { class: "pi-mk" }, [
    el("h2", {}, ["Mistakes by kind"]),
    el("div", { class: "pi-mk-cols" }, [
      el("div", {}, [el("span", { class: "pi-mk-head" }, ["Misses, by why"]), ...(missRows.length ? missRows : [el("span", { class: "hint" }, ["No misses."])])]),
      el("div", {}, [
        el("span", { class: "pi-mk-head" }, ["Other mistakes"]),
        row("Slider breaks", fmt(h.slider_breaks)),
        row("Slider ends dropped", fmt(h.tails_dropped)),
        row("Slider ticks missed", fmt(h.ticks_missed)),
        row("Wrong-note misses", fmt(h.wrong_note_misses)),
        row("Extra presses", fmt(h.extra_presses)),
      ]),
    ]),
  ]);
}

function button(label: string, act: () => void, title = ""): HTMLButtonElement {
  const b = el("button", { type: "button", class: "set-button", textContent: label });
  if (title) {
    b.title = title;
    b.setAttribute("aria-label", title);
  }
  b.addEventListener("click", act);
  return b;
}

function spanInput(): HTMLElement {
  const box = el("input", { type: "number", min: "1", max: "12", value: String(span) });
  box.className = "pi-span";
  box.setAttribute("aria-label", "How many notes to show either side");
  box.addEventListener("change", () => {
    span = Math.max(1, Math.min(12, Number(box.value) || 3));
    drawAll();
  });
  return el("label", { class: "hint" }, ["Show ± ", box, " notes"]);
}

/** A coloured sample for the playfield's key. */
function sample(cls: string, text: string): HTMLElement {
  return el("span", { class: "pi-key" }, [el("i", { class: cls }), text]);
}

/** This play: what happened, note by note. */
function playView(): Node[] {
  const misses = mistakes.filter((m) => noteOf.get(targets[m].i)?.judgement === 0);
  const listed = missesOnly ? misses : mistakes;
  const pick = el("div", { class: "ci-seg" }, [
    el("button", { type: "button", textContent: `Misses (${misses.length})` }),
    el("button", { type: "button", textContent: `All mistakes (${mistakes.length})` }),
  ]);
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "Which mistakes to list");
  [...pick.children].forEach((b, i) => {
    b.setAttribute("aria-pressed", String((i === 0) === missesOnly));
    b.addEventListener("click", () => {
      if ((i === 0) === missesOnly) return;
      missesOnly = i === 0;
      build(); // the list is rebuilt; playback carries on if it was running
    });
  });
  const list = el("table", { class: "pi-table", id: "pi-mistakes" }, [
    el("tbody", {}, listed.map((m) => {
      const o = targets[m];
      const tr = el("tr", { tabIndex: 0 }, [el("td", { class: "k" }, [clockAt(o.t)]), el("td", {}, [mistakeText(noteOf.get(o.i)!)])]);
      tr.dataset.at = String(m);
      tr.addEventListener("click", () => select(m));
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter") select(m);
      });
      return tr;
    })),
  ]);
  return [
    summary(),
    playPredictionBox(play!), // predicted and played (iyc 2026-12-17)
    el("section", { class: "ci-sub" }, [
      el("div", { class: "pi-nav" }, [
        el("h2", {}, ["The whole play"]),
        el("span", { class: "pi-buttons" }, [
          labelWith(button("", () => panTimeline(-0.5), "Move earlier in the play"), "left", ""),
          labelWith(button("", () => panTimeline(0.5), "Move later in the play"), "right", ""),
          button("−", () => zoomTimeline(0.5), "Zoom out"),
          button("+", () => zoomTimeline(2), "Zoom in on the selected note"),
          button("Whole play", () => zoomTimeline(1 / TL_ZOOM_MAX), "Show the whole play again"),
          el("span", { class: "hint", id: "pi-tl-zoom" }),
        ]),
      ]),
      el("canvas", { id: "pi-tl" }),
    ]),
    el("section", { class: "ci-sub" }, [
      el("div", { class: "pi-nav" }, [
        el("strong", { id: "pi-note-head" }),
        el("span", { class: "pi-buttons" }, [
          button("← Mistake", () => stepMistake(-1)),
          button("← Note", () => select(sel - 1)),
          button("Note →", () => select(sel + 1)),
          button("Mistake →", () => stepMistake(1)),
          spanInput(),
        ]),
      ]),
      el("div", { class: "pi-grid" }, [
        el("div", { class: "pi-main" }, [
          el("canvas", { id: "pi-pf" }),
          el("div", { class: "pi-transport" }, [
            labelWith(button("", () => skip(-5), "Back 5 seconds"), "back", " 5 s"),
            Object.assign(labelWith(button("", () => (playing ? stopPlaying() : startPlaying()), "Play from the selected note, or pause (Space)"), "play", " Play"), { id: "pi-play" }),
            labelWith(button("", () => skip(5), "Forward 5 seconds"), "forward", "5 s ", true),
            el("label", { class: "hint" }, ["Speed ", speedPicker()]),
          ]),
          el("p", { class: "pi-keyline" }, [
            sample("was", "where the cursor was"),
            sample("now", "where it is at the note's exact time"),
            sample("next", "where it goes next"),
            sample("k1", "key 1 press"),
            sample("k2", "key 2 press"),
          ]),
          el("div", { class: "pi-nav" }, [
            el("strong", {}, ["Key presses against the notes"]),
            el("span", { class: "pi-buttons" }, [
              button("−", () => zoomKeys(0.5), "Zoom out"),
              button("+", () => zoomKeys(2), "Zoom in on the selected note"),
              el("span", { class: "hint", id: "pi-keys-zoom" }),
            ]),
          ]),
          el("canvas", { id: "pi-keys" }),
          mistakeKinds(),
        ]),
        el("div", { class: "pi-side" }, [
          el("h2", {}, ["What happened on this note"]),
          el("div", { id: "pi-note" }),
          el("h2", {}, ["Mistakes"]),
          pick,
          listed.length ? el("div", { class: "pi-scroll" }, [list]) : el("p", { class: "hint" }, [missesOnly ? "No misses in this play." : "No mistakes in this play."]),
          el("h2", {}, ["Timing of every hit"]),
          el("canvas", { id: "pi-hist" }),
          el("p", { class: "pi-hist-line", id: "pi-hist-line" }),
          el("h2", { class: "pi-gap" }, ["The cursor around this note"]),
          el("div", { id: "pi-cursor-rows" }),
          el("canvas", { id: "pi-cursor" }),
        ]),
      ]),
      el("p", { class: "hint" }, ["← and → on the keyboard step through notes; hold Shift to jump between mistakes. Space plays and pauses; the keys do the same while playing."]),
    ]),
  ];
}

// ---- Map analysis: the map as the model sees it ---------------------------------

const KIND_NAMES: Record<string, string> = { aim: "Aim", ssaim: "Spaced-stream aim", tap: "Tapping", stream: "Stream", read: "Reading", any: "Miss" };

/** One ruler for all misses (core 1.0.21, iyc 2026-12-09): then a note has one miss chance and no per-kind rows. */
const oneRuler = () => (model?.kinds.length ?? 0) <= 1;
// Whose level a kind of miss is read at when "my levels" is chosen: the board whose main subject it is.
const KIND_BOARD: Record<string, string> = { aim: "aim", ssaim: "spaced_streams", tap: "speed", stream: "streams", read: "reading" };

const percent = (p: number) => (p >= 0.995 ? "100%" : p >= 0.1 ? `${Math.round(p * 100)}%` : p >= 0.001 ? `${(p * 100).toFixed(1)}%` : "<0.1%");

/** Miss chance is one red: how solid it is says how likely the miss (fully solid from 30%). The game's colours are kept for timing. */
const riskColour = () => css("--band-red");
const riskSolid = (p: number) => Math.min(1, 0.14 + (p / 0.3) * 0.86);

const showMiss = () => showWhat !== "timing";
const showTiming = () => showWhat !== "miss" && !!timing?.notes;

function rgbOf(colour: string): [number, number, number] {
  const hex = colour.trim().replace("#", "");
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const v = parseInt(full, 16);
  return Number.isFinite(v) && full.length === 6 ? [(v >> 16) & 255, (v >> 8) & 255, v & 255] : [160, 160, 160];
}

/** What the model expects of timing on a note, by its place among the targets. */
function noteTiming(i: number): { spread: number; p300: number; p100: number; p50: number; miss: number; level: number } | null {
  const row = timingRow.get(targets[i].i);
  const t = timing?.notes;
  if (row === undefined || !t) return null;
  return { spread: t.spread_ms[row], p300: t.p_300[row], p100: t.p_100[row], p50: t.p_50[row], miss: t.p_miss[row], level: t.level_timing[row] };
}

/** A note's timing as a colour: the game's own result colours (blue 300, green 100, orange 50) mixed by the share of each the model expects. */
function timingColour(t: { p300: number; p100: number; p50: number }): string {
  const parts: [number, [number, number, number]][] = [[t.p300, rgbOf(css("--hit-300"))], [t.p100, rgbOf(css("--hit-100"))], [t.p50, rgbOf(css("--hit-50"))]];
  const sum = parts.reduce((a, [w]) => a + w, 0) || 1;
  const mix = [0, 1, 2].map((c) => Math.round(parts.reduce((a, [w, rgb]) => a + w * rgb[c], 0) / sum));
  return `rgb(${mix[0]}, ${mix[1]}, ${mix[2]})`;
}

/** The levels the timing is asked at: one reference level, or the player's own on every board they have one. */
function timingLevels(): number | Record<string, number> | null {
  if (levelFrom === "ref") return refLevel;
  const mine: Record<string, number> = {};
  for (const [board, b] of Object.entries(myLevels?.boards ?? {})) if (typeof b.level === "number") mine[board] = b.level;
  return Object.keys(mine).length ? mine : null;
}

/** Ask the core for the expected timing at the chosen levels (again when they change), then draw it. */
function wantTiming(soon = false) {
  const p = play;
  const levels = timingLevels();
  if (!p || !model?.entry.notes || levels === null) return;
  const target = mapOnly ? { mapHash: p.map_hash ?? "", mods: aloneMods } : { replayHash: p.replay_hash };
  const key = JSON.stringify([target, levels]);
  if (key === timingKey) return;
  timingKey = key;
  if (timingTimer !== null) window.clearTimeout(timingTimer);
  // typing in the level box asks once the typing stops, not at every digit
  timingTimer = window.setTimeout(async () => {
    timingTimer = null;
    try {
      const got = await loadMapExpected(target, levels);
      if (key !== timingKey) return;
      timing = got.timing;
      timingRow = new Map((got.timing.notes?.note_idx ?? []).map((idx, row) => [idx, row]));
      bySkill = got.bySkill?.notes ? got.bySkill : null;
      bySkillRow = new Map((bySkill?.notes?.note_idx ?? []).map((idx, row) => [idx, row]));
      timingProblem = "";
    } catch (err) {
      if (key !== timingKey) return;
      [timing, timingRow, timingProblem, bySkill, bySkillRow] = [null, new Map(), String(err), null, new Map()];
    }
    if (sub !== "map") return;
    drawRisk();
    drawVersus();
    drawModelNote();
    if (!playing) drawPlayfield("#pi-map-pf", false);
  }, soon ? 0 : 350);
}

/** The level a kind of miss is read at, in points: the player's own on that kind's board (General if they have none there), or the reference level. */
function levelFor(kind: string): number | null {
  if (levelFrom === "ref") return refLevel;
  const boards = myLevels?.boards;
  return boards?.[KIND_BOARD[kind]]?.level ?? boards?.general?.level ?? null;
}

/** A note's value in one of the model's per-note lists. */
function modelValue(i: number, field: string): number | null {
  const row = modelRow.get(targets[i].i);
  const v = row === undefined ? undefined : model?.entry.notes?.[field]?.[row];
  return typeof v === "number" ? v : null;
}

/** The chance of each kind of miss on a note at the chosen level, and of any miss at all. */
function noteChances(i: number): { kinds: Record<string, number | null>; any: number } | null {
  if (!model?.entry.notes) return null;
  const kinds: Record<string, number | null> = {};
  let none = 1;
  let known = false;
  for (const k of model.kinds) {
    const hard = modelValue(i, `hard_${k}`);
    const at = levelFor(k);
    if (hard === null || at === null) {
      kinds[k] = null;
      continue;
    }
    const p = missChance(at, hard, model);
    kinds[k] = p;
    none *= 1 - p;
    known = true;
  }
  return known ? { kinds, any: 1 - none } : null;
}

/** The strip of how likely a miss is on each note: one row per kind of miss, and one for any miss. */
function drawRisk() {
  const canvas = maybe<HTMLCanvasElement>("#pi-risk");
  if (!canvas || !model?.entry.notes || !targets.length) return;
  wantTiming(true);
  const kinds = model.kinds;
  const missRows = showMiss() ? (oneRuler() ? 1 : kinds.length + 1) : 0;
  // by skill (iyc 2026-12-10): the skills' miss rows under the Miss row, their timing rows under Timing
  const names = Object.fromEntries(model.board_list.map((b) => [b.id, b.name]));
  const skill = bySkillOn() && bySkill ? stripRows(bySkill, names, showMiss(), showTiming()) : [];
  const skillMiss = skill.filter((r) => r.group === "miss");
  const skillTiming = skill.filter((r) => r.group === "timing");
  const timingAt = missRows + skillMiss.length; // the Timing row's place
  const rows = [
    ...(showMiss() ? (oneRuler() ? ["Miss"] : [...kinds.map((k) => KIND_NAMES[k] ?? k), "Any miss"]) : []),
    ...skillMiss.map((r) => r.name),
    ...(showTiming() ? ["Timing"] : []),
    ...skillTiming.map((r) => r.name),
  ];
  const indented = new Set([...skillMiss.map((_, i) => missRows + i), ...skillTiming.map((_, i) => timingAt + (showTiming() ? 1 : 0) + i)]);
  const rh = 20;
  const lw = 132;
  const { g, W } = fit(canvas, rows.length * rh + 20);
  const [t0, t1] = playSpan();
  const X = (t: number) => lw + ((t - t0) / (t1 - t0)) * (W - lw - 4);
  const cell = Math.max(1.5, Math.min(12, (W - lw) / targets.length));
  g.textBaseline = "middle";
  rows.forEach((name, r) => {
    g.fillStyle = css("--muted");
    g.font = indented.has(r) ? "11px sans-serif" : "12px sans-serif";
    g.fillText(name, indented.has(r) ? 14 : 4, r * rh + rh / 2);
    g.fillStyle = css("--hover");
    g.fillRect(lw, r * rh + 2, W - lw - 4, rh - 4);
  });
  let expected = 0;
  targets.forEach((o, i) => {
    const c = noteChances(i);
    if (!c) return;
    expected += c.any;
    if (!showMiss()) return;
    const x = X(o.t);
    (oneRuler() ? [c.any] : [...kinds.map((k) => c.kinds[k]), c.any]).forEach((p, r) => {
      if (p === null || p < 0.003) return;
      g.globalAlpha = riskSolid(p); // one red, fully solid from a 30% chance up
      g.fillStyle = riskColour();
      g.fillRect(x - cell / 2, r * rh + 3, cell, rh - 6);
    });
  });
  if (showTiming()) {
    // the Timing row: each note in the game's result colours, mixed by the share of 300s, 100s and 50s expected
    targets.forEach((o, i) => {
      const t = noteTiming(i);
      if (!t) return;
      g.globalAlpha = t.miss > 0.5 ? 0.3 : 1; // dimmed where a miss is the likely result
      g.fillStyle = timingColour(t);
      g.fillRect(X(o.t) - cell / 2, timingAt * rh + 3, cell, rh - 6);
    });
  }
  // the rows by skill: how solid says how much (misses in the miss red, timing marks in the 50 orange);
  // a row that reads below zero on a note (the leftover on a fast note, a play's earlier misses) in blue
  const skillAt = (rowsOf: typeof skill, first: number) =>
    rowsOf.forEach((row, k) => {
      targets.forEach((o) => {
        const at = bySkillRow.get(o.i);
        const v = at === undefined ? null : row.at(at);
        if (v === null || Math.abs(v) < 0.003) return;
        g.globalAlpha = riskSolid(Math.abs(v));
        g.fillStyle = v < 0 ? css("--hit-300") : row.group === "miss" ? riskColour() : css("--hit-50");
        g.fillRect(X(o.t) - cell / 2, (first + k) * rh + 3, cell, rh - 6);
      });
    });
  skillAt(skillMiss, missRows);
  skillAt(skillTiming, timingAt + (showTiming() ? 1 : 0));
  g.globalAlpha = 1;
  const sx = X(targets[sel].t);
  g.strokeStyle = css("--pi-selected");
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(sx, 0);
  g.lineTo(sx, rows.length * rh);
  g.stroke();
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "top";
  const real = (t1 - t0) / rate();
  const step = real > 240_000 ? 60_000 : real > 90_000 ? 30_000 : 15_000;
  for (let s = Math.ceil(t0 / rate() / step) * step; s * rate() <= t1; s += step) {
    if (s >= 0) g.fillText(`${Math.floor(s / 60000)}:${pad(Math.floor(s / 1000) % 60)}`, X(s * rate()), rows.length * rh + 4);
  }
  canvas.onclick = (e) => {
    const b = canvas.getBoundingClientRect();
    const t = t0 + ((((e.clientX - b.left) / b.width) * W - lw) / (W - lw - 4)) * (t1 - t0);
    let best = 0;
    targets.forEach((o, i) => {
      if (Math.abs(o.t - t) < Math.abs(targets[best].t - t)) best = i;
    });
    select(best);
  };
  // with the pointer: the note under it, its number and time, and its chances
  setProbe(canvas, (x) => {
    if (x < lw || x > W - 4) return null;
    const i = nearestNote(t0 + ((x - lw) / (W - lw - 4)) * (t1 - t0));
    const c = noteChances(i);
    const said = c && oneRuler() ? [`Miss ${percent(c.any)}`] : c ? [`Any miss ${percent(c.any)}`, ...kinds.flatMap((k) => { const p = c.kinds[k]; return typeof p === "number" && p >= 0.003 ? [`${KIND_NAMES[k] ?? k} ${percent(p)}`] : []; })] : ["no chances for this note"];
    const tm = timing?.notes ? noteTiming(i) : null;
    if (tm) said.push(`Timing spread ${tm.spread.toFixed(1)} ms`, `300 ${percent(tm.p300)} · 100 ${percent(tm.p100)} · 50 ${percent(tm.p50)}`);
    const at = bySkillRow.get(targets[i].i);
    if (skill.length && at !== undefined)
      for (const row of skill) {
        const v = row.at(at);
        if (v !== null && Math.abs(v) >= 0.0005) said.push(`${row.name}: ${v.toFixed(3)} ${row.group === "miss" ? "misses" : "timing marks"}`);
      }
    return { x: X(targets[i].t), top: 0, bottom: rows.length * rh, title: `Note ${i + 1} of ${targets.length} · ${clockAt(targets[i].t)}`, rows: said.map((text) => ({ text })) };
  });
  const sum = maybe("#pi-risk-sum");
  const where = levelFrom === "ref" ? `a level of ${refLevel} points` : "your levels";
  const tmap = timing?.map;
  const few = (v: number) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  if (sum)
    sum.textContent = tmap
      ? `Expected over the map at ${where}: about ${few(tmap.expected_misses)} misses, ${few(tmap.expected_100s)} 100s and ${few(tmap.expected_50s)} 50s, ${(tmap.expected_accuracy * 100).toFixed(2)}% accuracy and an unstable rate of ${Math.round(tmap.expected_unstable_rate)}.`
      : `About ${few(expected)} misses expected over the map at ${where}.${timingProblem ? ` The expected timing could not be worked out: ${timingProblem}` : ""}`;
}

/** The selected note as the model sees it: how hard, and how likely a miss. */
function drawModelNote() {
  const box = maybe("#pi-model-note");
  if (!box) return;
  if (!model?.entry.notes) {
    box.replaceChildren();
    return;
  }
  const m = model;
  const c = noteChances(sel);
  const rows: [string, string][] = [];
  for (const k of m.kinds) {
    const hard = modelValue(sel, `hard_${k}`);
    if (hard === null) continue;
    const at = levelFor(k);
    const p = c?.kinds[k];
    rows.push([
      oneRuler() ? "Miss" : `${KIND_NAMES[k] ?? k} miss`,
      `${typeof p === "number" ? percent(p) : "—"}${at === null ? "" : ` at ${Math.round(at)} points`} · even odds at ${Math.round(toPoints(hard, m))}`,
    ]);
  }
  if (c && !oneRuler()) rows.push(["Any miss", percent(c.any)]);
  // by skill: each skill's numbers for this note, with how each is made (the core's weight and chance)
  const skillAt = bySkillRow.get(targets[sel].i);
  if (bySkillOn() && bySkill && skillAt !== undefined) rows.push(...skillNoteRows(bySkill, Object.fromEntries(m.board_list.map((b) => [b.id, b.name])), skillAt));
  const tm = noteTiming(sel);
  if (tm) rows.push(["Timing expected", `spread ${tm.spread.toFixed(1)} ms · 300 ${percent(tm.p300)} · 100 ${percent(tm.p100)} · 50 ${percent(tm.p50)} · read at ${Math.round(tm.level)} points`]);
  const reading = modelValue(sel, "timing_reading");
  if (reading !== null) rows.push(["Timing", `even odds at ${Math.round(toPoints(reading, m))} points`]);
  const bpm = modelValue(sel, "speed_bpm_held");
  if (bpm !== null) rows.push(["Tap rate held", `${Math.round(bpm)} BPM`]);
  if (modelValue(sel, "st_member")) rows.push(["Stream", "part of a stream"]);
  const claims = m.board_list
    .map((b) => [b.name, modelValue(sel, `claim_miss_${b.id}`)] as [string, number | null])
    .filter(([, v]) => v !== null && v >= 0.05)
    .sort((a, b) => (b[1] as number) - (a[1] as number))
    .map(([name, v]) => `${name} ${Math.round((v as number) * 100)}%`);
  if (claims.length) rows.push(["Whose note it is", claims.join(" · ")]);
  box.replaceChildren(rowsTable(rows));
  // every field of the note, as the model gives it
  const row = modelRow.get(targets[sel].i);
  const all = row === undefined ? [] : Object.entries(m.entry.notes!).map(([k, list]) => [k, fmt(list[row])] as [string, string]);
  maybe("#pi-model-all")?.replaceChildren(rowsTable(all));
}

/** Load the model's view of the open play's map, and the player's levels, then show them. */
async function loadModel() {
  const p = play;
  if (!p || model || modelProblem) return;
  const run = loading;
  try {
    const player = currentPlayer();
    const [m, l] = await Promise.all([mapOnly ? loadMapModelAlone(p.map_hash ?? "", aloneMods) : loadMapModel(p.replay_hash), myLevels || !player ? Promise.resolve(myLevels) : loadLevels(player).catch(() => null)]);
    if (run !== loading || play !== p) return;
    model = m;
    myLevels = l;
    modelRow = new Map((m.entry.notes?.note_idx ?? []).map((idx, row) => [idx as number, row]));
    if (!myLevels || !Object.values(myLevels.boards).some((b) => b.level !== null)) levelFrom = "ref"; // no levels of one's own yet
  } catch (err) {
    if (run !== loading || play !== p) return;
    modelProblem = String(err);
  }
  if (sub === "map") build();
}

/** The map's level on each board, as cards. */
function mapLevels(m: MapModel): HTMLElement {
  return el("div", { class: "pi-cards" }, m.board_list.map((b) => {
    const level = m.entry.map_level?.[b.id];
    const counts = m.entry.counts?.[b.id];
    const body: (Node | string)[] = [typeof level === "number" && counts ? String(Math.round(level)) : "—"];
    const card = el("div", { class: "pi-card" }, [el("span", { class: "pi-k" }, [b.name]), el("strong", {}, body)]);
    if (!counts) card.title = "This board has too little on this map to count a play";
    else if (m.entry.map_level_low_confidence?.[b.id]) card.append(el("span", { class: "sb-tag" }, ["low confidence"]));
    return card;
  }));
}

/** What Map analysis shows on the strip and the notes: the chance of a miss, the timing expected, or both. */
function showPicker(): HTMLElement {
  const seg = el("div", { class: "ci-seg" }, [el("button", { type: "button", textContent: "Misses" }), el("button", { type: "button", textContent: "Timing" }), el("button", { type: "button", textContent: "Both" })]);
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "What the strip and the notes show");
  (["miss", "timing", "both"] as const).forEach((v, i) => {
    const b = seg.children[i] as HTMLButtonElement;
    b.setAttribute("aria-pressed", String(showWhat === v));
    b.addEventListener("click", () => {
      showWhat = v;
      build();
    });
  });
  return seg;
}

/** With a play: its real hit errors drawn over the spread the model expects on each note. */
function drawVersus() {
  const canvas = maybe<HTMLCanvasElement>("#pi-versus");
  if (!canvas || !targets.length) return;
  const lw = 132;
  const h = 120;
  const { g, W } = fit(canvas, h + 20);
  const sum = maybe("#pi-versus-sum");
  if (!timing?.notes) {
    g.fillStyle = css("--muted");
    g.font = "12px sans-serif";
    g.textBaseline = "middle";
    g.fillText(timingProblem ? "The expected timing could not be worked out" : "Working out the expected timing…", lw, h / 2);
    if (sum) sum.textContent = "";
    return setProbe(canvas, null);
  }
  const [t0, t1] = playSpan();
  const X = (t: number) => lw + ((t - t0) / (t1 - t0)) * (W - lw - 4);
  const cell = Math.max(1.5, Math.min(12, (W - lw) / targets.length));
  const rows = targets.map((o, i) => ({ o, tm: noteTiming(i), n: noteOf.get(o.i) }));
  const errs = rows.flatMap((r) => (r.n?.reached && r.n.judgement !== 0 && typeof r.n.hit_err_ms === "number" ? [Math.abs(r.n.hit_err_ms)] : []));
  const spreads = rows.flatMap((r) => (r.tm ? [r.tm.spread] : [])).sort((a, b) => a - b);
  const typical = spreads[Math.floor(spreads.length * 0.9)] ?? 20;
  const top = Math.max(30, Math.min(100, Math.max(typical * 2.4, [...errs].sort((a, b) => a - b)[Math.floor(errs.length * 0.98)] ?? 0)));
  const Y = (ms: number) => h / 2 - (Math.max(-top, Math.min(top, ms)) / top) * (h / 2 - 2);
  g.fillStyle = css("--hover");
  g.fillRect(lw, 0, W - lw - 4, h);
  g.font = "11px ui-monospace, monospace";
  g.fillStyle = css("--muted");
  g.textBaseline = "middle";
  g.fillText(`late +${Math.round(top)} ms`, 4, 8);
  g.fillText("on time", 4, h / 2);
  g.fillText(`early -${Math.round(top)} ms`, 4, h - 8);
  // the expected spread on each note: once (darker) and twice (lighter)
  g.fillStyle = css("--text");
  for (const { o, tm } of rows) {
    if (!tm) continue;
    for (const [k, a] of [[2, 0.07], [1, 0.12]] as const) {
      g.globalAlpha = a;
      g.fillRect(X(o.t) - cell / 2, Y(k * tm.spread), cell + 0.5, Y(-k * tm.spread) - Y(k * tm.spread));
    }
  }
  g.globalAlpha = 1;
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(lw, h / 2);
  g.lineTo(W - 4, h / 2);
  g.stroke();
  // the hits themselves
  let [hits, wide] = [0, 0];
  for (const { o, tm, n } of rows) {
    if (!n?.reached || n.judgement === 0 || typeof n.hit_err_ms !== "number") continue;
    hits++;
    const out = !!tm && Math.abs(n.hit_err_ms) > 2 * tm.spread;
    if (out) wide++;
    g.globalAlpha = out ? 1 : 0.75;
    g.fillStyle = judgeColour(n.judgement);
    g.beginPath();
    g.arc(X(o.t), Y(n.hit_err_ms), out ? 2.6 : 1.8, 0, 7);
    g.fill();
  }
  g.globalAlpha = 1;
  const sx = X(targets[sel].t);
  g.strokeStyle = css("--pi-selected");
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(sx, 0);
  g.lineTo(sx, h);
  g.stroke();
  canvas.onclick = (e) => {
    const b = canvas.getBoundingClientRect();
    select(nearestNote(t0 + ((((e.clientX - b.left) / b.width) * W - lw) / (W - lw - 4)) * (t1 - t0)));
  };
  setProbe(canvas, (x) => {
    if (x < lw || x > W - 4) return null;
    const i = nearestNote(t0 + ((x - lw) / (W - lw - 4)) * (t1 - t0));
    const [tm, n] = [noteTiming(i), noteOf.get(targets[i].i)];
    const said = [
      n?.reached ? (n.judgement === 0 ? "You: miss" : `You: ${n.judgement}${typeof n.hit_err_ms === "number" ? `, ${Math.abs(n.hit_err_ms).toFixed(0)} ms ${n.hit_err_ms < 0 ? "early" : "late"}` : ""}`) : "You: not reached",
      ...(tm ? [`Expected spread ${tm.spread.toFixed(1)} ms`, `300 ${percent(tm.p300)} · 100 ${percent(tm.p100)} · 50 ${percent(tm.p50)}`] : []),
    ];
    return { x: X(targets[i].t), top: 0, bottom: h, title: `Note ${i + 1} of ${targets.length} · ${clockAt(targets[i].t)}`, rows: said.map((text) => ({ text })) };
  });
  const ur = (data?.header as Record<string, unknown> | undefined)?.unstable_rate;
  const expectedUr = timing.map?.expected_unstable_rate;
  if (sum)
    sum.textContent =
      `${wide} of your ${hits} hits (${hits ? ((wide / hits) * 100).toFixed(1) : "0"}%) fell outside twice the expected spread.` +
      (typeof ur === "number" && typeof expectedUr === "number" ? ` Your unstable rate on this play was ${ur.toFixed(1)}; the model expected about ${Math.round(expectedUr)} at ${levelFrom === "ref" ? `a level of ${refLevel} points` : "your levels"}.` : "");
}

/** The choice of whose level the miss chances are read at. */
function levelPicker(): HTMLElement {
  const seg = el("div", { class: "ci-seg" }, [el("button", { type: "button", textContent: "My levels" }), el("button", { type: "button", textContent: "A reference level" })]);
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Whose level the miss chances are read at");
  const mine = !!myLevels && Object.values(myLevels.boards).some((b) => b.level !== null);
  (["mine", "ref"] as const).forEach((v, i) => {
    const b = seg.children[i] as HTMLButtonElement;
    b.setAttribute("aria-pressed", String(levelFrom === v));
    if (v === "mine" && !mine) {
      b.disabled = true;
      b.title = "You have no levels yet";
    }
    b.addEventListener("click", () => {
      levelFrom = v;
      wantTiming(true);
      build();
    });
  });
  const box = el("input", { type: "number", min: "0", max: "2300", step: "10", value: String(refLevel) });
  box.className = "pi-level";
  box.setAttribute("aria-label", "Reference level in points");
  box.disabled = levelFrom !== "ref";
  box.addEventListener("input", () => {
    const v = Number(box.value);
    if (!Number.isFinite(v) || box.value === "") return;
    refLevel = Math.max(0, Math.min(2300, v));
    wantTiming();
    drawRisk();
    drawModelNote();
    if (!playing) drawPlayfield("#pi-map-pf", false);
  });
  return el("div", { class: "pi-nav" }, [seg, el("label", { class: "hint" }, ["Level ", box, " points"])]);
}

/** The model's section of Map analysis. */
function modelSection(): HTMLElement {
  if (modelProblem) return el("section", { class: "ci-sub" }, [el("h2", {}, ["The map as the model sees it"]), el("p", { class: "empty" }, [`Not available: ${modelProblem}`])]);
  if (!model) return el("section", { class: "ci-sub" }, [el("h2", {}, ["The map as the model sees it"]), el("p", { class: "empty" }, ["Working the map out… (up to a few seconds)"])]);
  const m = model;
  if (!m.entry.scored || !m.entry.notes) {
    const why = (m.entry.reasons ?? []).join(", ") || "no reason given";
    return el("section", { class: "ci-sub" }, [el("h2", {}, ["The map as the model sees it"]), el("p", { class: "empty" }, [`The model can't score this map (${why}).`])]);
  }
  const mine = levelFrom === "mine" && myLevels;
  const levelsLine = !mine
    ? ""
    : oneRuler()
      ? `General ${levelFor(m.kinds[0] ?? "any") === null ? "—" : Math.round(levelFor(m.kinds[0] ?? "any")!)}` // one ruler: no board of its own, so General
      : m.kinds.map((k) => `${KIND_NAMES[k] ?? k} ${levelFor(k) === null ? "—" : Math.round(levelFor(k)!)}`).join(" · ");
  return el("section", { class: "ci-sub" }, [
    el("h2", {}, ["The map's level on each board"]),
    mapLevels(m),
    el("h2", {}, ["What the model expects on each note"]),
    el("div", { class: "pi-nav" }, [levelPicker(), showPicker(), bySkillSwitch(() => build())]),
    ...(levelsLine ? [el("p", { class: "hint" }, [oneRuler() ? `Read at your level: ${levelsLine}.` : `Read at your levels: ${levelsLine}. Each kind of miss is read at your level on the board it mainly belongs to.`])] : []),
    el("canvas", { id: "pi-risk" }),
    el("p", { class: "hint", id: "pi-risk-sum" }),
    ...(bySkillOn() ? [el("p", { class: "hint" }, [ADDING_UP])] : []),
    ...(mapOnly
      ? []
      : [
          el("h2", {}, ["Your timing on this play against what was expected"]),
          el("canvas", { id: "pi-versus" }),
          el("p", { class: "hint", id: "pi-versus-sum" }),
        ]),
  ]);
}

/** Map analysis: the map itself, and every play of it. */
function mapView(): Node[] {
  const p = play!;
  const same = allPlays().filter((x) => x.map_hash && x.map_hash === p.map_hash);
  if (!mapOnly && !same.some((x) => x.replay_hash === p.replay_hash)) same.unshift(p);
  const rows = same.map((x) => {
    const st = storedStats(x);
    const tr = el("tr", { tabIndex: 0, class: x.replay_hash === p.replay_hash ? "current" : "" }, [
      el("td", {}, [new Date(x.date * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })]),
      el("td", {}, [modList(x).join(" ")]),
      el("td", { class: toneClass(x) }, [grade(x)]),
      el("td", { class: `n ${toneClass(x)}` }, [x.accuracy === null ? "" : `${(x.accuracy * 100).toFixed(2)}%`]),
      el("td", { class: "n" }, [el("span", { class: hits(x).miss ? "sb-miss" : "" }, [String(hits(x).miss)])]),
      el("td", { class: "n" }, [ppText(x)]),
      el("td", { class: "n" }, [typeof st?.unstable_rate === "number" ? st.unstable_rate.toFixed(1) : ""]),
    ]);
    const open = () => inspect(x); // opens on This play, for the play that was clicked
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open();
    });
    return tr;
  });
  const seek = el("input", { type: "range", id: "pi-seek", min: "0", max: String(targets.length - 1), value: String(sel) });
  seek.setAttribute("aria-label", "Move along the map");
  seek.addEventListener("input", () => select(Number(seek.value)));
  return [
    el("div", { class: "pi-grid" }, [
      el("div", { class: "pi-main" }, [
        modelSection(),
        el("section", { class: "ci-sub" }, [
          el("div", { class: "pi-nav" }, [
            el("strong", { id: "pi-note-head" }),
            el("span", { class: "pi-buttons" }, [button("← Note", () => select(sel - 1)), button("Note →", () => select(sel + 1)), spanInput()]),
          ]),
          seek,
          el("div", {}, [el("canvas", { id: "pi-map-pf" })]), // its own box, so the playfield is sized to the room inside the section
          el("div", { class: "pi-transport" }, [
            labelWith(button("", () => skip(-5), "Back 5 seconds"), "back", " 5 s"),
            Object.assign(labelWith(button("", () => (playing ? stopPlaying() : startPlaying()), "Play the map from the selected note, or pause (Space)"), "play", " Play"), { id: "pi-play" }),
            labelWith(button("", () => skip(5), "Forward 5 seconds"), "forward", "5 s ", true),
            el("label", { class: "hint" }, ["Speed ", speedPicker()]),
          ]),
          el("h2", {}, ["This note, as the model sees it"]),
          el("div", { id: "pi-model-note" }),
          el("details", {}, [el("summary", { class: "hint" }, ["Every number the model has for this note (raw)"]), el("div", { id: "pi-model-all" })]),
          el("details", {}, [el("summary", { class: "hint" }, ["Every measured value of this note"]), el("div", { id: "pi-facts" })]),
        ]),
      ]),
      el("div", { class: "pi-side" }, [
        mapPredictionBox(p, mapOnly ? aloneMods : null), // the next play's prediction (iyc 2026-12-17)
        similarBox(p.map_hash, openSimilar), // the maps most like this one (iyc 2026-12-17)
        el("section", { class: "ci-sub" }, [
          el("h2", {}, [`Your plays of this map (${same.length})`]),
          el("div", { class: "pi-scroll tall" }, [
            el("table", { class: "pi-table pi-plays" }, [
              el("thead", {}, [el("tr", {}, ["Date", "Mods", "Grade", "Acc", "Miss", "pp", "UR"].map((h) => el("th", {}, [h])))]),
              el("tbody", {}, rows),
            ]),
          ]),
          el("p", { class: "hint" }, [same.length ? "Every mod combination of this map is listed. Click a play to open it." : "You have no play of this map yet."]),
        ]),
      ]),
    ]),
  ];
}

function build() {
  const p = play!;
  const when = new Date(p.date * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
  const mods = modList(p).join(" ");
  const tabs = el("div", { class: "ci-seg" }, [el("button", { type: "button", textContent: "This play" }), el("button", { type: "button", textContent: "Map analysis" })]);
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "What the inspector shows");
  (["play", "map"] as const).forEach((v, i) => {
    const b = tabs.children[i] as HTMLButtonElement;
    b.setAttribute("aria-pressed", String(sub === v));
    if (v === "play" && mapOnly) {
      b.disabled = true;
      b.title = "This map was opened without a play, so there is no play to show";
    }
    b.addEventListener("click", () => {
      stopPlaying(); // playback belongs to the view it was started in
      sub = v;
      build();
    });
  });
  const head = el("div", { class: "pi-head" }, [
    el("div", { class: "sb-head" }, [el("h1", {}, ["Play inspector"]), tabs]),
    el("p", { class: "pi-title" }, [el("strong", {}, [mapName(p)]), mapOnly ? " · the map alone, no play · " : ` · ${when} · `, el("strong", { class: "pi-mods" }, [mods ? `Mods: ${mods}` : "No mods"]), ...[mapOnly ? osuButton(p.beatmap_id) : null].filter((b): b is HTMLButtonElement => !!b)]),
  ]);
  if (!data!.header.judged || !targets.length) {
    const why = (data!.header.reasons ?? []).join(", ") || "no reason given";
    root.replaceChildren(head, el("p", { class: "empty" }, [`This play can't be judged note by note (${why}).${data!.header.error ? ` ${data!.header.error}` : ""}`]));
    return;
  }
  if (sub === "map") void loadModel(); // shows itself when it arrives
  root.replaceChildren(head, ...(sub === "play" ? playView() : mapView()));
  showPlayButton(); // playback may be running while the screen is rebuilt
  drawAll();
}

/** A similar map, opened in Map analysis (its name as the library gives it: "Artist - Title [Difficulty]"). */
function openSimilar(m: AlikeMap) {
  const parts = (m.name ?? "").match(/^(.*) - (.*) \[(.*)\]$/);
  void inspectMap({ map_hash: m.map_hash, beatmap_id: m.beatmap_id, artist: parts?.[1] ?? null, title: parts?.[2] ?? m.name ?? null, difficulty_name: parts?.[3] ?? null, bpm: null, length_ms: null, status: null }, "");
}

/** Open a play in the inspector. From the Plays tab it opens on "This play". */
/** The play that is open, if any. */
export function inspectedPlay(): Play | null {
  return play;
}

/**
 * Open a map with no play, on Map analysis (from the trainer). `mods` is ""
 * or text like "HDDT". If the player has a play of the map under exactly
 * these mods, the latest such play is opened on Map analysis instead.
 */
export function inspectMap(map: { map_hash: string; beatmap_id: number | null; artist: string | null; title: string | null; difficulty_name: string | null; bpm: number | null; length_ms: number | null; status: number | null }, mods: string) {
  const wanted = (mods.match(/.{2}/g) ?? []).sort().join("");
  const played = allPlays().filter((x) => x.map_hash === map.map_hash && modList(x).map((m) => m.slice(0, 2)).sort().join("") === wanted && !modList(x).some((m) => m.length > 2));
  if (played.length) {
    sub = "map";
    return inspect(played.sort((a, b) => b.date - a.date)[0], true);
  }
  const alone: Play = {
    replay_hash: "", user_id: 0, online_id: null, date: Date.now() / 1000, rank: null, accuracy: null, max_combo: null,
    mods: JSON.stringify((mods.match(/.{2}/g) ?? []).map((acronym) => ({ acronym }))), statistics: null, off_boards: null, in_lazer: true, archived: 0,
    map_hash: map.map_hash, beatmap_id: map.beatmap_id, artist: map.artist, title: map.title, difficulty_name: map.difficulty_name, bpm: map.bpm, length_ms: map.length_ms,
    ar: null, cs: null, od: null, map_archived: null, map_status: map.status, stats: null, scored: null, pp: null, pp_why: null, map_level: null, map_level_low_confidence: null,
  };
  return inspect(alone, false, mods);
}

export async function inspect(p: Play, keepView = false, alone: string | null = null) {
  recordPlace();
  stopPlaying();
  if (p.replay_hash !== traceFor) [trace, traceFor, traceProblem] = [null, "", ""]; // the last play's trace is let go
  mapOnly = alone !== null;
  aloneMods = alone ?? "";
  if (!keepView) sub = "play";
  if (mapOnly) sub = "map";
  const run = ++loading;
  play = p;
  data = null;
  [model, modelProblem, modelRow] = [null, "", new Map()];
  [timing, timingRow, timingKey, timingProblem] = [null, new Map(), "", ""];
  root.replaceChildren(el("h1", {}, ["Play inspector"]), el("p", { class: "empty" }, [`Reading ${mapName(p)}…`]));
  try {
    const got = mapOnly ? await inspectMapAlone(p.map_hash ?? "", aloneMods) : await inspectPlay(p.replay_hash);
    if (run !== loading) return; // another play was opened meanwhile
    data = got;
    targets = got.objects.filter((o) => o.kind === "circle" || o.kind === "slider");
    noteOf = new Map(got.notes.map((n) => [n.note_idx, n]));
    mistakes = targets.map((o, i) => (isMistake(noteOf.get(o.i)) ? i : -1)).filter((i) => i >= 0);
    sel = mistakes[0] ?? 0;
    [tlZoom, tlStart, keyZoom] = [1, 0, 1]; // a newly opened play starts unzoomed
    resumeT = null;
    showPlayButton();
    build();
  } catch (err) {
    if (run !== loading) return;
    root.replaceChildren(el("h1", {}, ["Play inspector"]), el("p", { class: "empty" }, [`This play can't be opened: ${err}`]));
  }
}

export function initInspector(panel: HTMLElement) {
  root = panel;
  root.replaceChildren(el("h1", {}, ["Play inspector"]), el("p", { class: "empty" }, ["Click a play in Plays to open it here."]));
  window.addEventListener("resize", () => {
    if (!root.hidden) drawAll();
  });
  document.addEventListener("oops:text-size", () => {
    if (!root.hidden) drawAll();
  });
  // levels move with new plays: read them again, quietly, if Map analysis has used them
  const again = () => {
    const player = currentPlayer();
    if (!myLevels || !player) return void (myLevels = null);
    loadLevels(player)
      .then((l) => {
        myLevels = l;
      })
      .catch(() => {});
  };
  document.addEventListener("oops:plays-updated", again);
  document.addEventListener("oops:player-changed", () => {
    myLevels = null;
  });
  document.addEventListener("oops:tab-shown", () => {
    if (root.hidden) stopPlaying(); // leaving the tab pauses playback
    if (!root.hidden) drawAll();
  });
  // Space plays and pauses even when a button was just clicked: without this,
  // the button that has the focus would be pressed again when Space is let go.
  window.addEventListener("keyup", (e) => {
    if (root.hidden || !data || e.key !== " ") return;
    if ((e.target as HTMLElement | null)?.tagName === "BUTTON") e.preventDefault();
  });
  window.addEventListener("keydown", (e) => {
    if (root.hidden || !data || e.ctrlKey || e.altKey || e.metaKey) return;
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === " ") {
      e.preventDefault();
      if (playing) stopPlaying();
      else startPlaying();
      return;
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    // the arrow keys only ever move one note (with Shift, one mistake), playing or not; the 5 s buttons are for the mouse
    e.preventDefault();
    const dir = e.key === "ArrowRight" ? 1 : -1;
    if (e.shiftKey) stepMistake(dir, true);
    else select(sel + dir, true);
  });
}
