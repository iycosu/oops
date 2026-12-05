// The Strain tab: how much the tapping and the aiming hand were asked for, by
// session and by day. Off unless the player switches it on in Settings.
import { drawRows } from "../charts";
import { css } from "../draw";
import { sessions, type Play, type Session } from "../data/plays";
import { STRAIN, STRAIN_WARNING, fixStrain, limitsOn, loadFixed, loadStrain, strainFreeze, strainOn, strainOpen, strainRead, setStrainRead, strainStep, strainWaiting, type Dated, type Fixed, type Limits, type PlayStrain } from "../data/strain";
import { currentPlayer } from "./player";
import { allPlays } from "./sessions";

const BATCH = 40;

// iyc 2026-12-05: "the ability to look at different sessions for the strain graphs and the ability to extend
// the date range of the strain over time graph. something like the 2 week 4 week ect that we have in skills"
const RANGES: { id: string; label: string; days: number | null }[] = [
  { id: "2w", label: "2 weeks", days: 14 },
  { id: "4w", label: "4 weeks", days: 28 },
  { id: "3m", label: "3 months", days: 91 },
  { id: "6m", label: "6 months", days: 183 },
  { id: "1y", label: "1 year", days: 365 },
  { id: "2y", label: "2 years", days: 730 },
  { id: "all", label: "All time", days: null },
];
const SAVED = "oops.strainView";
let range = "4w";
try {
  const v = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as { range?: string };
  if (RANGES.some((r) => r.id === v.range)) range = v.range as string;
} catch {
  // storage unavailable: start at 4 weeks
}
const saveRange = () => {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ range }));
  } catch {
    // not kept
  }
};
/** Which session the session graph shows, by its start; null is the latest. */
let pickedStart: number | null = null;
/** Every play's fixed strain is read, however old, so any range and any session can be shown. */
const ALL_DAYS = 36500;

let root: HTMLElement;
let fixed = new Map<string, Fixed>(); // each play's strain as it was fixed, never counted again
let limits: Limits | null = null; // the limits a play made today would be counted against
let problem = "";
let loaded = false;
let working = ""; // what the background pass is doing, in words
let run = 0;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) node.className = cls;
  Object.assign(node, rest);
  node.append(...children);
  return node;
}

const num = (v: number) => Math.round(v).toLocaleString("en-US");
const pct = (v: number) => `${Math.round(v * 100)}%`;
const clockOf = (t: number) => new Date(t * 1000).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
const dayOf = (t: number) => new Date(t * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** The words that stand at the top of the tab, always. */
export function strainWarning(): HTMLElement {
  return el("div", { class: "st-warn" }, [el("strong", {}, ["Read this first"]), ...STRAIN_WARNING.map((line) => el("p", {}, [line]))]);
}

interface Sum {
  tap: number;
  aim: number;
  peak_tap: number;
  peak_aim: number;
  hard_seconds: number;
  plays: number;
}

function sum(list: PlayStrain[]): Sum {
  const out: Sum = { tap: 0, aim: 0, peak_tap: 0, peak_aim: 0, hard_seconds: 0, plays: list.length };
  for (const s of list) {
    out.tap += s.tap;
    out.aim += s.aim;
    out.peak_tap = Math.max(out.peak_tap, s.peak_tap);
    out.peak_aim = Math.max(out.peak_aim, s.peak_aim);
    out.hard_seconds += s.hard_seconds;
  }
  return out;
}

const strainOf = (p: Play): PlayStrain | null => fixed.get(p.replay_hash) ?? null;

const dated = (p: Play): Dated => ({ hash: p.replay_hash, date: p.date, good: p.rank !== -1 && (p.accuracy ?? 0) >= STRAIN.good_accuracy });

/** The start of a play's day, by the player's own clock. */
function dayStart(date: number): number {
  const d = new Date(date * 1000);
  d.setHours(0, 0, 0, 0);
  return d.getTime() / 1000;
}

const sessionSum = (s: Session): Sum => sum(s.plays.map(strainOf).filter((x): x is PlayStrain => !!x));

function card(title: string, mine: number, usual: number | null, peak: number): HTMLElement {
  return el("div", { class: "st-card" }, [
    el("span", { class: "st-k" }, [title]),
    el("strong", { class: "st-v" }, [num(mine)]),
    el("span", { class: "hint" }, [usual === null ? "no earlier sessions to compare with" : `your usual session: ${num(usual)}`]),
    el("span", { class: "hint" }, [`hardest second: ${pct(peak)} of your limit`]),
  ]);
}

/** The warning as it stands on the tab: with an "I acknowledge this" box until that is ticked. */
function warningHere(): HTMLElement {
  const box = strainWarning();
  if (strainRead()) return box;
  const tick = el("input", { type: "checkbox" });
  tick.addEventListener("change", () => {
    if (!tick.checked) return;
    setStrainRead(true);
    paint();
  });
  box.append(el("label", { class: "st-ack" }, [tick, " I acknowledge this"]));
  return box;
}

function paint() {
  if (!root || root.hidden) return;
  const head = el("h1", {}, ["Strain"]);
  const player = currentPlayer();
  // the warning stays on top until it is acknowledged; after that it sits under all the data
  const read = strainRead();
  const children: (Node | string)[] = read ? [head] : [head, warningHere()];
  const done = () => root.replaceChildren(...children, ...(read ? [warningHere()] : []));
  if (!player) return (children.push(el("p", { class: "empty" }, ["Choose your player first (Settings)."])), done());
  if (problem) return (children.push(el("p", { class: "empty" }, [`Strain can't be shown: ${problem}`])), done());
  if (working) children.push(el("p", { class: "hint" }, [working]));
  if (!loaded) return (children.push(el("p", { class: "hint" }, ["Reading your plays…"])), done());
  const plays = allPlays();
  if (!fixed.size) return (children.push(el("p", { class: "empty" }, [working ? "Nothing to show until every play has been measured: each play is counted against the plays of the 28 days before it, so those have to be in first." : `No plays of the last ${STRAIN.days} days have been measured yet, so there is nothing to show.`])), done());

  const measures =
    el("section", { class: "ci-sub" }, [
      el("h2", {}, ["What it measures"]),
      el("p", { class: "hint" }, [
        "For every second of a play, from the replay: how many keys you pressed and how far the cursor travelled, against your own limits. A second near your limit counts far more than an easy one (the share of the limit is cubed), and a hard second counts up to double when the seconds just before were hard too. One point is about one second at your limit while fresh. Tap strain and aim strain are counted apart; a break between plays counts as rest.",
      ]),
      el("p", { class: "hint" }, [
        limits
          ? `Your limits now: ${limits.tap.toFixed(1)} key presses a second, ${limits.finger.toFixed(1)} on one key, ${num(limits.aim)} osu! pixels of cursor travel a second. They are what your busiest 1% of seconds reached on ${num(limits.plays)} plays passed at ${Math.round(STRAIN.good_accuracy * 100)}% or better in the last ${STRAIN.limit_days} days. They are what you have done, not what is safe. `
          : "",
        el("strong", {}, ["The scale is fixed."]),
        ` A play is counted once, against the limits of its own day (the ${STRAIN.limit_days} days before it), and that number is kept: when your limits rise later, the strain it took to raise them does not get smaller. For plays from before you switched the tab on, the limits of their time are a best guess worked out the same way from the plays around them.`,
      ]),
    ]);

  const grouped = sessions(plays); // newest first
  const sums = grouped.map(sessionSum);
  const withData = grouped.map((s, i) => ({ s, sum: sums[i] })).filter((x) => x.sum.plays > 0);
  if (!withData.length) return (children.push(el("p", { class: "empty" }, ["None of your recent plays has been measured yet."]), measures), done());

  // one session (the latest unless another is picked) against the usual one: the other sessions of the 90 days before it
  let at = withData.findIndex((x) => x.s.start === pickedStart);
  if (at < 0) [at, pickedStart] = [0, null];
  const latest = withData[at];
  const earlier = withData.filter((x, i) => i !== at && x.s.start < latest.s.start && x.s.start >= latest.s.start - STRAIN.days * 86400);
  const usual = (pick: (x: Sum) => number) => (earlier.length ? earlier.reduce((a, x) => a + pick(x.sum), 0) / earlier.length : null);
  const perPlay = el("canvas", { class: "st-canvas" });
  const inSession = latest.s.plays.map(strainOf);
  const go = (i: number) => {
    pickedStart = i === 0 ? null : withData[i].s.start;
    paint();
  };
  const older = el("button", { type: "button", class: "set-button", textContent: "Earlier", title: "The session before this one" });
  older.disabled = at >= withData.length - 1;
  older.addEventListener("click", () => go(at + 1));
  const newer = el("button", { type: "button", class: "set-button", textContent: "Later", title: "The session after this one" });
  newer.disabled = at === 0;
  newer.addEventListener("click", () => go(at - 1));
  const choose = el("select", { class: "st-pick", title: "Which session" });
  choose.setAttribute("aria-label", "Which session");
  withData.forEach((x, i) => {
    const o = el("option", { value: String(i), textContent: `${i === 0 ? "Latest: " : ""}${new Date(x.s.start * 1000).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" })}, ${clockOf(x.s.start)}, ${x.sum.plays} ${x.sum.plays === 1 ? "play" : "plays"}` });
    o.selected = i === at;
    choose.append(o);
  });
  choose.addEventListener("change", () => go(Number(choose.value)));
  children.push(
    el("section", { class: "ci-sub" }, [
      el("div", { class: "st-head" }, [el("h2", {}, [`${at === 0 ? "Latest session" : "Session"} (${dayOf(latest.s.start)}, ${clockOf(latest.s.start)}, ${latest.sum.plays} ${latest.sum.plays === 1 ? "play" : "plays"})`]), el("div", { class: "st-nav" }, [older, choose, newer])]),
      el("div", { class: "st-cards" }, [card("Tap strain", latest.sum.tap, usual((x) => x.tap), latest.sum.peak_tap), card("Aim strain", latest.sum.aim, usual((x) => x.aim), latest.sum.peak_aim)]),
      el("p", { class: "hint" }, [`${num(latest.sum.hard_seconds)} seconds at 80% of a limit or more.`]),
      perPlay,
      el("p", { class: "hint" }, ["Each play of the session, in the order played."]),
    ]),
  );

  // day by day over the chosen range (all time: from the first measured play)
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const firstMeasured = Math.min(...plays.filter((p) => strainOf(p)).map((p) => p.date));
  const span = RANGES.find((r) => r.id === range)?.days ?? Math.max(28, Math.ceil((today.getTime() / 1000 - firstMeasured) / 86400) + 1);
  // one point a day up to 3 months; past that a week's strain added up, past 2 years a month's (30 days),
  // so a long range stays readable
  const per = span <= 92 ? { days: 1, word: "day" } : span <= 731 ? { days: 7, word: "week" } : { days: 30, word: "month" };
  const dayTotals = (from: number) => sum(plays.filter((p) => p.date >= from && p.date < from + 86400).map(strainOf).filter((x): x is PlayStrain => !!x));
  const end = today.getTime() / 1000 + 86400; // the end of today
  const buckets: { label: string; tap: number; aim: number }[] = [];
  for (let k = Math.ceil(span / per.days) - 1; k >= 0; k--) {
    const to = end - k * per.days * 86400;
    const from = to - per.days * 86400;
    const total = sum(plays.filter((p) => p.date >= from && p.date < to).map(strainOf).filter((x): x is PlayStrain => !!x));
    buckets.push({ label: dayOf(from), tap: total.tap, aim: total.aim });
  }
  // the last 7 days against the last 28, whatever range is shown
  const last28 = Array.from({ length: 28 }, (_, i) => dayTotals(end - (28 - i) * 86400));
  const week = (pick: (d: { tap: number; aim: number }) => number) => {
    const last7 = last28.slice(-7).reduce((a, d) => a + pick(d), 0) / 7;
    const all28 = last28.reduce((a, d) => a + pick(d), 0) / 28;
    return all28 > 0 ? last7 / all28 : null;
  };
  const pick = el("div", { class: "ci-seg" }, RANGES.map((r) => {
    const b = el("button", { type: "button", textContent: r.label });
    b.setAttribute("aria-pressed", String(r.id === range));
    b.addEventListener("click", () => {
      range = r.id;
      saveRange();
      paint();
    });
    return b;
  }));
  pick.setAttribute("role", "group");
  pick.setAttribute("aria-label", "How far back the graph goes");
  const ratio = (v: number | null) => (v === null ? "—" : `${v.toFixed(2)}×`);
  const byDay = el("canvas", { class: "st-canvas" });
  children.push(
    el("section", { class: "ci-sub" }, [
      el("h2", {}, [`Strain per ${per.word}`]),
      pick,
      byDay,
      el("p", { class: "hint" }, [
        `Strain per ${per.word}${per.days > 1 ? ` (each point adds up ${per.days} days)` : ""}; days without plays count as zero. The last 7 days against your last 28: tapping ${ratio(week((d) => d.tap))}, aiming ${ratio(week((d) => d.aim))}. Above 1 you have been playing more than your recent usual, below 1 less. That is all it says.`,
      ]),
    ]),
  );

  // the sessions, newest first
  const rows = withData.slice(0, 30).map(({ s, sum: x }) => {
    const tr = el("tr", { class: "sb-row", tabIndex: 0, title: "Open this session in Plays" }, [
      el("td", {}, [new Date(s.start * 1000).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })]),
      el("td", { class: "n" }, [String(x.plays)]),
      el("td", { class: "n" }, [String(Math.round((s.end - s.start) / 60))]),
      el("td", { class: "n" }, [num(x.tap)]),
      el("td", { class: "n" }, [num(x.aim)]),
      el("td", { class: "n" }, [pct(x.peak_tap)]),
      el("td", { class: "n" }, [pct(x.peak_aim)]),
      el("td", { class: "n" }, [num(x.hard_seconds)]),
    ]);
    const open = () => document.dispatchEvent(new CustomEvent("oops:open-session", { detail: s.start }));
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => e.key === "Enter" && open());
    return tr;
  });
  children.push(
    el("section", { class: "ci-sub" }, [
      el("h2", {}, ["Sessions"]),
      el("table", { class: "sb-table" }, [
        el("thead", {}, [el("tr", {}, ["Session", "Plays", "Minutes", "Tap strain", "Aim strain", "Hardest tap second", "Hardest aim second", "Seconds at 80%+"].map((h, i) => el("th", { class: i ? "n" : "" }, [h])))]),
        el("tbody", {}, rows),
      ]),
    ]),
  );
  children.push(measures); // the explanation comes after the data
  done();
  requestAnimationFrame(() => {
    const colours = [css("--accent"), css("--hit-300")];
    drawRows(perPlay, 180, inSession.map((_, i) => String(i + 1)), [
      { name: "tap", colour: colours[0], values: inSession.map((x) => x?.tap ?? null) },
      { name: "aim", colour: colours[1], values: inSession.map((x) => x?.aim ?? null) },
    ], (v) => v.toFixed(0));
    drawRows(byDay, 200, buckets.map((d) => d.label), [
      { name: "tap", colour: colours[0], values: buckets.map((d) => d.tap) },
      { name: "aim", colour: colours[1], values: buckets.map((d) => d.aim) },
    ], (v) => v.toFixed(0));
  });
}

/** Fix the strain of measured plays that have none yet (oldest first), then read what the tab shows. */
async function reload(fix: boolean) {
  const player = currentPlayer();
  if (!player) return;
  const all = allPlays();
  // strain is only fixed once every play has been measured: a play's limits are read from the plays of the 28 days
  // before it, and a number fixed while those were still missing would be wrong for good
  const open = fix ? await strainOpen(player) : [];
  if (open.length) {
    // the demand of those plays and of the 28 days before the oldest of them: all that their limits are read from
    const oldest = Math.min(...open.map(([, date]) => date));
    const days = Math.ceil((Date.now() / 1000 - oldest) / 86400) + STRAIN.limit_days + 2;
    const loads = await loadStrain(player, all.map((p) => p.replay_hash), days);
    const wanted = new Set(open.map(([hash]) => hash));
    const everyone = all.map(dated);
    const scores = fixStrain(everyone.filter((p) => wanted.has(p.hash)).sort((a, b) => a.date - b.date), everyone, loads, dayStart);
    for (let i = 0; i < scores.length; i += 500) await strainFreeze(scores.slice(i, i + 500));
  }
  fixed = await loadFixed(player, ALL_DAYS);
  // what a play made today would be counted against, for the line that names the limits
  const recent = await loadStrain(player, all.map((p) => p.replay_hash), STRAIN.limit_days + 2);
  const today = new Date();
  today.setHours(24, 0, 0, 0);
  limits = limitsOn(today.getTime() / 1000, all.map(dated), recent);
  loaded = true;
}

/** Measure the plays that have no strain yet, a few at a time in the background, then show. Only runs while the tab is switched on. */
async function refresh() {
  const player = currentPlayer();
  if (!player || !strainOn()) return paint();
  const mine = ++run;
  paint();
  try {
    await reload(false);
    paint();
    let remaining = await strainWaiting(player);
    const total = remaining;
    while (remaining > 0 && mine === run && strainOn()) {
      working = `Measuring your plays: ${num(total - remaining)} of ${num(total)}. Newest first, in the background.`;
      paint();
      const step = await strainStep(player, BATCH);
      if (step.done_now === 0 && step.remaining >= remaining) break;
      remaining = step.remaining;
      await new Promise((r) => setTimeout(r, 200));
    }
    if (mine !== run) return;
    if (remaining === 0) {
      working = total > BATCH ? "Counting each play against the limits of its own time…" : "";
      if (working) paint();
      await reload(true);
    }
    working = "";
    problem = "";
  } catch (err) {
    if (mine !== run) return;
    working = "";
    problem = String(err);
  }
  paint();
}

export function initStrain(panel: HTMLElement) {
  root = panel;
  document.addEventListener("oops:tab-shown", (e) => {
    if ((e as CustomEvent<string>).detail === "strain") refresh();
  });
  document.addEventListener("oops:player-changed", () => {
    run++;
    [fixed, limits, loaded, working, problem] = [new Map(), null, false, "", ""];
    if (!root.hidden) refresh();
  });
  document.addEventListener("oops:plays-updated", () => {
    if (!root.hidden && !working) refresh();
  });
}
