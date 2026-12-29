// The Training tab: a set of maps from the player's own lazer library, chosen
// by the map's level on each skill against the player's level on it.
import { PREDICTION_REQUEST_FORMAT, PREDICTION_REQUEST_MARK, PREDICTION_REQUEST_MAX, isPredictionRequest } from "../data/prediction-request";
import { requestBox, runRequest } from "./prediction-request";
import { predictionKey } from "../data/predictions";
import { PREDICT_STEP, SHAPE_POOL, alikeFor, allowedCandidates, everyFound, predictedPp, shapePool, type ShapeFit } from "../features/pp-search";
import type { Prediction, PredictionProgress } from "../data/predictions";
import { askKey, predictionsFor, progressOf } from "../features/predictions";
import { ACCURACY_NOTE, EXPECTED, PP_NOTE, PREDICTED, notReadyText, progressLine } from "./prediction";
import { areasAtThreshold, latestCheckin, loadCheckins, today, type Checkin } from "../data/checkins";
import { termLink } from "../data/glossary";
import { osuButton, osuLegend } from "../osu-link";
import { checkCore, hits, loadLevels, type Levels } from "../data/plays";
import { PROMPT_APP, PROMPT_SESSION } from "../data/agent-prompts";
import { PLAN_FORMAT, PLAN_MARK, matchPlays, parsePlan, tryCounts, type Plan } from "../data/plan";
import { cancelOpen, nextMap, openWhenFree, setQuickWatch, tryToOpen } from "../data/autonext";
import { onHotkey } from "../data/hotkey";
import { LIBRARY_RATED, type Rated } from "../features/library-background";
import { libraryBackgroundBox, refreshLibraryBackground } from "./library-background";
import { TRAINER, ZONE, useReleaseZone, buildSet, estimatePicks, libraryStep, librarySync, loadTrainerData, mapsPp, modName, pickFor, ppProfile, ppTotal, zone, type Ask, type BoardEstimate, type LibraryMap, type Mode, type Pick, type Candidate, type PpPick, type PpSource, type Progress, type TrainerData } from "../data/trainer";
import { onClaudeSession, CLAUDE_FILE_HANDLED, type ClaudeFileHandled, type ClaudeSession } from "../data/claude-link";
import { loadPlayer } from "../data/player";
import { notice } from "../features/notice";
import { queueKey, readQueue, takeIn, takeOut, type SessionQueue } from "../features/session-queue";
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
let view: "skills" | "pp" | "session" = "skills";
type Found = { candidate: Candidate; like: PpSource; pp: number | null; stars: number | null };
let ppFound: Found[] = []; // every map pp was worked out for in this search
let ppSearching = false;
let ppRun = 0;
let ppProgress = { done: 0, total: 0 };
let ppTarget: number | null = null; // the pp to look around; null is the player's top play
type PpKey = "near" | "map" | "mods" | "stars" | "bpm" | "length" | "pp" | "full" | "held" | "gain";
// the search's second part (iyc 2026-12-17): the pp of the score predicted for you, nearest the target first
let ppPredicted: Found[] = []; // maps predicted in this search, with the predicted score's pp as their pp
let ppFull = new Map<string, number>(); // the full combo's pp of each map found, by map and mods
let ppPredict = { done: 0, total: 0, inRange: 0 };
let ppByPrediction = false; // whether this search's list is by predicted pp
let ppWhyNoPrediction = ""; // said under the list when predictions are not ready yet
/** How far under the target's low end a full combo may sit and still be predicted. */
const FULL_COMBO_ROOM = 0.85;
let ppSort: { key: PpKey; down: boolean } = { key: "near", down: false };
let ppAccuracy = 0;
let ppNote = "";
let stretch = TRAINER.pp_stretch_points; // the pp trainer: how much more than a top pp map a map may ask on any skill
/** The bounds of "Maps searched". */
const SEARCH_SIZE_MIN = 100;
const SEARCH_SIZE_MAX = 10000;
// iyc 2026-12-18: limits on "Your best", and the number of maps searched
let ppSkipPlayed = false; // leave out every map you already have a play on
let ppBestBelow: number | null = null; // leave out maps where your best is above this many pp
let ppSearchSize = SHAPE_POOL; // how many of the most alike maps are searched
const SAVED = "oops.trainer";
let savedModel: string | null = null; // the model release the remembered points (target, stretch) were set under
try {
  const v = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as { mode?: Mode; chosen?: string[]; mods?: string[]; count?: number; target?: number; view?: string };
  if (typeof v.target === "number" && v.target >= -500 && v.target <= 1500 && (v as { targetSet?: boolean }).targetSet) target = v.target;
  if (v.view === "pp" || v.view === "session") view = v.view;
  if (typeof (v as { ppTarget?: number }).ppTarget === "number" && (v as { ppTarget: number }).ppTarget > 0) ppTarget = (v as { ppTarget: number }).ppTarget;
  if (typeof (v as { stretch?: number }).stretch === "number") stretch = Math.max(-300, Math.min(600, (v as { stretch: number }).stretch));
  const w = v as { skipPlayed?: boolean; bestBelow?: number | null; searchSize?: number };
  ppSkipPlayed = w.skipPlayed === true;
  if (typeof w.bestBelow === "number" && w.bestBelow > 0) ppBestBelow = w.bestBelow;
  if (typeof w.searchSize === "number" && w.searchSize >= SEARCH_SIZE_MIN && w.searchSize <= SEARCH_SIZE_MAX) ppSearchSize = Math.round(w.searchSize);
  if (v.mode === "weak" || v.mode === "balanced" || v.mode === "chosen") mode = v.mode;
  if (Array.isArray(v.chosen)) chosen = v.chosen;
  if (Array.isArray(v.mods) && v.mods.some((m) => TRAINER.mods.includes(m))) mods = v.mods.filter((m) => TRAINER.mods.includes(m));
  if (TRAINER.set_sizes.includes(v.count as number)) count = v.count as number;
  if (typeof (v as { model?: string }).model === "string") savedModel = (v as { model: string }).model;
} catch {
  // nothing remembered
}
const remember = () => {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ mode, chosen, mods, count, target, targetSet: target !== null, view, stretch, ppTarget, model: savedModel, skipPlayed: ppSkipPlayed, bestBelow: ppBestBelow, searchSize: ppSearchSize }));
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

/**
 * A new model release has its own point scale: a gap or a stretch the player set in points under another
 * release no longer means what it did, so those two go back to the release's own (the model session,
 * 2026-12-09: "anything stored in points from before ... is on the old scale"). Everything else is kept.
 */
function pointsAreFor(model: string | null | undefined) {
  if (!model || model === "demo" || model === savedModel) return;
  if (savedModel !== null || target !== null || stretch !== TRAINER.pp_stretch_points) {
    target = null;
    stretch = TRAINER.pp_stretch_points;
  }
  savedModel = model;
  remember();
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
  // the predictions for these maps, asked on demand for the candidates only (iyc 2026-12-17)
  try {
    const asks = picks.map((p) => ({ map_hash: p.candidate.map_hash, mods: p.candidate.mods }));
    const [got, g] = await Promise.all([predictionsFor(player, asks), progressOf(player)]);
    got?.forEach((v, k) => predicted.set(k, v));
    predictionProgress = g;
  } catch {
    // no predictions: the cards show what they showed before
  }
  busy = false;
  paint();
}

const predicted = new Map<string, Prediction>(); // the predictions asked for the set's maps
let predictionProgress: PredictionProgress | null = null; // the history's progress, for the line under the set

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
    ...cardPrediction(predicted.get(askKey({ map_hash: p.candidate.map_hash, mods: p.candidate.mods }))),
  ]);
}

/** The card's prediction, side by side, with the next attempts when the core gives them (iyc 2026-12-17). */
function cardPrediction(pr: Prediction | undefined): HTMLElement[] {
  if (!pr) return [];
  const e = pr.expected_at_these_levels;
  const f = pr.predicted_for_this_player;
  const row = (k: string, a: string, b: string) => [el("dt", {}, [k]), el("dd", {}, [a]), el("dd", { class: "tr-pred-you" }, [b])];
  const out: HTMLElement[] = [
    el("dl", { class: "tr-rows tr-pred" }, [
      el("dt", { class: "tr-pred-h" }, ["Prediction"]), el("dd", { class: "tr-pred-h" }, [EXPECTED]), el("dd", { class: "tr-pred-h tr-pred-you" }, [PREDICTED]),
      ...row("Accuracy", `${e.accuracy.toFixed(2)}%`, `${f.accuracy.toFixed(2)}%`),
      ...row("Misses", e.misses.toFixed(1), f.misses.toFixed(1)),
      ...row("UR", e.ur?.toFixed(1) ?? "—", f.ur?.toFixed(1) ?? "—"),
      ...(typeof e.pp === "number" && typeof f.pp === "number" ? row("pp", String(Math.round(e.pp)), String(Math.round(f.pp))) : []),
    ]),
  ];
  if (pr.next_attempts?.length) {
    out.push(el("p", { class: "tr-next" }, ["Your next plays: ", pr.next_attempts.map((a) => `${a.accuracy.toFixed(1)}%`).join(", then "), `, with ${pr.next_attempts[0].misses.toFixed(1)} misses on the first.`]));
  }
  return out;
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
  // only maps with the pp of your predicted score are listed (iyc 2026-12-17: "show nothing until predictions are ready")
  const list = everyFound((ppByPrediction ? ppPredicted : []).filter((x) => !hidden.has(x.candidate.map_hash)), bestPp(), ppAim());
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
      case "full": return ppFull.get(`${p.candidate.map_hash}:${p.candidate.mods}`) ?? 0;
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
  const player = currentPlayer();
  const g = player ? await progressOf(player).catch(() => null) : null;
  if (!g?.ready) return (ppNote = notReadyText(g) ?? "The pp trainer works from your predictions, which are not available yet."), paint();
  const hidden = new Set(hiddenNow());
  // the maps shaped like your best pp maps, at most the stretch harder overall, the 1,000 most alike (iyc 2026-12-17)
  const alike = await alikeFor(data.candidates).catch(() => null);
  // maps skipped, already played (if chosen) or with a best above the limit are left out before the most alike are
  // taken, so the search size counts maps that can be shown
  const best = bestPp();
  const allowed = allowedCandidates(data.candidates, best, hidden, { skipPlayed: ppSkipPlayed, bestBelow: ppBestBelow });
  const pool = shapePool(allowed, profile, alike, skills, { mods, stretch }, ppSearchSize);
  if (!pool.length) return (ppNote = "No rated map of your library is like the maps your pp comes from, under the mods you allow. Raise the stretch, or allow more mods."), paint();
  const run = ++ppRun;
  ppSearching = true;
  ppAccuracy = usualAccuracy();
  ppProgress = { done: 0, total: pool.length };
  [ppPredicted, ppFull, ppPredict, ppByPrediction] = [[], new Map(), { done: 0, total: 0, inRange: 0 }, false];
  paint();
  try {
    await searchPp(run, pool);
  } catch (err) {
    ppNote = `pp could not be worked out: ${err}`;
  }
  if (run !== ppRun) return;
  ppSearching = false;
  paint();
}

/**
 * The search (iyc 2026-12-17: "the trainer can start showing predictions as soon as they are ready"): the pool is
 * gone through most alike first. Each batch gets its full combo pp, which only chooses what to predict next: the
 * maps that could land near the target, nearest first. Their scores are predicted at once and listed as they come,
 * until a list's worth lands in the target range.
 */
async function searchPp(run: number, pool: ShapeFit[]) {
  const player = currentPlayer();
  if (!player) return;
  const aim = ppAim();
  const [low, high] = [aim * TRAINER.pp_around_top_low, aim * TRAINER.pp_around_top_high];
  // a predicted score can beat the full combo at your usual accuracy when its accuracy is higher, so some room is left
  const couldReach = (fc: number) => fc >= low * FULL_COMBO_ROOM;
  // which to predict next: the full combo pp scaled by how predicted scores have come out against it so far, so a
  // search whose predictions run well under the full combo turns to harder maps (only an order; nothing shown)
  const scale = () => {
    const r = ppPredicted.map((x) => (x.pp as number) / (ppFull.get(`${x.candidate.map_hash}:${x.candidate.mods}`) ?? (x.pp as number))).sort((a, b) => a - b);
    return r.length ? r[Math.floor(r.length / 2)] : 1;
  };
  const near = (x: Found, k: number) => Math.abs((x.pp as number) * k - aim);
  let queue: Found[] = [];
  ppPredict = { done: 0, total: 0, inRange: 0 };
  const predictSome = async (all: boolean) => {
    const k = scale();
    queue.sort((a, b) => near(a, k) - near(b, k));
    while (run === ppRun && ppPredict.inRange < TRAINER.pp_rows && (queue.length >= PREDICT_STEP || (all && queue.length))) {
      const batch = queue.splice(0, PREDICT_STEP);
      const got = await predictedPp(player, batch.map((x) => ({ ask: { map_hash: x.candidate.map_hash, mods: x.candidate.mods }, fullComboPp: x.pp as number })));
      if (run !== ppRun || !got) return;
      for (const x of batch) {
        const pp = got.get(predictionKey({ map_hash: x.candidate.map_hash, mods: x.candidate.mods }));
        if (typeof pp !== "number") continue;
        ppPredicted.push({ ...x, pp });
        if (pp >= low && pp <= high) ppPredict.inRange++;
      }
      ppPredict.done += batch.length;
      ppByPrediction = ppPredicted.length > 0;
      paintPpResults();
    }
  };
  for (let i = 0; i < pool.length && run === ppRun && ppPredict.inRange < TRAINER.pp_rows; i += TRAINER.pp_step) {
    const got = await mapsPp(pool.slice(i, i + TRAINER.pp_step), ppAccuracy);
    if (run !== ppRun) return;
    ppFound.push(...got);
    for (const x of got) if (typeof x.pp === "number") ppFull.set(`${x.candidate.map_hash}:${x.candidate.mods}`, x.pp);
    const fresh = got.filter((x) => typeof x.pp === "number" && couldReach(x.pp));
    queue = queue.concat(fresh);
    ppPredict.total += fresh.length;
    ppProgress.done = Math.min(pool.length, i + TRAINER.pp_step);
    paintPpResults();
    await predictSome(false);
  }
  await predictSome(true);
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
/** The limits on "Your best" (iyc 2026-12-18): leave out maps already played, or those where your best is above a pp. */
function bestLimitBox(): HTMLElement {
  const played = el("input", { type: "checkbox", checked: ppSkipPlayed });
  const below = el("input", { type: "number", class: "tr-target", value: ppBestBelow === null ? "" : String(ppBestBelow), step: "10", min: "0", max: "5000", placeholder: "no limit", disabled: ppSkipPlayed });
  below.setAttribute("aria-label", "Leave out maps where your best is above this many pp");
  played.addEventListener("change", () => {
    ppSkipPlayed = played.checked;
    below.disabled = ppSkipPlayed;
    remember();
  });
  below.addEventListener("change", () => {
    const v = Number(below.value);
    ppBestBelow = below.value.trim() && Number.isFinite(v) && v > 0 ? Math.round(v) : null;
    remember();
  });
  return el("div", { class: "tr-best-limits" }, [
    el("label", { class: "tr-check" }, [played, " Leave out every map I already have a play on"]),
    el("div", { class: "tr-target-row" }, [
      el("span", {}, ["Leave out maps where my best is above"]),
      below,
      el("span", { class: "hint" }, ["pp. Leave it empty for no limit. Maps you have not played always stay in."]),
    ]),
  ]);
}

/** How many of the most alike maps are searched (iyc 2026-12-18: "I would just like to be able to chose the number"). */
function searchSizeBox(): HTMLElement {
  const input = el("input", { type: "number", class: "tr-target", value: String(ppSearchSize), step: "250", min: String(SEARCH_SIZE_MIN), max: String(SEARCH_SIZE_MAX) });
  input.setAttribute("aria-label", "Maps searched");
  input.addEventListener("change", () => {
    const v = Number(input.value);
    if (Number.isFinite(v)) ppSearchSize = Math.max(SEARCH_SIZE_MIN, Math.min(SEARCH_SIZE_MAX, Math.round(v)));
    input.value = String(ppSearchSize);
    remember();
  });
  return el("div", { class: "tr-target-row" }, [
    input,
    el("span", { class: "hint" }, [`maps, the most alike first (${SEARCH_SIZE_MIN} to ${SEARCH_SIZE_MAX.toLocaleString("en-US")}). A map predicted for the first time takes about half a second, so a bigger search takes longer the first time; maps predicted before are quick.`]),
  ]);
}

function stretchBox(): HTMLElement {
  const input = el("input", { type: "number", class: "tr-target", value: String(stretch), step: "10", min: "-300", max: "600" });
  input.setAttribute("aria-label", "Stretch in points");
  input.addEventListener("change", () => {
    const v = Number(input.value);
    if (Number.isFinite(v)) stretch = Math.max(-300, Math.min(600, Math.round(v)));
    remember();
    paint();
  });
  return el("div", { class: "tr-target-row" }, [input, el("span", { class: "hint" }, ["points. A map is suggested when it is shaped like one of your top pp maps and, taking its skills together, is no more than this much harder. 0 keeps to what you have already done; raise it for harder maps."])]);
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
  const row = el("div", { class: "tr-target-row" }, [input, el("span", { class: "hint" }, [`pp. Every map whose score could be predicted is listed, the nearest to this first; the search stops early once ${TRAINER.pp_rows} land between ${low} and ${high} pp. ${ppTarget === null ? `This is your top play (${top} pp); type another number to look lower or higher.` : `Your top play is ${top} pp. `}`])]);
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
    const line = el("p", { class: "hint" }, [
      `${ppSearching ? "Searching: looked" : "Looked"} at ${num(ppProgress.done)} of ${num(ppProgress.total)} maps shaped like your top pp maps; your score predicted on ${num(ppPredict.done)}; ${num(ppPredict.inRange)} land in the target range${ppSearching ? `. It stops at ${TRAINER.pp_rows}; the list fills in as it goes.` : "."} `,
    ]);
    if (ppSearching) {
      const stop = el("button", { type: "button", class: "set-button", textContent: "Stop" });
      stop.addEventListener("click", stopPp);
      const bar = ppPredict.total ? el("progress", { max: ppPredict.total, value: ppPredict.done, class: "tr-bar" }) : el("progress", { max: ppProgress.total, value: ppProgress.done, class: "tr-bar" });
      box.append(bar, line, stop);
    } else box.append(line);
    if (ppWhyNoPrediction && !ppSearching) box.append(el("p", { class: "hint" }, [ppWhyNoPrediction]));
  }
  const library = new Map(data.library.map((m) => [m.map_hash, m]));
  const rows = ppRows(library);
  if (!rows.length) {
    if (!ppSearching && ppProgress.total) box.append(el("p", { class: "cs-warn" }, ["None of the maps could be predicted. Raise the stretch, or allow more mods."]));
    return box;
  }
  const cols: { key: PpKey; label: string; n?: boolean; title?: string }[] = [
    { key: "map", label: "Map" },
    { key: "mods", label: "Mods" },
    { key: "stars", label: "Stars", n: true, title: "The star rating under these mods" },
    { key: "bpm", label: "BPM", n: true },
    { key: "length", label: "Length", n: true },
    ...(ppByPrediction
      ? [
          { key: "pp" as PpKey, label: "Predicted pp", n: true, title: "The pp of the score the model expects for you: osu!'s formula on the predicted counts. It reads a little high against your average pp there, and is an estimate, not official pp." },
          { key: "full" as PpKey, label: "Full combo pp", n: true, title: `For reference: a full combo at ${(ppAccuracy * 100).toFixed(1)}%, the middle accuracy of your best pp plays` },
        ]
      : [{ key: "pp" as PpKey, label: "pp", n: true, title: `A full combo at ${(ppAccuracy * 100).toFixed(1)}%, the middle accuracy of your best pp plays` }]),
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
  head.append(el("th", {}, ["Shaped most like your play of"]), el("th", {}));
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
      el("td", { class: "sb-map", title: m ? `${m.artist} - ${m.title} [${m.difficulty_name}]` : "" }, [tableTitle(mapTitle(m, p.candidate.mods, (err) => ((ppNote = err), paint())))]),
      el("td", {}, [modName(p.candidate.mods)]),
      el("td", { class: "n" }, [p.stars ? p.stars.toFixed(2) : "—"]),
      el("td", { class: "n" }, [m?.bpm ? String(Math.round(m.bpm)) : "—"]),
      el("td", { class: "n" }, [length(m?.length_ms ?? null) || "—"]),
      el("td", { class: "n" }, [el("strong", {}, [String(Math.round(p.pp))])]),
      ...(ppByPrediction ? [el("td", { class: "n tr-ref" }, [String(Math.round(ppFull.get(`${p.candidate.map_hash}:${p.candidate.mods}`) ?? 0)) || "—"])] : []),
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
  return el("div", { class: "tr-target-row" }, [input, el("span", { class: "hint" }, [`points above your level. Maps from ${low >= 0 ? "+" : ""}${low} to ${high >= 0 ? "+" : ""}${high} are taken${sore().length ? " (lowered today because of your check-in)" : ""}.`])]);
}

/** A map's name: a click opens it in the Play inspector's Map analysis under these mods; the O! opens it in osu!. */
/** A map title in a table: the name shortens with "..." when the column is narrow, and the O! always shows. */
function tableTitle(box: HTMLElement): HTMLElement {
  box.classList.add("sb-mapline");
  box.firstElementChild?.classList.add("sb-mapname");
  return box;
}

function mapTitle(m: LibraryMap | undefined, mods: string, onError: (message: string) => void): HTMLElement {
  const name = el("button", { type: "button", class: "tr-title", textContent: `${m?.artist ?? "?"} - ${m?.title ?? "?"} [${m?.difficulty_name ?? "?"}]`, title: "Open this map in the Play inspector (Map analysis)" });
  name.disabled = !m;
  if (m) name.addEventListener("click", () => document.dispatchEvent(new CustomEvent("oops:inspect-map", { detail: { map: m, mods } })));
  const box = el("span", {}, [name]);
  const inGame = osuButton(m?.beatmap_id ?? null, onError);
  if (inGame) box.append(inGame);
  return box;
}

// ---- a pasted session ----------------------------------------------------------------
//
// The player pastes a session (from Claude, or typed): an ordered list of tries. The app
// lists it in its own style, opens each map in osu!, and ticks a try off when a play of
// that map arrives. Nothing here chooses maps.

interface Held {
  /** what was pasted */
  raw: string;
  plan: Plan;
  /** when it was loaded, in seconds: only plays after this count as tries */
  loaded_at: number;
  /** ticks set by hand, by row; a row without one follows its play */
  ticks: Record<number, boolean>;
}

let held: Held | null = null;
let heldFor: number | null = null;
// Opening the next map in osu! by itself (data/autonext.ts). Off unless switched on, and only for the session it
// was switched on for: a new session starts with it off.
let autoNext = false;
let autoFor: number | null = null; // the session (its loaded_at) the switch belongs to
let autoSeen: boolean[] | null = null; // which tries a play had ticked off at the last look
let autoNote = "";

/**
 * The "next map" hotkey was pressed (it works with or without the switch above): the tries left on the current
 * map are ticked off by hand and the next map is opened. With no session held, or every try done, nothing happens.
 */
function hotkeyNext() {
  const who = currentPlayer();
  if (!who) return;
  loadHeld(who.user_id);
  if (!held) return;
  const tries = held.plan.tries;
  const mine = matchPlays(tries, allPlays(), held.loaded_at);
  const step = nextMap(tries, tries.map((_, i) => held!.ticks[i] ?? mine[i] !== null));
  if (!step.tick.length) return;
  for (const i of step.tick) held.ticks[i] = true;
  saveHeld();
  if (step.open !== null) openTry(tries, step.open);
  else {
    cancelOpen();
    autoNote = "That was the last map of the session.";
  }
  paint();
}

/** Ask for a try's map to be opened in osu! once no play is going on, and say what became of it. */
function openTry(tries: { map: number }[], i: number) {
  autoNote = `Try ${i + 1} will open in osu! as soon as no play is going on.`;
  void openWhenFree(tries[i].map).then((what) => {
    if (what === "cancelled") return;
    autoNote =
      what === "opened"
        ? `Try ${i + 1} was opened in osu!.`
        : what === "gave_up"
          ? `Try ${i + 1} was not opened: a play was still going on after half an hour. Use its O! when you are ready.`
          : `Try ${i + 1} has no map number to open it by.`;
    paint();
  }).catch((err) => {
    autoNote = `Try ${i + 1} could not be opened in osu!: ${err}`;
    paint();
  });
}
/** Make this the session in progress (null: none). The switch that opens maps by itself goes back to off. */
function holdSession(next: Held | null) {
  cancelOpen();
  [autoNext, autoFor, autoSeen, autoNote] = [false, null, null, ""];
  setQuickWatch(false);
  held = next;
}

// ---- sessions from the Claude link folder (iyc 2026-12-28) ----

let queue: SessionQueue = { waiting: [], taken: [] }; // the player's in `heldFor`, read with `held`
const shortTitle = (plan: Plan) => (plan.title.length > 60 ? `${plan.title.slice(0, 59)}…` : plan.title);
const triesText = (plan: Plan) => `${plan.tries.length} ${plan.tries.length === 1 ? "try" : "tries"}`;

/** How many tries of the held session are done, by a play or by hand. */
function heldDone(): number {
  if (!held) return 0;
  const mine = matchPlays(held.plan.tries, allPlays(), held.loaded_at);
  return held.plan.tries.filter((_, i) => held!.ticks[i] ?? mine[i] !== null).length;
}
const heldFree = () => !held || heldDone() === held.plan.tries.length;

/** Wait for the plays, which tick tries off, to be read after the app started; not for ever: a player may have none. */
function playsRead(): Promise<void> {
  if (allPlays().length) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      window.clearTimeout(timer);
      document.removeEventListener("oops:plays-updated", look);
      resolve();
    };
    const look = () => {
      if (allPlays().length) finish();
    };
    const timer = window.setTimeout(finish, 15_000);
    document.addEventListener("oops:plays-updated", look);
  });
}

/**
 * Take in a session from the folder. Once this returns the file is never read again, so what it changes is
 * saved first, and a failed save throws (Claude then gets an error reply). The question to the player is asked
 * on the tab afterwards, not here.
 */
export async function takeClaudeSession(s: ClaudeSession): Promise<void> {
  let player = await loadPlayer();
  if (!player) throw new Error("no player is chosen in the app");
  loadHeld(player.user_id); // the session in progress is otherwise read only when the tab is drawn
  if (!heldFree()) {
    await playsRead(); // it may have been finished by plays that are not read yet
    player = (await loadPlayer()) ?? player;
    loadHeld(player.user_id);
  }
  const { queue: next, what } = takeIn(queue, { id: s.id, raw: s.raw, plan: s.plan }, heldFree());
  if (what === "again") return;
  const load: Held | null = what === "load" ? { raw: s.raw, plan: s.plan, loaded_at: Math.floor(Date.now() / 1000), ticks: {} } : null;
  if (load) localStorage.setItem(heldKey(player.user_id), JSON.stringify(load));
  localStorage.setItem(queueKey(player.user_id), JSON.stringify(next));
  queue = next;
  if (load) {
    holdSession(load);
    pasteProblem = "";
    if (root.hidden) (view = "session"), remember(); // the tab opens on it; a trainer in use is left alone
    notice(`Training session from Claude loaded: ${shortTitle(s.plan)} (${triesText(s.plan)}). It is in Training, Pasted session.`);
  } else notice(`A training session from Claude is waiting: ${shortTitle(s.plan)} (${triesText(s.plan)}). Open Training to load it or keep the one you have.`);
  paint();
}

/** The question about the oldest waiting session, on every page of the tab. Null when none waits. */
function waitingBox(): HTMLElement | null {
  const first = queue.waiting[0];
  if (!first) return null;
  const leave = (load: boolean) => {
    const out = takeOut(queue);
    if (!out.session) return;
    queue = out.queue;
    if (load) {
      holdSession({ raw: out.session.raw, plan: out.session.plan, loaded_at: Math.floor(Date.now() / 1000), ticks: {} });
      pasteProblem = "";
      view = "session";
      remember();
      saveHeld();
    }
    saveQueue();
    paint();
  };
  const replaces = held && !heldFree();
  const yes = el("button", { type: "button", class: "set-button", textContent: replaces ? "Replace it" : "Load it" });
  yes.addEventListener("click", () => leave(true));
  const no = el("button", { type: "button", class: "set-button", textContent: "Discard the new one", title: "The app forgets this session, and does not read its file again." });
  no.addEventListener("click", () => leave(false));
  const more = queue.waiting.length - 1;
  return el("section", { class: "ci-sub tr-waiting" }, [
    el("h2", {}, ["A session from Claude is waiting"]),
    el("p", {}, [el("strong", {}, [first.plan.title]), ` (${triesText(first.plan)})`]),
    el("p", { class: "hint" }, [
      replaces ? `Replace your session "${held!.plan.title}" with it? You have done ${heldDone()} of its ${triesText(held!.plan)}. The new one waits here until you choose.` : "Load it when you are ready: tries count from then on.",
      more ? ` ${more} more ${more === 1 ? "waits" : "wait"} after it.` : "",
    ]),
    el("div", { class: "tr-planfoot" }, [yes, no]),
  ]);
}

function saveQueue() {
  if (heldFor === null) return;
  try {
    localStorage.setItem(queueKey(heldFor), JSON.stringify(queue));
  } catch {
    // it holds while the app is open
  }
}

let pasteText = "";
let pasteProblem = "";
const heldKey = (player: number) => `oops.session.${player}`;

function loadHeld(player: number) {
  if (heldFor === player) return;
  [heldFor, held, pasteText, pasteProblem] = [player, null, "", ""];
  try {
    queue = readQueue(localStorage.getItem(queueKey(player)));
  } catch {
    queue = { waiting: [], taken: [] };
  }
  try {
    const v = JSON.parse(localStorage.getItem(heldKey(player)) ?? "null") as Held | null;
    if (v && Array.isArray(v.plan?.tries) && typeof v.loaded_at === "number") held = { raw: String(v.raw ?? ""), plan: v.plan, loaded_at: v.loaded_at, ticks: v.ticks ?? {} };
  } catch {
    // nothing kept
  }
}

function saveHeld() {
  if (heldFor === null) return;
  try {
    if (held) localStorage.setItem(heldKey(heldFor), JSON.stringify(held));
    else localStorage.removeItem(heldKey(heldFor));
  } catch {
    // it holds while the app is open
  }
}

const viewSeg = () =>
  seg<"skills" | "pp" | "session">("Which trainer", [{ id: "skills", text: "Skill trainer" }, { id: "pp", text: "pp trainer" }, { id: "session", text: "Pasted session" }], view, (id) => ((view = id), remember(), paint()));

const PASTE_EXAMPLE = `{"${PLAN_MARK}": ${PLAN_FORMAT},
 "title": "Dec 1: aim and streams",
 "note": "Top to bottom, about 45 minutes.",
 "tries": [
  {"map": 1876015, "role": "warm-up", "repeat": 2},
  {"map": 2153914, "mods": "HD", "role": "streams", "note": "Streams +230"}
 ]}`;

/** One prompt as a field that can be copied: a Copy button, and the text itself to read or copy by hand. */
function promptField(title: string, what: string, text: string): HTMLElement {
  const box = el("textarea", { class: "tr-prompt", value: text, readOnly: true });
  box.spellcheck = false;
  const copy = el("button", { type: "button", class: "set-button", textContent: "Copy" });
  copy.addEventListener("click", async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      // the clipboard is not open to the page: copy through the field itself
      box.select();
      ok = document.execCommand("copy");
    }
    copy.textContent = ok ? "Copied" : "Select the text and copy it";
    window.setTimeout(() => (copy.textContent = "Copy"), 2500);
  });
  return el("details", { class: "tr-format" }, [el("summary", {}, [title]), el("p", { class: "hint" }, [what]), copy, box]);
}

/** The two prompts for an AI agent, to copy. */
function promptsBox(): HTMLElement {
  return el("section", { class: "ci-sub" }, [
    el("h2", {}, ["Prompts for an AI agent"]),
    el("p", { class: "hint" }, [
      "Give these two prompts, in order, to an AI agent that can read files on this PC; it answers with a session to paste above, or sends it by itself while the Claude link folder is on (Settings). They contain nothing about you.",
    ]),
    promptField("1. The app and its data", "What oO!ps is, what it measures, and where its files and tables are.", PROMPT_APP),
    promptField("2. Building a training session", "What to ask you first, how to choose maps from your library, and exactly what to send back, pasted or through the Claude link folder.", PROMPT_SESSION),
  ]);
}

function pasteBox(): HTMLElement {
  const box = el("textarea", { class: "tr-paste", placeholder: "Paste the session here, or your AI's prediction request", value: pasteText });
  box.spellcheck = false;
  const load = el("button", { type: "button", class: "set-button tr-go", textContent: isPredictionRequest(pasteText) ? "Get predictions" : "Load session" });
  // an AI agent's prediction request is pasted here too (iyc 2026-12-17): the button says what it will do
  box.addEventListener("input", () => {
    pasteText = box.value;
    load.textContent = isPredictionRequest(pasteText) ? "Get predictions" : "Load session";
  });
  load.addEventListener("click", () => {
    if (isPredictionRequest(pasteText)) {
      const player = currentPlayer();
      if (!player) return;
      const text = pasteText;
      [pasteText, pasteProblem] = ["", ""]; // the box is free for the session that follows
      void runRequest(player, text, paint);
      return;
    }
    try {
      const plan = parsePlan(pasteText);
      held = { raw: pasteText, plan, loaded_at: Math.floor(Date.now() / 1000), ticks: {} };
      [pasteText, pasteProblem] = ["", ""];
      saveHeld();
    } catch (err) {
      pasteProblem = err instanceof Error ? err.message : String(err);
    }
    paint();
  });
  return el("section", { class: "ci-sub tr-controls" }, [
    el("h2", {}, ["Paste a session"]),
    el("p", { class: "hint" }, [
      "A session made for you, for example by Claude: every try in order, ticked off as you play it. Claude can also send it here by itself: see Claude link folder in Settings.",
    ]),
    box,
    ...(pasteProblem ? [el("p", { class: "cs-warn" }, [pasteProblem])] : []),
    load,
    el("details", { class: "tr-format" }, [
      el("summary", {}, ["What the app can read"]),
      el("p", { class: "hint" }, ["Either the block below (anything around it is ignored), where \"map\" is the difficulty's beatmap id, the number at the end of its osu! link:"]),
      el("pre", {}, [PASTE_EXAMPLE]),
      el("p", { class: "hint" }, ["Or plain lines, one map per line: a link to the difficulty or its beatmap id, then if you like +HD for mods, x2 for two tries in a row, and a few words on what it is for. A first line without a map is the title."]),
      el("pre", {}, ["Evening set\nhttps://osu.ppy.sh/b/1876015 x2 warm-up\nosu://b/2153914 +HD streams"]),
      el("p", { class: "hint" }, [`Your AI can also ask for real predictions first, on up to ${PREDICTION_REQUEST_MAX} maps, with a block like this:`]),
      el("pre", {}, [`{"${PREDICTION_REQUEST_MARK}": ${PREDICTION_REQUEST_FORMAT},\n "maps": [\n  {"map": 1876015},\n  {"map": 2153914, "mods": "HD"}\n ]}`]),
    ]),
  ]);
}

function sessionView(head: HTMLElement, player: number) {
  loadHeld(player);
  const children: (Node | string)[] = [head, viewSeg()];
  const waiting = waitingBox();
  if (waiting) children.push(waiting);
  const request = requestBox(paint); // a prediction request's answers, until closed
  if (request) children.push(request);
  if (!held) return root.replaceChildren(...children, pasteBox(), promptsBox());
  const plan = held.plan;
  const plays = allPlays();
  const mine = matchPlays(plan.tries, plays, held.loaded_at);
  const counts = tryCounts(plan.tries);
  const byId = new Map((data?.library ?? []).filter((m) => m.beatmap_id !== null).map((m) => [m.beatmap_id as number, m]));
  const isDone = (i: number) => held!.ticks[i] ?? mine[i] !== null;
  const done = plan.tries.filter((_, i) => isDone(i)).length;
  // the switch belongs to one session: another session starts with it off
  if (autoFor !== held.loaded_at) {
    if (autoNext) cancelOpen();
    [autoNext, autoFor, autoSeen, autoNote] = [false, held.loaded_at, null, ""];
  }
  const byPlay = mine.map((p) => p !== null);
  if (autoNext && autoSeen && autoSeen.length === byPlay.length) {
    const next = tryToOpen(plan.tries, autoSeen, byPlay, plan.tries.map((_, i) => isDone(i)));
    if (next !== null) openTry(plan.tries, next);
  }
  autoSeen = byPlay;
  setQuickWatch(autoNext); // while it is on, the app asks osu! for new plays every second
  const auto = el("input", { type: "checkbox", checked: autoNext });
  auto.addEventListener("change", () => {
    autoNext = auto.checked;
    setQuickWatch(autoNext);
    if (autoNext) {
      // switched on: bring up the first try still to do, so the player can go to osu! and stay there
      const first = plan.tries.findIndex((_, i) => !isDone(i));
      if (first >= 0) openTry(plan.tries, first);
      else autoNote = "Every try is done.";
    } else {
      cancelOpen();
      autoNote = "";
    }
    paint();
  });
  const autoBox = el("div", { class: "tr-auto" }, [
    el("label", { class: "tr-auto-switch" }, [auto, " Open the next map in osu! by itself"]),
    el("p", { class: "hint" }, [
      "When a play ticks a try off and the next try is a different map, that map is opened in osu! for you, between plays only, so you don't have to tab out. It selects the map; you still choose mods and start it. Off again for the next session.",
    ]),
    ...(autoNote ? [el("p", { class: "hint", role: "status" }, [autoNote])] : []),
  ]);
  const rows = plan.tries.map((t, i) => {
    const m = byId.get(t.map);
    const play = mine[i];
    const any = play ?? plays.find((p) => p.beatmap_id === t.map); // for the name, when the library does not have the map
    const known = m ? `${m.artist ?? "?"} - ${m.title ?? "?"} [${m.difficulty_name ?? "?"}]` : any ? `${any.artist ?? "?"} - ${any.title ?? "?"} [${any.difficulty_name ?? "?"}]` : t.name || `Beatmap ${t.map}`;
    const name = el("button", { type: "button", class: "tr-title", textContent: known, title: play ? "Open this try in the Play inspector" : m ? "Open this map in the Play inspector (Map analysis)" : "" });
    name.disabled = !play && !m;
    if (play) name.addEventListener("click", () => root.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: play })));
    else if (m) name.addEventListener("click", () => document.dispatchEvent(new CustomEvent("oops:inspect-map", { detail: { map: m, mods: t.mods } })));
    const title = el("span", {}, [name]);
    const inGame = osuButton(t.map, (err) => ((pasteProblem = err), paint()));
    if (inGame) title.append(inGame);
    const tick = el("input", { type: "checkbox", checked: isDone(i), title: "Done" });
    tick.setAttribute("aria-label", `Done: ${known}`);
    tick.addEventListener("change", () => {
      held!.ticks[i] = tick.checked;
      saveHeld();
      paint();
    });
    const facts = [m?.stars ? `${m.stars.toFixed(2)} stars without mods` : "", m?.bpm ? `${Math.round(m.bpm)} BPM` : "", length(m?.length_ms ?? null), !m && !any ? "not in your library" : "", t.note].filter(Boolean).join(" · ");
    const h = play ? hits(play) : null;
    return el("li", { class: `tr-try${isDone(i) ? " tr-done" : ""}` }, [
      tick,
      el("span", { class: "tr-n" }, [String(i + 1)]),
      el("div", { class: "tr-name" }, [title, el("span", { class: "tr-facts" }, [facts])]),
      el("div", { class: "tr-tags" }, [
        ...(t.role ? [el("span", { class: "tr-role" }, [t.role])] : []),
        ...(t.mods ? [el("span", { class: "tr-mods" }, [t.mods])] : []),
        ...(counts[i].of > 1 ? [el("span", { class: "tr-count" }, [`try ${counts[i].n} of ${counts[i].of}`])] : []),
      ]),
      el("span", { class: "tr-result" }, play && h ? [`${typeof play.accuracy === "number" ? (play.accuracy * 100).toFixed(2) + "%" : "—"} · `, el("span", { class: h.miss ? "sb-miss" : "" }, [`${h.miss} ${h.miss === 1 ? "miss" : "misses"}`])] : []),
    ]);
  });
  const clear = el("button", { type: "button", class: "set-button", textContent: "Clear my ticks", title: "Forget the ticks set by hand; tries you played stay ticked" });
  clear.addEventListener("click", () => {
    held!.ticks = {};
    saveHeld();
    paint();
  });
  const remove = el("button", { type: "button", class: "set-button", textContent: "Remove session", title: "Take this session away and empty the paste box, ready for the next one" });
  remove.addEventListener("click", () => {
    [pasteText, pasteProblem] = ["", ""]; // iyc: the paste box starts empty, ready for the next session
    holdSession(null);
    saveHeld();
    paint();
  });
  children.push(
    el("section", { class: "ci-sub" }, [
      el("div", { class: "tr-planhead" }, [el("h2", {}, [plan.title]), el("span", { class: "tr-progress" }, [`${done} / ${plan.tries.length} done`])]),
      ...(plan.note ? [el("p", {}, [plan.note])] : []),
      ...(pasteProblem ? [el("p", { class: "cs-warn" }, [pasteProblem])] : []),
      autoBox,
      el("ol", { class: "tr-plan" }, rows),
      el("div", { class: "tr-planfoot" }, [clear, remove]),
      el("p", { class: "hint" }, [
        `Play top to bottom. O! opens the map in osu!. A try is ticked when a play of that map made after you loaded the session (${new Date(held.loaded_at * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}) reaches oO!ps: the first such play goes to the map's first row, the next to its second. Only plays that left a replay are seen, so tick a try yourself if it was not picked up. Click a played try to open it in the Play inspector. This list came from outside: the app did not choose or check the maps.`,
      ]),
    ]),
    promptsBox(),
  );
  root.replaceChildren(...children);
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
  box.append(libraryBackgroundBox());
  return box;
}

function paint() {
  if (!root || root.hidden) return;
  const player = currentPlayer();
  const head = el("div", {}, [
    el("div", { class: "sb-head" }, [el("h1", {}, ["Training"]), osuLegend()]),
    // iyc 2026-12-05: "can you add a big WIP under contrstuction on the training tab"
    el("div", { class: "tr-wip", role: "note" }, [el("strong", {}, ["WIP"]), el("span", {}, ["Under construction"])]),
  ]);
  if (!player) return root.replaceChildren(head, el("p", { class: "empty" }, ["Choose your player first (Settings)."]));
  if (view === "session") return sessionView(head, player.user_id); // works without levels or a rated library
  loadHeld(player.user_id);
  const waiting = waitingBox();
  if (problem) return root.replaceChildren(head, viewSeg(), ...(waiting ? [waiting] : []), el("p", { class: "empty" }, [`The trainer can't start: ${problem}`]));
  const children: (Node | string)[] = [head];
  children.push(el("p", { class: "hint" }, ["Ranked maps from your library, by their level against yours in ", termLink("oops-level", "oO!ps points"), ", none from the last ", String(TRAINER.no_repeat_days), " days."]));
  const high = sore();
  if (high.length) children.push(el("p", { class: "cs-warn" }, [`At 7 or above in today's check-in: ${high.join(", ")}. The trainer is choosing easier maps today. Keep it light, and stop if it gets worse.`]));
  children.push(libraryBox());
  if (!levels || !data) return root.replaceChildren(...children, el("p", { class: "hint" }, ["Loading your levels…"]));
  const skills = levels.board_list.filter((b) => b.id !== "general");
  if (!skills.some((b) => typeof levels?.boards[b.id]?.level === "number")) {
    return root.replaceChildren(...children, el("p", { class: "empty" }, ["You have no level on any skill yet (see the Skills tab), so there is nothing to choose by."]));
  }
  children.splice(1, 0, viewSeg());
  const intro = children[2]; // the skill trainer's own introduction
  if (waiting) children.splice(2, 0, waiting);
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
    children.splice(children.indexOf(intro), 1);
    const find = el("button", { type: "button", class: "set-button tr-go", textContent: ppFound.length ? "Search again" : "Find pp maps" });
    find.disabled = ppSearching || !data.candidates.some((c) => mods.includes(c.mods));
    find.addEventListener("click", findPp);
    children.push(
      el("section", { class: "ci-sub tr-controls" }, [
        el("h2", {}, ["The pp trainer"]),
        el("p", { class: "hint" }, [
          `Maps in your library shaped like your ${TRAINER.pp_profile_maps} best pp maps (the ${ppSearchSize.toLocaleString("en-US")} most alike), at most the stretch harder, and worth about the pp you choose. The pp is that of the score the model expects for you, nearest the target first, so the list waits until your predictions are ready. `,
          el("strong", {}, ["It only knows the plays whose replays oO!ps has"]),
          `, so your real top plays may differ: your pp total here is ${Math.round(ppTotal([...bestPp().values()])).toLocaleString("en-US")}, with no bonus pp.`,
        ]),
        el("h2", {}, ["Target pp"]),
        ppTargetBox(),
        el("h2", {}, ["Stretch"]),
        stretchBox(),
        el("h2", {}, ["Mods allowed"]),
        modChips(),
        el("h2", {}, ["Your best"]),
        bestLimitBox(),
        el("h2", {}, ["Maps searched"]),
        searchSizeBox(),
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
    const line = progressLine(predictionProgress);
    if (line) children.push(line);
    if (set.some((p) => predicted.has(askKey({ map_hash: p.candidate.map_hash, mods: p.candidate.mods })))) children.push(el("p", { class: "hint" }, [`The prediction is made before you play, for these maps only. ${ACCURACY_NOTE} ${PP_NOTE}`]));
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
  void refreshLibraryBackground();
  try {
    checkins = await loadCheckins().catch(() => []);
    if (!scoring) progress = await librarySync(allowed());
    [levels] = await Promise.all([loadLevels(player), reloadData(), checkCore().then((v) => useReleaseZone(v.trainer)).catch(() => {})]);
    pointsAreFor(levels?.stamp?.model);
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
    heldFor = null; // the other player's session is read when the tab is next drawn
    ppRun++;
    [levels, data, set, note, ppFound, ppNote, ppSearching, ppProgress] = [null, null, [], "", [], "", false, { done: 0, total: 0 }];
    estimates = new Map();
    if (!root.hidden) refresh();
  });
  document.addEventListener("oops:library-changed", () => {
    // ratings were purged or maps trimmed in Settings: what the trainers hold is out of date
    ppRun++;
    [data, set, note, ppFound, ppNote, ppSearching, ppProgress] = [null, [], "", [], "", false, { done: 0, total: 0 }];
    estimates = new Map();
    if (!root.hidden) refresh();
  });
  let ratedSince = 0;
  document.addEventListener(LIBRARY_RATED, (e) => {
    // the background rated a few more maps: take them in now and then, keeping the set on screen and what is being typed
    const step = (e as CustomEvent<Rated>).detail;
    ratedSince += step.done_now;
    if (ratedSince < 300 && step.remaining > 0) return;
    if (root.hidden || scoring || view === "session" || root.contains(document.activeElement)) return; // opening the tab reads it all anyway
    ratedSince = 0;
    void refresh();
  });
  onClaudeSession(takeClaudeSession); // at startup, not when the tab opens: a file can come at any time
  document.addEventListener(CLAUDE_FILE_HANDLED, (e) => {
    const { kind, status, error } = (e as CustomEvent<ClaudeFileHandled>).detail;
    if (kind === "session" && status === "error") notice(`A training session from Claude could not be loaded. ${error ?? ""}`);
  });
  void onHotkey(hotkeyNext); // the bound key, pressed anywhere (also inside osu!)
  document.addEventListener("oops:plays-updated", () => {
    if (!root.hidden && view === "session") paint(); // a try just played gets its tick
  });
  document.addEventListener("oops:checkin-saved", () => {
    if (!root.hidden) refresh();
  });
}
