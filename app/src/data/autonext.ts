// Opening the next map of a pasted training session in osu! by itself, so
// the player never tabs out between maps (iyc, 2026-12-09: osu! runs best in
// exclusive fullscreen, and every tab out costs a short delay).
//
// When a try is ticked off by a play and the next try is on a different map,
// the app asks Windows to open that map's osu:// link, the same thing the
// pink O! does. The link selects the map in osu!; it does not start it and
// cannot set mods. It is only sent between plays: the app waits until
// osu!lazer's log shows no play going on. Off unless the player switches it
// on for the session.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { beatmapInGame, openLink } from "./links";

/** Whether a play is going on in osu!lazer, from its newest log (a few seconds behind the game). */
export interface Playing {
  /** false: there is no log to go by, nothing is known */
  known: boolean;
  /** the play screen is up; a paused play counts */
  in_play: boolean;
  since: number | null;
  map_text: string | null;
}

export async function nowPlaying(): Promise<Playing> {
  if (isTauri()) return invoke("lazer_playing");
  return { known: true, in_play: false, since: null, map_text: null };
}

/**
 * Which try to open after the ticks changed, or null for none.
 *
 * `before` and `after` say for each try whether a play had ticked it off, then and now. A map is opened when a
 * try was newly ticked by a play and the first try still to do is on a different map than that one (iyc: "when
 * the next attempt points to a different map (after the auto tick)"). `done` says which tries count as done at
 * all (a tick set by hand included), so a try the player skipped by hand is not opened.
 */
export function tryToOpen(tries: { map: number }[], before: boolean[], after: boolean[], done: boolean[]): number | null {
  let ticked = -1;
  for (let i = 0; i < tries.length; i++) if (after[i] && !before[i]) ticked = i; // the last one, if several arrived at once
  if (ticked < 0) return null;
  const next = done.findIndex((d) => !d);
  if (next < 0 || tries[next].map === tries[ticked].map) return null;
  return next;
}

const POLL_MS = 2000;
/** A play can be long, and a paused one longer: keep waiting this long for it to end, then give up. */
const GIVE_UP_MS = 30 * 60 * 1000;

let waiting = 0; // each request cancels the one before it

/** Stop waiting to open a map (the switch was turned off, or the session was replaced). */
export function cancelOpen() {
  waiting++;
}

/**
 * Open a map in osu! once no play is going on. Resolves with what happened: "opened", "cancelled" (a newer
 * request or `cancelOpen` came first), "gave_up" (a play was still going on after half an hour), or
 * "unknown_map" (the map has no number to open it by). With nothing known about osu! (no log), it opens at once.
 */
export async function openWhenFree(
  beatmapId: number | null,
  look: () => Promise<Playing> = nowPlaying,
  open: (url: string) => Promise<void> = openLink,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<"opened" | "cancelled" | "gave_up" | "unknown_map"> {
  const page = beatmapInGame(beatmapId);
  if (!page) return "unknown_map";
  const mine = ++waiting;
  for (let waited = 0; waited <= GIVE_UP_MS; waited += POLL_MS) {
    let now: Playing;
    try {
      now = await look();
    } catch {
      now = { known: false, in_play: false, since: null, map_text: null };
    }
    if (mine !== waiting) return "cancelled";
    if (!now.in_play) {
      await open(page);
      return "opened";
    }
    await sleep(POLL_MS);
    if (mine !== waiting) return "cancelled";
  }
  return "gave_up";
}
