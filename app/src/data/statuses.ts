// Maps that are not ranked or approved (iyc, 2026-12-07): a player can ask
// for plays on them to count as well. The setting is a list of the core's
// own status names; the core decides what counting them does (levels, their
// history and the top plays lists follow; what is sent for the fit never does).

import { getSetting, setSetting } from "./settings";

/** The setting's id. The desktop side reads the same one (`ALSO_STATUSES_SETTING` in the core runner). */
export const ALSO_STATUSES_SETTING = "also_map_statuses";

/** The statuses osu! has beyond ranked and approved, in the core's words, with the name a player knows each by. */
export const STATUS_NAMES: Record<string, string> = {
  loved: "Loved",
  qualified: "Qualified",
  pending: "Pending",
  wip: "Work in progress",
  graveyard: "Graveyard",
  not_submitted: "Not submitted",
  edited_locally: "Edited on this PC",
};

/** A status as a player reads it; a name the app does not know is shown as the core wrote it. */
export function statusName(status: string): string {
  return STATUS_NAMES[status] ?? status.replace(/_/g, " ");
}

export function readStatuses(saved: unknown): string[] {
  if (!Array.isArray(saved)) return [];
  return [...new Set(saved.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim()))].sort();
}

export async function loadAlsoStatuses(): Promise<string[]> {
  return readStatuses(await getSetting<unknown>(ALSO_STATUSES_SETTING, []));
}

/** Save the choice and tell the screens: levels and lists are worked out again for it. */
export async function saveAlsoStatuses(statuses: string[]): Promise<void> {
  await setSetting(ALSO_STATUSES_SETTING, readStatuses(statuses));
  document.dispatchEvent(new CustomEvent("oops:plays-updated"));
}
