// The Current session tab: the session in progress, or the last one.
//
// It only ever shows finished plays: the app learns of a play when osu!lazer
// saves it, so nothing here changes during a map.

import { osuButton, osuLegend } from "../osu-link";
import { BODY_AREAS, Checkin, areasAtThreshold, bodyBand, latestCheckin, loadCheckins, today } from "../data/checkins";
import { Play, Session, boardValue, grade, hits, mapLevel, mapLevelUnsure, mapName, modList, sessionInProgress, sessions, storedStats, summarise } from "../data/plays";
import { DotSpot, drawDots } from "../charts";
import { bestBoards, boardCell, oopsShow, worth, worthCell, worthColumns, worthPicker } from "../data/worth";
import { css, fit } from "../draw";
import { currentPlayer } from "./player";
import { fittedTable } from "./fit-columns";
import { allPlays } from "./sessions";
import { ppTotal } from "../data/trainer";

let root: HTMLElement;
let checkins: Checkin[] = [];
let shown: Session | null = null;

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

const pad = (n: number) => String(n).padStart(2, "0");
const clock = (t: number) => {
  const d = new Date(t * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** A length of time in words: "1 h 20 min", "35 min", "under a minute". */
export function duration(seconds: number): string {
  const m = Math.round(seconds / 60);
  if (m < 1) return "under a minute";
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function card(label: string, value: (Node | string)[], note = ""): HTMLElement {
  return el("div", { class: "pi-card" }, [el("span", { class: "pi-k" }, [label]), el("strong", {}, value), ...(note ? [el("span", { class: "cs-note" }, [note])] : [])]);
}

// ---- the charts ---------------------------------------------------------------

/** One line across the session's plays. */
function drawLine(id: string, values: (number | null)[], format: (v: number) => string, colour: string) {
  const canvas = root.querySelector<HTMLCanvasElement>(id);
  if (!canvas) return;
  const { g, W, H } = fit(canvas, 150);
  const have = values.filter((v): v is number => v !== null);
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "middle";
  if (have.length < 1) {
    g.fillStyle = css("--muted");
    g.fillText("No numbers yet.", 8, H / 2);
    return;
  }
  let lo = Math.min(...have);
  let hi = Math.max(...have);
  if (hi - lo < 1e-9) {
    lo -= 1;
    hi += 1;
  }
  const room = (hi - lo) * 0.12;
  lo -= room;
  hi += room;
  const left = 56;
  const X = (i: number) => left + (values.length === 1 ? 0.5 : i / (values.length - 1)) * (W - left - 12);
  const Y = (v: number) => 10 + (1 - (v - lo) / (hi - lo)) * (H - 30);
  // frame and scale
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.strokeRect(left, 10, W - left - 12, H - 30);
  g.fillStyle = css("--muted");
  g.textAlign = "right";
  g.fillText(format(hi - room), left - 6, Y(hi - room));
  g.fillText(format(lo + room), left - 6, Y(lo + room));
  g.textAlign = "left";
  // the session
  g.strokeStyle = colour;
  g.lineWidth = 2;
  g.lineJoin = "round";
  g.beginPath();
  let started = false;
  values.forEach((v, i) => {
    if (v === null) return;
    if (started) g.lineTo(X(i), Y(v));
    else g.moveTo(X(i), Y(v));
    started = true;
  });
  g.stroke();
  g.fillStyle = colour;
  values.forEach((v, i) => {
    if (v === null) return;
    g.beginPath();
    g.arc(X(i), Y(v), 3, 0, 7);
    g.fill();
  });
  g.fillStyle = css("--muted");
  g.textBaseline = "top";
  g.fillText("first play", left, H - 16);
  g.textAlign = "right";
  g.fillText("latest", W - 12, H - 16);
  g.textAlign = "left";
}

// ---- General value against the map's level --------------------------------------------
//
// iyc 2026-12-05: one dot per play of the session, its General value against its map's
// General level; the closer the play came to the most that map gives, the larger the dot.
// The core gives a clean play (nothing lost) the map's level, so that most is the dashed
// line where value and level are equal. Both numbers are the core's; the size only ranks
// the session's plays by how far each sat below its map's level.

/** The session's plays that have both numbers. */
function plotted(plays: Play[]): { play: Play; value: number; level: number }[] {
  return plays.flatMap((play) => {
    const value = boardValue(play, "general");
    const level = mapLevel(play, "general");
    return value === null || level === null ? [] : [{ play, value, level }];
  });
}

let dotSpots: { spots: DotSpot[]; plays: Play[] } = { spots: [], plays: [] };

function drawLevelDots() {
  const canvas = root.querySelector<HTMLCanvasElement>("#cs-dots");
  if (!canvas || !shown) return;
  const list = plotted(shown.plays);
  const below = list.map((p) => Math.max(0, p.level - p.value)); // a value over its level counts as at the line
  const [least, most] = [Math.min(...below), Math.max(...below)];
  const spots = drawDots(
    canvas,
    260,
    list.map((p, i) => ({
      x: p.level,
      y: p.value,
      size: most === least ? 1 : 1 - (below[i] - least) / (most - least),
      hollow: mapLevelUnsure(p.play, "general"),
      title: mapName(p.play),
      rows: [
        `${clock(p.play.date)}${modList(p.play).length ? " · " + modList(p.play).join(" ") : ""}`,
        `General value ${Math.round(p.value)}`,
        `Map level ${Math.round(p.level)}${mapLevelUnsure(p.play, "general") ? " (less sure)" : ""}`,
        `${p.play.accuracy === null ? "" : (p.play.accuracy * 100).toFixed(2) + "% · "}${hits(p.play).miss} misses`,
      ],
    })),
    { across: "map's General level", up: "General value", equal: "dashed: a clean play (value = map level)" },
    (v) => String(Math.round(v)),
  );
  dotSpots = { spots, plays: list.map((p) => p.play) };
  if (!canvas.dataset.clicks) {
    canvas.dataset.clicks = "1";
    canvas.addEventListener("click", (e) => {
      const r = canvas.getBoundingClientRect();
      const k = r.width ? canvas.clientWidth / r.width : 1; // the text-size setting scales the page
      const [x, y] = [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
      const hit = dotSpots.spots.find((s) => Math.hypot(s.x - x, s.y - y) <= s.r + 3);
      if (hit) root.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: dotSpots.plays[hit.index] }));
    });
  }
}

function levelDotsBox(session: Session): HTMLElement[] {
  const list = plotted(session.plays);
  if (!list.length) return [];
  const left = session.plays.length - list.length;
  const anyUnsure = list.some((p) => mapLevelUnsure(p.play, "general"));
  return [
    el("section", { class: "ci-sub" }, [
      el("h2", {}, ["General value against the map's level"]),
      el("canvas", { id: "cs-dots", class: "cs-dots" }),
      el("p", { class: "hint" }, [
        "One dot per play. Across: the map's General level. Up: the play's General value. A play that lost nothing sits on the dashed line; the bigger the dot, the closer the play came to it." +
          (anyUnsure ? " A ring is a map whose level the model is less sure of." : "") +
          (left ? ` ${left} of the ${session.plays.length} plays have no General value or map level yet (failed, not judged, or not counted) and are left out.` : "") +
          " Click a dot to open the play.",
      ]),
    ]),
  ];
}

function drawCharts() {
  if (!shown || root.hidden) return;
  drawLevelDots();
  const order = shown.plays; // oldest first
  drawLine("#cs-ur", order.map((p) => storedStats(p)?.unstable_rate ?? null), (v) => v.toFixed(0), css("--hit-300"));
  drawLine("#cs-acc", order.map((p) => (typeof p.accuracy === "number" ? p.accuracy * 100 : null)), (v) => `${v.toFixed(1)}%`, css("--hit-100"));
}

// ---- the screen ----------------------------------------------------------------

/** Today's check-in in one box, with a warning when a body area is at 7 or above. */
function checkinBox(): HTMLElement {
  const latest = latestCheckin(checkins);
  if (!latest || latest.date !== today()) {
    return el("section", { class: "ci-sub" }, [el("h2", {}, ["Today's check-in"]), el("p", { class: "hint" }, ["No check-in yet today. The Check-in tab takes about a minute."])]);
  }
  const worst = [...BODY_AREAS].sort((a, b) => (latest.scores[b.key] ?? 0) - (latest.scores[a.key] ?? 0))[0];
  const worstScore = latest.scores[worst.key] ?? 0;
  const high = areasAtThreshold(latest);
  const children: (Node | string)[] = [el("h2", {}, ["Today's check-in"])];
  if (high.length) {
    children.push(el("p", { class: "cs-warn" }, [`At 7 or above today: ${high.join(", ")}. Keep this session light, and stop if it gets worse.`]));
  }
  const line = el("p", { class: "hint" }, ["Highest body score: "]);
  const score = el("strong", { class: "cs-band" }, [`${worst.group === "tap" ? "tapping" : "aiming"} ${worst.label.toLowerCase()} ${worstScore}`]);
  score.dataset.band = bodyBand(worstScore);
  line.append(score, worstScore === 0 ? " (nothing reported)." : ".");
  children.push(line);
  return el("section", { class: "ci-sub" }, children);
}

let picker: HTMLElement | null = null; // the pp / oO!ps choice: made once and kept, so repainting doesn't pile up listeners

// How the session's plays are ordered: by time (newest first) until a column heading is clicked.
let sortKey = "time";
let sortDown = true;

/** The number or text a play is sorted by under each column; null sorts last either way. */
function sortValue(p: Play, key: string): number | string | null {
  if (key === "time") return p.date;
  if (key === "map") return `${p.artist ?? ""} ${p.title ?? ""} ${p.difficulty_name ?? ""}`.toLowerCase();
  if (key === "mods") return modList(p).join(" ");
  if (key === "grade") return p.rank;
  if (key === "accuracy") return p.accuracy;
  if (key === "misses") return hits(p).miss;
  if (key === "ur") return storedStats(p)?.unstable_rate ?? null;
  if (key === "worth") return worth === "pp" ? p.pp : oopsShow === "top3" ? (bestBoards(p)[0]?.value ?? null) : boardValue(p, "general"); // "top 3" sorts by the best board
  return boardValue(p, key.slice(2)); // "b:<board>"
}

function playsTable(list: Play[]): HTMLElement {
  const columns: { key: string; label: string; numeric: boolean; title?: string }[] = [
    { key: "time", label: "Time", numeric: true },
    { key: "map", label: "Map", numeric: false },
    { key: "mods", label: "Mods", numeric: false },
    { key: "grade", label: "Grade", numeric: false },
    { key: "accuracy", label: "Accuracy", numeric: true },
    { key: "misses", label: "Misses", numeric: true },
    ...worthColumns().map((c) => ({ key: c.board ? `b:${c.board}` : "worth", label: c.label, numeric: true, title: c.title })), // pp, or the oO!ps boards chosen
    { key: "ur", label: "UR", numeric: true },
  ];
  if (!columns.some((c) => c.key === sortKey)) [sortKey, sortDown] = ["time", true]; // the column sorted by is no longer shown
  const ordered = [...list].sort((x, y) => {
    const [a, b] = [sortValue(x, sortKey), sortValue(y, sortKey)];
    if (a === null || b === null) return a === b ? y.date - x.date : a === null ? 1 : -1; // plays without the value go last
    const d = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b));
    return d ? (sortDown ? -d : d) : y.date - x.date;
  });
  const rows = ordered.map((p) => {
    const h = hits(p);
    const st = storedStats(p);
    const cells = [
      el("td", { class: "n" }, [clock(p.date)]),
      el("td", { class: "sb-map", title: mapName(p) }, [
        // the name shortens with "..." in a narrow window; the O! always shows
        el("div", { class: "sb-mapline" }, [
          el("span", { class: "sb-mapname" }, [mapName(p)]),
          ...[osuButton(p.title ? p.beatmap_id : null)].filter((b): b is HTMLButtonElement => !!b),
        ]),
      ]),
      el("td", {}, [modList(p).join(" ")]),
      el("td", {}, [grade(p)]),
      el("td", { class: "n" }, [p.accuracy === null ? "" : `${(p.accuracy * 100).toFixed(2)}%`]),
      el("td", { class: "n" }, [el("span", { class: h.miss ? "sb-miss" : "" }, [String(h.miss)])]),
      ...worthColumns().map((c) => (c.board ? boardCell(p, c.board) : worthCell(p))),
      el("td", { class: "n" }, [typeof st?.unstable_rate === "number" ? st.unstable_rate.toFixed(1) : ""]),
    ];
    cells.forEach((cell, i) => (cell.dataset.col = columns[i].key));
    const tr = el("tr", { class: "sb-row", tabIndex: 0 }, cells);
    const open = () => root.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: p }));
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open();
    });
    return tr;
  });
  const head = el("tr");
  for (const c of columns) {
    // number columns are right-aligned, heading and values alike
    const th = el("th", { class: c.numeric ? "n" : "" });
    const b = el("button", { type: "button", class: "sb-sort", textContent: c.label, title: c.title ?? "" });
    if (c.key === sortKey) {
      b.append(sortDown ? " ▾" : " ▴");
      th.setAttribute("aria-sort", sortDown ? "descending" : "ascending");
    }
    b.addEventListener("click", () => {
      if (sortKey === c.key) sortDown = !sortDown;
      else [sortKey, sortDown] = [c.key, c.key !== "map" && c.key !== "mods"]; // numbers start highest first, names from A
      paint();
    });
    th.append(b);
    th.dataset.col = c.key;
    head.append(th);
  }
  // Same columns and order as Plays; this table has only UR and Grade of them.
  return fittedTable(el("table", { class: "sb-table" }, [el("thead", {}, [head]), el("tbody", {}, rows)]), [
    { key: "ur", label: "UR" },
    { key: "grade", label: "Grade" },
  ]);
}

/**
 * An estimate of the pp this session added: the player's pp total (best play
 * per map, each worth 95% of the one above, as osu! adds it up) with the
 * session's plays, minus the total from the plays before it. Only plays whose
 * replays the app has are known, and bonus pp is left out.
 */
function ppCard(session: Session): HTMLElement {
  const best = (list: Play[]) => {
    const per = new Map<string, number>();
    for (const p of list) if (p.map_hash && typeof p.pp === "number" && p.pp > (per.get(p.map_hash) ?? 0)) per.set(p.map_hash, p.pp);
    return ppTotal([...per.values()]);
  };
  const before = allPlays().filter((p) => p.date < session.start);
  const gained = best([...before, ...session.plays]) - best(before);
  const waiting = session.plays.some((p) => p.pp === null && p.pp_why === null);
  return card("pp gained (estimate)", [gained >= 0.05 ? `+${gained.toFixed(1)}` : "0"], waiting ? "pp is still being worked out" : "from the plays oO!ps has; no bonus pp");
}

function paint() {
  const player = currentPlayer();
  const head = el("div", { class: "sb-head" }, [el("h1", {}, ["Current session"]), osuLegend()]);
  if (!player) {
    shown = null;
    root.replaceChildren(head, el("p", { class: "empty" }, ["Choose your player first (Settings)."]));
    return;
  }
  const plays = allPlays();
  const grouped = sessions(plays);
  const latest = grouped[0];
  if (!latest) {
    shown = null;
    root.replaceChildren(head, checkinBox(), el("p", { class: "empty" }, ["No plays yet. Finish a map in osu!lazer and it will show up here within about 20 seconds."]));
    return;
  }
  const now = Date.now() / 1000;
  const live = sessionInProgress(latest, now);
  shown = latest;
  const s = summarise(latest.plays);
  const day = new Date(latest.start * 1000).toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
  const sinceLast = Math.max(0, now - latest.end);
  const title = live
    ? `In progress since ${clock(latest.start)}. Last play ${sinceLast < 90 ? "just now" : `${duration(sinceLast)} ago`}.`
    : `No session in progress. Your last one was ${day}, ${clock(latest.start)} to ${clock(latest.end)}.`;

  const cards = el("div", { class: "pi-cards" }, [
    card("Plays", [String(s.plays)], s.failed ? `${s.passed} passed, ${s.failed} failed` : "all passed"),
    card("Session length", [duration(s.span)], "first play to latest"),
    card("Average accuracy", [s.accuracy === null ? "—" : `${(s.accuracy * 100).toFixed(2)}%`]),
    card("Average UR", [s.ur === null ? "—" : s.ur.toFixed(1)]),
    card("Misses", [el("span", { class: s.misses ? "sb-miss" : "" }, [String(s.misses)])]),
    card("Slider breaks", [String(s.slider_breaks)]),
    card("Slider ends dropped", [String(s.tails_dropped)]),
    card("Wrong-note misses", [String(s.wrongNoteMisses)]),
    card("Extra presses", [String(s.extra_presses)]),
    ppCard(latest),
  ]);

  root.replaceChildren(
    head,
    el("p", { class: "pi-title" }, [title]),
    checkinBox(),
    cards,
    ...(s.judged < s.plays ? [el("p", { class: "hint" }, [`Slider breaks, wrong-note misses and UR cover the ${s.judged} of ${s.plays} plays judged so far.`])] : []),
    ...levelDotsBox(latest),
    el("section", { class: "ci-sub" }, [el("div", { class: "pi-nav" }, [el("h2", {}, [live ? "This session's plays" : "That session's plays"]), (picker ??= worthPicker())]), playsTable(latest.plays), el("p", { class: "hint" }, ["Newest first until you click a column heading to sort by it; click the heading again to turn the order round. Click a play to open it in the Play inspector."])]),
  );
  drawCharts();
}

async function refreshCheckins() {
  try {
    checkins = await loadCheckins();
  } catch {
    checkins = []; // the Check-in tab explains a file that won't load
  }
  paint();
}

export function initSession(panel: HTMLElement) {
  root = panel;
  paint();
  refreshCheckins();
  document.addEventListener("oops:plays-updated", paint);
  document.addEventListener("oops:worth-changed", paint);
  document.addEventListener("oops:player-changed", paint);
  document.addEventListener("oops:checkin-saved", refreshCheckins);
  document.addEventListener("oops:text-size", drawCharts);
  document.addEventListener("oops:tab-shown", () => {
    if (!root.hidden) paint(); // also brings "last play … ago" up to date
  });
  window.addEventListener("resize", drawCharts);
  setInterval(() => {
    if (!root.hidden) paint(); // keeps "last play … ago" and "in progress" honest
  }, 60_000);
}
