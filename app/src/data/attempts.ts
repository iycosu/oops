// Every time a play was started in osu!lazer, whether or not a replay was
// saved. The desktop side reads this from lazer's own log files (see
// src-tauri/lazer-reader/src/attempts.rs) and keeps it, because lazer deletes
// its logs after about a week.
//
// It is a count and a duration, never a judged play: no mods, no hits, no
// telling how far the attempt got. It is lazer only, it starts on the day the
// app first read the logs, and it is not per player (the logs do not say who
// was playing).

import { invoke, isTauri } from "@tauri-apps/api/core";

export interface Attempt {
  /** unix seconds, when the play screen was entered */
  started_at: number;
  /** when the play stopped: the results came up, or the play screen was left. Time looking at results is not in it. */
  ended_at: number;
  /** it went on to the results screen */
  finished: boolean;
  /** false while the play was still going when the logs were last read */
  closed: boolean;
  /** the beatmap's name as lazer's log wrote it: "Artist - Title (mapper) [difficulty]" */
  map_text: string | null;
  /** the beatmap, when the app could tell which one it is */
  map_hash: string | null;
  /** the beatmap's number on the osu! website (as `Play.beatmap_id`); null when the map is not known or has none */
  beatmap_id: number | null;
  /** the saved play this attempt became; null when no replay was saved */
  replay_hash: string | null;
}

/** The plays started from `from` up to (not including) `to`, in unix seconds, oldest first. */
export async function loadAttempts(from: number, to: number): Promise<Attempt[]> {
  if (isTauri()) return invoke("attempts_list", { from: Math.floor(from), to: Math.floor(to) });
  return demoAttempts().filter((a) => a.started_at >= from && a.started_at < to);
}

/** What a set of attempts adds up to. Plain counting and adding of what lazer logged; nothing is estimated. */
export interface AttemptTotals {
  /** plays started */
  attempts: number;
  /** of those, how many left no saved replay */
  without_replay: number;
  /** of those, how many went on to the results screen */
  finished: number;
  /** seconds on the play screen, all attempts together */
  seconds: number;
}

export function attemptTotals(attempts: Attempt[]): AttemptTotals {
  const out: AttemptTotals = { attempts: 0, without_replay: 0, finished: 0, seconds: 0 };
  for (const a of attempts) {
    out.attempts += 1;
    if (!a.replay_hash) out.without_replay += 1;
    if (a.finished) out.finished += 1;
    out.seconds += Math.max(0, a.ended_at - a.started_at);
  }
  return out;
}

/** The attempts on one beatmap. Attempts the app could not tie to a beatmap are never counted for any. */
export function attemptsOn(attempts: Attempt[], mapHash: string): Attempt[] {
  return attempts.filter((a) => a.map_hash === mapHash);
}

/**
 * The first moment attempts were recorded at all, or null when there are none. Before it, "no attempts" means
 * "not recorded", and a screen should say so and not show zero.
 */
export async function attemptsSince(): Promise<number | null> {
  const all = await loadAttempts(0, Number.MAX_SAFE_INTEGER);
  return all.length ? all[0].started_at : null;
}

/** Made-up attempts for the browser: the last three evenings, some with a made-up saved play, most without. */
function demoAttempts(): Attempt[] {
  const out: Attempt[] = [];
  const day = 86_400;
  const tonight = Math.floor(Date.now() / 1000 / day) * day + 20 * 3600;
  const maps = ["Example Artist - First Song (mapper) [Insane]", "Example Artist - Second Song (mapper) [Extra]", "Another - Third (someone) [Hard]"];
  for (let d = 2; d >= 0; d--) {
    let at = tonight - d * day;
    for (let i = 0; i < 14; i++) {
      const map = (i >> 2) % maps.length;
      const whole = i % 4 === 3;
      const length = whole ? 150 + map * 40 : 8 + ((i * 37 + d * 11) % 70);
      out.push({
        started_at: at,
        ended_at: at + length,
        finished: whole,
        closed: true,
        map_text: maps[map],
        map_hash: map === 2 ? null : `demo-map-${map}`,
        beatmap_id: map === 2 ? null : 4100001 + map,
        replay_hash: whole ? `demo-replay-${d}-${i}` : null,
      });
      at += length + 6 + (i % 3) * 20;
    }
  }
  return out;
}
