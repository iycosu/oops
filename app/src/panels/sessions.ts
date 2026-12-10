// The Plays tab: every play of the chosen player, as one list or by session.
// Clicking a play opens it in the Play inspector.

import { askDue, QUICK_WATCH_MS, readDue, WATCH_MS } from "../data/autonext";
import { keepPlace, recordPlace } from "../nav";
import type { Player } from "../data/player";
import {
  OFF_BOARDS_REASONS,
  Play,
  Session,
  failed,
  grade,
  hits,
  judgeStep,
  judgeWaiting,
  keepFiles,
  lazerStamp,
  listPlays,
  mapName,
  mapStatusTag,
  modList,
  sessions,
  speed,
  storedStats,
  syncPlays,
  boardValue,
  ppStep,
  ppWaiting,
} from "../data/plays";
import { osuButton, osuLegend } from "../osu-link";
import { termLink } from "../data/glossary";
import { BOARDS, bestBoards, boardCell, oopsShow, worth, worthCell, worthPicker } from "../data/worth";
import { currentPlayer } from "./player";
import { fittedTable } from "./fit-columns";
import { toneClass } from "./grade-tone";
import { hasLevelDots, levelDots, levelRange } from "./level-dots";
import type { Attempt } from "../data/attempts";
import { attemptButton, attemptName, attemptText, attemptToggle, attemptsBetween, attemptsNote, isAttempt, mapNumbers, mixIn, reloadAttempts, sessionWindow, shownAttempts, showingAttempts } from "./attempt-rows";

type View = "sessions" | "all";
// "b:<board id>" sorts by a play's value on one board (the nine columns of the oO!ps "All" choice)
type SortKey = "date" | "map" | "mods" | "grade" | "acc" | "combo" | "miss" | "pp" | "ur" | "bpm" | "length" | `b:${string}`;


const PAGE = 200; // rows shown at a time in the all-plays list
const KEEP_BATCH = 50; // plays whose files are copied per step
const KEEP_PAUSE_MS = 150; // rest between steps, to stay light on the disk
const JUDGE_BATCH = 15; // plays judged per step (a second or two of one processor core)
const JUDGE_PAUSE_MS = 250; // rest between steps
const PP_BATCH = 40; // plays whose pp is worked out per step
const JUDGE_WITHOUT_ASKING = 40; // up to this many waiting plays are judged without asking first

let root: HTMLElement;
let plays: Play[] = [];
let grouped: Session[] = [];
let view: View = "all";
let picked = 0; // which session is open
let sortKey: SortKey = "date";
let sortDown = true;
let search = "";
let shown = PAGE;
let syncing = false;
let keepRun = 0; // bumped to stop an older file-copying loop
let seenStamp: string | null = null; // osu!lazer's database as of the last read
let watching = false;
let chosen: string | null = null; // the play last opened in the inspector
let judgeRun = 0; // bumped to stop an older judging loop
let judging = false;
let ppRun = 0; // bumped to stop an older pp loop
let ppBusy: Promise<void> = Promise.resolve(); // the pp step in flight, so judging can wait for it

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

const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const num = (n: number) => n.toLocaleString("en-US");
const pad = (n: number) => String(n).padStart(2, "0");

function day(seconds: number): string {
  return new Date(seconds * 1000).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

/** The date in a table row, kept short so the table fits the window: "Nov 27", with the year only when it isn't this year. */
function shortDay(seconds: number): string {
  const d = new Date(seconds * 1000);
  const thisYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", thisYear ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });
}

function clock(seconds: number): string {
  const d = new Date(seconds * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function duration(seconds: number): string {
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${pad(m % 60)} min`;
}

function mapLength(play: Play): number | null {
  return play.length_ms === null ? null : play.length_ms / 1000 / speed(play);
}

function lengthText(play: Play): string {
  const s = mapLength(play);
  return s === null ? "" : `${Math.floor(s / 60)}:${pad(Math.round(s % 60))}`;
}

function bpm(play: Play): number | null {
  return play.bpm === null ? null : play.bpm * speed(play);
}

// ---- the table -------------------------------------------------------------

type Column = { key: SortKey; label: string; numeric?: boolean; title?: string };

/** The columns shown, which follow the pp / oO!ps choice. */
function columns(): Column[] {
  const first: Column[] = [
    { key: "date", label: "Time" },
    { key: "map", label: "Map" },
    { key: "mods", label: "Mods" },
    { key: "grade", label: "Grade" },
    { key: "acc", label: "Accuracy", numeric: true },
  ];
  const hitsCol: Column = { key: "miss", label: "300 / 100 / 50 / miss", numeric: true };
  const ur: Column = { key: "ur", label: "UR", numeric: true };
  if (worth === "oops" && oopsShow === "all") {
    // nine board columns need the room: combo, BPM and length step aside
    return [...first, hitsCol, ...BOARDS.map((b) => ({ key: `b:${b.id}` as SortKey, label: b.short, numeric: true, title: `The play's oO!ps value on the ${b.name} board` })), ur];
  }
  const worthCol: Column =
    worth === "pp"
      ? { key: "pp", label: "pp", numeric: true }
      : oopsShow === "top3"
        ? { key: "pp", label: "Top 3 boards", numeric: true, title: "The play's three highest oO!ps values, and on which boards" }
        : { key: "pp", label: "General", numeric: true, title: "The play's oO!ps value on the General board" };
  return [...first, { key: "combo", label: "Combo", numeric: true }, hitsCol, worthCol, ur, { key: "bpm", label: "BPM", numeric: true }, { key: "length", label: "Length", numeric: true }];
}

function sortValue(p: Play, key: SortKey): number | string {
  switch (key) {
    case "date": return p.date;
    case "map": return mapName(p).toLowerCase();
    case "mods": return modList(p).join(" ");
    case "grade": return p.rank ?? -2;
    case "acc": return p.accuracy ?? -1;
    case "combo": return p.max_combo ?? -1;
    case "miss": return hits(p).miss;
    case "pp": return (worth === "pp" ? p.pp : oopsShow === "top3" ? bestBoards(p)[0]?.value : boardValue(p, "general")) ?? -1;
    case "ur": return storedStats(p)?.unstable_rate ?? -1;
    case "bpm": return bpm(p) ?? -1;
    case "length": return mapLength(p) ?? -1;
    default: return boardValue(p, key.slice(2)) ?? -1; // "b:<board id>"
  }
}

function sorted(list: Play[]): Play[] {
  const dir = sortDown ? -1 : 1;
  return [...list].sort((a, b) => {
    const [x, y] = [sortValue(a, sortKey), sortValue(b, sortKey)];
    return x < y ? -dir : x > y ? dir : b.date - a.date;
  });
}

/** One hit count in its colour: 300 blue, 100 green, 50 orange, miss red. A zero stays plain. */
function hit(count: number, cls: string): HTMLElement {
  return el("span", { class: count ? cls : "" }, [String(count)]);
}

function playRow(p: Play, withDay: boolean): HTMLTableRowElement {
  const h = hits(p);
  // the whole row, the map's name included, opens the play in the Play inspector; the O! opens the map in osu!
  // The name is what shortens (with "...") when the window is narrow; the O! and the tags always show in full.
  const line = el("div", { class: "sb-mapline" }, [el("span", { class: "sb-mapname" }, [mapName(p)])]);
  const name = el("td", { class: "sb-map", title: mapName(p) }, [line]);
  const inGame = osuButton(p.title ? p.beatmap_id : null, status);
  if (inGame) line.append(inGame);
  const statusTag = mapStatusTag(p);
  if (statusTag) line.append(el("span", { class: "sb-tag" }, [`${statusTag} map`]));
  if (p.off_boards) line.append(el("span", { class: "sb-tag" }, [OFF_BOARDS_REASONS[p.off_boards] ?? "Not counted"]));
  if (!p.in_lazer) line.append(el("span", { class: "sb-tag" }, ["Deleted from osu!lazer"]));
  const g = el("td", { class: `sb-grade ${toneClass(p)}` }, [grade(p)]);
  const b = bpm(p);
  const st = storedStats(p);
  const row = el("tr", { class: p.replay_hash === chosen ? "sb-row chosen" : "sb-row", tabIndex: 0 });
  const choose = () => {
    chosen = p.replay_hash;
    root.querySelectorAll(".sb-row.chosen").forEach((r) => r.classList.remove("chosen"));
    row.classList.add("chosen");
    root.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: p }));
  };
  row.addEventListener("click", choose);
  row.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target === row) choose();
  });
  const cells: Record<string, () => HTMLElement> = {
    date: () => el("td", { class: "n" }, [withDay ? `${shortDay(p.date)} ${clock(p.date)}` : clock(p.date)]),
    map: () => name,
    mods: () => el("td", {}, [modList(p).join(" ")]),
    grade: () => g,
    acc: () => el("td", { class: `n ${toneClass(p)}` }, [p.accuracy === null ? "" : `${(p.accuracy * 100).toFixed(2)}%`]),
    combo: () => el("td", { class: "n" }, [p.max_combo === null ? "" : `${num(p.max_combo)}x`]),
    miss: () => el("td", { class: "n" }, [hit(h.great, "h300"), " / ", hit(h.ok, "h100"), " / ", hit(h.meh, "h50"), " / ", hit(h.miss, "sb-miss")]),
    pp: () => worthCell(p),
    ur: () => el("td", { class: "n" }, [typeof st?.unstable_rate === "number" ? st.unstable_rate.toFixed(1) : ""]),
    bpm: () => el("td", { class: "n" }, [b === null ? "" : String(Math.round(b))]),
    length: () => el("td", { class: "n" }, [lengthText(p)]),
  };
  for (const c of columns()) {
    const cell = cells[c.key] ? cells[c.key]() : boardCell(p, c.key.slice(2));
    cell.dataset.col = c.key;
    row.append(cell);
  }
  return row;
}

/** An attempt among the plays: when, the map and its O!, and how long it was played. Nothing opens on a click. */
function attemptRow(a: Attempt, withDay: boolean, numbers: Map<string, number>): HTMLTableRowElement {
  const line = el("div", { class: "sb-mapline" }, [el("span", { class: "sb-mapname" }, [attemptName(a)])]);
  const inGame = attemptButton(a, numbers, status);
  if (inGame) line.append(inGame);
  line.append(el("span", { class: "sb-tag at-tag" }, [attemptText(a)]));
  const row = el("tr", { class: "sb-row at-row" });
  for (const c of columns()) {
    const cell =
      c.key === "date" ? el("td", { class: "n" }, [withDay ? `${shortDay(a.started_at)} ${clock(a.started_at)}` : clock(a.started_at)])
      : c.key === "map" ? el("td", { class: "sb-map", title: attemptName(a) }, [line])
      : el("td");
    cell.dataset.col = c.key;
    row.append(cell);
  }
  return row;
}

function attemptBox(a: Attempt, withDay: boolean, numbers: Map<string, number>): HTMLElement {
  const line = el("div", { class: "sb-mapline pb-map" }, [el("span", { class: "sb-mapname" }, [attemptName(a)])]);
  const inGame = attemptButton(a, numbers, status);
  if (inGame) line.append(inGame);
  const box = el("div", { class: "pb-box at-box" }, [
    el("div", { class: "pb-when" }, [withDay ? shortDay(a.started_at) : "", el("strong", {}, [clock(a.started_at)])]),
    el("div", { class: "pb-main" }, [line, el("div", { class: "pb-facts" }, [el("span", { class: "sb-tag at-tag" }, [attemptText(a)])])]),
  ]);
  box.title = attemptName(a);
  return box;
}

// When the window is too narrow for every column, these step aside one by one, in this order (iyc's order).
const DROP_ORDER = [
  { key: "miss", label: "300 / 100 / 50 / miss" },
  { key: "ur", label: "UR" },
  { key: "length", label: "Length" },
  { key: "bpm", label: "BPM" },
  { key: "combo", label: "Combo" },
  { key: "grade", label: "Grade" },
];

// ---- the plays as boxes (iyc 2026-12-08: "i meant a more each play being a box") ----

/** Table or boxes, chosen on the page and remembered. */
let layout: "table" | "boxes" = (() => {
  try {
    return localStorage.getItem("oops.playsLayout") === "boxes" ? "boxes" : "table";
  } catch {
    return "table";
  }
})();

/** A table cell's contents, moved into a span that keeps its classes (its colours). */
function inside(cell: HTMLElement): HTMLElement {
  const span = el("span", { class: cell.className.replace(/\bn\b/, "").trim() });
  if (cell.title) span.title = cell.title;
  span.append(...cell.childNodes);
  return span;
}

/** One labelled number in a box's lower line, e.g. "UR 102.4". Empty when there is nothing to show. */
function fact(label: string, value: HTMLElement | string): HTMLElement[] {
  const text = typeof value === "string" ? value : value.textContent ?? "";
  if (!text.trim()) return [];
  return [el("span", { class: "pb-fact" }, [el("span", { class: "pb-label" }, [label]), typeof value === "string" ? value : value])];
}

function playBox(p: Play, withDay: boolean): HTMLElement {
  const h = hits(p);
  const st = storedStats(p);
  const b = bpm(p);
  // the name, the O! and the tags, as in the table
  const line = el("div", { class: "sb-mapline pb-map" }, [el("span", { class: "sb-mapname" }, [mapName(p)])]);
  const inGame = osuButton(p.title ? p.beatmap_id : null, status);
  if (inGame) line.append(inGame);
  // the tags go on the line of facts, so the map's name keeps the top line to itself (and its O!)
  const tags: HTMLElement[] = [];
  const statusTag = mapStatusTag(p);
  if (statusTag) tags.push(el("span", { class: "sb-tag" }, [`${statusTag} map`]));
  if (p.off_boards) tags.push(el("span", { class: "sb-tag" }, [OFF_BOARDS_REASONS[p.off_boards] ?? "Not counted"]));
  if (!p.in_lazer) tags.push(el("span", { class: "sb-tag" }, ["Deleted from osu!lazer"]));
  const mods = modList(p).join(" ");
  const facts = el("div", { class: "pb-facts" }, [
    ...(mods ? [el("span", { class: "pb-mods" }, [mods])] : []),
    el("span", { class: `pb-grade ${toneClass(p)}` }, [grade(p) || "–"]),
    el("span", { class: `pb-acc ${toneClass(p)}` }, [p.accuracy === null ? "" : `${(p.accuracy * 100).toFixed(2)}%`]),
    el("span", { class: "pb-hits" }, [hit(h.great, "h300"), " / ", hit(h.ok, "h100"), " / ", hit(h.meh, "h50"), " / ", hit(h.miss, "sb-miss")]),
    ...fact("combo", p.max_combo === null ? "" : `${num(p.max_combo)}x`),
    ...fact("UR", typeof st?.unstable_rate === "number" ? st.unstable_rate.toFixed(1) : ""),
    ...fact("BPM", b === null ? "" : String(Math.round(b))),
    ...fact("length", lengthText(p)),
    ...tags,
  ]);
  // the right-hand side: pp, General, the top 3 boards, or all nine boards
  const value =
    worth === "oops" && oopsShow === "all"
      ? el("div", { class: "pb-boards" }, BOARDS.map((bd) => el("span", { class: "pb-board" }, [el("span", { class: "pb-label" }, [bd.short]), inside(boardCell(p, bd.id))])))
      : el("div", { class: "pb-value" }, [inside(worthCell(p)), el("span", { class: "pb-label" }, [worth === "pp" ? "pp" : oopsShow === "top3" ? "top 3 boards" : "General"])]);
  const box = el("div", { class: p.replay_hash === chosen ? "pb-box chosen" : "pb-box", tabIndex: 0 }, [
    el("div", { class: "pb-when" }, [withDay ? shortDay(p.date) : "", el("strong", {}, [clock(p.date)])]),
    el("div", { class: "pb-main" }, [line, facts]),
    value,
  ]);
  box.title = mapName(p);
  const choose = () => {
    chosen = p.replay_hash;
    root.querySelectorAll(".pb-box.chosen").forEach((r) => r.classList.remove("chosen"));
    box.classList.add("chosen");
    root.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: p }));
  };
  box.addEventListener("click", choose);
  box.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target === box) choose();
  });
  return box;
}

/** The plays as boxes, with a "Sort by" in place of the table's column headings. */
function boxes(list: (Play | Attempt)[], withDay: boolean): HTMLElement {
  const numbers = mapNumbers(plays);
  const pick = el("select", { class: "pb-sortby" });
  pick.setAttribute("aria-label", "Sort by");
  for (const c of columns()) pick.append(el("option", { value: c.key, textContent: c.label, selected: c.key === sortKey }));
  pick.addEventListener("change", () => {
    sortKey = pick.value as SortKey;
    sortDown = sortKey !== "map" && sortKey !== "mods";
    paint();
  });
  const dir = el("button", { type: "button", class: "set-button", textContent: sortDown ? "Highest first" : "Lowest first", title: "Turn the order around" });
  if (sortKey === "date") dir.textContent = sortDown ? "Newest first" : "Oldest first";
  if (sortKey === "map" || sortKey === "mods") dir.textContent = sortDown ? "Z to A" : "A to Z";
  dir.addEventListener("click", () => {
    sortDown = !sortDown;
    paint();
  });
  return el("div", {}, [
    el("div", { class: "pb-sort" }, [el("span", { class: "hint" }, ["Sort by"]), pick, dir]),
    el("div", { class: "pb-list" }, list.map((p) => (isAttempt(p) ? attemptBox(p, withDay, numbers) : playBox(p, withDay)))),
  ]);
}

function table(list: (Play | Attempt)[], withDay: boolean): HTMLElement {
  if (layout === "boxes") return boxes(list, withDay);
  const head = el("tr");
  for (const c of columns()) {
    const th = el("th", { class: c.numeric ? "n" : "" });
    const b = el("button", { type: "button", class: "sb-sort", textContent: c.label, title: c.title ?? "" });
    if (c.key === sortKey) {
      b.append(sortDown ? " ▾" : " ▴");
      th.setAttribute("aria-sort", sortDown ? "descending" : "ascending");
    }
    b.addEventListener("click", () => {
      if (sortKey === c.key) sortDown = !sortDown;
      else [sortKey, sortDown] = [c.key, c.key !== "map" && c.key !== "mods"];
      paint();
    });
    th.append(b);
    th.dataset.col = c.key;
    head.append(th);
  }
  const numbers = mapNumbers(plays);
  const tableEl = el("table", { class: "sb-table" }, [el("thead", {}, [head]), el("tbody", {}, list.map((p) => (isAttempt(p) ? attemptRow(p, withDay, numbers) : playRow(p, withDay))))]);
  return fittedTable(tableEl, DROP_ORDER);
}

// ---- the two views ---------------------------------------------------------

function sessionSummary(s: Session): string {
  const maps = new Set(s.plays.map((p) => p.map_hash ?? p.replay_hash)).size;
  const fails = s.plays.filter(failed).length;
  const parts = [`${num(s.plays.length)} ${s.plays.length === 1 ? "play" : "plays"}`, `${maps} ${maps === 1 ? "map" : "maps"}`];
  if (fails) parts.push(`${fails} failed`);
  return parts.join(" · ");
}

function sessionsView(): HTMLElement {
  if (!grouped.length) return el("p", { class: "empty" }, ["No plays yet."]);
  picked = Math.min(picked, grouped.length - 1);
  const list = el("div", { class: "sb-list" });
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Sessions");
  grouped.forEach((s, i) => {
    const item = el("button", { type: "button", class: "sb-item" }, [
      el("span", { class: "sb-day" }, [day(s.start)]),
      el("span", { class: "sb-when" }, [`${clock(s.start)} to ${clock(s.end)} · ${duration(s.end - s.start)}`]),
      el("span", { class: "sb-when" }, [sessionSummary(s)]),
    ]);
    item.setAttribute("role", "option");
    item.setAttribute("aria-selected", String(i === picked));
    item.addEventListener("click", () => {
      picked = i;
      recordPlace();
      paint();
    });
    list.append(item);
  });
  const s = grouped[picked];
  const [from, to] = sessionWindow(grouped, s);
  const tries = attemptsBetween(from, to);
  const triesText = tries.length ? ` · ${num(tries.length)} ${tries.length === 1 ? "attempt" : "attempts"} not saved` : "";
  const detail = el("div", { class: "sb-detail" }, [
    el("p", { class: "sb-meta" }, [`${day(s.start)}, ${clock(s.start)} to ${clock(s.end)} · ${sessionSummary(s)}${triesText}`]),
    // one scale for every session (iyc: "make sure the scale doesn't change when you change session")
    ...(hasLevelDots(s.plays) ? [levelDots(s.plays, levelRange(plays))] : []),
    table(mixIn(sorted(s.plays), tries, sortKey === "date", sortDown, (p) => p.date), false),
    ...[attemptsNote()].filter((n): n is HTMLElement => !!n),
  ]);
  return el("div", { class: "sb-wrap" }, [list, detail]);
}

function allView(): HTMLElement {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length
    ? plays.filter((p) => {
        const text = `${mapName(p)} ${modList(p).join(" ")}`.toLowerCase();
        return words.every((w) => text.includes(w));
      })
    : plays;
  const tries = shownAttempts().filter((a) => words.every((w) => attemptName(a).toLowerCase().includes(w)));
  const list = mixIn(sorted(found), tries, sortKey === "date", sortDown, (p) => p.date);
  const out = el("div", {}, [table(list.slice(0, shown), true)]);
  if (list.length > shown) {
    const more = el("button", { type: "button", class: "set-button", textContent: `Show ${Math.min(PAGE, list.length - shown)} more` });
    more.addEventListener("click", () => {
      shown += PAGE;
      paint();
    });
    out.append(more);
  }
  // iyc 2026-12-08: the counts sit at the bottom of the page; this one only while searching (the totals are below)
  if (words.length) out.append(el("p", { class: "sb-meta" }, [`${num(found.length)} of ${num(plays.length)} plays${tries.length ? `, ${num(tries.length)} ${tries.length === 1 ? "attempt" : "attempts"}` : ""}`]));
  const note = attemptsNote();
  if (note) out.append(note);
  return out;
}

function paint() {
  root.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
  if (!columns().some((c) => c.key === sortKey)) [sortKey, sortDown] = ["date", true]; // the sorted column went away
  q("#sb-search").hidden = view !== "all";
  q("#sb-body").replaceChildren(view === "sessions" ? sessionsView() : allView());
}

// ---- loading ---------------------------------------------------------------

function status(text: string) {
  q("#sb-status").textContent = text;
}

async function keepAllFiles(player: Player, waiting: number) {
  const run = ++keepRun;
  let remaining = waiting;
  const total = waiting;
  while (remaining > 0 && run === keepRun) {
    status(`Keeping a copy of your replays and maps: ${num(total - remaining)} of ${num(total)} plays…`);
    try {
      remaining = (await keepFiles(player, KEEP_BATCH)).remaining;
    } catch (err) {
      status(`Copies of your replays could not all be kept: ${err}`);
      return;
    }
    await new Promise((r) => setTimeout(r, KEEP_PAUSE_MS));
  }
  if (run === keepRun) {
    plays = await listPlays(player);
    announce();
    regroup();
    paint();
    summarise();
    offerJudging(player);
  }
}

// ---- judging plays in the background ----------------------------------------

/** The bar that asks before a lot of plays are judged, and shows progress. */
function judgeBar(text: string, button?: { label: string; act: () => void }, short?: string) {
  const bar = q("#sb-judge");
  bar.hidden = !text;
  bar.replaceChildren(el("span", {}, [text]));
  if (button) {
    const b = el("button", { type: "button", class: "set-button", textContent: button.label });
    b.addEventListener("click", button.act);
    bar.append(b);
  }
  // the same, in a few words, in the top bar of every tab; it leaves when there is nothing to say
  const top = document.querySelector<HTMLElement>("#top-judge");
  if (!top) return;
  top.hidden = !text;
  top.replaceChildren(el("span", {}, [short ?? text]));
  if (button) {
    const b = el("button", { type: "button", textContent: button.label, title: short ?? text });
    b.addEventListener("click", button.act);
    top.append(b);
  }
}

/**
 * See whether plays wait to be judged. A few (new plays, usually) are judged
 * straight away; a lot (the first run) only after the player says so.
 */
async function offerJudging(player: Player) {
  if (judging) return;
  let waiting = 0;
  try {
    waiting = await judgeWaiting(player);
  } catch (err) {
    judgeBar(`Plays can't be judged on this install: ${err}`, undefined, "Plays can't be judged on this install");
    startPp(player); // pp doesn't need the model
    return;
  }
  if (waiting === 0) {
    judgeBar("");
    return startPp(player);
  }
  if (waiting <= JUDGE_WITHOUT_ASKING) return void judgeAll(player, waiting);
  startPp(player); // pp doesn't need the judging, so it goes ahead while the player decides
  const minutes = Math.max(1, Math.round((waiting * 0.2) / 60));
  judgeBar(
    `${num(waiting)} plays haven't been judged and valued yet (UR, slider breaks, and each play's oO!ps value). It takes about ${minutes} ${minutes === 1 ? "minute" : "minutes"} on one processor core (Settings, Judging speed, uses more), runs at the lowest priority, and can be paused.`,
    { label: "Start judging", act: () => judgeAll(player, waiting) },
    `${num(waiting)} plays waiting to be judged`,
  );
}

/**
 * Work out pp for the plays that have none yet, quietly, a few at a time.
 * It takes a fraction of a second per map, so nobody is asked first. It never
 * runs at the same moment as judging: judging stops it and starts it again after.
 */
function startPp(player: Player) {
  const run = ++ppRun;
  const line = q("#sb-pp");
  ppBusy = ppBusy.then(async () => {
    try {
      let remaining = await ppWaiting(player);
      const total = remaining;
      let sinceShown = 0;
      while (remaining > 0 && run === ppRun) {
        if (total > PP_BATCH) {
          line.hidden = false;
          line.textContent = `Working out pp: ${num(total - remaining)} of ${num(total)}…`;
        }
        const step = await ppStep(player, PP_BATCH);
        if (step.done_now === 0 && step.remaining >= remaining) break; // nothing moved; don't spin
        sinceShown += step.done_now;
        remaining = step.remaining;
        if ((sinceShown >= 400 || remaining === 0) && currentPlayer()?.user_id === player.user_id) {
          sinceShown = 0;
          plays = await listPlays(player); // let the numbers appear as they come
          announce();
          regroup();
          paint();
        }
        await new Promise((r) => setTimeout(r, JUDGE_PAUSE_MS));
      }
    } catch {
      // pp is an extra: the column stays empty, and Settings says whether the core works
    }
    if (run === ppRun) line.hidden = true;
  });
}

async function judgeAll(player: Player, waiting: number) {
  const run = ++judgeRun;
  judging = true;
  ppRun++; // pp makes way for judging
  await ppBusy;
  if (run !== judgeRun) return;
  const total = waiting;
  let remaining = waiting;
  let sinceShown = 0;
  const pause = () => {
    judgeRun++;
    judging = false;
    judgeBar(`Paused with ${num(remaining)} plays still to judge.`, { label: "Carry on", act: () => judgeAll(player, remaining) }, `Judging paused: ${num(remaining)} waiting`);
    startPp(player);
  };
  try {
    while (remaining > 0 && run === judgeRun) {
      if (total > JUDGE_WITHOUT_ASKING) judgeBar(`Judging your plays: ${num(total - remaining)} of ${num(total)}…`, { label: "Pause", act: pause }, `Judging ${num(total - remaining)} of ${num(total)}`);
      const step = await judgeStep(player, JUDGE_BATCH);
      if (step.done_now === 0 && step.remaining >= remaining) break; // nothing moved; don't spin
      sinceShown += step.done_now;
      remaining = step.remaining;
      if (sinceShown >= 150 && run === judgeRun) {
        sinceShown = 0;
        plays = await listPlays(player); // let the numbers appear as they come
        announce();
        regroup();
        paint();
      }
      await new Promise((r) => setTimeout(r, JUDGE_PAUSE_MS));
    }
  } catch (err) {
    if (run === judgeRun) {
      judging = false;
      judgeBar(`Judging stopped: ${err}`, { label: "Try again", act: () => judgeAll(player, remaining) }, "Judging stopped");
      startPp(player);
    }
    return;
  }
  if (run !== judgeRun) return; // paused, or another run took over
  judging = false;
  judgeBar("");
  plays = await listPlays(player);
    announce();
  regroup();
  paint();
}

function summarise() {
  const gone = plays.filter((p) => !p.in_lazer).length;
  const parts = [`${num(plays.length)} plays in ${num(grouped.length)} sessions`];
  if (gone) parts.push(`${num(gone)} deleted from osu!lazer and kept here`);
  q("#sb-count").textContent = parts.join(" · "); // at the bottom of the page (iyc 2026-12-08)
  status("");
}

/** Changes when the list of plays, or what is known about them, changes. */
function fingerprint(list: Play[]): string {
  return list.map((p) => `${p.replay_hash}${p.in_lazer ? 1 : 0}${p.off_boards ?? ""}${p.title ? 1 : 0}${p.stats ? 1 : 0}${p.pp ?? p.pp_why ?? ""}${p.scored ? 1 : 0}`).join(",");
}

/** Regroup the plays, keeping the same session open if it still exists. */
function regroup() {
  const open = grouped[picked]?.start;
  grouped = sessions(plays);
  const again = grouped.findIndex((s) => s.start === open);
  picked = again >= 0 ? again : 0;
}

/**
 * While the app is open, ask every few seconds whether osu!lazer saved
 * anything, and read its plays again only if it did. The question itself
 * looks at a few bytes of one file, so it costs next to nothing.
 */
function watchLazer() {
  if (watching) return;
  watching = true;
  let asked = Date.now();
  let slow = Date.now();
  let read = 0;
  let asking = false;
  // the timer runs every second; it asks every 20 seconds, or every second while a pasted session is
  // opening its next map by itself (the Training tab says so through setQuickWatch)
  setInterval(async () => {
    const now = Date.now();
    if (asking || syncing || !currentPlayer() || !askDue(now - asked)) return;
    asking = true;
    asked = now;
    if (now - slow >= WATCH_MS) {
      slow = now;
      if (showingAttempts()) reloadAttempts(); // retries leave no save, so osu!lazer's database doesn't change for them
    }
    try {
      const stamp = await lazerStamp();
      if (stamp !== null && stamp !== seenStamp && readDue(Date.now() - read)) {
        await refreshPlays();
        read = Date.now();
      }
    } catch {
      // not being able to look is not worth a message; Refresh will say why
    } finally {
      asking = false;
    }
  }, QUICK_WATCH_MS);
}

/** Tell the other screens that the list of plays was read again. */
function announce() {
  document.dispatchEvent(new CustomEvent("oops:plays-updated"));
}

/** Every play the app has for the chosen player, newest first (as last read). */
export function allPlays(): Play[] {
  return plays;
}

/** Read osu!lazer again and show what's there. */
export async function refreshPlays() {
  const player = currentPlayer();
  if (!player) {
    plays = [];
    announce();
    grouped = [];
    paint();
    status("Choose a player first.");
    return;
  }
  if (syncing) return;
  syncing = true;
  keepRun++; // stop any file copying from before
  const button = q<HTMLButtonElement>("#sb-refresh");
  button.disabled = true;
  if (!plays.length) status("Reading your osu!lazer plays…");
  let waiting = 0;
  try {
    seenStamp = await lazerStamp().catch(() => null); // taken before reading, so a save during the read is caught next time
    const result = await syncPlays(player);
    waiting = result.to_archive;
    const before = fingerprint(plays);
    plays = await listPlays(player);
    announce();
    regroup();
    // Redraw only if something changed, so a quiet check never moves the list under the player.
    if (fingerprint(plays) !== before || !q("#sb-body").hasChildNodes() || !plays.length) paint();
    summarise();
    if (result.new) status(`${num(result.new)} new ${result.new === 1 ? "play" : "plays"}`);
    // "both" as the source: osu!stable not being readable never stops osu!lazer's plays, so say it here
    if (result.from_stable?.problem) status(`osu!stable could not be read, so its plays may be missing: ${result.from_stable.problem}`);
    reloadAttempts(); // a saved play turns its attempt into a play
  } catch (err) {
    // osu!lazer couldn't be read: still show what the app already has
    try {
      plays = await listPlays(player);
    announce();
      regroup();
      paint();
    } catch {
      // nothing stored either
    }
    status(`osu!lazer could not be read, so this may be out of date: ${err}`);
  } finally {
    syncing = false;
    button.disabled = false;
  }
  if (waiting > 0) keepAllFiles(player, waiting);
  else offerJudging(player);
}

/** Open the session that holds a moment (seconds), in the By session view. */
export function openSession(time: number) {
  const inside = grouped.findIndex((s) => s.start <= time && time <= s.end);
  // no session holds it exactly: the nearest one by its start
  const near = grouped.reduce((best, s, i) => (Math.abs(s.start - time) < Math.abs((grouped[best]?.start ?? Infinity) - time) ? i : best), 0);
  showSession(inside >= 0 ? inside : near);
  recordPlace();
}

function showSession(i: number) {
  view = "sessions";
  [sortKey, sortDown, shown] = ["date", false, PAGE];
  picked = Math.max(0, i);
  paint();
}

export function initSessions(panel: HTMLElement) {
  root = panel;
  keepPlace(
    "sessions",
    () => (view === "sessions" ? { view, start: grouped[picked]?.start ?? null } : { view }),
    (state) => {
      const was = state as { view: View; start?: number | null } | null;
      if (was?.view === "sessions") showSession(grouped.findIndex((s) => s.start === was.start));
      else if (view !== "all") {
        view = "all";
        [sortKey, sortDown, shown] = ["date", true, PAGE];
        paint();
      }
    },
  );
  const seg = el("div", { class: "ci-seg" }, [
    el("button", { type: "button", textContent: "All plays" }),
    el("button", { type: "button", textContent: "By session" }),
  ]);
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "How plays are listed");
  (["all", "sessions"] as View[]).forEach((v, i) => {
    const b = seg.children[i] as HTMLButtonElement;
    b.dataset.view = v;
    b.addEventListener("click", () => {
      view = v;
      [sortKey, sortDown, shown] = ["date", v === "all", PAGE];
      recordPlace();
      paint();
    });
  });
  const look = el("div", { class: "ci-seg" }, (["table", "boxes"] as const).map((v) => {
    const b = el("button", { type: "button", textContent: v === "table" ? "Table" : "Boxes" });
    b.dataset.layout = v;
    b.setAttribute("aria-pressed", String(layout === v));
    b.addEventListener("click", () => {
      layout = v;
      try {
        localStorage.setItem("oops.playsLayout", v);
      } catch {
        // not kept
      }
      look.querySelectorAll<HTMLButtonElement>("button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.layout === layout)));
      paint();
    });
    return b;
  }));
  look.setAttribute("role", "group");
  look.setAttribute("aria-label", "Table or boxes");
  const searchBox = el("input", { type: "search", id: "sb-search", placeholder: "Search artist, title, difficulty or mod", hidden: true });
  searchBox.setAttribute("aria-label", "Search plays");
  searchBox.addEventListener("input", () => {
    search = searchBox.value;
    shown = PAGE;
    paint();
  });
  const refresh = el("button", { type: "button", id: "sb-refresh", class: "set-button", textContent: "Refresh" });
  refresh.addEventListener("click", refreshPlays);
  const statusLine = el("p", { class: "hint", id: "sb-status" });
  statusLine.setAttribute("role", "status");
  const judgeLine = el("div", { class: "sb-judge", id: "sb-judge", hidden: true });
  judgeLine.setAttribute("role", "status");
  const ppLine = el("p", { class: "hint", id: "sb-pp", hidden: true });
  ppLine.setAttribute("role", "status");
  root.replaceChildren(
    el("div", { class: "sb-head" }, [el("h1", {}, ["Plays"]), seg, look, worthPicker(), attemptToggle(), searchBox, refresh, osuLegend()]),
    statusLine,
    judgeLine,
    ppLine,
    el("div", { id: "sb-body" }),
    el("p", { class: "hint" }, [
      "What the columns mean: ",
      termLink("pp", "pp"), ", ", termLink("oops-level", "oO!ps"), ", ", termLink("ur", "UR"), ", ", termLink("hits", "300 / 100 / 50 / miss"), ", ", termLink("grade", "grade"), ", ", termLink("bpm-length", "BPM and length"), ", ", termLink("session", "session"), ".",
    ]),
    el("p", { class: "hint", id: "sb-count" }), // the totals, last on the page (iyc 2026-12-08)
  );
  sortDown = true; // the list of all plays starts newest first
  paint();
  // the source changed without the player changing (osu!lazer to both, or the names ticked for osu!stable)
  document.addEventListener("oops:source-changed", () => void refreshPlays());
  document.addEventListener("oops:player-changed", () => {
    judgeRun++; // judging belongs to the player it was started for
    ppRun++;
    judging = false;
    judgeBar("");
    chosen = null;
    refreshPlays();
  });
  document.addEventListener("oops:guests-changed", () => refreshPlays()); // guest plays were switched on or off: read osu!lazer again
  document.addEventListener("oops:worth-changed", paint); // the choice may be made on another screen
  document.addEventListener("oops:attempts-loaded", paint); // ticked or unticked, or new attempts read
  reloadAttempts();
  watchLazer();
}
