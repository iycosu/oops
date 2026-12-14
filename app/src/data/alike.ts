// The library's numbers for how alike two maps are, and the release's rule for comparing them (round 13).
//
// Placeholder from the UI session (2026-12-13), for the app session to fill in: the similar map hotkey
// (features/similar.ts) is built on this one call. Until it is filled in it answers null and the hotkey
// says the numbers aren't there yet. What it has to return is written in the request
// "oO!ps UI session request for the app session, the library's alike numbers".

import type { AlikeMap, AlikeRule } from "../features/similar";

export interface AlikeLibrary {
  /** boards.json `map_alike` of the loaded release, as it is */
  rule: AlikeRule;
  /** every rated library map, no mod, with its `alike` numbers (maps without them left out) */
  maps: AlikeMap[];
}

export async function loadAlikeLibrary(): Promise<AlikeLibrary | null> {
  return null;
}
