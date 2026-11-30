// The Plays tab: every play of the chosen player, as one list or by session.
// Clicking a play opens it in the Play inspector.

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
  LEFT_OUT_REASONS,
  NO_PP_REASONS,
  boardValue,
  boardValues,
  ppStep,
  ppText,
  ppWaiting,
} from "../data/plays";
import { beatmapInGame, openLink } from "../data/links";
import { termLink } from "../data/glossary";
import { currentPlayer } from "./player";

type View = "sessions" | "all";
// "b:<board id>" sorts by a play's value on one board (the nine columns of the oO!ps "All" choice)
type SortKey = "date" | "map" | "mods" | "grade" | "acc" | "combo" | "miss" | "pp" | "ur" | "bpm" | "length" | `b:${string}`;

// The model's nine boards, with short names for column headings. The ids are the core's own.
const BOARDS: { id: string; name: string; short: string }[] = [
  { id: "general", name: "General", short: "Gen" },
  { id: "aim", name: "Aim", short: "Aim" },
  { id: "aim_control", name: "Aim control", short: "AimC" },
  { id: "speed", name: "Speed", short: "Spd" },
  { id: "streams", name: "Streams", short: "Str" },
  { id: "spaced_streams", name: "Spaced streams", short: "SpStr" },
  { id: "finger_control", name: "Finger control", short: "FC" },
  { id: "reading", name: "Reading", short: "Read" },
  { id: "slider_tech", name: "Slider tech", short: "Sld" },
];

const PAGE = 200; // rows shown at a time in the all-plays list
const KEEP_BATCH = 50; // plays whose files are copied per step
const KEEP_PAUSE_MS = 150; // rest between steps, to stay light on the disk
const WATCH_MS = 20_000; // how often to ask whether osu!lazer saved anything new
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
let worth: "pp" | "oops" = "pp"; // what the worth column shows: pp, or the play's oO!ps value (General)
let oopsShow: "general" | "top3" | "all" = "general"; // with oO!ps chosen: one board, the play's best three, or all nine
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

/** A play's oO!ps value on the General board: points, a dash when it has none, nothing while waiting. */
function oopsText(p: Play): string {
  const v = boardValue(p, "general");
  if (v !== null) return String(Math.round(v));
  return storedStats(p) ? "—" : "";
}

/** Why a play has no oO!ps value, for the cell's hover text. */
function oopsWhy(p: Play, board = "general"): string {
  if (boardValue(p, board) !== null) return "";
  const st = storedStats(p);
  if (!st) return "";
  const reasons = (st.reasons ?? []).map((r) => LEFT_OUT_REASONS[r] ?? r);
  if (reasons.length) return `No value: ${reasons.join(", ")}`;
  return boardValues(p) ? `The map has too little for the ${BOARDS.find((b) => b.id === board)?.name ?? board} board` : "No value";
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

/** A play's counted board values, highest first. */
function bestBoards(p: Play): { board: (typeof BOARDS)[number]; value: number }[] {
  return BOARDS.map((board) => ({ board, value: boardValue(p, board.id) }))
    .filter((x): x is { board: (typeof BOARDS)[number]; value: number } => x.value !== null)
    .sort((a, b) => b.value - a.value);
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
  const page = beatmapInGame(p.title ? p.beatmap_id : null);
  const name = el("td", { class: "sb-map" });
  if (page) {
    const link = el("button", { type: "button", class: "sb-link", textContent: mapName(p), title: "Open this map in osu!" });
    link.addEventListener("click", (e) => {
      e.stopPropagation(); // the link opens the map; the rest of the row shows the play's numbers
      openLink(page).catch((err) => status(String(err)));
    });
    name.append(link);
  } else {
    name.append(mapName(p));
  }
  const statusTag = mapStatusTag(p);
  if (statusTag) name.append(el("span", { class: "sb-tag" }, [`${statusTag} map`]));
  if (p.off_boards) name.append(el("span", { class: "sb-tag" }, [OFF_BOARDS_REASONS[p.off_boards] ?? "Not counted"]));
  if (!p.in_lazer) name.append(el("span", { class: "sb-tag" }, ["Deleted from osu!lazer"]));
  const g = el("td", { class: "sb-grade" }, [grade(p)]);
  if (failed(p)) g.classList.add("fail");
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
    date: () => el("td", { class: "n" }, [withDay ? `${day(p.date)} ${clock(p.date)}` : clock(p.date)]),
    map: () => name,
    mods: () => el("td", {}, [modList(p).join(" ")]),
    grade: () => g,
    acc: () => el("td", { class: "n" }, [p.accuracy === null ? "" : `${(p.accuracy * 100).toFixed(2)}%`]),
    combo: () => el("td", { class: "n" }, [p.max_combo === null ? "" : `${num(p.max_combo)}x`]),
    miss: () => el("td", { class: "n" }, [hit(h.great, "h300"), " / ", hit(h.ok, "h100"), " / ", hit(h.meh, "h50"), " / ", hit(h.miss, "sb-miss")]),
    pp: () => {
      if (worth === "pp") return el("td", { class: "n", title: p.pp_why ? (NO_PP_REASONS[p.pp_why] ?? "") : "" }, [ppText(p)]);
      if (oopsShow !== "top3") return el("td", { class: "n", title: oopsWhy(p) }, [oopsText(p)]);
      const best = bestBoards(p).slice(0, 3);
      if (!best.length) return el("td", { class: "n", title: oopsWhy(p) }, [st ? "—" : ""]);
      return el("td", { class: "n sb-top3" }, best.flatMap((x, i) => [i ? " · " : "", el("span", { class: "sb-board" }, [x.board.name]), ` ${Math.round(x.value)}`]));
    },
    ur: () => el("td", { class: "n" }, [typeof st?.unstable_rate === "number" ? st.unstable_rate.toFixed(1) : ""]),
    bpm: () => el("td", { class: "n" }, [b === null ? "" : String(Math.round(b))]),
    length: () => el("td", { class: "n" }, [lengthText(p)]),
  };
  for (const c of columns()) {
    if (cells[c.key]) row.append(cells[c.key]());
    else {
      // one board's value: a number when the board counts the play, a dash when it doesn't, nothing while waiting
      const v = boardValue(p, c.key.slice(2));
      row.append(el("td", { class: "n", title: v === null ? oopsWhy(p, c.key.slice(2)) : "" }, [v !== null ? String(Math.round(v)) : st ? "—" : ""]));
    }
  }
  return row;
}


function table(list: Play[], withDay: boolean): HTMLElement {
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
    head.append(th);
  }
  return el("div", { class: "ci-tablewrap" }, [
    el("table", { class: "sb-table" }, [el("thead", {}, [head]), el("tbody", {}, list.map((p) => playRow(p, withDay)))]),
  ]);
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
      paint();
    });
    list.append(item);
  });
  const s = grouped[picked];
  const detail = el("div", { class: "sb-detail" }, [
    el("p", { class: "sb-meta" }, [`${day(s.start)}, ${clock(s.start)} to ${clock(s.end)} · ${sessionSummary(s)}`]),
    table(sorted(s.plays), false),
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
  const list = sorted(found);
  const out = el("div", {}, [
    el("p", { class: "sb-meta" }, [words.length ? `${num(list.length)} of ${num(plays.length)} plays` : `${num(plays.length)} plays`]),
    table(list.slice(0, shown), true),
  ]);
  if (list.length > shown) {
    const more = el("button", { type: "button", class: "set-button", textContent: `Show ${Math.min(PAGE, list.length - shown)} more` });
    more.addEventListener("click", () => {
      shown += PAGE;
      paint();
    });
    out.append(more);
  }
  return out;
}

function paint() {
  root.querySelectorAll<HTMLButtonElement>("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
  root.querySelectorAll<HTMLButtonElement>("[data-worth]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.worth === worth)));
  root.querySelectorAll<HTMLButtonElement>("[data-oops]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.oops === oopsShow)));
  q("#sb-oops").hidden = worth !== "oops"; // the board choice shows only with oO!ps chosen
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
function judgeBar(text: string, button?: { label: string; act: () => void }) {
  const bar = q("#sb-judge");
  bar.hidden = !text;
  bar.replaceChildren(el("span", {}, [text]));
  if (button) {
    const b = el("button", { type: "button", class: "set-button", textContent: button.label });
    b.addEventListener("click", button.act);
    bar.append(b);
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
    judgeBar(`Plays can't be judged on this install: ${err}`);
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
    `${num(waiting)} plays haven't been judged and valued yet (UR, slider breaks, and each play's oO!ps value). It takes about ${minutes} ${minutes === 1 ? "minute" : "minutes"}, uses one processor core at the lowest priority, and can be paused.`,
    { label: "Judge them now", act: () => judgeAll(player, waiting) },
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
    judgeBar(`Paused with ${num(remaining)} plays still to judge.`, { label: "Carry on", act: () => judgeAll(player, remaining) });
    startPp(player);
  };
  try {
    while (remaining > 0 && run === judgeRun) {
      if (total > JUDGE_WITHOUT_ASKING) judgeBar(`Judging your plays: ${num(total - remaining)} of ${num(total)}…`, { label: "Pause", act: pause });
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
      judgeBar(`Judging stopped: ${err}`, { label: "Try again", act: () => judgeAll(player, remaining) });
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
  status(parts.join(" · "));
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
  setInterval(async () => {
    if (syncing || !currentPlayer()) return;
    try {
      const stamp = await lazerStamp();
      if (stamp !== null && stamp !== seenStamp) await refreshPlays();
    } catch {
      // not being able to look is not worth a message; Refresh will say why
    }
  }, WATCH_MS);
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
    if (result.new) status(`${num(result.new)} new ${result.new === 1 ? "play" : "plays"} · ${q("#sb-status").textContent}`);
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

export function initSessions(panel: HTMLElement) {
  root = panel;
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
      paint();
    });
  });
  const worthSeg = el("div", { class: "ci-seg" }, [el("button", { type: "button", textContent: "pp" }), el("button", { type: "button", textContent: "oO!ps" })]);
  worthSeg.setAttribute("role", "group");
  worthSeg.setAttribute("aria-label", "Which number each play shows");
  (["pp", "oops"] as const).forEach((v, i) => {
    const b = worthSeg.children[i] as HTMLButtonElement;
    b.dataset.worth = v;
    b.title = v === "pp" ? "Show each play's pp" : "Show each play's oO!ps value on the General board";
    b.addEventListener("click", () => {
      worth = v;
      paint();
    });
  });
  const oopsSeg = el("div", { class: "ci-seg", id: "sb-oops", hidden: true }, [
    el("button", { type: "button", textContent: "General" }),
    el("button", { type: "button", textContent: "Top 3" }),
    el("button", { type: "button", textContent: "All" }),
  ]);
  oopsSeg.setAttribute("role", "group");
  oopsSeg.setAttribute("aria-label", "Which boards each play shows");
  (["general", "top3", "all"] as const).forEach((v, i) => {
    const b = oopsSeg.children[i] as HTMLButtonElement;
    b.dataset.oops = v;
    b.title = v === "general" ? "Each play's value on the General board" : v === "top3" ? "Each play's three highest board values, named" : "Each play's value on all nine boards";
    b.addEventListener("click", () => {
      oopsShow = v;
      paint();
    });
  });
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
    el("div", { class: "sb-head" }, [el("h1", {}, ["Plays"]), seg, worthSeg, oopsSeg, searchBox, refresh]),
    statusLine,
    judgeLine,
    ppLine,
    el("div", { id: "sb-body" }),
    el("p", { class: "hint" }, [
      "New plays appear here on their own within about 20 seconds of osu!lazer saving them. Click a column heading to sort, a map's name to open it in osu!, or anywhere else on a play to open it in the Play inspector. What the columns mean: ",
      termLink("pp", "pp"), ", ", termLink("oops-level", "oO!ps"), ", ", termLink("ur", "UR"), ", ", termLink("hits", "300 / 100 / 50 / miss"), ", ", termLink("grade", "grade"), ", ", termLink("bpm-length", "BPM and length"), ", ", termLink("session", "session"), ".",
    ]),
  );
  sortDown = true; // the list of all plays starts newest first
  paint();
  document.addEventListener("oops:player-changed", () => {
    judgeRun++; // judging belongs to the player it was started for
    ppRun++;
    judging = false;
    judgeBar("");
    chosen = null;
    refreshPlays();
  });
  watchLazer();
}
