// Attempts (plays started in osu!lazer that left no saved replay) shown among the
// plays, when the player ticks "Display attempts" (iyc 2026-12-08). Used by Plays
// (sessions.ts) and Current session (session.ts).
//
// An attempt is a count and a time, never a judged play: its row has the map's
// name, the O! to open it in osu!, and how long it was on the play screen, and
// nothing else. Clicking it does nothing; there is no replay to open.

import { type Attempt, loadAttempts } from "../data/attempts";
import { loadSource } from "../data/source";
import { termLink } from "../data/glossary";
import { type Play, SESSION_GAP_SECONDS } from "../data/plays";
import { osuButton } from "../osu-link";

const SHOW = "oops.showAttempts";

let showing = (() => {
  try {
    return localStorage.getItem(SHOW) === "1";
  } catch {
    return false;
  }
})();
let all: Attempt[] = []; // every attempt without a saved replay, oldest first
let lazer = true; // false when the player reads plays from osu!stable: there are no attempts then
let since: number | null = null; // when recording began
let seen = ""; // what was last read, so screens repaint only when it changes

/** Ticked, and the plays come from osu!lazer. */
export function showingAttempts(): boolean {
  return showing && lazer;
}

/** Read the attempts again; screens repaint on "oops:attempts-loaded". */
export async function reloadAttempts(): Promise<void> {
  try {
    lazer = (await loadSource()).kind === "lazer";
  } catch {
    lazer = true;
  }
  let list: Attempt[] = [];
  if (lazer) {
    try {
      list = await loadAttempts(0, Date.now() / 1000 + 86_400);
    } catch {
      list = []; // not readable: the rows just don't show
    }
  }
  const was = seen;
  seen = `${lazer}:${list.length}:${list.map((a) => `${a.started_at}${a.ended_at}${a.closed ? 1 : 0}${a.replay_hash ?? ""}${a.map_hash ?? ""}`).join(",")}`;
  since = list.length ? list[0].started_at : null;
  // an attempt with a saved replay is already in the list as a play
  all = list.filter((a) => !a.replay_hash);
  document.querySelectorAll<HTMLElement>(".at-toggle").forEach((t) => (t.hidden = !lazer));
  if (seen !== was) document.dispatchEvent(new CustomEvent("oops:attempts-loaded")); // a quiet check never moves the list
}

/** The attempts without a saved replay that started from `from` up to `to` (seconds). */
export function attemptsBetween(from: number, to: number): Attempt[] {
  return showingAttempts() ? all.filter((a) => a.started_at >= from && a.started_at <= to) : [];
}

/** Every attempt without a saved replay, when they are shown. */
export function shownAttempts(): Attempt[] {
  return showingAttempts() ? all : [];
}

/** The "Display attempts" tick box; the same choice on every screen, remembered. */
export function attemptToggle(): HTMLElement {
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = showing;
  box.addEventListener("change", () => {
    showing = box.checked;
    try {
      localStorage.setItem(SHOW, showing ? "1" : "0");
    } catch {
      // not kept
    }
    document.querySelectorAll<HTMLInputElement>(".at-toggle input").forEach((b) => (b.checked = showing));
    document.dispatchEvent(new CustomEvent("oops:attempts-loaded"));
  });
  const label = document.createElement("label");
  label.className = "at-toggle";
  label.title = "Plays you started in osu!lazer that left no saved replay, at the time you played them";
  label.hidden = !lazer;
  label.append(box, " Display attempts");
  return label;
}

/** The line under a table that shows attempts: since when, and that they are everyone's on this PC. */
export function attemptsNote(): HTMLElement | null {
  if (!showingAttempts()) return null;
  const p = document.createElement("p");
  p.className = "hint";
  const from = since === null ? "No attempts recorded yet." : `Attempts recorded since ${new Date(since * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}.`;
  p.append(`${from} osu!lazer's logs don't say who played, so on a shared PC they include everyone's. What an `, termLink("attempt", "attempt"), " is.");
  return p;
}

/** The map's name as osu!lazer wrote it, or a stand-in. */
export function attemptName(a: Attempt): string {
  return a.map_text ?? "Map not known";
}

function mmss(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "Attempt · 0:42 in play" (an attempt here never has a saved replay) */
export function attemptText(a: Attempt): string {
  const time = a.closed ? `${mmss(a.ended_at - a.started_at)} in play` : "still going";
  return `Attempt · ${time}`;
}

/** Map hash to the map's number, from the plays the app has, so an attempt can have an O!. */
export function mapNumbers(plays: Play[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of plays) if (p.map_hash && p.title && p.beatmap_id !== null && p.beatmap_id !== undefined) out.set(p.map_hash, p.beatmap_id);
  return out;
}

/** The O! for an attempt's map, when its number is known. */
export function attemptButton(a: Attempt, numbers: Map<string, number>, onError?: (message: string) => void): HTMLButtonElement | null {
  // the number that came with the attempt; failing that, the one borrowed from a saved play on the same map
  const id = a.beatmap_id ?? (a.map_hash ? numbers.get(a.map_hash) ?? null : null);
  return osuButton(id, onError);
}

/**
 * Plays and attempts in one list. By time they mix, in the order played; sorted
 * by anything else, the attempts (which have none of those numbers) follow the
 * plays, newest first.
 */
export function mixIn<T>(plays: T[], attempts: Attempt[], byTime: boolean, newestFirst: boolean, timeOf: (p: T) => number): (T | Attempt)[] {
  if (!attempts.length) return plays;
  const dir = newestFirst ? -1 : 1;
  if (!byTime) return [...plays, ...[...attempts].sort((a, b) => b.started_at - a.started_at)];
  const out: (T | Attempt)[] = [];
  const list = [...attempts].sort((a, b) => dir * (a.started_at - b.started_at));
  let i = 0;
  for (const p of plays) {
    while (i < list.length && dir * (list[i].started_at - timeOf(p)) < 0) out.push(list[i++]);
    out.push(p);
  }
  return out.concat(list.slice(i));
}

export function isAttempt(x: unknown): x is Attempt {
  return typeof x === "object" && x !== null && "started_at" in x; // a Play has `date`, never `started_at`
}

/**
 * The stretch of time whose attempts belong to a session: by the same rule as
 * sessions (no gap of two hours or more), so attempts before its first saved
 * play and after its last count too. Where two sessions are less than four
 * hours apart, the middle of the gap divides them.
 */
export function sessionWindow(all: { start: number; end: number }[], s: { start: number; end: number }): [number, number] {
  const before = all.filter((o) => o.end < s.start).reduce((m, o) => Math.max(m, o.end), -Infinity);
  const after = all.filter((o) => o.start > s.end).reduce((m, o) => Math.min(m, o.start), Infinity);
  return [Math.max(s.start - SESSION_GAP_SECONDS, (before + s.start) / 2), Math.min(s.end + SESSION_GAP_SECONDS, (s.end + after) / 2)];
}
