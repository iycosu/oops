// The Training tab: a set of maps from the player's own lazer library, chosen
// by the map's level on each skill against the player's level on it.
import { areasAtThreshold, latestCheckin, loadCheckins, today, type Checkin } from "../data/checkins";
import { termLink } from "../data/glossary";
import { osuButton, osuLegend } from "../osu-link";
import { checkCore, loadLevels, type Levels } from "../data/plays";
import { TRAINER, ZONE, useReleaseZone, buildSet, estimatePicks, libraryStep, librarySync, loadTrainerData, mapsPp, modName, pickFor, ppPool, ppProfile, ppTotal, rankAroundTop, zone, type Ask, type BoardEstimate, type LibraryMap, type Mode, type Pick, type Candidate, type PpPick, type PpSource, type Progress, type TrainerData } from "../data/trainer";
import { currentPlayer } from "./player";
import { allPlays } from "./sessions";

const STEP = 6; // maps scored per step and per processor core (a second or two)
const PAUSE_MS = 200;

let root: HTMLElement;
let levels: Levels | null = null;
let data: TrainerData | null = null;
let progress: Progress | null = null;
let checkins: Checkin[] = [];
let problem = "";
let scoring = false;
let scoreRun = 0;
let set: Pick[] = [];
let estimates = new Map<string, Record<string, BoardEstimate>>();
// Maps the player skipped: hidden from both trainers until the time stored for each (24 hours after the skip).
const HIDE_MS = 24 * 3600 * 1000;
const HIDDEN = "oops.trainer.hidden";
let hiddenUntil: Record<string, number> = {};
try {
  const v = JSON.parse(localStorage.getItem(HIDDEN) ?? "{}") as Record<string, number>;
  if (v && typeof v === "object") hiddenUntil = v;
} catch {
  // nothing hidden
}
/** The maps hidden right now; ones whose 24 hours are over are dropped. */
function hiddenNow(): string[] {
  const now = Date.now();
  for (const [hash, until] of Object.entries(hiddenUntil)) if (!(until > now)) delete hiddenUntil[hash];
  return Object.keys(hiddenUntil);
}
function saveHidden() {
  try {
    localStorage.setItem(HIDDEN, JSON.stringify(hiddenUntil));
  } catch {
    // it holds while the app is open
  }
}
function hide(mapHash: string) {
  hiddenUntil[mapHash] = Date.now() + HIDE_MS;
  saveHidden();
}
let note = "";
let busy = false;

// what the player chose, remembered
let mode: Mode = "weak";
let chosen: string[] = [];
let mods: string[] = [""];
let count = TRAINER.set_sizes[1];
let target: number | null = null; // how far above the player's level a map's level should sit; null until the player sets it: the release's own
let view: "skills" | "pp" = "skills";
type Found = { candidate: Candidate; like: PpSource; pp: number | null; stars: number | null };
let ppFound: Found[] = []; // every map pp was worked out for in this search
let ppSearching = false;
let ppRun = 0;
let ppProgress = { done: 0, total: 0 };
let ppTarget: number | null = null; // the pp to look around; null is the player's top play
type PpKey = "near" | "map" | "mods" | "stars" | "bpm" | "length" | "pp" | "held" | "gain";
let ppSort: { key: PpKey; down: boolean } = { key: "near", down: false };
let ppAccuracy = 0;
let ppNote = "";
let stretch = TRAINER.pp_stretch_points; // the pp trainer: how much more than a top pp map a map may ask on any skill
const SAVED = "oops.trainer";
try {
  const v = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as { mode?: Mode; chosen?: string[]; mods?: string[]; count?: number; target?: number; view?: string };
  if (typeof v.target === "number" && v.target >= -500 && v.target <= 1500 && (v as { targetSet?: boolean }).targetSet) target = v.target;
  if (v.view === "pp") view = "pp";
  if (typeof (v as { ppTarget?: number }).ppTarget === "number" && (v as { ppTarget: number }).ppTarget > 0) ppTarget = (v as { ppTarget: number }).ppTarget;
  if (typeof (v as { stretch?: number }).stretch === "number") stretch = Math.max(-300, Math.min(600, (v as { stretch: number }).stretch));
  if (v.mode === "weak" || v.mode === "balanced" || v.mode === "chosen") mode = v.mode;
  if (Array.isArray(v.chosen)) chosen = v.chosen;
  if (Array.isArray(v.mods) && v.mods.some((m) => TRAINER.mods.includes(m))) mods = v.mods.filter((m) => TRAINER.mods.includes(m));
  if (TRAINER.set_sizes.includes(v.count as number)) count = v.count as number;
} catch {
  // nothing remembered
}
const remember = () => {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ mode, chosen, mods, count, target, targetSet: target !== null, view, stretch, ppTarget }));
  } catch {
    // it holds while the app is open
  }
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) node.className = cls;
  Object.assign(node, rest);
  node.append(...children);
  return node;
}

const num = (n: number) => n.toLocaleString("en-US");
const pts = (v: number | null | undefined) => (typeof v === "number" ? String(Math.round(v)) : "—");
const length = (ms: number | null) => (ms ? `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, "0")}` : "");

function seg<T extends string | number>(label: string, options: { id: T; text: string }[], now: T, pick: (id: T) => void): HTMLElement {
  const box = el("div", { class: "ci-seg" }, options.map((o) => {
    const b = el("button", { type: "button", textContent: o.text });
    b.setAttribute("aria-pressed", String(o.id === now));
    b.addEventListener("click", () => pick(o.id));
    return b;
  }));
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", label);
  return box;
}

function chips(label: string, options: { id: string; text: string }[], on: string[], toggle: (id: string) => void): HTMLElement {
  const box = el("div", { class: "tr-chips" }, options.map((o) => {
    const b = el("button", { type: "button", class: "tr-chip", textContent: o.text });
    b.setAttribute("aria-pressed", String(on.includes(o.id)));
    b.addEventListener("click", () => toggle(o.id));
    return b;
  }));
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", label);
  return box;
}

/** The mod choices the player allows, in the trainer's own order (no mod first). Only these are ever rated. */
const allowed = () => TRAINER.mods.filter((m) => mods.includes(m));

const sore = () => {
  const latest = latestCheckin(checkins);
  return latest && latest.date === today() ? areasAtThreshold(latest) : [];
};

const myLevels = (): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const [id, b] of Object.entries(levels?.boards ?? {})) if (typeof b.level === "number") out[id] = b.level;
  return out;
};

/** Maps not to suggest: played or suggested in the last days, in the set already, or skipped in the last 24 hours. */
function notNow(): Set<string> {
  const since = Date.now() / 1000 - TRAINER.no_repeat_days * 86400;
  const out = new Set<string>([...(data?.recent ?? []), ...hiddenNow(), ...set.map((p) => p.candidate.map_hash)]);
  for (const p of allPlays()) if (p.date >= since && p.map_hash) out.add(p.map_hash);
  return out;
}

const ask = (): Ask => ({ mode, chosen, mods, count, lighter: sore().length > 0, target: target ?? ZONE.target });

async function suggest() {
  const player = currentPlayer();
  if (!player || !levels || !data || busy) return;
  [set, note] = [[], ""];
  const boards = levels.board_list.map((b) => b.id);
  set = buildSet(ask(), myLevels(), boards, data.candidates, notNow());
  if (!set.length) note = "No map in your library fits right now. Allow more mods, or let more of the library be scored.";
  else if (set.length < count) note = `Only ${set.length} of ${count}: for the other skills no map in your library fits right now.`;
  await fill(set, true);
}

async function skip(i: number) {
  const player = currentPlayer();
  if (!player || !levels || !data || busy) return;
  const old = set[i];
  hide(old.candidate.map_hash);
  const next = pickFor(old.board, myLevels()[old.board], data.candidates, ask(), notNow());
  if (!next) {
    note = `No other map fits ${boardName(old.board)} right now, so this one stays.`;
    return paint();
  }
  set[i] = { candidate: next, board: old.board };
  await fill([set[i]], true);
}

/** Ask the core what to expect from these maps, and note them as suggested. */
async function fill(picks: Pick[], log: boolean) {
  const player = currentPlayer();
  if (!player) return;
  busy = true;
  paint();
  try {
    const got = await estimatePicks(player, picks, myLevels(), log);
    got.forEach((v, k) => estimates.set(k, v));
  } catch (err) {
    note = `The maps are chosen, but what to expect from them could not be worked out: ${err}`;
  }
  busy = false;
  paint();
}

const boardName = (id: string) => levels?.board_list.find((b) => b.id === id)?.name ?? id;

function card(p: Pick, i: number, library: Map<string, LibraryMap>): HTMLElement {
  const m = library.get(p.candidate.map_hash);
  const est = estimates.get(`${p.candidate.map_hash}:${p.candidate.mods}`)?.[p.board];
  const title = mapTitle(m, p.candidate.mods, (err) => ((note = err), paint()));
  const again = el("button", { type: "button", class: "set-button", textContent: "Skip", title: "Swap this map for another for the same skill, and hide it from the trainers for 24 hours" });
  again.disabled = busy;
  again.addEventListener("click", () => skip(i));
  const facts = [m?.stars ? `${m.stars.toFixed(2)} stars without mods` : "", m?.bpm ? `${Math.round(m.bpm)} BPM` : "", length(m?.length_ms ?? null)].filter(Boolean).join(" · ");
  const level = myLevels()[p.board];
  const rows: [string, string][] = [
    ["Map's level on this skill", pts(p.candidate.levels[p.board])],
    ["Your level", pts(level)],
    ["A play as expected is worth", est ? pts(est.value_as_expected) : "…"],
    ["A good run (half the marks lost)", est ? pts(est.value_half_the_marks) : "…"],
  ];
  return el("section", { class: "tr-card" }, [
    el("div", { class: "tr-head" }, [el("span", { class: "tr-n" }, [String(i + 1)]), el("div", { class: "tr-name" }, [title, el("span", { class: "tr-facts" }, [facts])]), el("span", { class: "tr-mods" }, [modName(p.candidate.mods)]), again]),
    el("p", { class: "tr-for" }, ["For ", el("strong", {}, [boardName(p.board)])]),
    el("dl", { class: "tr-rows" }, rows.flatMap(([k, v]) => [el("dt", {}, [k]), el("dd", {}, [v])])),
  ]);
}

/** The player's best pp on each map, from the plays oO!ps has. */
function bestPp(): Map<string, number> {
  const best = new Map<string, number>();
  for (const p of allPlays()) if (p.map_hash && typeof p.pp === "number" && p.pp > (best.get(p.map_hash) ?? 0)) best.set(p.map_hash, p.pp);
  return best;
}

/** The accuracy the pp trainer assumes: the middle accuracy of the player's best pp plays. */
function usualAccuracy(): number {
  const top = allPlays().filter((p) => typeof p.pp === "number" && typeof p.accuracy === "number").sort((a, b) => (b.pp as number) - (a.pp as number)).slice(0, TRAINER.pp_top_plays).map((p) => p.accuracy as number).sort((a, b) => a - b);
  return top.length ? top[Math.floor(top.length / 2)] : 0.97;
}

/** The pp the search looks around: what the player set, or their top play. */
const ppAim = () => ppTarget ?? Math.max(0, ...bestPp().values());

/** The maps to show, from what the search has found so far, in the order the player chose. */
function ppRows(library: Map<string, LibraryMap>): PpPick[] {
  const hidden = new Set(hiddenNow());
  const list = rankAroundTop(ppFound.filter((x) => !hidden.has(x.candidate.map_hash)), bestPp(), ppAim());
  if (ppSort.key === "near") return ppSort.down ? list.reverse() : list;
  const of = (p: PpPick): number | string => {
    const m = library.get(p.candidate.map_hash);
    switch (ppSort.key) {
      case "map": return `${m?.title ?? ""} ${m?.difficulty_name ?? ""}`.toLowerCase();
      case "mods": return p.candidate.mods;
      case "stars": return p.stars ?? 0;
      case "bpm": return m?.bpm ?? 0;
      case "length": return m?.length_ms ?? 0;
      case "pp": return p.pp;
      case "held": return p.held ?? 0;
      default: return p.gain;
    }
  };
  const dir = ppSort.down ? -1 : 1;
  return list.sort((a, b) => {
    const [x, y] = [of(a), of(b)];
    return (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number)) * dir;
  });
}

/** Work pp out for the maps like the player's top pp maps, a few at a time, showing what is found as it goes. */
async function findPp() {
  if (!levels || !data || ppSearching) return;
  [ppFound, ppNote, ppProgress] = [[], "", { done: 0, total: 0 }];
  const profile = ppProfile(data.top_pp, TRAINER.pp_profile_maps);
  if (!profile.length) return (ppNote = "None of your plays has both pp and a value from the model yet (let judging finish on the Plays tab), so there is nothing to compare maps with."), paint();
  const skills = levels.board_list.map((b) => b.id).filter((b) => b !== "general");
  const hidden = new Set(hiddenNow());
  const pool = ppPool(data.candidates, profile, skills, { mods, stretch }, TRAINER.pp_pool).filter((x) => !hidden.has(x.candidate.map_hash));
  if (!pool.length) return (ppNote = "No rated map of your library is like the maps your pp comes from, under the mods you allow. Raise the stretch, or allow more mods."), paint();
  const run = ++ppRun;
  ppSearching = true;
  ppAccuracy = usualAccuracy();
  ppProgress = { done: 0, total: pool.length };
  paint();
  try {
    for (let i = 0; i < pool.length && run === ppRun; i += TRAINER.pp_step) {
      const got = await mapsPp(pool.slice(i, i + TRAINER.pp_step), ppAccuracy);
      if (run !== ppRun) return;
      ppFound.push(...got);
      ppProgress.done = Math.min(pool.length, i + TRAINER.pp_step);
      paintPpResults(); // only the list is redrawn, so the boxes above keep what is being typed
    }
  } catch (err) {
    ppNote = `pp could not be worked out: ${err}`;
  }
  if (run !== ppRun) return;
  ppSearching = false;
  paint();
}

function stopPp() {
  ppRun++;
  ppSearching = false;
  paint();
}

/** The top pp play a suggested map is most like, by name. */
function likeName(p: PpPick): string {
  const play = allPlays().find((x) => x.replay_hash === p.like.replay_hash);
  return `${play?.title ?? "a map no longer listed"}${play?.difficulty_name ? ` [${play.difficulty_name}]` : ""} (${Math.round(p.like.pp)} pp)`;
}

/** The pp trainer's own setting: how much more than a top pp map a suggested map may ask on any skill. */
function stretchBox(): HTMLElement {
  const input = el("input", { type: "number", class: "tr-target", value: String(stretch), step: "10", min: "-300", max: "600" });
  input.setAttribute("aria-label", "Stretch in points");
  input.addEventListener("change", () => {
    const v = Number(input.value);
    if (Number.isFinite(v)) stretch = Math.max(-300, Math.min(600, Math.round(v)));
    remember();
    paint();
  });
  return el("div", { class: "tr-target-row" }, [input, el("span", { class: "hint" }, ["points. A map is suggested when, on every skill, it asks no more than one of your top pp maps did plus this much. 0 keeps to what you have already done; raise it for harder maps."])]);
}

/** The pp to look around: the player's top play unless they type another. */
function ppTargetBox(): HTMLElement {
  const top = Math.round(Math.max(0, ...bestPp().values()));
  const input = el("input", { type: "number", class: "tr-target", value: String(Math.round(ppAim())), step: "5", min: "0", max: "5000" });
  input.setAttribute("aria-label", "Target pp");
  input.addEventListener("change", () => {
    const v = Number(input.value);
    ppTarget = Number.isFinite(v) && v > 0 && Math.round(v) !== top ? Math.round(v) : null;
    remember();
    paint();
  });
  const low = Math.round(ppAim() * TRAINER.pp_around_top_low);
  const high = Math.round(ppAim() * TRAINER.pp_around_top_high);
  const row = el("div", { class: "tr-target-row" }, [input, el("span", { class: "hint" }, [`pp. Maps worth ${low} to ${high} pp are shown, the nearest to this first. ${ppTarget === null ? `This is your top play (${top} pp); type another number to look lower or higher.` : `Your top play is ${top} pp. `}`])]);
  if (ppTarget !== null) {
    const back = el("button", { type: "button", class: "sb-link", textContent: "Back to my top play" });
    back.addEventListener("click", () => {
      ppTarget = null;
      remember();
      paint();
    });
    row.append(back);
  }
  return row;
}

/** The list of maps the search has found so far, sortable like the lists of plays. */
function ppResults(): HTMLElement {
  const box = el("div", { id: "tr-pp-results" });
  if (!data) return box;
  if (ppSearching || ppProgress.total) {
    const line = el("p", { class: "hint" }, [ppSearching ? `Searching: pp worked out for ${num(ppProgress.done)} of ${num(ppProgress.total)} maps like your top pp maps. The list fills in as it goes. ` : `pp was worked out for ${num(ppProgress.done)} of ${num(ppProgress.total)} maps like your top pp maps. `]);
    if (ppSearching) {
      const stop = el("button", { type: "button", class: "set-button", textContent: "Stop" });
      stop.addEventListener("click", stopPp);
      box.append(el("progress", { max: ppProgress.total, value: ppProgress.done, class: "tr-bar" }), line, stop);
    } else box.append(line);
  }
  const library = new Map(data.library.map((m) => [m.map_hash, m]));
  const rows = ppRows(library);
  if (!rows.length) {
    if (!ppSearching && ppProgress.total) box.append(el("p", { class: "cs-warn" }, [`None of them is worth about ${Math.round(ppAim())} pp and would add to your total. Change the target, raise the stretch, or allow more mods.`]));
    return box;
  }
  const cols: { key: PpKey; label: string; n?: boolean; title?: string }[] = [
    { key: "map", label: "Map" },
    { key: "mods", label: "Mods" },
    { key: "stars", label: "Stars", n: true, title: "The star rating under these mods" },
    { key: "bpm", label: "BPM", n: true },
    { key: "length", label: "Length", n: true },
    { key: "pp", label: "pp", n: true, title: `A full combo at ${(ppAccuracy * 100).toFixed(1)}%, the middle accuracy of your best pp plays` },
    { key: "near", label: "From target", n: true, title: "How far the map's pp is from your target" },
    { key: "held", label: "Your best", n: true, title: "Your best pp on this map now" },
    { key: "gain", label: "Adds", n: true, title: "What it would add to your pp total" },
  ];
  const head = el("tr", {}, cols.map((c) => {
    const th = el("th", { class: c.n ? "n" : "" });
    const b = el("button", { type: "button", class: "sb-sort", textContent: c.label, title: c.title ?? "" });
    if (ppSort.key === c.key) {
      th.setAttribute("aria-sort", ppSort.down ? "descending" : "ascending");
      b.textContent = `${c.label} ${ppSort.down ? "▾" : "▴"}`;
    }
    b.addEventListener("click", () => {
      // a first click on a number shows the largest first, except "from target", where the nearest leads
      ppSort = ppSort.key === c.key ? { key: c.key, down: !ppSort.down } : { key: c.key, down: !!c.n && c.key !== "near" };
      paintPpResults();
    });
    th.append(b);
    return th;
  }));
  head.append(el("th", {}, ["Most like your play of"]), el("th", {}));
  const aim = ppAim();
  const body = rows.slice(0, TRAINER.pp_rows).map((p) => {
    const m = library.get(p.candidate.map_hash);
    const skip = el("button", { type: "button", class: "sb-link", textContent: "Skip", title: "Hide this map from the trainers for 24 hours" });
    skip.addEventListener("click", () => {
      hide(p.candidate.map_hash);
      paintPpResults();
    });
    const off = Math.round(p.pp - aim);
    return el("tr", {}, [
      el("td", { class: "sb-map" }, [mapTitle(m, p.candidate.mods, (err) => ((ppNote = err), paint()))]),
      el("td", {}, [modName(p.candidate.mods)]),
      el("td", { class: "n" }, [p.stars ? p.stars.toFixed(2) : "—"]),
      el("td", { class: "n" }, [m?.bpm ? String(Math.round(m.bpm)) : "—"]),
      el("td", { class: "n" }, [length(m?.length_ms ?? null) || "—"]),
      el("td", { class: "n" }, [el("strong", {}, [String(Math.round(p.pp))])]),
      el("td", { class: "n" }, [`${off > 0 ? "+" : ""}${off}`]),
      el("td", { class: "n" }, [p.held ? String(Math.round(p.held)) : "—"]),
      el("td", { class: "n" }, [`+${p.gain.toFixed(1)}`]),
      el("td", { class: "tr-like" }, [likeName(p)]),
      el("td", {}, [skip]),
    ]);
  });
  box.append(
    el("table", { class: "sb-table tr-pp-table" }, [el("thead", {}, [head]), el("tbody", {}, body)]),
    el("p", { class: "hint" }, [`${num(rows.length)} ${rows.length === 1 ? "map" : "maps"}${rows.length > TRAINER.pp_rows ? `, the first ${TRAINER.pp_rows} shown` : ""}. Click a column heading to sort, a map's name to open it in Map analysis.`]),
  );
  return box;
}

/** Redraw only the list of found maps (while a search runs), leaving the boxes above alone. */
function paintPpResults() {
  const was = root.querySelector("#tr-pp-results");
  if (!was || root.hidden || view !== "pp") return paint();
  was.replaceWith(ppResults());
}

/** The setting both trainers share: how far above the player's level a map's level should sit. */
function targetBox(): HTMLElement {
  const input = el("input", { type: "number", class: "tr-target", value: String(target ?? ZONE.target), step: "10", min: "-500", max: "1500" });
  input.setAttribute("aria-label", "Level difference in points");
  input.addEventListener("change", () => {
    const v = Number(input.value);
    if (Number.isFinite(v)) target = Math.max(-500, Math.min(1500, Math.round(v)));
    remember();
    paint();
  });
  const [low, high] = zone(ask());
  return el("div", { class: "tr-target-row" }, [input, el("span", { class: "hint" }, [`points above your level. Maps from ${low >= 0 ? "+" : ""}${low} to ${high >= 0 ? "+" : ""}${high} are taken${sore().length ? " (lowered today because of your check-in)" : ""}. Players the model was fitted on beat their level most often on maps ${ZONE.playable[0]} to ${ZONE.playable[1]} points above it; past that the misses pile up.`])]);
}

/** A map's name: a click opens it in the Play inspector's Map analysis under these mods; the O! opens it in osu!. */
function mapTitle(m: LibraryMap | undefined, mods: string, onError: (message: string) => void): HTMLElement {
  const name = el("button", { type: "button", class: "tr-title", textContent: `${m?.artist ?? "?"} - ${m?.title ?? "?"} [${m?.difficulty_name ?? "?"}]`, title: "Open this map in the Play inspector (Map analysis)" });
  name.disabled = !m;
  if (m) name.addEventListener("click", () => document.dispatchEvent(new CustomEvent("oops:inspect-map", { detail: { map: m, mods } })));
  const box = el("span", {}, [name]);
  const inGame = osuButton(m?.beatmap_id ?? null, onError);
  if (inGame) box.append(inGame);
  return box;
}

/** How Skip works, said plainly, with the count of hidden maps and a way to bring them back. */
function skipNote(): HTMLElement {
  const n = hiddenNow().length;
  const line = el("p", { class: "hint tr-skip-note" }, [
    el("strong", {}, ["Skip"]),
    " swaps a map for the next one and hides the skipped map from both trainers for 24 hours. After that it can be suggested again. ",
    n ? `${n} ${n === 1 ? "map is" : "maps are"} hidden now. ` : "No map is hidden now.",
  ]);
  if (n) {
    const back = el("button", { type: "button", class: "sb-link", textContent: "Show them again" });
    back.addEventListener("click", () => {
      hiddenUntil = {};
      saveHidden();
      paint();
    });
    line.append(back);
  }
  return line;
}

function libraryBox(): HTMLElement {
  const box = el("section", { class: "ci-sub" }, [el("h2", {}, ["Your library"])]);
  if (!progress) return box.append(el("p", { class: "hint" }, ["Reading your osu!lazer library…"])), box;
  const done = progress.total - progress.remaining;
  const mine = allowed();
  const maps = Math.round(progress.total / mine.length);
  if (!progress.total) return box.append(el("p", { class: "hint" }, ["No ranked osu! maps were found in your osu!lazer library."])), box;
  box.append(el("p", { class: "hint" }, [`${num(maps)} ranked maps, rated by the model under each mod choice you allow below (${mine.map(modName).join(", ")}): ${num(done)} of ${num(progress.total)} done. Suggestions come only from what is rated. Allowing another mod choice means rating the library once more under it.`]));
  if (progress.remaining > 0) {
    const bar = el("progress", { max: progress.total, value: done, class: "tr-bar" });
    const button = el("button", { type: "button", class: "set-button", textContent: scoring ? "Pause" : `Rate ${num(progress.remaining)} more` });
    button.addEventListener("click", () => (scoring ? pause() : score()));
    box.append(bar, button, el("p", { class: "hint" }, ["This runs in the background at the lowest priority and can be paused; it carries on while you use other tabs. The number of processor cores is the Judging speed in Settings."]));
  }
  return box;
}

function paint() {
  if (!root || root.hidden) return;
  const player = currentPlayer();
  const head = el("div", { class: "sb-head" }, [el("h1", {}, ["Training"]), osuLegend()]);
  if (!player) return root.replaceChildren(head, el("p", { class: "empty" }, ["Choose your player first (Settings)."]));
  if (problem) return root.replaceChildren(head, el("p", { class: "empty" }, [`The trainer can't start: ${problem}`]));
  const children: (Node | string)[] = [head];
  children.push(el("p", { class: "hint" }, ["Maps from your own osu!lazer library, chosen by each map's level on a skill against your level on it, in ", termLink("oops-level", "oO!ps points"), ". Ranked maps only, and none you played or were shown here in the last ", String(TRAINER.no_repeat_days), " days. The rules are a first version: say what feels wrong."]));
  const high = sore();
  if (high.length) children.push(el("p", { class: "cs-warn" }, [`At 7 or above in today's check-in: ${high.join(", ")}. The trainer is choosing easier maps today. Keep it light, and stop if it gets worse.`]));
  children.push(libraryBox());
  if (!levels || !data) return root.replaceChildren(...children, el("p", { class: "hint" }, ["Loading your levels…"]));
  const skills = levels.board_list.filter((b) => b.id !== "general");
  if (!skills.some((b) => typeof levels?.boards[b.id]?.level === "number")) {
    return root.replaceChildren(...children, el("p", { class: "empty" }, ["You have no level on any skill yet (see the Skills tab), so there is nothing to choose by."]));
  }
  const views = seg<"skills" | "pp">("Which trainer", [{ id: "skills", text: "Skill trainer" }, { id: "pp", text: "pp trainer" }], view, (id) => ((view = id), remember(), paint()));
  children.splice(1, 0, views);
  const modChips = () =>
    chips("Mods allowed", TRAINER.mods.map((m) => ({ id: m, text: modName(m) })), mods, (id) => {
      const next = mods.includes(id) ? mods.filter((x) => x !== id) : [...mods, id];
      if (next.length) mods = next; // at least one stays on
      remember();
      paint();
      // how much of the library is rated under the choices now allowed (a run in progress picks the change up itself)
      librarySync(allowed())
        .then((p) => ((progress = p), paint()))
        .catch(() => {});
    });
  if (view === "pp") {
    children.splice(2, 1); // the skill trainer's own introduction
    const find = el("button", { type: "button", class: "set-button tr-go", textContent: ppFound.length ? "Search again" : "Find pp maps" });
    find.disabled = ppSearching || !data.candidates.some((c) => mods.includes(c.mods));
    find.addEventListener("click", findPp);
    children.push(
      el("section", { class: "ci-sub tr-controls" }, [
        el("h2", {}, ["The pp trainer"]),
        el("p", { class: "hint" }, [
          `Looks for the maps in your library worth about a pp you choose. It takes the maps of your ${TRAINER.pp_profile_maps} highest pp plays and looks for maps like them: ones that ask no more on any skill (Aim, Speed, Streams and so on, as the model rates the map) than one of those maps did. General level is not used. pp is for a full combo at the middle accuracy of your best pp plays, by osu!'s own formula. The target starts at your top play: a play close to your best is far likelier than a big jump past it. `,
          el("strong", {}, ["It only knows the plays whose replays oO!ps has"]),
          `, so your real top plays may differ: your pp total here is ${Math.round(ppTotal([...bestPp().values()])).toLocaleString("en-US")}, with no bonus pp.`,
        ]),
        el("h2", {}, ["Target pp"]),
        ppTargetBox(),
        el("h2", {}, ["Stretch"]),
        stretchBox(),
        el("h2", {}, ["Mods allowed"]),
        modChips(),
        find,
      ]),
    );
    if (ppNote) children.push(el("p", { class: "cs-warn" }, [ppNote]));
    children.push(ppResults());
    children.push(skipNote());
    return root.replaceChildren(...children);
  }
  const go = el("button", { type: "button", class: "set-button tr-go", textContent: set.length ? "New set" : "Suggest maps" });
  go.disabled = busy || !data.candidates.some((c) => mods.includes(c.mods));
  go.addEventListener("click", suggest);
  const controls = el("section", { class: "ci-sub tr-controls" }, [
    el("h2", {}, ["What to train"]),
    seg<Mode>("What to train", [{ id: "weak", text: "Weak skills" }, { id: "balanced", text: "Balanced" }, { id: "chosen", text: "Chosen skills" }], mode, (id) => ((mode = id), remember(), paint())),
    el("p", { class: "hint" }, [mode === "weak" ? `About half of the maps are for your ${TRAINER.weak_skills} lowest skills, the rest for the others.` : mode === "balanced" ? "Every skill in turn." : "Only the skills you pick below."]),
    ...(mode === "chosen" ? [chips("Skills", skills.map((b) => ({ id: b.id, text: b.name })), chosen, (id) => ((chosen = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]), remember(), paint()))] : []),
    el("h2", {}, ["How hard"]),
    targetBox(),
    el("h2", {}, ["Mods allowed"]),
    modChips(),
    el("h2", {}, ["Maps in the set"]),
    seg<number>("Maps in the set", TRAINER.set_sizes.map((n) => ({ id: n, text: String(n) })), count, (id) => ((count = id), remember(), paint())),
    go,
  ]);
  children.push(controls);
  if (!data.candidates.some((c) => mods.includes(c.mods))) children.push(el("p", { class: "hint" }, ["Nothing of your library is rated yet under the mods you allow: press the Rate button above."]));
  if (note) children.push(el("p", { class: "cs-warn" }, [note]));
  if (set.length) {
    const library = new Map(data.library.map((m) => [m.map_hash, m]));
    children.push(el("div", { class: "tr-set" }, set.map((p, i) => card(p, i, library))));
    children.push(skipNote());
    children.push(el("p", { class: "hint" }, ["A map's level is what a play that loses nothing on it is worth, so it sits well above your own level. \"As expected\" is what the model expects of you there; a play worth more than your level moves the level up."]));
  }
  root.replaceChildren(...children);
}

function pause() {
  scoreRun++;
  scoring = false;
  paint();
}

/** Rate the library in steps until it is done or paused. Carries on while other tabs are open. */
async function score() {
  if (scoring) return;
  const run = ++scoreRun;
  scoring = true;
  paint();
  let sinceLoaded = 0;
  try {
    while (run === scoreRun && progress && progress.remaining > 0) {
      const step = await libraryStep(allowed(), STEP);
      if (run !== scoreRun) break;
      if (step.done_now === 0 && step.remaining >= progress.remaining) break; // nothing moved; don't spin
      progress = step;
      sinceLoaded += step.done_now;
      if (sinceLoaded >= 300 || step.remaining === 0) {
        sinceLoaded = 0;
        await reloadData(); // what was rated can be suggested straight away
      }
      paint();
      await new Promise((r) => setTimeout(r, PAUSE_MS));
    }
  } catch (err) {
    note = `Rating the library stopped: ${err}`;
  }
  if (run === scoreRun) scoring = false;
  await reloadData();
  paint();
}

async function reloadData() {
  const player = currentPlayer();
  if (player) data = await loadTrainerData(player);
}

async function refresh() {
  const player = currentPlayer();
  if (!player) return paint();
  paint();
  try {
    checkins = await loadCheckins().catch(() => []);
    if (!scoring) progress = await librarySync(allowed());
    [levels] = await Promise.all([loadLevels(player), reloadData(), checkCore().then((v) => useReleaseZone(v.trainer)).catch(() => {})]);
    problem = "";
  } catch (err) {
    problem = String(err);
  }
  paint();
}

export function initTraining(panel: HTMLElement) {
  root = panel;
  document.addEventListener("oops:tab-shown", () => {
    if (!root.hidden) refresh();
  });
  document.addEventListener("oops:player-changed", () => {
    ppRun++;
    [levels, data, set, note, ppFound, ppNote, ppSearching, ppProgress] = [null, null, [], "", [], "", false, { done: 0, total: 0 }];
    estimates = new Map();
    if (!root.hidden) refresh();
  });
  document.addEventListener("oops:checkin-saved", () => {
    if (!root.hidden) refresh();
  });
}
