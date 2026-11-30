// Strain: how much the tapping hand and the aiming hand were asked for, against
// the player's own limits. The app's own measure, not the model's. It is not
// medical advice and measures no injury risk: it only estimates how much was
// played better than a count of plays does.
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Player } from "./player";

/** The words every strain screen carries. */
export const STRAIN_WARNING = [
  "This is in no way medical advice. It cannot tell you whether you are hurt, about to be hurt, or safe to keep playing.",
  "Use it consciously or not at all: a number here is no reason to play through pain, and no reason to ignore how your hands and arms feel.",
  "It is only a tool to estimate how much you played, better than a count of plays does.",
  "It only sees plays that left a replay. Retries, quits and most failed attempts leave none, so on a day of retry spam or fail spam what your hands really did can be much higher than the number shown.",
];

export const STRAIN = {
  /** how long tiredness within a play lingers, in seconds */
  fatigue_seconds: 30,
  /** one second's demand never counts as more than this many times the limit */
  cap: 3,
  /** a limit is what the busiest 1% of seconds reach */
  percentile: 0.99,
  /** ... on plays of the last days, passed at this accuracy or better */
  limit_days: 28,
  good_accuracy: 0.85,
  /** with fewer good plays than this in those days, every loaded play is used */
  min_plays: 10,
  /** how far back the tab looks */
  days: 90,
};

/** One play's demand in each real second: key presses per second, the busier key's, and cursor travel in osu! pixels per second (2-second windows). */
export interface Load {
  tap: number[];
  finger: number[];
  aim: number[];
}

export interface Limits {
  tap: number;
  finger: number;
  aim: number;
  /** how many plays they were read from */
  plays: number;
}

/** The player's limits: what the busiest 1% of seconds reach, over the given plays. Null when there is nothing to read them from. */
export function limitsFrom(loads: Load[]): Limits | null {
  const top = (pick: (l: Load) => number[]) => {
    const all = loads.flatMap(pick).sort((a, b) => a - b);
    return all.length ? all[Math.min(all.length - 1, Math.floor(all.length * STRAIN.percentile))] : 0;
  };
  const [tap, finger, aim] = [top((l) => l.tap), top((l) => l.finger), top((l) => l.aim)];
  return tap > 0 && finger > 0 && aim > 0 ? { tap, finger, aim, plays: loads.length } : null;
}

export interface PlayStrain {
  tap: number;
  aim: number;
  /** the hardest second, as a share of the limit (1 = at the limit) */
  peak_tap: number;
  peak_aim: number;
  /** seconds at 80% of a limit or more */
  hard_seconds: number;
}

/**
 * One play's strain. Each second: how close to the limit (tapping takes the
 * closer of the overall and the one-finger limit), cubed, so easy seconds add
 * little and seconds near the limit dominate; then raised by up to double
 * while the seconds just before were hard too (tiredness that fades over
 * about 30 seconds). One point is about one second at the limit while fresh.
 */
export function playStrain(load: Load, limits: Limits): PlayStrain {
  const keep = Math.exp(-1 / STRAIN.fatigue_seconds);
  const run = (intensity: (s: number) => number) => {
    let [total, tired, peak, hard] = [0, 0, 0, 0];
    for (let s = 0; s < load.tap.length; s++) {
      const i = Math.min(STRAIN.cap, Math.max(0, intensity(s)));
      const cost = i ** 3;
      total += cost * (1 + Math.min(1, tired));
      tired = tired * keep + cost * (1 - keep);
      peak = Math.max(peak, i);
      if (i >= 0.8) hard++;
    }
    return { total, peak, hard };
  };
  const tap = run((s) => Math.max(load.tap[s] / limits.tap, (load.finger[s] ?? 0) / limits.finger));
  const aim = run((s) => (load.aim[s] ?? 0) / limits.aim);
  return { tap: tap.total, aim: aim.total, peak_tap: tap.peak, peak_aim: aim.peak, hard_seconds: Math.max(tap.hard, aim.hard) };
}

// ---- talking to the app ---------------------------------------------------------------

export async function strainWaiting(player: Player): Promise<number> {
  if (isTauri()) return invoke("strain_waiting", { userId: player.user_id });
  return 0;
}

export async function strainStep(player: Player, limit: number): Promise<{ done_now: number; remaining: number }> {
  if (isTauri()) return invoke("strain_step", { userId: player.user_id, limit });
  return { done_now: 0, remaining: 0 };
}

/** The stored demand of the player's plays of the last days, by replay hash. */
export async function loadStrain(player: Player, hashes: string[]): Promise<Map<string, Load>> {
  const out = new Map<string, Load>();
  if (!isTauri()) {
    // the example: made-up demand for the example plays
    hashes.forEach((h, k) => {
      const n = 90 + (k * 37) % 120;
      const wave = (s: number, f: number) => 0.55 + 0.4 * Math.sin((s + k * 7) / f);
      out.set(h, {
        tap: Array.from({ length: n }, (_, s) => Math.round(wave(s, 9) * (8 + (k % 5)) * 10) / 10),
        finger: Array.from({ length: n }, (_, s) => Math.round(wave(s, 9) * (4.5 + (k % 3) * 0.5) * 10) / 10),
        aim: Array.from({ length: n }, (_, s) => Math.round(wave(s, 14) * (900 + (k % 7) * 80))),
      });
    });
    return out;
  }
  const got = (await invoke("strain_data", { userId: player.user_id, days: STRAIN.days })) as [string, number[], number[], number[]][];
  for (const [hash, tap, finger, aim] of got ?? []) out.set(hash, { tap: tap ?? [], finger: finger ?? [], aim: aim ?? [] });
  return out;
}

/** Whether the player switched the Strain tab on (Settings). It is off unless they did. */
export function strainOn(): boolean {
  try {
    return localStorage.getItem("oops.strain") === "on";
  } catch {
    return false;
  }
}

export function setStrainOn(on: boolean) {
  try {
    localStorage.setItem("oops.strain", on ? "on" : "off");
  } catch {
    // it holds until the app is closed
  }
  document.dispatchEvent(new CustomEvent("oops:strain-toggled", { detail: on }));
}
