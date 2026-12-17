// Map analysis: the maps most like this one (iyc 2026-12-17: "a small similar maps section to the map analysis, using
// the same metrics as the similar map hotkey"). The same numbers and rule as the hotkey: the library's alike numbers
// and the release's map_alike rule (features/similar.ts). Only maps rated with no mod have the numbers today.

import { isTauri } from "@tauri-apps/api/core";
import { loadAlikeLibrary, type AlikeLibrary } from "../data/alike";
import { distance, type AlikeMap } from "../features/similar";
import { osuButton } from "../osu-link";

/** How many maps the section lists. */
export const SIMILAR_SHOWN = 5;

/** The `count` library maps most like `mapHash`, the map itself left out. Null when the map has no alike numbers. */
export function similarTo(mapHash: string, lib: AlikeLibrary, count = SIMILAR_SHOWN): AlikeMap[] | null {
  const from = lib.maps.find((m) => m.map_hash === mapHash);
  if (!from) return null;
  return lib.maps
    .filter((m) => m.map_hash !== mapHash)
    .map((m) => ({ m, d: distance(from.alike, m.alike, lib.rule) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, count)
    .map((x) => x.m);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  Object.assign(node, rest);
  if (cls) node.className = cls;
  node.append(...children);
  return node;
}

/** The section; it fills itself when the library's numbers arrive. `open` shows a map in Map analysis. */
export function similarBox(mapHash: string | null, open: (m: AlikeMap) => void): HTMLElement {
  const s = el("section", { class: "ci-sub pr-section sm-box" });
  s.hidden = true;
  if (!mapHash) return s;
  void (async () => {
    const lib = await (isTauri() ? loadAlikeLibrary() : Promise.resolve(demoLibrary(mapHash))).catch(() => null);
    if (!s.isConnected) return;
    s.append(el("h2", {}, ["Similar maps"]));
    const list = lib ? similarTo(mapHash, lib) : null;
    if (!list?.length) {
      s.append(el("p", { class: "hint" }, [lib ? "This map isn't rated with no mod yet, so maps like it can't be found. The Training tab rates the library." : "Similar maps show once the Training tab has rated your library."]));
    } else {
      s.append(
        el("ol", { class: "sm-list" }, list.map((m) => {
          const name = el("button", { type: "button", class: "sb-link", textContent: m.name ?? `Beatmap ${m.beatmap_id ?? "?"}`, title: "Open it in Map analysis" });
          name.addEventListener("click", () => open(m));
          const o = osuButton(m.beatmap_id);
          return el("li", {}, [name, ...(o ? [" ", o] : [])]);
        })),
        el("p", { class: "hint" }, ["Most alike first, by the same numbers as the Similar map hotkey. Only maps rated with no mod are compared."]),
      );
    }
    s.hidden = false;
  })();
  return s;
}

// made-up maps outside the desktop app, so the section can be looked at
function demoLibrary(mapHash: string): AlikeLibrary {
  const boards = ["aim", "speed", "streams"];
  const alike = (i: number) => ({ levels: { aim: 500 + i * 7, speed: 480 + i * 5, streams: 470 + i * 3 }, shares: { aim: 0.5, speed: 0.3, streams: 0.2 }, speed_tap_bpm: 180 + i, speed_counts: true, notes: 900 + i * 20 });
  const maps: AlikeMap[] = [{ map_hash: mapHash, beatmap_id: 1000, name: "This map", alike: alike(0) }];
  for (let i = 1; i <= 12; i++) maps.push({ map_hash: `demo-alike-${i}`, beatmap_id: 1000 + i, name: `Artist ${i} - Song ${i * 3} [Insane]`, alike: alike(i) });
  return {
    rule: { level_boards: boards, share_boards: boards, level_spread: 40, level_missing_one: 4, share_weight: 1, share_spread: { aim: 0.1, speed: 0.1, streams: 0.1 }, tap_spread: 20, tap_one_only: 2, notes_weight: 0.5, notes_log_spread: 0.5 },
    maps,
  };
}
