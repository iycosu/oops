// The Training tab: a set of maps from the player's own lazer library, chosen
// by the map's level on each skill against the player's level on it.
import { areasAtThreshold, latestCheckin, loadCheckins, today, type Checkin } from "../data/checkins";
import { termLink } from "../data/glossary";
import { beatmapInGame, openLink } from "../data/links";
import { loadLevels, type Levels } from "../data/plays";
import { TRAINER, buildSet, estimatePicks, libraryStep, librarySync, loadTrainerData, modName, pickFor, type Ask, type BoardEstimate, type LibraryMap, type Mode, type Pick, type Progress, type TrainerData } from "../data/trainer";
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
let skipped = new Set<string>(); // maps skipped since the set was made
let note = "";
let busy = false;

// what the player chose, remembered
let mode: Mode = "weak";
let chosen: string[] = [];
let mods: string[] = [""];
let count = TRAINER.set_sizes[1];
const SAVED = "oops.trainer";
try {
  const v = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as { mode?: Mode; chosen?: string[]; mods?: string[]; count?: number };
  if (v.mode === "weak" || v.mode === "balanced" || v.mode === "chosen") mode = v.mode;
  if (Array.isArray(v.chosen)) chosen = v.chosen;
  if (Array.isArray(v.mods) && v.mods.some((m) => TRAINER.mods.includes(m))) mods = v.mods.filter((m) => TRAINER.mods.includes(m));
  if (TRAINER.set_sizes.includes(v.count as number)) count = v.count as number;
} catch {
  // nothing remembered
}
const remember = () => {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ mode, chosen, mods, count }));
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

/** Maps not to suggest: played or suggested in the last days, in the set already, or skipped just now. */
function notNow(): Set<string> {
  const since = Date.now() / 1000 - TRAINER.no_repeat_days * 86400;
  const out = new Set<string>([...(data?.recent ?? []), ...skipped, ...set.map((p) => p.candidate.map_hash)]);
  for (const p of allPlays()) if (p.date >= since && p.map_hash) out.add(p.map_hash);
  return out;
}

const ask = (): Ask => ({ mode, chosen, mods, count, lighter: sore().length > 0 });

async function suggest() {
  const player = currentPlayer();
  if (!player || !levels || !data || busy) return;
  [set, skipped, note] = [[], new Set(), ""];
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
  skipped.add(old.candidate.map_hash);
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
  const link = beatmapInGame(m?.beatmap_id ?? null);
  const title = el("button", { type: "button", class: "tr-title", textContent: `${m?.artist ?? "?"} - ${m?.title ?? "?"} [${m?.difficulty_name ?? "?"}]`, title: link ? "Open this map in osu!" : "This map has no number on the osu! website, so it can't be opened from here" });
  title.disabled = !link;
  if (link) title.addEventListener("click", () => openLink(link).catch((err) => ((note = String(err)), paint())));
  const again = el("button", { type: "button", class: "set-button", textContent: "Skip", title: "Another map for the same skill" });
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
  const head = el("h1", {}, ["Training"]);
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
  const go = el("button", { type: "button", class: "set-button tr-go", textContent: set.length ? "New set" : "Suggest maps" });
  go.disabled = busy || !data.candidates.some((c) => mods.includes(c.mods));
  go.addEventListener("click", suggest);
  const controls = el("section", { class: "ci-sub tr-controls" }, [
    el("h2", {}, ["What to train"]),
    seg<Mode>("What to train", [{ id: "weak", text: "Weak skills" }, { id: "balanced", text: "Balanced" }, { id: "chosen", text: "Chosen skills" }], mode, (id) => ((mode = id), remember(), paint())),
    el("p", { class: "hint" }, [mode === "weak" ? `About half of the maps are for your ${TRAINER.weak_skills} lowest skills, the rest for the others.` : mode === "balanced" ? "Every skill in turn." : "Only the skills you pick below."]),
    ...(mode === "chosen" ? [chips("Skills", skills.map((b) => ({ id: b.id, text: b.name })), chosen, (id) => ((chosen = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id]), remember(), paint()))] : []),
    el("h2", {}, ["Mods allowed"]),
    chips("Mods allowed", TRAINER.mods.map((m) => ({ id: m, text: modName(m) })), mods, (id) => {
      const next = mods.includes(id) ? mods.filter((x) => x !== id) : [...mods, id];
      if (next.length) mods = next; // at least one stays on
      remember();
      paint();
      // how much of the library is rated under the choices now allowed (a run in progress picks the change up itself)
      librarySync(allowed())
        .then((p) => ((progress = p), paint()))
        .catch(() => {});
    }),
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
    [levels] = await Promise.all([loadLevels(player), reloadData()]);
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
    [levels, data, set, note] = [null, null, [], ""];
    estimates = new Map();
    if (!root.hidden) refresh();
  });
  document.addEventListener("oops:checkin-saved", () => {
    if (!root.hidden) refresh();
  });
}
