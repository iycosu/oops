// Which osu! the app reads its plays from: osu!lazer (the default), an
// osu!stable installation the player points it at (iyc, 2026-12-08), or both
// (iyc, 2026-12-10): osu!lazer as it is, with the plays osu!stable saved under
// the player's names filed under the same player, and no play twice.
//
// Either way the app only reads. With stable, each play's replay and beatmap
// file is copied into the app's own store, and every play is judged by
// lazer's rules like any other.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "./settings";

export type FileSource =
  | { kind: "lazer" }
  | { kind: "stable"; folder: string }
  /** `names`: the names in stable's replays the player ticked as theirs; null until they chose, and the app then goes by their osu!lazer name */
  | { kind: "both"; folder: string; names: string[] | null };

/** A player name found in an osu!stable folder's saved replays. */
export interface StableName {
  username: string | null;
  with_replay: number;
}

/** The setting's id. The desktop side reads the same one (`SOURCE_SETTING` in the stable reader). */
export const SOURCE_SETTING = "file_source";

/** What the app found in a folder offered as an osu!stable installation. */
export interface StableFound {
  folder: string;
  /** an installation the app can read */
  usable: boolean;
  has_map_list: boolean;
  replay_files: number;
  songs_folder: string;
  /** in plain words, why it can't be used; empty when it can */
  problem: string;
}

export function readSource(saved: unknown): FileSource {
  const s = saved as { kind?: unknown; folder?: unknown; names?: unknown } | null;
  if (s && s.kind === "stable" && typeof s.folder === "string" && s.folder.trim()) return { kind: "stable", folder: s.folder.trim() };
  if (s && s.kind === "both" && typeof s.folder === "string" && s.folder.trim()) {
    const names = Array.isArray(s.names) ? s.names.filter((n): n is string => typeof n === "string" && n.trim() !== "").map((n) => n.trim()) : null;
    return { kind: "both", folder: s.folder.trim(), names };
  }
  return { kind: "lazer" };
}

export async function loadSource(): Promise<FileSource> {
  return readSource(await getSetting<unknown>(SOURCE_SETTING, null));
}

export async function saveSource(source: FileSource): Promise<void> {
  await setSetting(SOURCE_SETTING, source);
}

/** Look at a folder (or, with none, the usual place for osu!stable) without changing anything. */
export async function checkStable(folder: string | null): Promise<StableFound> {
  if (isTauri()) return invoke("stable_check", { folder });
  // outside the desktop app: a made-up answer, so the screen can be looked at
  const f = (folder ?? "").trim() || "C:\\Users\\example\\AppData\\Local\\osu!";
  const bad = /lazer|roaming/i.test(f);
  return {
    folder: f,
    usable: !bad,
    has_map_list: !bad,
    replay_files: bad ? 0 : 2714,
    songs_folder: `${f}\\Songs`,
    problem: bad ? "That is an osu!lazer folder, not osu!stable." : "",
  };
}

/** The player names in an osu!stable folder's saved replays, most replays first. The first look reads every replay once. */
export async function stableNames(folder: string): Promise<StableName[]> {
  if (isTauri()) return invoke("stable_names", { folder });
  return [
    { username: "you", with_replay: 2301 },
    { username: "your old name", with_replay: 388 },
    { username: "a friend", with_replay: 25 },
  ];
}

/** Whether two player names are the same player's, capitals and outer spaces aside (as the desktop side reads them). */
export const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
