// The Top plays tab: one board at a time. The board's number big at the top,
// how it moved over time under it, then the best plays on that board.
import { css, fit } from "../draw";
import { termLink } from "../data/glossary";
import { beatmapInGame, openLink } from "../data/links";
import { BoardPlay, Levels, boardPlays, decayingSum, decayingSumOverTime, grade, hits, loadLevels, mapName, modList, storedStats } from "../data/plays";
import { currentPlayer } from "./player";
import { allPlays } from "./sessions";

const TOP = 200; // how many plays the list shows

let root: HTMLElement;
let levels: Levels | null = null;
let problem = "";
let board = "general";
let loading = 0;
let stale = true;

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
function drawLine(canvas: HTMLCanvasElement, points: { date: number; value: number }[]) {
  const { g, W, H } = fit(canvas, 220);
  if (points.length < 2) return;
  const lo = Math.min(...points.map((p) => p.value));
  const hi = Math.max(...points.map((p) => p.value));
  const [left, right, top, bottom] = [56, 10, 12, 24];
  // evenly by play, not by day: a month away is not a flat stretch
  const X = (i: number) => left + (i / (points.length - 1)) * (W - left - right);
  const Y = (v: number) => H - bottom - ((v - lo) / (hi - lo || 1)) * (H - top - bottom);
  g.strokeStyle = css("--line");
  g.lineWidth = 1;
  g.strokeRect(left, top, W - left - right, H - top - bottom);
  g.strokeStyle = css("--accent");
  g.lineWidth = 1.8;
  g.lineJoin = "round";
  g.beginPath();
  points.forEach((p, i) => (i ? g.lineTo(X(i), Y(p.value)) : g.moveTo(X(i), Y(p.value))));
  g.stroke();
  g.fillStyle = css("--muted");
  g.font = "11px ui-monospace, monospace";
  g.textBaseline = "middle";
  g.textAlign = "right";
  g.fillText(num(hi), left - 6, top + 4);
  g.fillText(num(lo), left - 6, H - bottom - 4);
  g.textBaseline = "top";
  g.textAlign = "left";
  g.fillText(day(points[0].date), left, H - bottom + 6);
  g.textAlign = "right";
  g.fillText(day(points[points.length - 1].date), W - right, H - bottom + 6);
}

function playRow(rank: number, p: BoardPlay, inSum: boolean): HTMLTableRowElement {
  const play = p.play;
  const name = el("td", { class: "sb-map" });
  const page = beatmapInGame(play.title ? play.beatmap_id : null);
  if (page) {
    const link = el("button", { type: "button", class: "sb-link", textContent: mapName(play), title: "Open this map in osu!" });
    link.addEventListener("click", (e) => {
      e.stopPropagation();
      openLink(page).catch(() => {});
    });
    name.append(link);
  } else name.append(mapName(play));
  if (!inSum) name.append(el("span", { class: "sb-tag", title: "A better play of the same map is higher up" }, ["not your best of this map"]));
  const st = storedStats(play);
  const h = hits(play);
  const row = el("tr", { class: "sb-row", tabIndex: 0 }, [
    el("td", { class: "n" }, [String(rank)]),
    el("td", { class: "n" }, [el("strong", {}, [num(p.value)])]),
    name,
    el("td", {}, [modList(play).join(" ")]),
    el("td", {}, [grade(play)]),
    el("td", { class: "n" }, [play.accuracy === null ? "" : `${(play.accuracy * 100).toFixed(2)}%`]),
    el("td", { class: "n" }, [el("span", { class: h.miss ? "sb-miss" : "" }, [String(h.miss)])]),
    el("td", { class: "n" }, [typeof st?.unstable_rate === "number" ? st.unstable_rate.toFixed(1) : ""]),
    el("td", { class: "n" }, [day(play.date)]),
  ]);
  const open = () => root.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: play }));
  row.addEventListener("click", open);
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter") open();
  });
  return row;
}

function paint() {
  const head = el("div", { class: "sb-head" }, [el("h1", {}, ["Top plays"])]);
  const player = currentPlayer();
  if (!player) return root.replaceChildren(head, el("p", { class: "empty" }, ["Choose your player first (Settings)."]));
  if (problem) return root.replaceChildren(head, el("p", { class: "empty" }, [`This can't be shown: ${problem}`]));
  if (!levels) return root.replaceChildren(head, el("p", { class: "empty" }, ["Working out your boards…"]));
  const l = levels;
  if (!l.board_list.some((b) => b.id === board)) board = l.board_list[0]?.id ?? "general";
  const pick = el("div", { class: "ci-seg" }, l.board_list.map((b) => {
    const button = el("button", { type: "button", textContent: b.name });
    button.setAttribute("aria-pressed", String(b.id === board));
    button.addEventListener("click", () => {
      board = b.id;
      paint();
    });
    return button;
  }));
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "Which board");
  head.append(pick);

  const name = l.board_list.find((b) => b.id === board)?.name ?? board;
  const rule = l.leaderboard ?? null;
  const counted = boardPlays(allPlays(), l, board, rule?.value_field ?? "value");
  const level = l.boards[board];
  const nodes: (Node | string)[] = [head];

  // the number at the top, and how it moved
  const canvas = el("canvas", { class: "bd-line" });
  if (rule) {
    const over = decayingSumOverTime(counted, rule);
    nodes.push(
      el("section", { class: "ci-sub" }, [
        el("h2", {}, [`${name}: decaying sum`]),
        el("strong", { class: "bd-big" }, [counted.length ? num(decayingSum(counted, rule)) : "—"]),
        el("p", { class: "hint" }, [
          `Your best play on each map, ranked; each counts ${Math.round((1 - rule.decay) * 100)}% less than the one above it. It only goes up. `,
          level?.level != null ? `Your level on this board (it moves with recent plays): ${num(level.level)}.` : "",
        ]),
        canvas,
        el("p", { class: "hint" }, ["The sum after each counted play, worked back over your whole history. Plays are spaced evenly, not by date."]),
      ]),
    );
    requestAnimationFrame(() => drawLine(canvas, over.map((p) => ({ date: p.date, value: p.sum }))));
  } else {
    const series = level?.series ?? [];
    nodes.push(
      el("section", { class: "ci-sub" }, [
        el("h2", {}, [`${name}: level`]),
        el("strong", { class: "bd-big" }, [level?.level != null ? num(level.level) : "—"]),
        el("p", { class: "cs-warn" }, [
          "The decaying sum is not shown yet: the model's release does not define it (how fast plays decay, and what counts as one map). It will appear here, with its history, as soon as a release does. Until then this is your level on the board, which moves with recent plays.",
        ]),
        canvas,
        el("p", { class: "hint" }, ["Your level after each counted play. Plays are spaced evenly, not by date."]),
      ]),
    );
    requestAnimationFrame(() => drawLine(canvas, series.map((p) => ({ date: p.played_at_unix, value: p.level }))));
  }

  // the best plays on the board
  const ranked = [...counted].sort((a, b) => b.value - a.value);
  const seen = new Set<string>();
  const rows = ranked.slice(0, TOP).map((p, i) => {
    // "one map" as the release's rule has it; until a release says, a map with its mods
    const key = rule?.best_play_per === "map" ? p.mapHash : rule?.best_play_per === "play" ? p.play.replay_hash : p.mapKey;
    const first = !seen.has(key);
    seen.add(key);
    return playRow(i + 1, p, first);
  });
  nodes.push(
    el("section", { class: "ci-sub" }, [
      el("h2", {}, [`Your best ${Math.min(TOP, ranked.length)} plays on ${name}`]),
      ranked.length
        ? el("div", { class: "ci-tablewrap" }, [
            el("table", { class: "sb-table" }, [
              el("thead", {}, [
                el("tr", {}, [
                  ...["#", "Value"].map((h) => el("th", { class: "n" }, [h])),
                  ...["Map", "Mods", "Grade"].map((h) => el("th", {}, [h])),
                  ...["Accuracy", "Misses", "UR", "Date"].map((h) => el("th", { class: "n" }, [h])),
                ]),
              ]),
              el("tbody", {}, rows),
            ]),
          ])
        : el("p", { class: "empty" }, ["No counted plays on this board yet."]),
      el("p", { class: "hint" }, [
        `${num(ranked.length)} of your plays count on this board. Value is the play's `,
        termLink("oops-level", "oO!ps value"),
        " on the board, in points. Click a map's name to open it in osu!, or anywhere else on a play to open it in the Play inspector.",
      ]),
    ]),
  );
  root.replaceChildren(...nodes);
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

