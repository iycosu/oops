// The Top plays tab: one board at a time. The board's number big at the top,
// how it moved over time under it, then the best plays on that board.
import { css, fit } from "../draw";
import { setProbe } from "../charts";
import { skillTerm, termLink } from "../data/glossary";
import { osuButton, osuLegend } from "../osu-link";
import { Levels, Play, grade, hits, loadLevels, modList, storedStats } from "../data/plays";
import { keepPlace, recordPlace } from "../nav";
import { currentPlayer } from "./player";
import { allPlays } from "./sessions";
import { toneClass } from "./grade-tone";

const TOP = 200; // how many plays the list shows, and how many maps the sum must hold before its graph starts
const SPANS = [90, 30]; // the graph can show only the changes of the last so many days

let root: HTMLElement;
let levels: Levels | null = null;
let problem = "";
let board = "general";
let loading = 0;
let stale = true;
let span: "all" | number = "all"; // the graph: all time, or only the changes of the last 90 or 30 days (the same on every board)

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

const num = (n: number) => Math.round(n).toLocaleString("en-US");
const day = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

/** A number over time as a line, with its lowest and highest value and first and last day written on. */
/**
 * The line over time, each play at its date (iyc 2026-12-05: "make them spaced by date").
 * The number holds between plays, so it is drawn in steps. The time axis runs from `from`
 * (or the first play) to `to` (or the last).
 */
function drawLine(canvas: HTMLCanvasElement, points: { date: number; value: number }[], from?: number, to?: number) {
  const { g, W, H } = fit(canvas, 220);
  if (points.length < 2) return setProbe(canvas, null);
  const lo = Math.min(...points.map((p) => p.value));
  const hi = Math.max(...points.map((p) => p.value));
  const [left, right, top, bottom] = [56, 10, 12, 24];
  const [t0, t1] = [from ?? points[0].date, to ?? points[points.length - 1].date];
  const X = (t: number) => left + ((t - t0) / (t1 - t0 || 1)) * (W - left - right);
  const Y = (v: number) => H - bottom - ((v - lo) / (hi - lo || 1)) * (H - top - bottom);
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.strokeRect(left, top, W - left - right, H - top - bottom);
  g.strokeStyle = css("--accent");
  g.lineWidth = 1.8;
  g.lineJoin = "round";
  g.beginPath();
  points.forEach((p, i) => {
    if (!i) return g.moveTo(X(p.date), Y(p.value));
    g.lineTo(X(p.date), Y(points[i - 1].value)); // held until this play
    g.lineTo(X(p.date), Y(p.value));
  });
  g.lineTo(X(t1), Y(points[points.length - 1].value)); // and on to the end of the axis
  g.stroke();
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "middle";
  g.textAlign = "right";
  g.fillText(num(hi), left - 6, top + 4);
  g.fillText(num(lo), left - 6, H - bottom - 4);
  g.textBaseline = "top";
  g.textAlign = "left";
  g.fillText(day(t0), left, H - bottom + 6);
  g.textAlign = "right";
  g.fillText(day(t1), W - right, H - bottom + 6);
  // with the pointer: the day under it, and the number as it stood then
  setProbe(canvas, (x) => {
    if (x < left || x > W - right) return null;
    const t = t0 + ((x - left) / (W - left - right || 1)) * (t1 - t0);
    let i = -1;
    while (i + 1 < points.length && points[i + 1].date <= t) i++;
    if (i < 0) return null;
    return { x, top, bottom: H - bottom, title: day(t), rows: [{ colour: css("--accent"), text: num(points[i].value) }] };
  });
}

/** The map (with its mods) a stored play was on: the core's map key as text. */
function mapOf(scored: string | null | undefined): string | null {
  if (!scored) return null;
  try {
    const key = (JSON.parse(scored) as { map_key?: unknown }).map_key;
    return key ? JSON.stringify(key) : null;
  } catch {
    return null;
  }
}

/** How long ago, in the largest unit that fits: "9 hours ago", "36 days ago", "2 years ago". */
function ago(seconds: number): string {
  const d = Math.max(0, Date.now() / 1000 - seconds);
  const say = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (d < 3600) return say(Math.max(1, Math.round(d / 60)), "minute");
  if (d < 86400) return say(Math.round(d / 3600), "hour");
  if (d < 86400 * 365) return say(Math.round(d / 86400), "day");
  return say(Math.round(d / (86400 * 365)), "year");
}

/**
 * One entry of the board's ranked list, laid out like a best-plays list on a
 * profile page: grade, then the song with its difficulty and age under it,
 * mods, then accuracy and the play's value with its weight under them, and
 * at the far right, largest, what the play adds to the sum.
 */
function playRow(rank: number, play: Play, value: number, weight: number, adds: number): HTMLElement {
  const g = grade(play);
  const title = el("span", { class: "bd-title" }, [play.title ?? "Map no longer in osu!lazer"]);
  const name = el("div", { class: "bd-song" }, [title, play.title ? el("span", { class: "bd-artist" }, [` by ${play.artist ?? "?"}`]) : ""]);
  const st = storedStats(play);
  const h = hits(play);
  const under = el("div", { class: "bd-under" }, [
    el("span", { class: "bd-diff" }, [play.difficulty_name ?? ""]),
    el("span", { title: day(play.date) }, [ago(play.date)]),
    el("span", { class: h.miss ? "sb-miss" : "" }, [`${h.miss} ${h.miss === 1 ? "miss" : "misses"}`]),
    ...(typeof st?.unstable_rate === "number" ? [el("span", {}, [`UR ${st.unstable_rate.toFixed(1)}`])] : []),
  ]);
  const inGame = osuButton(play.title ? play.beatmap_id : null);
  if (inGame) name.append(inGame);
  const row = el("div", { class: "bd-row", tabIndex: 0 }, [
    el("span", { class: "bd-rank" }, [String(rank)]),
    el("div", { class: "bd-name" }, [name, under]),
    el("span", { class: "bd-mods" }, modList(play).map((m) => el("span", { class: "sb-tag" }, [m]))),
    el("div", { class: "bd-nums" }, [
      el("div", {}, [
        // iyc 2026-12-05: the grade pill sits just left of the accuracy
        el("span", { class: `bd-grade ${toneClass(play)}` }, [g || "–"]),
        el("span", { class: `bd-acc ${toneClass(play)}` }, [play.accuracy === null ? "" : `${(play.accuracy * 100).toFixed(2)}%`]),
        el("strong", { class: "bd-value", title: "The play's oO!ps value on this board" }, [num(value)]),
      ]),
      el("div", { class: "bd-weight" }, [`weighted ${Math.round(weight * 100)}%`]),
    ]),
    el("strong", { class: "bd-adds", title: "What this play adds to the sum: its value times its weight" }, [adds >= 10 ? num(adds) : adds.toFixed(1)]),
  ]);
  row.setAttribute("role", "button");
  const open = () => root.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: play }));
  row.addEventListener("click", open);
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter") open();
  });
  return row;
}

function paint() {
  const head = el("div", { class: "sb-head" }, [el("h1", {}, ["Top plays"]), osuLegend()]);
  const player = currentPlayer();
  if (!player) return root.replaceChildren(head, el("p", { class: "empty" }, ["Choose your player first (Settings)."]));
  if (problem) return root.replaceChildren(head, el("p", { class: "empty" }, [`This can't be shown: ${problem}`]));
  if (!levels) return root.replaceChildren(head, el("p", { class: "empty" }, ["Working out your boards…"]));
  const l = levels;
  if (!l.board_list.some((b) => b.id === board)) board = l.board_list[0]?.id ?? "general";
  // the boards down the left, like the Skills tab, each with its decaying sum
  const side = el("nav", { class: "sk-side" }, l.board_list.map((b) => {
    const total = l.boards[b.id]?.leaderboard?.total;
    const button = el("button", { type: "button", class: "sk-nav" }, [el("span", {}, [b.name]), el("strong", {}, [typeof total === "number" ? num(total) : "—"])]);
    button.setAttribute("aria-current", String(b.id === board));
    button.addEventListener("click", () => {
      board = b.id;
      recordPlace();
      paint();
      root.scrollTop = 0;
    });
    return button;
  }));
  side.setAttribute("aria-label", "Which board");

  const name = l.board_list.find((b) => b.id === board)?.name ?? board;
  const level = l.boards[board];
  const sum = level?.leaderboard ?? null; // the core's own number; null when the release doesn't define it
  const nodes: (Node | string)[] = [head];

  // the number at the top, and how it moved
  const canvas = el("canvas", { class: "bd-line" });
  const series = level?.series ?? [];
  if (sum) {
    nodes.push(
      el("section", { class: "ci-sub" }, [
        // the number and its unit: "14,590 oO!ps" on General, "12,030 oO!ps:speed" on a skill; the unit opens
        // that skill's Glossary entry (iyc 2026-12-05; the "oops-sum" entry stays in the Glossary, unlinked)
        el("div", { class: "bd-total" }, [
          el("strong", { class: "bd-big" }, [sum.total === null ? "—" : num(sum.total)]),
          termLink(skillTerm(board), board === "general" ? "oO!ps" : `oO!ps:${name.toLowerCase()}`),
        ]),
        canvas,
        el("p", { class: "hint", hidden: true }), // only when there is nothing to draw
      ]),
    );
    // Which part of the history the graph shows. The sum itself always holds every earlier play.
    const byHash = new Map(allPlays().map((p) => [p.replay_hash, p.scored]));
    const points = series.filter((p) => typeof p.leaderboard === "number");
    let shown = points;
    let from: number | undefined;
    let to: number | undefined;
    if (span !== "all") {
      const since = Date.now() / 1000 - span * 86400;
      shown = points.filter((p) => p.played_at_unix >= since);
      // the line starts at the window's left edge, where the number stood then
      const earlier = points.filter((p) => p.played_at_unix < since);
      const before = earlier[earlier.length - 1];
      if (before && shown.length) shown = [{ ...before, played_at_unix: since }, ...shown];
      [from, to] = [since, Date.now() / 1000]; // the whole window, so a quiet week shows as a flat stretch
    } else {
      // All time starts at the play that first filled the sum with 200 maps: the steep climb
      // before that is the list filling up, and it flattens everything after it.
      const maps = new Set<string>();
      const full = points.findIndex((p) => {
        maps.add(mapOf(byHash.get(p.replay_sha256)) ?? p.replay_sha256);
        return maps.size >= TOP;
      });
      if (full > 0) shown = points.slice(full);
      to = Date.now() / 1000; // up to today, so time without plays shows as a flat stretch
    }
    const spans: ("all" | number)[] = ["all", ...SPANS];
    const seg = el("div", { class: "ci-seg" }, spans.map((v) => el("button", { type: "button", textContent: v === "all" ? "All time" : `Last ${v} days` })));
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Which part of the history the graph shows");
    spans.forEach((v, i) => {
      const b = seg.children[i] as HTMLButtonElement;
      b.setAttribute("aria-pressed", String(span === v));
      b.addEventListener("click", () => {
        span = v;
        paint();
      });
    });
    canvas.before(seg);
    const hint = canvas.nextElementSibling as HTMLElement | null;
    if (hint) {
      hint.hidden = shown.length >= 2;
      hint.textContent = span !== "all" ? `No counted play in the last ${span} days changed anything to draw.` : "Not enough plays to draw yet.";
    }
    requestAnimationFrame(() => drawLine(canvas, shown.map((p) => ({ date: p.played_at_unix, value: p.leaderboard as number })), from, to));
  } else {
    nodes.push(
      el("section", { class: "ci-sub" }, [
        el("h2", {}, [`${name}: level`]),
        el("strong", { class: "bd-big" }, [level?.level != null ? num(level.level) : "—"]),
        el("p", { class: "cs-warn" }, ["The decaying sum is not shown: this model release does not define it. This is your level on the board instead, which moves with recent plays."]),
        canvas,
      ]),
    );
    requestAnimationFrame(() => drawLine(canvas, series.map((p) => ({ date: p.played_at_unix, value: p.level })), undefined, Date.now() / 1000));
  }

  // the best plays on the board: the core's own ranked list (the best play per map), with what each adds
  const byHash = new Map(allPlays().map((p) => [p.replay_hash, p]));
  const ranked = (sum?.ranked ?? []).slice(0, TOP);
  const rows = ranked.flatMap((e) => {
    const play = byHash.get(e.replay_sha256);
    return play ? [playRow(e.rank, play, e.value, e.weight, e.adds)] : [];
  });
  nodes.push(
    el("section", { class: "ci-sub" }, [
      el("h2", {}, [`Your best ${ranked.length} plays on ${name}`]),
      rows.length
        ? el("div", { class: "bd-list" }, rows)
        : el("p", { class: "empty" }, ["No counted plays on this board yet."]),
      el("p", { class: "hint" }, [
        "Your best play of each map, best first; a second play of the same map and mods is not listed. In each row: accuracy, then the play's ",
        termLink("oops-level", "oO!ps value"),
        " on the board in points, with its weight under it; the large number on the right is what the play adds to the sum (value times weight). Click a play to open it in the Play inspector.",
      ]),
    ]),
  );
  root.replaceChildren(el("div", { class: "sk-layout" }, [side, el("div", { class: "sk-main" }, nodes)]));
}

async function refresh() {
  const player = currentPlayer();
  if (!player) {
    levels = null;
    return paint();
  }
  const run = ++loading;
  if (!levels) paint();
  try {
    const got = await loadLevels(player);
    if (run !== loading) return;
    [levels, problem] = [got, ""];
  } catch (err) {
    if (run !== loading) return;
    problem = String(err);
  }
  paint();
}

export function initBoards(panel: HTMLElement) {
  root = panel;
  // back and forward remember which board was open
  keepPlace("boards", () => board, (was) => {
    if (typeof was !== "string" || was === board) return;
    board = was;
    paint();
  });
  paint();
  document.addEventListener("oops:tab-shown", () => {
    if (root.hidden) return;
    if (stale) {
      stale = false;
      refresh();
    } else paint(); // redraws the line at the current size
  });
  document.addEventListener("oops:plays-updated", () => {
    if (root.hidden) stale = true;
    else refresh();
  });
  document.addEventListener("oops:player-changed", () => {
    levels = null;
    problem = "";
    if (root.hidden) stale = true;
    else refresh();
  });
  document.addEventListener("oops:text-size", () => {
    if (!root.hidden) paint();
  });
  window.addEventListener("resize", () => {
    if (!root.hidden && levels) paint();
  });
}

