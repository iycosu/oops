// Web addresses the app can send the player to.
//
// The app never loads web pages in its own window. A link opens in the
// player's browser, and only addresses on the app's short list are allowed
// (the list lives in src-tauri/links).

import { invoke, isTauri } from "@tauri-apps/api/core";

export const DISCORD = "https://discord.gg/STrZucbvQg";

/**
 * A link that opens a beatmap in osu! itself (not the website), or null if
 * the map was never uploaded and so has no id to open it by.
 */
export function beatmapInGame(beatmapId: number | null): string | null {
  return beatmapId !== null && Number.isInteger(beatmapId) && beatmapId > 0 ? `osu://b/${beatmapId}` : null;
}

/** Open an address in the player's browser. */
export async function openLink(url: string): Promise<void> {
  if (isTauri()) await invoke("open_link", { url });
  else window.open(url.replace("osu://b/", "https://osu.ppy.sh/b/"), "_blank", "noopener"); // a plain browser, when working on the screens
}
