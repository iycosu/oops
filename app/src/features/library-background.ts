// Rating the whole library in the background (iyc 2026-12-27): what the check box in the Training tab needs.
// The rating itself, its order and its pace are the data side's (data/library-background.ts, lib.rs).

import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { forgetAlikeLibrary } from "../data/alike";
import { LIBRARY_BACKGROUND_SETTING, LIBRARY_CHANGED_EVENT, loadLibraryBackground, type LibraryBackground } from "../data/library-background";
import { getSetting } from "../data/settings";
import { TRAINER } from "../data/trainer";

/** Heard on the page after each background step, with `Rated` as its detail. */
export const LIBRARY_RATED = "oops:library-rated";

export interface Rated {
  done_now: number;
  remaining: number;
  total: number;
}

/**
 * Pass the background's steps on to the page. NOT under the desktop event's own name: on the page,
 * `oops:library-changed` means ratings were purged or maps trimmed, and the trainers throw away the set on
 * screen and any search under way. A background step comes about every second and only adds ratings.
 */
export async function initLibraryBackground() {
  if (!isTauri()) return;
  await listen<Rated>(LIBRARY_CHANGED_EVENT, (e) => {
    forgetAlikeLibrary(); // the similar map hotkey finds the new maps at its next press
    document.dispatchEvent(new CustomEvent<Rated>(LIBRARY_RATED, { detail: e.payload }));
  });
}

/** Where it stands; made-up counts outside the desktop app, like the trainers' library there. */
export async function libraryBackground(): Promise<LibraryBackground> {
  const real = await loadLibraryBackground();
  if (real) return real;
  const mods = [...TRAINER.mods, ...TRAINER.background_also];
  const all = [...mods.filter((m) => !m.includes("HD")), ...mods.filter((m) => m.includes("HD"))];
  return { on: (await getSetting<unknown>(LIBRARY_BACKGROUND_SETTING, false)) === true, mods: all, remaining: 7410, total: 9600 };
}

/** One line on how far it is. Null when there is nothing to say yet. */
export function libraryBackgroundLine(s: Pick<LibraryBackground, "on" | "mods" | "remaining" | "total">): string | null {
  if (!s.total) return null;
  const n = (v: number) => v.toLocaleString("en-US");
  if (s.remaining <= 0) return `Every map is rated under every mod combination (${n(s.total)} ratings).`;
  const done = `${n(s.total - s.remaining)} of ${n(s.total)} ratings done, counting all ${s.mods.length} mod combinations`; // the trainers' own count above it covers only the mods allowed
  return s.on ? `${done}.` : `${done}. Not running: the box is not ticked.`;
}
