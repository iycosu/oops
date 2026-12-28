// Rating the whole library by itself (iyc 2026-12-27): a switch in the saved settings, off until the player
// turns it on. While it is on, the app's one background worker rates every map of the trainers' library under
// every mod combination of the trainers, and Easy with its combinations (TRAINER.mods and TRAINER.background_also: those without Hidden first, then Hidden and its combinations), twelve (map, mods) pairs a step on one
// processor core at the lowest priority. It works only while the predictions have nothing to do and no plays
// wait to be judged, and it steps aside whenever the trainers' own "rate the library" is running.
//
// What it stores is what the trainers' own rating stores (the same rows), so the trainers, the pp trainer and
// the similar map hotkey find the maps without doing anything. Nothing here is worked out by the screen.
//
// It rates the library as the app last read it: the list of maps is read from osu! when the Training tab is
// opened (`librarySync`), not by the background worker.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { setSetting } from "./settings";

/** The saved setting's id: `true` or `false`. Save it with the settings' own `settings_save`. */
export const LIBRARY_BACKGROUND_SETTING = "library_background";

/** Heard after every background step that rated something, with `{ done_now, remaining, total }` as its payload. */
export const LIBRARY_CHANGED_EVENT = "oops:library-changed";

export interface LibraryBackground {
  /** the player switched it on */
  on: boolean;
  /** the mod combinations it covers, in the order it works through them */
  mods: string[];
  /** (map, mods) pairs still to rate, and how many there are in all */
  remaining: number;
  total: number;
}

/** Where rating the whole library stands. Reads only. Null outside the desktop app. */
export async function loadLibraryBackground(): Promise<LibraryBackground | null> {
  if (!isTauri()) return null;
  return (await invoke("library_background")) as LibraryBackground;
}

/** Switch it on or off. It takes hold within a minute; a step under way is finished first. */
export async function setLibraryBackground(on: boolean): Promise<void> {
  await setSetting(LIBRARY_BACKGROUND_SETTING, on);
}
