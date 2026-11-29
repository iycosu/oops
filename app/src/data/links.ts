// Web addresses the app can send the player to.
//
// The app never loads web pages in its own window. A link opens in the
// player's browser, and only addresses on the app's short list are allowed
// (the list lives in src-tauri/links).

import { invoke, isTauri } from "@tauri-apps/api/core";

export const DISCORD = "https://discord.gg/STrZucbvQg";

/** The osu! website page of a beatmap, or null if the map was never uploaded. */
export function beatmapPage(beatmapId: number | null): string | null {
  return beatmapId !== null && Number.isInteger(beatmapId) && beatmapId > 0 ? `https://osu.ppy.sh/b/${beatmapId}` : null;
}

/** Open an address in the player's browser. */
export async function openLink(url: string): Promise<void> {
  if (isTauri()) await invoke("open_link", { url });
  else window.open(url, "_blank", "noopener"); // a plain browser, when working on the screens
}
