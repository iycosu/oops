// Check-ins: how the player's hands and arms feel, saved on this PC only.
//
// Every part of the app that needs check-ins goes through this file. In the
// desktop app they are kept in `checkins.json` in the app's data folder; the
// scoring core and the trainer can read that file directly. Check-ins are
// health data and are never uploaded.

import { invoke, isTauri } from "@tauri-apps/api/core";

export const BODY_AREAS = [
  { key: "tap_finger", group: "tap", label: "Fingers", short: "T-fing" },
  { key: "tap_wrist", group: "tap", label: "Wrist", short: "T-wrist" },
  { key: "tap_arm", group: "tap", label: "Forearm / arm", short: "T-arm" },
  { key: "tap_shoulder", group: "tap", label: "Shoulder", short: "T-shldr" },
  { key: "aim_finger", group: "aim", label: "Fingers", short: "A-fing" },
  { key: "aim_wrist", group: "aim", label: "Wrist", short: "A-wrist" },
  { key: "aim_arm", group: "aim", label: "Forearm / arm", short: "A-arm" },
  { key: "aim_shoulder", group: "aim", label: "Shoulder", short: "A-shldr" },
] as const;

/** Every body area starts a new check-in at this. */
export const BODY_START = 0;

/** General scores share one scale: 0 worse, 5 normal, 10 better. Each starts at 5. */
export const GENERAL_START = 5;

export const GENERAL = [
  { key: "general_feeling", label: "General feeling", short: "Feel" },
  // "Energy" replaces the dashboard's "fatigue" (which ran the other way: 10 = exhausted).
  { key: "energy", label: "Energy", short: "Energy" },
  { key: "focus", label: "Focus", short: "Focus" },
  { key: "motivation", label: "Motivation", short: "Motiv" },
  { key: "sleep_quality", label: "Sleep quality", short: "Sleep" },
  { key: "caffeine", label: "Caffeine", short: "Caff" },
] as const;

/** How a body score is coloured: 0-4 green, 5-6 yellow, 7-8 orange, 9-10 red. */
export function bodyBand(score: number): "green" | "yellow" | "orange" | "red" {
  return score >= 9 ? "red" : score >= 7 ? "orange" : score >= 5 ? "yellow" : "green";
}

/** How a general score is coloured: 3 and below red, 7 and up green, between neither. */
export function generalBand(score: number): "red" | "green" | null {
  return score <= 3 ? "red" : score >= 7 ? "green" : null;
}

export const SENSATIONS = ["ache", "stiffness", "burning", "tightness", "tingling", "numbness"] as const;

/** Sensations that are not ordinary soreness. */
export const NERVE_SIGNS = ["tingling", "numbness"];

/** A body area at or above this is one the player would hesitate to stress. */
export const BODY_THRESHOLD = 7;

export type ScoreKey = (typeof BODY_AREAS)[number]["key"] | (typeof GENERAL)[number]["key"];

export interface Checkin {
  /** the date for the first check-in of a day, "<date>_<HHMM>" for later ones */
  id: string;
  /** local date, YYYY-MM-DD */
  date: string;
  /** local time, HH:MM */
  time: string;
  /** when it was first saved, UTC */
  at: string;
  /** 0 to 10 each. Check-ins saved before an area was added don't have it. */
  scores: Record<ScoreKey, number>;
  sensations: { tap: string[]; aim: string[] };
  notes: string;
  updated_at: string;
}

const BROWSER_KEY = "oops.checkins";

/**
 * Bring check-ins saved by any earlier version into today's shape, oldest first.
 *
 * Nothing is dropped: fields this version doesn't know are kept as they are.
 * - "fatigue" (10 = exhausted) from the first builds becomes "energy" (10 = fresh).
 * - Body areas added later (aim fingers, aim shoulder) stay missing, shown blank.
 */
export function normaliseCheckins(raw: unknown[]): Checkin[] {
  const list = raw.map((item) => {
    const c = { ...(item as Record<string, unknown>) } as unknown as Checkin;
    const scores = { ...((c.scores ?? {}) as Record<string, number>) };
    if (scores.energy === undefined && typeof scores.fatigue === "number") {
      scores.energy = 10 - scores.fatigue;
    }
    c.scores = scores as Record<ScoreKey, number>;
    c.sensations = { tap: [...(c.sensations?.tap ?? [])], aim: [...(c.sensations?.aim ?? [])] };
    c.time ??= "";
    c.notes ??= "";
    return c;
  });
  return list.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}

/** All check-ins, oldest first. */
export async function loadCheckins(): Promise<Checkin[]> {
  if (isTauri()) return normaliseCheckins(await invoke<unknown[]>("checkins_load"));
  // Outside the desktop app (developing the screens in a browser).
  return normaliseCheckins(JSON.parse(localStorage.getItem(BROWSER_KEY) ?? "[]"));
}

export async function saveCheckin(checkin: Checkin): Promise<void> {
  if (isTauri()) {
    await invoke("checkins_save", { checkin });
    return;
  }
  const list: Checkin[] = JSON.parse(localStorage.getItem(BROWSER_KEY) ?? "[]");
  const i = list.findIndex((c) => c.id === checkin.id);
  if (i >= 0) list[i] = checkin;
  else list.push(checkin);
  localStorage.setItem(BROWSER_KEY, JSON.stringify(list));
}

/** Today's date as check-ins store it (local, YYYY-MM-DD). */
export function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Whether a check-in has been saved today. */
export function checkedInToday(list: Checkin[]): boolean {
  const day = today();
  return list.some((c) => c.date === day);
}

/** The most recent check-in, or null. Used by anything that plans training. */
export function latestCheckin(list: Checkin[]): Checkin | null {
  return list.length ? list[list.length - 1] : null;
}

/** Body areas at or above the threshold in a check-in. */
export function areasAtThreshold(checkin: Pick<Checkin, "scores">): string[] {
  return BODY_AREAS.filter((a) => checkin.scores[a.key] >= BODY_THRESHOLD).map(
    (a) => `${a.group === "tap" ? "Tapping" : "Aiming"} ${a.label.toLowerCase()}`,
  );
}
