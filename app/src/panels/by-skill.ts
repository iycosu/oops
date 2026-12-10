// Misses and timing by skill in Map analysis (core 1.0.22; iyc 2026-12-10: rows by skill for misses
// and for timing, in the note strip, behind a "By skill" switch, with how each number is made shown
// beside it for the selected note). Every number is the core's: nothing here adds, multiplies or sums.

import type { MapBySkill } from "../data/plays";

const KEY = "oops.bySkill";

let on = (() => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
})();

export const bySkillOn = () => on;

/** The "By skill" switch: off by default, remembered. */
export function bySkillSwitch(changed: () => void): HTMLElement {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = on;
  box.addEventListener("change", () => {
    on = box.checked;
    try {
      localStorage.setItem(KEY, on ? "1" : "0");
    } catch {
      // not kept
    }
    changed();
  });
  const label = document.createElement("label");
  label.className = "pi-byskill";
  label.title = "A row for each skill: what it expects to count on each note, read at your level on it";
  label.append(box, " By skill");
  return label;
}

/** One row of the strip: its name and its value on a note (by the note's row in the core's lists). */
export interface StripRow {
  name: string;
  group: "miss" | "timing";
  /** null: nothing on this note (a circle has no slider row) */
  at: (row: number) => number | null;
}

const num = (v: number | null | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** The rows by skill, in the order iyc set: the seven skills, Slider tech, Leftover, then earlier misses. */
export function stripRows(bs: MapBySkill, names: Record<string, string>, miss: boolean, timing: boolean): StripRow[] {
  const n = bs.notes;
  if (!n) return [];
  const boards = Object.keys(n.boards);
  const out: StripRow[] = [];
  if (miss) {
    for (const id of boards) out.push({ name: names[id] ?? id, group: "miss", at: (r) => num(n.boards[id].misses[r]) });
    out.push({ name: "Slider tech", group: "miss", at: (r) => num(n.slider_tech.head_misses[r]) });
    out.push({ name: "Leftover", group: "miss", at: (r) => num(n.leftover.misses[r]) });
    out.push({ name: "Earlier misses, map", group: "miss", at: (r) => num(n.earlier_misses.added_map[r]) });
    if (n.earlier_misses.added_play) {
      const play = n.earlier_misses.added_play;
      out.push({ name: "Earlier misses, play", group: "miss", at: (r) => num(play[r]) });
    }
  }
  if (timing) {
    for (const id of boards) out.push({ name: names[id] ?? id, group: "timing", at: (r) => num(n.boards[id].timing[r]) });
    out.push({ name: "Slider tech, head", group: "timing", at: (r) => num(n.slider_tech.head_timing[r]) });
    out.push({ name: "Slider tail", group: "timing", at: (r) => num(n.slider_tech.tail[r]) });
    out.push({ name: "Slider ticks", group: "timing", at: (r) => num(n.slider_tech.ticks[r]) });
    out.push({ name: "Leftover", group: "timing", at: (r) => num(n.leftover.timing[r]) });
  }
  return out;
}

const f3 = (v: number) => (Math.abs(v) >= 0.0005 ? v.toFixed(3) : v === 0 ? "0" : v > 0 ? "<0.001" : ">-0.001");
const pct = (p: number) => (p >= 0.995 ? "100%" : p >= 0.1 ? `${Math.round(p * 100)}%` : p >= 0.001 ? `${(p * 100).toFixed(1)}%` : "<0.1%");

/** The selected note's numbers by skill, each with how it is made (the core's weight and chance, shown, never multiplied). */
export function noteRows(bs: MapBySkill, names: Record<string, string>, r: number): [string, string][] {
  const n = bs.notes;
  if (!n) return [];
  const out: [string, string][] = [];
  for (const [id, b] of Object.entries(n.boards)) {
    const m = num(b.misses[r]);
    const t = num(b.timing[r]);
    const wm = num(b.weight_miss[r]);
    const wt = num(b.weight_timing[r]);
    const p = num(b.p_miss?.[r]);
    if (!wm && !wt) continue; // the board holds none of this note
    out.push([
      names[id] ?? id,
      `${m === null ? "—" : f3(m)} misses (weight ${wm === null ? "—" : wm.toFixed(2)}${p === null ? "" : `, ${pct(p)} chance`} at ${Math.round(b.level)}) · ${t === null ? "—" : f3(t)} timing marks (weight ${wt === null ? "—" : wt.toFixed(2)})`,
    ]);
  }
  const st = n.slider_tech;
  const hm = num(st.head_misses[r]);
  if (hm !== null) {
    const p = num(st.p_miss[r]);
    out.push([
      "Slider tech",
      `head ${f3(hm)} misses${p === null ? "" : ` (${pct(p)} chance at ${Math.round(st.level)})`} · head timing ${f3(num(st.head_timing[r]) ?? 0)} · tail ${f3(num(st.tail[r]) ?? 0)} · ticks ${f3(num(st.ticks[r]) ?? 0)} · ${f3(num(st.marks[r]) ?? 0)} marks in all`,
    ]);
  }
  const lo = n.leftover;
  out.push([
    "Leftover",
    `${f3(lo.misses[r])} misses (tap rate ${f3(lo.miss_part_tap_rate[r])}, too small to count ${f3(lo.miss_part_floor[r])}) · ${f3(lo.timing[r])} timing marks (plain ${f3(lo.timing_part_plain[r])}, tap rate ${f3(lo.timing_part_tap_rate[r])}, too small to count ${f3(lo.timing_part_floor[r])})`,
  ]);
  const em = n.earlier_misses;
  out.push(["Earlier misses, map", `+${f3(em.added_map[r])} (${pct(em.p_miss_clean[r])} clean, ${pct(em.p_miss_carried[r])} from the start, at ${Math.round(em.level)})`]);
  if (em.added_play && em.p_miss_given) {
    const a = em.added_play[r];
    out.push(["Earlier misses, play", `${a >= 0 ? "+" : ""}${f3(a)} (${pct(em.p_miss_given[r])} given what happened before it)`]);
  }
  return out;
}

/** The one line the screen must say about adding up (the model session's words, iyc's decisions of 2026-12-10). */
export const ADDING_UP =
  "Each skill is read on its own at your level on it, with no miss before the note, so the rows don't add up to the Miss row. What earlier misses add is a row of its own.";
