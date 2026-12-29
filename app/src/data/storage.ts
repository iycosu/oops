// Data management (Settings): how much room the app takes, forgetting the ratings of library maps,
// and trimming the library of maps far outside the player's level. None of it touches osu!'s own
// folders: the "library" here is the app's own list and ratings of the maps osu!lazer has.
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { Levels } from "./plays";
import type { TrainerData } from "./trainer";

export interface Sizes {
  /** each thing in the app's data folder, by name, in bytes */
  data: [string, number][];
  /** the installed program's folder, in bytes */
  program: number;
  /** ratings of library maps kept */
  ratings: number;
  /** library maps set aside by Trim */
  trimmed: number;
}

export async function loadSizes(): Promise<Sizes> {
  if (isTauri()) return invoke("data_sizes");
  return { data: [["archive", 412_000_000], ["oops.db", 96_500_000], ["lazer", 61_000_000], ["model-cache", 38_200_000], ["work", 120_000], ["checkins.json", 18_000], ["settings.json", 900]], program: 87_000_000, ratings: 18440, trimmed: 0 };
}

/** Forget every rating of a library map. Gives back how many went. */
export async function purgeRatings(): Promise<number> {
  return isTauri() ? invoke("library_purge") : 0;
}

/** Set these library maps aside. Gives back how many were set aside. */
export async function trimMaps(mapHashes: string[]): Promise<number> {
  return isTauri() ? invoke("library_trim", { mapHashes, back: false }) : mapHashes.length;
}

/** Bring every trimmed map back. Gives back how many came back. */
export async function untrimAll(): Promise<number> {
  return isTauri() ? invoke("library_trim", { mapHashes: [], back: true }) : 0;
}

/** What each thing in the data folder is, in plain words; several files can share one line. */
const PARTS: [RegExp, string][] = [
  [/^oops\.db/, "Your plays, levels and map ratings (the database)"],
  [/^archive$/, "The app's own copies of your replays and their maps"],
  [/^lazer$/, "Working copy of osu!lazer's list of plays and maps"],
  [/^model-cache$/, "Map ratings in full, kept so the Play inspector opens quickly"],
  [/^work$/, "Working files"],
  [/^checkins/, "Check-ins"],
  [/^settings/, "Settings"],
  [/^claude.link/, "Files exchanged with Claude"],
];

/** The sizes as lines to show, largest first, with a total. */
export function sizeLines(s: Sizes): { lines: { what: string; bytes: number }[]; total: number } {
  const sum = new Map<string, number>();
  for (const [name, bytes] of s.data) {
    const what = PARTS.find(([re]) => re.test(name))?.[1] ?? "Other files";
    sum.set(what, (sum.get(what) ?? 0) + bytes);
  }
  sum.set("The program itself", s.program);
  const lines = [...sum].map(([what, bytes]) => ({ what, bytes })).sort((a, b) => b.bytes - a.bytes);
  return { lines, total: lines.reduce((t, l) => t + l.bytes, 0) };
}

export function sizeText(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(bytes >= 1e8 ? 0 : 1)} MB`;
  if (bytes >= 1e3) return `${Math.round(bytes / 1e3)} KB`;
  return `${bytes} bytes`;
}

/**
 * Which library maps a trim would set aside. A map is kept when, under any mods it was rated for, it
 * sits between `below` points under and `above` points over the player's level on at least one board
 * (a board a full play would count on, where the player has a level). A map that was never rated is
 * kept: nothing is known about it.
 */
export function trimPlan(data: TrainerData, levels: Levels, below: number, above: number): { rated: number; out: string[] } {
  const inRange = new Map<string, boolean>();
  for (const c of data.candidates) {
    const fits = Object.entries(c.levels).some(([board, level]) => {
      const mine = levels.boards[board]?.level;
      if (typeof mine !== "number" || c.not_counting.includes(board)) return false;
      const gap = level - mine;
      return gap >= -below && gap <= above;
    });
    inRange.set(c.map_hash, (inRange.get(c.map_hash) ?? false) || fits);
  }
  return { rated: inRange.size, out: [...inRange].filter(([, fits]) => !fits).map(([hash]) => hash) };
}
