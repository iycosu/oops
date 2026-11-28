// Check-ins: how the player's hands and arms feel, saved on this PC only.
//
// Every part of the app that needs check-ins goes through this file. In the
// desktop app they are kept in `checkins.json` in the app's data folder; the
// scoring core and the trainer can read that file directly. Check-ins are
// health data and are never uploaded.

import { invoke, isTauri } from "@tauri-apps/api/core";

export const BODY_AREAS = [
  { key: "tap_finger", group: "tap", label: "Fingers" },
  { key: "tap_wrist", group: "tap", label: "Wrist" },
  { key: "tap_arm", group: "tap", label: "Forearm / arm" },
  { key: "tap_shoulder", group: "tap", label: "Shoulder" },
  { key: "aim_wrist", group: "aim", label: "Wrist" },
  { key: "aim_arm", group: "aim", label: "Forearm / arm" },
] as const;

export const GENERAL = [
  { key: "general_feeling", label: "General feeling", low: "awful", high: "great", start: 5 },
  { key: "fatigue", label: "Fatigue", low: "fresh", high: "exhausted", start: 0 },
  { key: "focus", label: "Focus", low: "scattered", high: "locked in", start: 5 },
  { key: "motivation", label: "Motivation", low: "none", high: "can't wait", start: 5 },
  { key: "sleep_quality", label: "Sleep quality", low: "terrible", high: "great", start: 5 },
  { key: "caffeine", label: "Caffeine", low: "none", high: "far more than usual", start: 5 },
] as const;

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
  /** 0 to 10 each */
  scores: Record<ScoreKey, number>;
  sensations: { tap: string[]; aim: string[] };
  notes: string;
  updated_at: string;
}

const BROWSER_KEY = "oops.checkins";

/** All check-ins, oldest first. */
export async function loadCheckins(): Promise<Checkin[]> {
  let list: Checkin[];
  if (isTauri()) {
    list = await invoke<Checkin[]>("checkins_load");
  } else {
    // Outside the desktop app (developing the screens in a browser).
    list = JSON.parse(localStorage.getItem(BROWSER_KEY) ?? "[]");
  }
  return list.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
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

/** Where check-ins are kept, for telling the player. */
export async function dataFolder(): Promise<string | null> {
  return isTauri() ? invoke<string>("data_folder") : null;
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
