// The library's numbers for how alike two maps are, and the release's rule for comparing them (round 13).
//
// The similar map hotkey (features/similar.ts) is built on this one call; the UI session asked for it in
// "oO!ps UI session request for the app session, the library's alike numbers" (2026-12-13).
//
// Where the numbers come from: the core gives `alike` with every map it rates, and the app keeps it with the
// library map's rating (core/cli.py, trainer_summary). The rule is boards.json `map_alike` of the release the
// app runs. Nothing is worked out on the way: both are passed on as the core and the release have them.

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { AlikeMap, AlikeRule } from "../features/similar";

export interface AlikeLibrary {
  /** boards.json `map_alike` of the loaded release, as it is */
  rule: AlikeRule;
  /**
   * Every library map that is rated with no mod under the current model and has `alike` numbers. It is the
   * trainers' library: ranked and approved maps, plus the kinds ticked under Settings, "Maps that are not
   * ranked"; maps set aside with Trim are left out.
   */
  maps: AlikeMap[];
}

let kept: Promise<AlikeLibrary | null> | null = null;

// the answer is kept until the library changes: one press of the hotkey compares one map with all of it
if (typeof document !== "undefined") document.addEventListener("oops:library-changed", () => forgetAlikeLibrary());

/** Drop the kept answer, so the next call asks again. The app does this itself when the library changes. */
export function forgetAlikeLibrary() {
  kept = null;
}

/**
 * The library's alike numbers and the release's rule. Null outside the desktop app, when the release has no
 * rule, and when no library map is rated with no mod yet (the Training tab rates them). An answer with maps
 * is kept until `oops:library-changed`; an empty one is asked for again next time, since rating may be under way.
 */
export async function loadAlikeLibrary(): Promise<AlikeLibrary | null> {
  if (!isTauri()) return null;
  kept ??= invoke<{ rule: AlikeRule | null; maps: AlikeMap[] }>("alike_library").then((got) => (got.rule && got.maps.length ? { rule: got.rule, maps: got.maps } : null));
  const mine = kept;
  try {
    const answer = await mine;
    if (!answer && kept === mine) kept = null;
    return answer;
  } catch (err) {
    if (kept === mine) kept = null;
    throw err;
  }
}
