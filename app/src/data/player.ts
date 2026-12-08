// Which player the app is for.
//
// A lazer database holds scores from many players (imported and watched
// replays), so the player picks themselves once. Everything the app shows
// and tracks comes only from that player's plays.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "./settings";

export interface FoundPlayer {
  user_id: number;
  username: string | null;
  /** osu!standard scores in the database */
  scores: number;
  /** of those, how many have a replay saved */
  with_replay: number;
}

export interface Player {
  user_id: number;
  username: string | null;
}

/** lazer saves plays made while signed out under this ID. */
export const SIGNED_OUT_ID = 1;

/** The players in this PC's osu!lazer data, most saved replays first. */
export async function findPlayers(): Promise<{ osu_folder: string; players: FoundPlayer[]; source?: "stable" }> {
  if (isTauri()) return invoke("lazer_players");
  // Outside the desktop app (developing the screens in a browser): made-up players.
  return {
    osu_folder: "C:\\Users\\example\\AppData\\Roaming\\osu",
    players: [
      { user_id: 1234567, username: "example player", scores: 4021, with_replay: 3680 },
      { user_id: 7654321, username: "a friend", scores: 19, with_replay: 19 },
      { user_id: SIGNED_OUT_ID, username: "example player", scores: 17, with_replay: 17 },
      { user_id: 2222222, username: "someone watched", scores: 8, with_replay: 8 },
    ],
  };
}

export async function loadPlayer(): Promise<Player | null> {
  const saved = await getSetting<Player | null>("player", null);
  return saved && Number.isInteger(saved.user_id) ? saved : null;
}

export async function savePlayer(player: Player): Promise<void> {
  await setSetting("player", player);
}

export function playerLabel(player: Player): string {
  // osu!stable's replays carry a name and no account number: the app's own id for such a player is below zero and means nothing to show
  if (player.user_id < 0) return `${player.username ?? "A player"} (osu!stable)`;
  return player.username ? `${player.username} (ID ${player.user_id})` : `ID ${player.user_id}`;
}
