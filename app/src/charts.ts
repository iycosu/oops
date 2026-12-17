// Small chart drawings for the skill pages. Each fills the canvas it is given.
import { css, fit } from "./draw";

export interface TimeSeries {
  name: string;
  colour: string;
  /** seconds, value */
  points: { t: number; v: number }[];
  /** draw a smoothed line through the points (for one point per session); otherwise the points are joined as they are */
  smooth?: boolean;
}

const short = (v: number) => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString("en-US") : Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2));
const dayText = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// ---- reading a graph with the pointer ---------------------------------------------
//
// Moving the pointer across a graph shows an upright line and the graph's values
// there. It stands in for a grid and finer scales. Each drawing says how to read
// itself by setting a probe; a drawing with nothing to read clears it.

/** What a graph says at one place across it. All positions are in the canvas's own units. */
export interface Reading {
  /** where the upright goes */
  x: number;
  top: number;
  bottom: number;
  /** what the place is: a day, a BPM, a step's name */
  title: string;
  rows: { colour?: string; text: string }[];
}

export type Probe = (x: number) => Reading | null;

const probes = new WeakMap<HTMLCanvasElement, Probe>();
const tips = new WeakMap<HTMLCanvasElement, { line: HTMLElement; tip: HTMLElement }>();

function hideReading(canvas: HTMLCanvasElement) {
  const t = tips.get(canvas);
  if (t) t.line.hidden = t.tip.hidden = true;
}

/** Say how a canvas is read with the pointer (null: it has nothing to read). */
export function setProbe(canvas: HTMLCanvasElement, probe: Probe | null) {
  if (!probe) {
    probes.delete(canvas);
    return hideReading(canvas);
  }
  const first = !probes.has(canvas) && !tips.has(canvas);
  probes.set(canvas, probe);
  if (!first) return;
  canvas.addEventListener("mouseleave", () => hideReading(canvas));
  canvas.addEventListener("mousemove", (e) => {
    const read = probes.get(canvas);
    const parent = canvas.parentElement;
    if (!read || !parent) return;
    const r = canvas.getBoundingClientRect();
    const k = r.width ? canvas.clientWidth / r.width : 1; // the text-size setting scales the page
    const at = read((e.clientX - r.left) * k);
    if (!at || !at.rows.length) return hideReading(canvas);
    let t = tips.get(canvas);
    if (!t || !t.line.isConnected) {
      if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
      t = { line: document.createElement("div"), tip: document.createElement("div") };
      t.line.className = "gr-line";
      t.tip.className = "gr-tip";
      parent.append(t.line, t.tip);
      tips.set(canvas, t);
    }
    t.line.hidden = t.tip.hidden = false;
    const [ox, oy] = [canvas.offsetLeft, canvas.offsetTop];
    Object.assign(t.line.style, { left: `${ox + at.x}px`, top: `${oy + at.top}px`, height: `${at.bottom - at.top}px` });
    const title = document.createElement("strong");
    title.textContent = at.title;
    t.tip.replaceChildren(
      title,
      ...at.rows.map((row) => {
        const line = document.createElement("span");
        if (row.colour) {
          const dot = document.createElement("i");
          dot.style.background = row.colour;
          line.append(dot);
        }
        line.append(row.text);
        return line;
      }),
    );
    // beside the upright, on whichever side has the room, and off the pointer
    const leftSide = at.x > canvas.clientWidth / 2;
    Object.assign(t.tip.style, {
      top: `${oy + at.top + 6}px`,
      left: leftSide ? "" : `${ox + at.x + 10}px`,
      right: leftSide ? `${parent.clientWidth - (ox + at.x) + 10}px` : "",
    });
  });
}

/** The value of a line made of points at `x`, joined straight; null outside the line. */
function along(points: { x: number; v: number }[], x: number): number | null {
  if (!points.length || x < points[0].x || x > points[points.length - 1].x) return null;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    if (x <= b.x) return b.x === a.x ? b.v : a.v + ((x - a.x) / (b.x - a.x)) * (b.v - a.v);
  }
  return points[points.length - 1].v;
}

const fullDay = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function frame(canvas: HTMLCanvasElement, height: number) {
  const { g, W, H } = fit(canvas, height);
  const box = { left: 52, right: 10, top: 10, bottom: 22 };
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.strokeRect(box.left, box.top, W - box.left - box.right, H - box.top - box.bottom);
  return { g, W, H, box };
}

function nothing(canvas: HTMLCanvasElement, height: number, text: string) {
  setProbe(canvas, null);
  const { g, W, H } = fit(canvas, height);
  g.fillStyle = css("--muted");
  g.font = "13px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(text, W / 2, H / 2);
}

/** Where a drawn point is on the canvas (in the page's pixels), and its time. */
export interface Spot {
  x: number;
  y: number;
  t: number;
}

/**
 * Values over time. The time axis runs from `from` to `to` whatever the data
 * covers. Gives back where each point of the smoothed series (one per
 * session) was drawn, so a click can find the session.
 */
export function drawTime(canvas: HTMLCanvasElement, height: number, series: TimeSeries[], from: number, to: number, fmt: (v: number) => string = short): Spot[] {
  const spots: Spot[] = [];
  const all = series.flatMap((s) => s.points);
  if (!all.length) {
    nothing(canvas, height, "Nothing to show in this time range");
    return spots;
  }
  const { g, W, H, box } = frame(canvas, height);
  let lo = Math.min(...all.map((p) => p.v));
  let hi = Math.max(...all.map((p) => p.v));
  if (hi === lo) [lo, hi] = [lo - 1, hi + 1];
  const pad = (hi - lo) * 0.08;
  [lo, hi] = [lo - pad, hi + pad];
  const X = (t: number) => box.left + ((t - from) / (to - from || 1)) * (W - box.left - box.right);
  const Y = (v: number) => H - box.bottom - ((v - lo) / (hi - lo)) * (H - box.top - box.bottom);
  if (lo < 0 && hi > 0) {
    // the graph crosses zero: the zero line is drawn and named
    g.save();
    g.strokeStyle = css("--muted");
    g.setLineDash([4, 4]);
    g.beginPath();
    g.moveTo(box.left, Y(0));
    g.lineTo(W - box.right, Y(0));
    g.stroke();
    g.restore();
    // left out when it would sit on top of the top or bottom number
    if (Y(0) - box.top > 20 && H - box.bottom - Y(0) > 20) {
      g.fillStyle = css("--text");
      g.font = "11px ui-monospace, monospace";
      g.textBaseline = "middle";
      g.textAlign = "right";
      g.fillText("0", box.left - 5, Y(0));
    }
  }
  const drawn: { name: string; colour: string; line: { x: number; v: number }[] }[] = [];
  for (const s of series) {
    const pts = [...s.points].sort((a, b) => a.t - b.t);
    g.strokeStyle = g.fillStyle = s.colour;
    if (s.smooth) {
      g.globalAlpha = 0.55;
      for (const p of pts) {
        g.beginPath();
        g.arc(X(p.t), Y(p.v), 2.4, 0, 7);
        g.fill();
        spots.push({ x: X(p.t), y: Y(p.v), t: p.t });
      }
      g.globalAlpha = 1;
    }
    // the line: as it is, or a running average of five points
    const line = s.smooth ? pts.map((p, i) => ({ t: p.t, v: avg(pts.slice(Math.max(0, i - 2), i + 3).map((q) => q.v)) })) : pts;
    drawn.push({ name: s.name, colour: s.colour, line: line.map((p) => ({ x: p.t, v: p.v })) });
    g.lineWidth = 1.8;
    g.lineJoin = "round";
    g.beginPath();
    line.forEach((p, i) => (i ? g.lineTo(X(p.t), Y(p.v)) : g.moveTo(X(p.t), Y(p.v))));
    g.stroke();
    if (line.length === 1) {
      g.beginPath();
      g.arc(X(line[0].t), Y(line[0].v), 3, 0, 7);
      g.fill();
    }
  }
  axis(g, W, H, box, fmt(hi - pad), fmt(lo + pad), dayText(from), dayText(to));
  legend(g, W, box, series);
  // with the pointer: the day, and each line's value on it
  setProbe(canvas, (x) => {
    if (x < box.left || x > W - box.right) return null;
    const t = from + ((x - box.left) / (W - box.left - box.right || 1)) * (to - from);
    const rows = drawn.flatMap((d) => {
      // a line of one point is read within a day of it
      const v = d.line.length === 1 ? (Math.abs(X(d.line[0].x) - x) <= 6 ? d.line[0].v : null) : along(d.line, t);
      return v === null ? [] : [{ colour: d.colour, text: series.length > 1 || d.name ? `${d.name ? d.name + ": " : ""}${fmt(v)}` : fmt(v) }];
    });
    return { x, top: box.top, bottom: H - box.bottom, title: fullDay(t), rows };
  });
  return spots;
}

const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / (v.length || 1);

function axis(g: CanvasRenderingContext2D, W: number, H: number, box: { left: number; right: number; top: number; bottom: number }, top: string, bottom: string, left: string, right: string) {
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "middle";
  g.textAlign = "right";
  g.fillText(top, box.left - 5, box.top + 6);
  g.fillText(bottom, box.left - 5, H - box.bottom - 6);
  g.textBaseline = "top";
  g.textAlign = "left";
  g.fillText(left, box.left, H - box.bottom + 5);
  g.textAlign = "right";
  g.fillText(right, W - box.right, H - box.bottom + 5);
}

function legend(g: CanvasRenderingContext2D, W: number, box: { right: number; top: number }, series: { name: string; colour: string }[]) {
  if (series.length < 2) return;
  g.font = "11px sans-serif";
  g.textBaseline = "middle";
  g.textAlign = "right";
  let x = W - box.right - 6;
  for (const s of [...series].reverse()) {
    g.fillStyle = css("--text");
    g.fillText(s.name, x, box.top + 10);
    x -= g.measureText(s.name).width + 6;
    g.fillStyle = s.colour;
    g.fillRect(x - 10, box.top + 6, 10, 8);
    x -= 22;
  }
}

/** Values against a list of labelled steps (BPM bands, stream lengths, angles): bars for one series, lines for more. */
export function drawRows(canvas: HTMLCanvasElement, height: number, labels: string[], series: { name: string; colour: string; values: (number | null)[] }[], fmt: (v: number) => string = short, mark?: { at: number; text: string } | null) {
  const all = series.flatMap((s) => s.values).filter((v): v is number => typeof v === "number");
  if (!labels.length || !all.length) return nothing(canvas, height, "Nothing to show in this time range");
  const { g, W, H, box } = frame(canvas, height);
  const lo = Math.min(0, ...all);
  const hi = Math.max(...all, lo + 1e-9) * 1.06;
  const step = (W - box.left - box.right) / labels.length;
  const X = (i: number) => box.left + step * (i + 0.5);
  const Y = (v: number) => H - box.bottom - ((v - lo) / (hi - lo)) * (H - box.top - box.bottom);
  if (series.length === 1) {
    g.fillStyle = series[0].colour;
    series[0].values.forEach((v, i) => {
      if (typeof v !== "number") return;
      g.fillRect(X(i) - Math.max(1, step * 0.36), Y(v), Math.max(2, step * 0.72), Y(lo) - Y(v));
    });
  } else {
    for (const s of series) {
      g.strokeStyle = g.fillStyle = s.colour;
      g.lineWidth = 1.8;
      g.beginPath();
      let started = false;
      s.values.forEach((v, i) => {
        if (typeof v !== "number") return;
        if (started) g.lineTo(X(i), Y(v));
        else g.moveTo(X(i), Y(v));
        started = true;
      });
      g.stroke();
      s.values.forEach((v, i) => {
        if (typeof v !== "number") return;
        g.beginPath();
        g.arc(X(i), Y(v), 2.4, 0, 7);
        g.fill();
      });
    }
  }
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "middle";
  g.textAlign = "right";
  g.fillText(fmt(hi / 1.06), box.left - 5, box.top + 6);
  g.fillText(fmt(lo), box.left - 5, H - box.bottom - 6);
  // as many step labels as fit
  g.textBaseline = "top";
  g.textAlign = "center";
  const every = Math.max(1, Math.ceil(labels.length / Math.max(2, Math.floor((W - box.left - box.right) / 46))));
  labels.forEach((text, i) => {
    if (i % every === 0) g.fillText(text, X(i), H - box.bottom + 5);
  });
  // a named upright at one place along the steps (`at` counts steps from the first one, and may fall between two)
  if (mark && mark.at >= -0.5 && mark.at <= labels.length - 0.5) {
    const x = X(mark.at);
    g.strokeStyle = g.fillStyle = css("--text");
    g.lineWidth = 1.2;
    g.setLineDash([5, 4]);
    g.beginPath();
    g.moveTo(x, box.top);
    g.lineTo(x, H - box.bottom);
    g.stroke();
    g.setLineDash([]);
    g.font = "11px sans-serif";
    g.textBaseline = "top";
    const right = x < (W + box.left - box.right) / 2;
    g.textAlign = right ? "left" : "right";
    g.fillText(mark.text, x + (right ? 5 : -5), box.top + 3);
  }
  legend(g, W, box, series);
  // with the pointer: the step under it, and each line's value there
  setProbe(canvas, (x) => {
    if (x < box.left || x > W - box.right) return null;
    const i = Math.max(0, Math.min(labels.length - 1, Math.floor((x - box.left) / step)));
    const rows = series.flatMap((s) => {
      const v = s.values[i];
      return typeof v === "number" ? [{ colour: s.colour, text: `${series.length > 1 && s.name ? s.name + ": " : ""}${fmt(v)}` }] : [];
    });
    return { x: X(i), top: box.top, bottom: H - box.bottom, title: labels[i], rows };
  });
}

/** Shares of a whole as labelled horizontal bars. */
export function drawShares(canvas: HTMLCanvasElement, height: number, parts: { label: string; share: number | null; colour: string }[]) {
  const have = parts.filter((p) => typeof p.share === "number");
  if (!have.length) return nothing(canvas, height, "Nothing to show in this time range");
  const { g, W, H } = fit(canvas, height);
  const lw = 150;
  const rh = Math.min(34, (H - 8) / have.length);
  const most = Math.max(...have.map((p) => p.share as number), 0.01);
  have.forEach((p, i) => {
    const y = 4 + i * rh;
    g.fillStyle = css("--text");
    g.font = "13px sans-serif";
    g.textBaseline = "middle";
    g.textAlign = "left";
    g.fillText(p.label, 4, y + rh / 2);
    g.fillStyle = css("--hover");
    g.fillRect(lw, y + 5, W - lw - 56, rh - 10);
    g.fillStyle = p.colour;
    g.fillRect(lw, y + 5, ((p.share as number) / most) * (W - lw - 56), rh - 10);
    g.fillStyle = css("--text");
    g.textAlign = "right";
    g.fillText(`${Math.round((p.share as number) * 100)}%`, W - 4, y + rh / 2);
  });
}

/**
 * Where presses land around a note in a stream. The stream runs left to right
 * (from the note before, towards the note after); the note is the circle in
 * the middle. Two diagonals cut the space into behind (left), ahead (right)
 * and the two sides. `cells` are hits counted on a grid of quarter radii;
 * `zones`, when given, writes each quarter's share in its place.
 */
export function drawLanding(
  canvas: HTMLCanvasElement,
  height: number,
  cells: { along: number; side: number; hits: number }[] | null,
  zones: { behind: number | null; ahead: number | null; side: number | null; centre?: number | null; outside?: number | null } | null,
  reach: number,
) {
  const { g, W, H } = fit(canvas, height);
  const size = Math.min(W, H) - 16;
  const cx = W / 2;
  const cy = H / 2;
  const u = size / (2 * reach); // pixels per radius
  // the two diagonals
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(cx - size / 2, cy - size / 2);
  g.lineTo(cx + size / 2, cy + size / 2);
  g.moveTo(cx - size / 2, cy + size / 2);
  g.lineTo(cx + size / 2, cy - size / 2);
  g.stroke();
  if (cells?.length) {
    const most = Math.max(...cells.map((c) => c.hits));
    for (const c of cells) {
      if (Math.abs(c.along) > reach || Math.abs(c.side) > reach) continue;
      g.globalAlpha = 0.12 + 0.88 * (c.hits / most);
      g.fillStyle = css("--hit-300");
      g.fillRect(cx + (c.along - 0.125) * u, cy + (c.side - 0.125) * u, 0.25 * u, 0.25 * u);
    }
    g.globalAlpha = 1;
  }
  // the note, and the way the stream is going
  g.strokeStyle = css("--text");
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(cx, cy, u, 0, 7);
  g.stroke();
  g.strokeStyle = css("--muted");
  g.beginPath();
  g.moveTo(cx - size / 2, cy + size / 2 + 4);
  g.lineTo(cx + size / 2, cy + size / 2 + 4);
  g.lineTo(cx + size / 2 - 7, cy + size / 2);
  g.stroke();
  if (zones) {
    const say = (text: string, share: number | null | undefined, x: number, y: number, align: CanvasTextAlign) => {
      if (typeof share !== "number") return;
      g.textAlign = align;
      g.textBaseline = "middle";
      g.font = "600 14px sans-serif";
      g.fillStyle = css("--text");
      g.fillText(`${Math.round(share * 100)}%`, x, y - 8);
      g.font = "11px sans-serif";
      g.fillStyle = css("--muted");
      g.fillText(text, x, y + 8);
    };
    // each share is written in its own quarter, clear of the note
    say("behind", zones.behind, cx - u - 12, cy, "right");
    say("ahead", zones.ahead, cx + u + 12, cy, "left");
    say("sideways", zones.side, cx, cy - u - 22, "center");
    if (typeof zones.centre === "number") say("centre", zones.centre, cx, cy, "center");
  }
}

/** One line of a limit graph: a kind of tapping, or one key's share of it. */
export interface LimitLine {
  name: string;
  colour: string;
  /** per BPM step: the raw value (the dot) and the same made to run one way (the line) */
  rows: { bpm: number; timing: number | null; timingLine: number | null; miss: number | null; missLine: number | null }[];
  /** where the limits are, when the core found them */
  timingLimit: number | null;
  missLimit: number | null;
  /** what the legend says after the name */
  says: string;
}

/**
 * A player's limits on one kind of tapping: timing kept against BPM on top and,
 * when `misses`, the miss rate against BPM underneath, with each line's limit
 * as a dashed upright. Everything drawn is the core's; nothing is fitted here.
 */
export function drawLimit(canvas: HTMLCanvasElement, height: number, lines: LimitLine[], misses: boolean) {
  const drawn = lines.filter((l) => l.rows.length);
  if (!drawn.length) return nothing(canvas, height, "Too few fast notes in this time range");
  const { g, W, H } = fit(canvas, height);
  const pct = (v: number) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`;
  // the legend: one row per line, with its numbers
  g.font = "12px sans-serif";
  g.textBaseline = "middle";
  g.textAlign = "left";
  lines.forEach((l, i) => {
    g.fillStyle = l.colour;
    g.fillRect(8, 6 + i * 17, 10, 8);
    g.fillStyle = css("--text");
    g.fillText(`${l.name}: ${l.says}`, 24, 10 + i * 17);
  });
  const top = 12 + lines.length * 17;
  const [left, right, bottom, gap, label] = [52, 10, 22, 8, 15];
  const bpms = drawn.flatMap((l) => [...l.rows.map((r) => r.bpm), ...(l.timingLimit ? [l.timingLimit] : []), ...(misses && l.missLimit ? [l.missLimit] : [])]);
  const [b0, b1] = [Math.min(...bpms) - 5, Math.max(...bpms) + 5];
  const X = (b: number) => left + ((b - b0) / (b1 - b0 || 1)) * (W - left - right);
  const room = H - top - bottom - label - (misses ? gap + label : 0);
  const parts: { name: string; y0: number; h: number; raw: (r: LimitLine["rows"][number]) => number | null; line: (r: LimitLine["rows"][number]) => number | null; limit: (l: LimitLine) => number | null }[] = [
    { name: "Timing kept on the notes hit", y0: top + label, h: misses ? room * 0.55 : room, raw: (r) => r.timing, line: (r) => r.timingLine, limit: (l) => l.timingLimit },
  ];
  if (misses) parts.push({ name: "Miss rate", y0: top + label + room * 0.55 + gap + label, h: room * 0.45, raw: (r) => r.miss, line: (r) => r.missLine, limit: (l) => l.missLimit });
  for (const part of parts) {
    const values = drawn.flatMap((l) => l.rows.flatMap((r) => [part.raw(r), part.line(r)])).filter((v): v is number => typeof v === "number");
    if (!values.length) continue;
    let [lo, hi] = [Math.min(...values), Math.max(...values)];
    if (hi === lo) [lo, hi] = [lo - 0.01, hi + 0.01];
    const pad = (hi - lo) * 0.1;
    [lo, hi] = [Math.max(0, lo - pad), hi + pad];
    const Y = (v: number) => part.y0 + part.h - ((v - lo) / (hi - lo)) * part.h;
    g.strokeStyle = css("--line");
    g.lineWidth = 1;
    g.strokeRect(left, part.y0, W - left - right, part.h);
    g.fillStyle = css("--muted");
    g.font = "11px ui-monospace, monospace";
    g.textBaseline = "middle";
    g.textAlign = "right";
    g.fillText(pct(hi), left - 5, part.y0 + 6);
    g.fillText(pct(lo), left - 5, part.y0 + part.h - 6);
    g.save();
    g.beginPath();
    g.rect(left, part.y0, W - left - right, part.h);
    g.clip();
    for (const l of drawn) {
      g.strokeStyle = g.fillStyle = l.colour;
      g.globalAlpha = 0.5;
      for (const r of l.rows) {
        const v = part.raw(r);
        if (typeof v !== "number") continue;
        g.beginPath();
        g.arc(X(r.bpm), Y(v), 2.4, 0, 7);
        g.fill();
      }
      g.globalAlpha = 1;
      g.lineWidth = 1.8;
      g.lineJoin = "round";
      g.beginPath();
      let started = false;
      for (const r of l.rows) {
        const v = part.line(r);
        if (typeof v !== "number") continue;
        if (started) g.lineTo(X(r.bpm), Y(v));
        else g.moveTo(X(r.bpm), Y(v));
        started = true;
      }
      g.stroke();
      const at = part.limit(l);
      if (at) {
        g.setLineDash([5, 4]);
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(X(at), part.y0);
        g.lineTo(X(at), part.y0 + part.h);
        g.stroke();
        g.setLineDash([]);
      }
    }
    g.restore();
    g.fillStyle = css("--muted");
    g.font = "11px sans-serif";
    g.textAlign = "left";
    g.textBaseline = "bottom";
    g.fillText(part.name, left, part.y0 - 3);
  }
  // BPM along the bottom, every 10 or 20
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "top";
  g.textAlign = "center";
  // with the pointer: the BPM, and each line's timing kept and miss rate there
  setProbe(canvas, (x) => {
    if (x < left || x > W - right) return null;
    const bpm = b0 + ((x - left) / (W - left - right || 1)) * (b1 - b0);
    const read = (l: LimitLine, pick: (r: LimitLine["rows"][number]) => number | null) =>
      along(l.rows.flatMap((r) => { const v = pick(r); return typeof v === "number" ? [{ x: r.bpm, v }] : []; }), bpm);
    const rows = drawn.flatMap((l) => {
      const [timing, miss] = [read(l, (r) => r.timingLine), misses ? read(l, (r) => r.missLine) : null];
      const said = [...(timing === null ? [] : [`timing kept ${pct(timing)}`]), ...(miss === null ? [] : [`misses ${pct(miss)}`])];
      return said.length ? [{ colour: l.colour, text: `${l.name}: ${said.join(", ")}` }] : [];
    });
    return { x, top: parts[0].y0, bottom: parts[parts.length - 1].y0 + parts[parts.length - 1].h, title: `${Math.round(bpm)} BPM`, rows };
  });
  const every = (b1 - b0) / 10 > (W - left - right) / 46 ? 20 : 10;
  for (let b = Math.ceil(b0 / every) * every; b <= b1; b += every) g.fillText(String(b), X(b), H - bottom + 5);
}

// ---- dots: one thing against another --------------------------------------------

/** One dot on a dot graph. */
export interface Dot {
  /** across and up, in the graph's own numbers */
  x: number;
  y: number;
  /** 0 to 1: how large the dot is drawn, smallest to largest */
  size: number;
  /** drawn as a ring instead of a filled dot (e.g. a number the core is less sure of) */
  hollow?: boolean;
  /** what the pointer shows on it */
  title: string;
  rows: string[];
}

/** Where a dot was drawn, in the page's pixels, so a click can find it. */
export interface DotSpot {
  x: number;
  y: number;
  r: number;
  index: number;
}

/** The scales and names of a dots graph. */
export interface DotScale {
  /** lowest and highest across, and up */
  x: [number, number];
  y: [number, number];
  across: string;
  up: string;
  fmtX?: (v: number) => string;
  fmtY?: (v: number) => string;
}

/**
 * Dots with their own scale across and up. Gives back where each dot was drawn,
 * so a click can find it.
 */
export function drawDots(canvas: HTMLCanvasElement, height: number, dots: Dot[], scale: DotScale): DotSpot[] {
  if (!dots.length) {
    nothing(canvas, height, "Nothing to show");
    return [];
  }
  const { g, W, H, box } = frame(canvas, height);
  const fx = scale.fmtX ?? short;
  const fy = scale.fmtY ?? short;
  let [xlo, xhi] = scale.x;
  if (xhi === xlo) [xlo, xhi] = [xlo - 10, xhi + 10];
  const xpad = (xhi - xlo) * 0.05;
  const [ylo, yhi] = scale.y[1] === scale.y[0] ? [scale.y[0] - 1, scale.y[1] + 1] : scale.y;
  const ypad = (yhi - ylo) * 0.04;
  const X = (v: number) => box.left + ((v - (xlo - xpad)) / (xhi - xlo + 2 * xpad)) * (W - box.left - box.right);
  const Y = (v: number) => H - box.bottom - ((v - (ylo - ypad)) / (yhi - ylo + 2 * ypad)) * (H - box.top - box.bottom);
  g.fillStyle = css("--muted");
  g.font = "11px sans-serif";
  g.textAlign = "center";
  g.textBaseline = "top";
  g.fillText(scale.across, (box.left + W - box.right) / 2, H - box.bottom + 5);
  g.save();
  g.translate(12, (box.top + H - box.bottom) / 2);
  g.rotate(-Math.PI / 2);
  g.textBaseline = "middle";
  g.fillText(scale.up, 0, 0);
  g.restore();
  // largest first, so a small dot is never hidden under a large one
  const order = dots.map((d, index) => ({ d, index })).sort((a, b) => b.d.size - a.d.size);
  const spots: DotSpot[] = [];
  const colour = css("--accent");
  for (const { d, index } of order) {
    const r = 3.5 + 7.5 * Math.max(0, Math.min(1, d.size));
    const [x, y] = [X(d.x), Y(d.y)];
    g.beginPath();
    g.arc(x, y, r, 0, 7);
    if (d.hollow) {
      g.strokeStyle = colour;
      g.lineWidth = 1.6;
      g.stroke();
    } else {
      g.globalAlpha = 0.8;
      g.fillStyle = colour;
      g.fill();
      g.globalAlpha = 1;
    }
    spots.push({ x, y, r, index });
  }
  axis(g, W, H, box, fy(yhi), fy(ylo), fx(xlo), fx(xhi));
  // with the pointer: the nearest dot across, if there is one close by
  setProbe(canvas, (px) => {
    let best: DotSpot | null = null;
    for (const s of spots) if (Math.abs(s.x - px) <= s.r + 4 && (!best || Math.abs(s.x - px) < Math.abs(best.x - px))) best = s;
    if (!best) return null;
    const d = dots[best.index];
    return { x: best.x, top: box.top, bottom: H - box.bottom, title: d.title, rows: d.rows.map((text) => ({ text })) };
  });
  return spots;
}

// ---- one dot per play over time ---------------------------------------------------

/** One play as a dot: when, the number, and what the pointer shows on it. */
export interface PlayDot {
  t: number;
  v: number;
  title: string;
  rows: string[];
}

/**
 * Every play as a small dot over time, from `from` to `to` (seconds), with the
 * number up the side. The pointer shows the nearest play across; gives back
 * where each dot was drawn so a click can find its play.
 */
export function drawPlayDots(canvas: HTMLCanvasElement, height: number, dots: PlayDot[], from: number, to: number, fmt: (v: number) => string = short, line?: { t: number; v: number; title: string }[]): DotSpot[] {
  if (!dots.length) {
    nothing(canvas, height, "No plays to show");
    return [];
  }
  const { g, W, H, box } = frame(canvas, height);
  let [lo, hi] = [Math.min(...dots.map((d) => d.v)), Math.max(...dots.map((d) => d.v))];
  if (hi === lo) [lo, hi] = [lo - 1, hi + 1];
  const pad = (hi - lo) * 0.06;
  [lo, hi] = [lo - pad, hi + pad];
  const X = (t: number) => box.left + ((t - from) / (to - from || 1)) * (W - box.left - box.right);
  const Y = (v: number) => H - box.bottom - ((v - lo) / (hi - lo)) * (H - box.top - box.bottom);
  g.fillStyle = css("--accent");
  g.globalAlpha = dots.length > 800 ? 0.45 : 0.7;
  const spots: DotSpot[] = dots.map((d, index) => {
    const [x, y] = [X(d.t), Y(d.v)];
    g.beginPath();
    g.arc(x, y, 2.6, 0, 7);
    g.fill();
    return { x, y, r: 2.6, index };
  });
  g.globalAlpha = 1;
  // a line over the dots (e.g. the weekly median), with a point at each of its values
  if (line && line.length) {
    g.strokeStyle = css("--text");
    g.fillStyle = css("--text");
    g.lineWidth = 2.2;
    g.beginPath();
    line.forEach((p, i) => (i ? g.lineTo(X(p.t), Y(p.v)) : g.moveTo(X(p.t), Y(p.v))));
    g.stroke();
    for (const p of line) {
      g.beginPath();
      g.arc(X(p.t), Y(p.v), 4, 0, 7);
      g.fill();
    }
  }
  axis(g, W, H, box, fmt(hi - pad), fmt(lo + pad), dayText(from), dayText(to));
  setProbe(canvas, (px) => {
    let best: DotSpot | null = null;
    for (const s of spots) if (Math.abs(s.x - px) <= 6 && (!best || Math.abs(s.x - px) < Math.abs(best.x - px))) best = s;
    // the line's point wins when the pointer is closer to it than to any play
    const near = (line ?? []).map((p) => ({ p, x: X(p.t) })).filter((q) => Math.abs(q.x - px) <= 6).sort((a, b) => Math.abs(a.x - px) - Math.abs(b.x - px))[0];
    if (near && (!best || Math.abs(near.x - px) <= Math.abs(best.x - px))) return { x: near.x, top: box.top, bottom: H - box.bottom, title: near.p.title, rows: [{ text: fmt(near.p.v) }] };
    if (!best) return null;
    const d = dots[best.index];
    return { x: best.x, top: box.top, bottom: H - box.bottom, title: d.title, rows: d.rows.map((text) => ({ text })) };
  });
  return spots;
}

// ---- a player's own approach-rate comfort (core 1.0.19, iyc 2026-12-09) ----

/** One approach-rate step as the chart needs it; costs are the core's, null where play is thin. */
export interface ArChartStep {
  low: number | null;
  high: number | null;
  miss: number | null;
  missRaw: number | null;
  timing: number | null;
  notes: number;
}

/** One curve: without Hidden or with it. Every number is the core's; nothing is fitted here. */
export interface ArChartCurve {
  name: string;
  steps: ArChartStep[];
  middle: [number | null, number | null];
  costsBelow: number | null;
  costsAbove: number | null;
  enoughLow: boolean;
  enoughHigh: boolean;
  /** its numbers in words, for under the graph */
  says: string;
}

/**
 * Comfort across approach rate: one plot per curve, stacked. Up is the cost against the
 * player's own middle (1.00 there); the middle is shaded; the misses line (solid) and the
 * timing line (thinner) break where a step has too little play; a dashed upright marks
 * where it starts to cost. A side with too little play says so instead.
 */
export function drawArComfort(canvas: HTMLCanvasElement, height: number, curves: ArChartCurve[]) {
  setProbe(canvas, null);
  // a side with too little play draws nothing (the model session's rule); then only steps with a cost count
  const keep = (c: ArChartCurve, st: ArChartStep) => {
    const x = st.low === null ? (st.high ?? 0) - 0.2 : st.high === null ? st.low + 0.2 : (st.low + st.high) / 2;
    if (!c.enoughLow && c.middle[0] !== null && x < c.middle[0]) return false;
    if (!c.enoughHigh && c.middle[1] !== null && x > c.middle[1]) return false;
    return true;
  };
  const shown = curves
    .map((c) => ({ ...c, steps: c.steps.filter((st) => keep(c, st)) }))
    .filter((c) => c.steps.some((st) => st.miss !== null || st.timing !== null));
  if (!shown.length) return nothing(canvas, height, "Not enough plays at different approach rates in this time range");
  const { g, W, H } = fit(canvas, height);
  const [left, right, bottom, head, gap] = [52, 12, 22, 20, 18];
  const room = (H - shown.length * head - (shown.length - 1) * gap - bottom) / shown.length;
  const xOf = (s: ArChartStep) => (s.low === null ? (s.high ?? 0) - 0.2 : s.high === null ? s.low + 0.2 : (s.low + s.high) / 2);
  // across: from the first step with a cost to the last, and the usual range, over every plot
  const all = shown.flatMap((c) => [
    ...c.steps.filter((s) => s.miss !== null || s.timing !== null).flatMap((s) => [s.low ?? xOf(s), s.high ?? xOf(s)]),
    ...c.middle.filter((v): v is number => v !== null),
  ]);
  const spread = Math.max(...all) - Math.min(...all);
  const [a0, a1] = [Math.min(...all) - spread * 0.04, Math.max(...all) + spread * 0.04];
  const X = (ar: number) => left + ((ar - a0) / (a1 - a0 || 1)) * (W - left - right);
  const missC = css("--accent");
  const timeC = css("--hit-300");
  const fmt = (v: number) => `${v.toFixed(2)}x`;
  shown.forEach((c, i) => {
    const y0 = i * (head + room + gap) + head;
    g.fillStyle = css("--text");
    g.font = "600 12px sans-serif";
    g.textAlign = "left";
    g.textBaseline = "middle";
    g.fillText(c.name, left, y0 - head / 2); // its numbers are in the words under the graph
    const values = c.steps.flatMap((s) => [s.miss, s.missRaw, s.timing]).filter((v): v is number => typeof v === "number");
    let [lo, hi] = values.length ? [Math.min(1, ...values), Math.max(1, ...values)] : [0.9, 1.1];
    const pad = (hi - lo) * 0.1 || 0.05;
    [lo, hi] = [lo - pad, hi + pad];
    const Y = (v: number) => y0 + room - ((v - lo) / (hi - lo)) * room;
    // the comfortable range
    const [m0, m1] = c.middle;
    if (m0 !== null || m1 !== null) {
      const x0 = X(m0 ?? a0);
      const x1 = X(m1 ?? a1);
      g.fillStyle = css("--hover");
      g.fillRect(x0, y0, x1 - x0, room);
    }
    g.strokeStyle = css("--line");
    g.lineWidth = 1;
    g.strokeRect(left, y0, W - left - right, room);
    // 1.00: the same as at the middle
    g.beginPath();
    g.moveTo(left, Y(1));
    g.lineTo(W - right, Y(1));
    g.stroke();
    g.fillStyle = css("--muted");
    g.font = "11px ui-monospace, monospace";
    g.textAlign = "right";
    g.fillText(fmt(hi), left - 5, y0 + 6);
    g.fillText("1.00x", left - 5, Y(1));
    g.save();
    g.beginPath();
    g.rect(left, y0, W - left - right, room);
    g.clip();
    // the raw miss steps, faint, then the smooth lines, broken where a step is thin
    g.fillStyle = missC;
    g.globalAlpha = 0.45;
    for (const s of c.steps) {
      if (s.missRaw === null) continue;
      g.beginPath();
      g.arc(X(xOf(s)), Y(s.missRaw), 2.4, 0, 7);
      g.fill();
    }
    g.globalAlpha = 1;
    const line = (pick: (s: ArChartStep) => number | null, colour: string, width: number) => {
      g.strokeStyle = colour;
      g.lineWidth = width;
      g.lineJoin = "round";
      g.beginPath();
      let on = false;
      for (const s of c.steps) {
        const v = pick(s);
        if (v === null) {
          on = false;
          continue;
        }
        if (on) g.lineTo(X(xOf(s)), Y(v));
        else g.moveTo(X(xOf(s)), Y(v));
        on = true;
      }
      g.stroke();
    };
    line((s) => s.timing, timeC, 1.4);
    line((s) => s.miss, missC, 2.2);
    // where it starts to cost
    g.setLineDash([5, 4]);
    g.strokeStyle = css("--muted");
    g.lineWidth = 1.2;
    for (const at of [c.costsBelow, c.costsAbove]) {
      if (at === null) continue;
      g.beginPath();
      g.moveTo(X(at), y0);
      g.lineTo(X(at), y0 + room);
      g.stroke();
    }
    g.setLineDash([]);
    // a side with too little play
    g.fillStyle = css("--muted");
    g.font = "12px sans-serif";
    g.textBaseline = "middle";
    if (!c.enoughLow && m0 !== null) {
      g.textAlign = "center";
      g.fillText("too little play here", (left + X(m0)) / 2, y0 + room / 2);
    }
    if (!c.enoughHigh && m1 !== null) {
      g.textAlign = "center";
      g.fillText("too little play here", (X(m1) + W - right) / 2, y0 + room / 2);
    }
    g.restore();
  });
  // with the pointer: an upright at the nearest AR step, and every plot's costs there (iyc 2026-12-09: every graph has this line)
  const stepsAt = shown.flatMap((c) => c.steps.filter((st) => st.miss !== null || st.timing !== null).map((st) => xOf(st)));
  const lastBottom = (shown.length - 1) * (head + room + gap) + head + room;
  const cost = (v: number | null) => (v === null ? "too little play" : `${v.toFixed(2)}x`);
  const arName = (v: number) => String(Number(v.toFixed(2)));
  setProbe(canvas, (px) => {
    if (!stepsAt.length || px < left || px > W - right) return null;
    const ar = stepsAt.reduce((best, v) => (Math.abs(X(v) - px) < Math.abs(X(best) - px) ? v : best), stepsAt[0]);
    if (Math.abs(X(ar) - px) > 40) return null;
    const rows: { colour?: string; text: string }[] = [];
    let title = `AR ${arName(ar)}`;
    for (const c of shown) {
      const st = c.steps.find((x) => xOf(x) === ar);
      if (!st) continue;
      title = st.low !== null && st.high !== null ? `AR ${arName(st.low)} to ${arName(st.high)}` : st.low !== null ? `AR ${arName(st.low)} and up` : `up to AR ${arName(st.high ?? ar)}`;
      rows.push({ colour: missC, text: `${c.name}: misses ${cost(st.miss)}` });
      rows.push({ colour: timeC, text: `${c.name}: timing ${cost(st.timing)}` });
    }
    return { x: X(ar), top: head, bottom: lastBottom, title, rows };
  });
  // the AR scale under the last plot
  const yb = H - bottom;
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "top";
  g.textAlign = "center";
  const tick = a1 - a0 > 4 ? 1 : 0.5;
  for (let ar = Math.ceil(a0 / tick) * tick; ar <= a1; ar += tick) g.fillText(`AR ${Number(ar.toFixed(1))}`, X(ar), yb + 5);
  // the legend, over the first plot on the right
  g.textAlign = "left";
  g.textBaseline = "middle";
  g.font = "11px sans-serif";
  const lx = W - right - 120;
  g.fillStyle = missC;
  g.fillRect(lx, head / 2 - 1, 12, 3);
  g.fillText("misses", lx + 16, head / 2);
  g.fillStyle = timeC;
  g.fillRect(lx + 64, head / 2 - 1, 12, 2);
  g.fillText("timing", lx + 80, head / 2);
}

/** One skill on the shape graph: its made-over-expected, and the usual range for a player (when the core gives it). */
export interface ShapeBar {
  label: string;
  value: number;
  /** the range most players sit in, from the model session; absent until it is given */
  usual?: [number, number];
  /** too few misses expected on this skill to set it against the range: drawn pale */
  tooFew?: boolean;
}

/**
 * Your shape (iyc 2026-12-17: "can we add some sort of graphic here"): a bar per skill from 1 (as your level says)
 * to its made over expected, on a scale where 0.5 and 2 sit the same distance either side. Left is a stronger side,
 * right a weaker one. A usual range, when given, is a pale band behind each bar.
 */
export function drawShape(canvas: HTMLCanvasElement, height: number, bars: ShapeBar[]) {
  if (!bars.length) return nothing(canvas, height, "Nothing to show yet");
  const { g, W, H } = fit(canvas, height);
  const [lw, pad, top, bottom] = [130, 46, 6, 24];
  const rh = Math.min(30, (H - top - bottom) / bars.length);
  const lo = Math.min(0.5, ...bars.map((b) => b.value), ...bars.flatMap((b) => b.usual ?? []));
  const hi = Math.max(2, ...bars.map((b) => b.value), ...bars.flatMap((b) => b.usual ?? []));
  const span = Math.max(Math.log(1 / lo), Math.log(hi)); // the same reach either side of 1
  const [x0, x1] = [lw, W - pad];
  const xAt = (v: number) => x0 + ((Math.log(v) / span + 1) / 2) * (x1 - x0);
  const vAt = (x: number) => Math.exp((((x - x0) / (x1 - x0)) * 2 - 1) * span);
  const mid = xAt(1);
  const bot = top + bars.length * rh;
  g.font = "13px sans-serif";
  g.textBaseline = "middle";
  bars.forEach((b, i) => {
    const y = top + i * rh;
    g.fillStyle = css("--text");
    g.textAlign = "left";
    g.fillText(b.label, 4, y + rh / 2);
    if (b.usual) {
      g.fillStyle = css("--hover");
      g.fillRect(xAt(b.usual[0]), y + 3, xAt(b.usual[1]) - xAt(b.usual[0]), rh - 6);
    }
    const x = xAt(b.value);
    g.fillStyle = b.value > 1 ? css("--band-orange") : css("--band-green");
    g.fillRect(Math.min(mid, x), y + 8, Math.max(1.5, Math.abs(x - mid)), rh - 16);
    g.fillStyle = css("--text");
    g.textAlign = b.value >= 1 ? "left" : "right";
    g.fillText(b.value.toFixed(2), b.value >= 1 ? x + 5 : x - 5, y + rh / 2);
  });
  // 1, and the scale
  g.strokeStyle = css("--muted");
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(mid + 0.5, top);
  g.lineTo(mid + 0.5, bot);
  g.stroke();
  g.fillStyle = css("--muted");
  g.font = "12px sans-serif";
  g.textBaseline = "top";
  g.textAlign = "center";
  for (const v of [2 / 3, 1, 1.5]) g.fillText(v === 1 ? "1 (as your level says)" : v.toFixed(2).replace(/0$/, ""), xAt(v), bot + 6);
  g.textAlign = "left";
  g.fillText("\u2190 stronger", x0, bot + 6);
  g.textAlign = "right";
  g.fillText("weaker \u2192", x1, bot + 6);
  setProbe(canvas, (x) => {
    if (x < x0 || x > x1) return null;
    const v = vAt(x);
    return {
      x, top, bottom: bot,
      title: `${v.toFixed(2)} × the misses your level expects`,
      rows: bars.map((b) => ({ colour: b.value > 1 ? css("--band-orange") : css("--band-green"), text: `${b.label}: ${b.value.toFixed(2)}${b.usual ? ` (most players ${b.usual[0].toFixed(2)} to ${b.usual[1].toFixed(2)})` : ""}` })),
    };
  });
}

/**
 * Your shape as a round chart (iyc 2026-12-17: "can you make this one of the round things"): a spoke per skill, the
 * player's shape as an outline and, where given, the band most players sit in as a shaded ring. Distance from the
 * centre is on a scale where halving and doubling sit the same step either side of 1, drawn as a ring.
 *
 * It has no upright line: a round chart has no left to right to follow. Pointing near a spoke shows that skill's
 * numbers instead (iyc 2026-12-17: "yes I am ok with that exception").
 */
export function drawShapeRadar(canvas: HTMLCanvasElement, height: number, bars: ShapeBar[], bandLabel: string) {
  if (bars.length < 3) return drawShape(canvas, 26 * bars.length + 34, bars);
  const { g, W, H } = fit(canvas, height);
  const [cx, cy] = [W / 2, H / 2 + 4];
  const R = Math.min(W / 2 - 110, H / 2 - 30);
  const vals = bars.flatMap((b) => [b.value, ...(b.usual ?? [])]);
  const [lo, hi] = [Math.min(0.67, ...vals) * 0.85, Math.max(1.5, ...vals) * 1.08];
  const rAt = (v: number) => (Math.log(Math.max(v, lo) / lo) / Math.log(hi / lo)) * R;
  const ang = (i: number) => -Math.PI / 2 + (i / bars.length) * Math.PI * 2;
  const at = (i: number, v: number): [number, number] => [cx + Math.cos(ang(i)) * rAt(v), cy + Math.sin(ang(i)) * rAt(v)];
  const ring = (vOf: (b: ShapeBar, i: number) => number) => {
    g.beginPath();
    bars.forEach((b, i) => {
      const [x, y] = at(i, vOf(b, i));
      if (i) g.lineTo(x, y);
      else g.moveTo(x, y);
    });
    g.closePath();
  };
  // the grid: rings at 0.5, 1 and 2, and the spokes
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  for (const v of [0.5, 0.75, 1.5, 2]) if (v > lo && v < hi) (ring(() => v), g.stroke());
  bars.forEach((_, i) => {
    const [x, y] = at(i, hi);
    g.beginPath();
    g.moveTo(cx, cy);
    g.lineTo(x, y);
    g.stroke();
  });
  // the band most players sit in: a thick stroke along each spoke that has one, and a shaded ring when all have
  const bandColour = "rgba(160, 150, 220, 0.55)";
  g.strokeStyle = bandColour;
  g.lineWidth = 9;
  g.lineCap = "round";
  bars.forEach((b, i) => {
    if (!b.usual) return;
    const [[x0, y0], [x1, y1]] = [at(i, b.usual[0]), at(i, b.usual[1])];
    g.beginPath();
    g.moveTo(x0, y0);
    g.lineTo(x1, y1);
    g.stroke();
  });
  g.lineCap = "butt";
  g.lineWidth = 1;
  const banded = bars.every((b) => b.usual);
  if (banded) {
    g.fillStyle = "rgba(160, 150, 220, 0.22)";
    ring((b) => b.usual![1]);
    const inner = new Path2D();
    bars.forEach((b, i) => {
      const [x, y] = at(i, b.usual![0]);
      if (i) inner.lineTo(x, y);
      else inner.moveTo(x, y);
    });
    inner.closePath();
    const outer = new Path2D();
    bars.forEach((b, i) => {
      const [x, y] = at(i, b.usual![1]);
      if (i) outer.lineTo(x, y);
      else outer.moveTo(x, y);
    });
    outer.closePath();
    outer.addPath(inner);
    g.fill(outer, "evenodd");
  }
  // 1, as your level says
  g.strokeStyle = css("--muted");
  g.setLineDash([4, 4]);
  ring(() => 1);
  g.stroke();
  g.setLineDash([]);
  // the player
  g.strokeStyle = css("--accent");
  g.lineWidth = 2;
  g.fillStyle = "rgba(255, 138, 92, 0.18)";
  ring((b) => b.value);
  g.fill();
  g.stroke();
  bars.forEach((b, i) => {
    const [x, y] = at(i, b.value);
    g.fillStyle = b.tooFew ? css("--muted") : css("--accent");
    g.beginPath();
    g.arc(x, y, 3, 0, Math.PI * 2);
    g.fill();
  });
  // names at the spokes' ends
  g.font = "13px sans-serif";
  g.textBaseline = "middle";
  bars.forEach((b, i) => {
    const a = ang(i);
    const [x, y] = [cx + Math.cos(a) * (R + 12), cy + Math.sin(a) * (R + 12)];
    g.textAlign = Math.abs(Math.cos(a)) < 0.2 ? "center" : Math.cos(a) > 0 ? "left" : "right";
    g.fillStyle = css("--text");
    g.fillText(b.label, x, y);
    g.fillStyle = css("--muted");
    g.fillText(b.tooFew ? `${b.value.toFixed(2)} (too few misses to say)` : b.value.toFixed(2), x, y + 15);
  });
  // the key
  g.textAlign = "left";
  g.font = "12px sans-serif";
  const key: [string, string][] = [[css("--accent"), "You"], [css("--muted"), "1: as your level says"], ...(bars.some((b) => b.usual) ? [[bandColour, bandLabel] as [string, string]] : [])];
  key.forEach(([c, t], k) => {
    g.fillStyle = c;
    g.fillRect(8, 10 + k * 18, 10, 10);
    g.fillStyle = css("--text");
    g.fillText(t, 24, 15 + k * 18);
  });
  // pointing near a spoke reads that skill
  setProbe(canvas, null);
  spokeReading(canvas, (px, py) => {
    const d = Math.hypot(px - cx, py - cy);
    if (d < 12 || d > R + 60) return null;
    let a = Math.atan2(py - cy, px - cx) + Math.PI / 2;
    if (a < 0) a += Math.PI * 2;
    const i = Math.round((a / (Math.PI * 2)) * bars.length) % bars.length;
    const b = bars[i];
    return {
      x: px, y: py, title: b.label,
      rows: [
        { colour: css("--accent"), text: `You: ${b.value.toFixed(2)} × the misses your level expects` },
        b.usual ? { colour: bandColour, text: `${bandLabel}: ${b.usual[0].toFixed(2)} to ${b.usual[1].toFixed(2)}` } : b.tooFew ? { text: "Too few misses expected to say" } : { text: "No band for this skill" },
      ],
    };
  });
}

const spokeReaders = new WeakMap<HTMLCanvasElement, (x: number, y: number) => { x: number; y: number; title: string; rows: { colour?: string; text: string }[] } | null>();

/** A reading box that follows the pointer anywhere on the canvas (the round chart's own, without an upright line). */
function spokeReading(canvas: HTMLCanvasElement, read: (x: number, y: number) => { x: number; y: number; title: string; rows: { colour?: string; text: string }[] } | null) {
  const first = !spokeReaders.has(canvas);
  spokeReaders.set(canvas, read);
  if (!first) return;
  let tip: HTMLElement | null = null;
  const hide = () => tip && (tip.hidden = true);
  canvas.addEventListener("mouseleave", hide);
  canvas.addEventListener("mousemove", (e) => {
    const r = canvas.getBoundingClientRect();
    const k = r.width ? canvas.clientWidth / r.width : 1;
    const got = spokeReaders.get(canvas)?.((e.clientX - r.left) * k, (e.clientY - r.top) * k);
    const parent = canvas.parentElement;
    if (!got || !parent) return hide();
    if (!tip || !tip.isConnected) {
      if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
      tip = document.createElement("div");
      tip.className = "gr-tip";
      parent.append(tip);
    }
    tip.hidden = false;
    const title = document.createElement("strong");
    title.textContent = got.title;
    tip.replaceChildren(title, ...got.rows.map((row) => {
      const line = document.createElement("span");
      if (row.colour) {
        const dot = document.createElement("i");
        dot.style.background = row.colour;
        line.append(dot);
      }
      line.append(row.text);
      return line;
    }));
    const leftSide = got.x > canvas.clientWidth / 2;
    Object.assign(tip.style, { top: `${canvas.offsetTop + got.y + 12}px`, left: leftSide ? "" : `${canvas.offsetLeft + got.x + 14}px`, right: leftSide ? `${parent.clientWidth - (canvas.offsetLeft + got.x) + 14}px` : "" });
  });
}
