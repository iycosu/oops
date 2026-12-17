// What a press of the "similar map" hotkey does (iyc 2026-12-13): find the map the player last started, the
// rated library map most like it, and send that map to osu! once no play is going on.

import { loadAttempts } from "../data/attempts";
import { loadAlikeLibrary } from "../data/alike";
import { nowPlaying } from "../data/autonext";
import { SIMILAR_HOTKEY_SETTING, onHotkey } from "../data/hotkey";
import { beatmapInGame, openLink } from "../data/links";
import { mostAlike } from "./similar";
import { notice } from "./notice";

/** Maps started this long ago or less are skipped, so the key does not send back a map just played. */
export const RECENT_SECONDS = 30 * 60; // iyc 2026-12-17: "30 minutes"
/** How long to wait for a play to end before giving up on sending, and how often to look. */
const WAIT_SECONDS = 15 * 60;
const LOOK_MS = 2000;

const sent = new Set<string>(); // maps this key sent since the app was opened
let busy = false;
let last = ""; // the last press's result, for Settings

export const lastSimilar = () => last;

function say(text: string) {
  last = text;
  notice(text);
  document.dispatchEvent(new CustomEvent("oops:similar-said"));
}

export async function pressSimilar(): Promise<void> {
  if (busy) return; // a second press while the first is still waiting does nothing
  busy = true;
  try {
    const lib = await loadAlikeLibrary();
    if (!lib || !lib.maps.length) return say("Similar map: the library's similarity numbers aren't there yet. They come once your library has been rated with the current model.");
    const now = Date.now() / 1000;
    const started = (await loadAttempts(now - RECENT_SECONDS, now + 60)).filter((a) => a.map_hash);
    const lastStart = started[started.length - 1];
    if (!lastStart?.map_hash) return say("Similar map: no map started in osu!lazer in the last 30 minutes that oO!ps could match.");
    const from = lib.maps.find((m) => m.map_hash === lastStart.map_hash);
    if (!from) return say(`Similar map: ${lastStart.map_text ?? "the last map you started"} isn't rated in your library yet.`);
    const skip = new Set([...sent, ...started.map((a) => a.map_hash as string)]);
    const pick = mostAlike(from, lib.maps, lib.rule, skip);
    const link = pick ? beatmapInGame(pick.beatmap_id) : null;
    if (!pick || !link) return say("Similar map: nothing left to send. Every close map was sent already or played in the last 30 minutes.");
    // between plays only, as the training session's auto-next
    for (let waited = 0; (await nowPlaying()).in_play; waited += LOOK_MS / 1000) {
      if (waited > WAIT_SECONDS) return say("Similar map: a play has been going on for a while, so nothing was sent. Press again after it.");
      await new Promise((r) => setTimeout(r, LOOK_MS));
    }
    await openLink(link);
    sent.add(pick.map_hash);
    say(`Similar map: sent ${pick.name ?? "a map"}, the closest to ${lastStart.map_text ?? "the map you last started"}.`);
  } catch (err) {
    say(`Similar map: something went wrong (${err}).`);
  } finally {
    busy = false;
  }
}

/** Start listening for the key; once, when the app starts. */
export function initSimilarKey(): void {
  void onHotkey(() => void pressSimilar(), SIMILAR_HOTKEY_SETTING);
}
