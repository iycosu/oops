// The Skills tab: the player's oO!ps level on each board, and how it has moved.
import { css, fit } from "../draw";
import { termLink } from "../data/glossary";
import { LEFT_OUT_REASONS, checkCore, loadLevels, type BoardLevel, type Levels } from "../data/plays";
import { currentPlayer } from "./player";

let root: HTMLElement;
let levels: Levels | null = null;
let problem = "";
let loading = 0;
let checked: boolean | null = null; // did this build pass the model's reference check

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

/** A board's level over its counted plays, as a small line. */
function drawSeries(canvas: HTMLCanvasElement, b: BoardLevel) {
  const { g, W, H } = fit(canvas, 64);
  const v = b.series.map((p) => p.level);
  if (v.length < 2) return;
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const pad = 6;
  const X = (i: number) => pad + (i / (v.length - 1)) * (W - 2 * pad);
  const Y = (x: number) => H - pad - ((x - lo) / (hi - lo || 1)) * (H - 2 * pad);
  g.strokeStyle = css("--accent");
  g.lineWidth = 1.6;
  g.lineJoin = "round";
  g.beginPath();
  v.forEach((x, i) => (i ? g.lineTo(X(i), Y(x)) : g.moveTo(X(i), Y(x))));
  g.stroke();
  g.fillStyle = css("--accent");
  g.beginPath();
  g.arc(X(v.length - 1), Y(v[v.length - 1]), 2.6, 0, 7);
  g.fill();
}

function boardCard(name: string, b: BoardLevel | undefined, minPlays: number): HTMLElement {
  const card = el("section", { class: "sk-card" }, [el("h2", {}, [name])]);
  if (!b || b.level === null) {
    card.append(el("strong", { class: "sk-level" }, ["—"]), el("p", { class: "hint" }, ["No counted plays yet."]));
    return card;
  }
  card.append(el("strong", { class: "sk-level" }, [String(Math.round(b.level))]));
  const first = b.series[0]?.level;
  const moved = typeof first === "number" ? Math.round(b.level - first) : 0;
  card.append(
    el("p", { class: "hint" }, [
      `${b.plays_counted} ${b.plays_counted === 1 ? "play" : "plays"} counted`,
      b.series.length > 1 ? ` · ${moved >= 0 ? "+" : "−"}${Math.abs(moved)} since the first` : "",
    ]),
  );
  if (!b.enough) card.append(el("p", { class: "sk-early" }, [`Not settled yet: it needs ${minPlays} counted plays.`]));
  const canvas = el("canvas", { class: "sk-line" });
  card.append(canvas);
  requestAnimationFrame(() => drawSeries(canvas, b));
  return card;
}

/** How many plays were left out of levels, by reason. */
function leftOut(l: Levels): HTMLElement | null {
  const counts = new Map<string, number>();
  for (const reasons of Object.values(l.reasons ?? {})) for (const r of reasons) counts.set(r, (counts.get(r) ?? 0) + 1);
  if (!counts.size) return null;
  const parts = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${n} ${LEFT_OUT_REASONS[r] ?? r}`);
  return el("p", { class: "hint" }, [`Plays that are valued but don't move your levels: ${parts.join(" · ")}. A play can have more than one reason.`]);
}

function paint() {
  const head = el("div", { class: "sb-head" }, [el("h1", {}, ["Skills"])]);
  const player = currentPlayer();
  if (!player) return root.replaceChildren(head, el("p", { class: "empty" }, ["Choose your player first (Settings)."]));
  if (problem) return root.replaceChildren(head, el("p", { class: "empty" }, [`Levels can't be shown: ${problem}`]));
  if (!levels) return root.replaceChildren(head, el("p", { class: "empty" }, ["Working out your levels…"]));
  const l = levels;
  const any = Object.values(l.boards).some((b) => b.level !== null);
  const nodes: (Node | string)[] = [head];
  if (checked === false) {
    nodes.push(el("p", { class: "cs-warn" }, ["This build has not been through the model's reference check, so treat these numbers as unconfirmed."]));
  }
  nodes.push(
    el("p", { class: "hint" }, [
      "Your ",
      termLink("oops-level", "oO!ps level"),
      " on each skill, in points, from every counted play. The line shows how it moved, play by play. Levels appear as plays are judged and valued on the Plays tab.",
    ]),
  );
  if (!any) nodes.push(el("p", { class: "empty" }, ["No counted plays yet. Plays are valued in the background on the Plays tab; come back when that has finished."]));
  nodes.push(el("div", { class: "sk-grid" }, l.board_list.map((b) => boardCard(b.name, l.boards[b.id], l.min_plays))));
  const out = leftOut(l);
  if (out) nodes.push(out);
  if (l.stamp) nodes.push(el("p", { class: "hint" }, [`Model ${l.stamp.model}, core ${l.stamp.core_version}.`]));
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

export function initSkills(panel: HTMLElement) {
  root = panel;
  paint();
  checkCore()
    .then((v) => {
      checked = !!v.reference_check?.passed;
      if (!root.hidden) paint();
    })
    .catch(() => {});
  let stale = true;
  document.addEventListener("oops:tab-shown", () => {
    if (!root.hidden && stale) {
      stale = false;
      refresh();
    } else if (!root.hidden) paint(); // redraws the lines at the current size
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
}
