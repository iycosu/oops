// The Timing page in Skills (iyc 2026-12-05): no level, one dot per play for its UR over the
// page's time range, and filters by skill. A filter keeps the plays whose map has that skill
// among its top 3 (by the map's level on each skill, from the core). Every number drawn is the
// core's: the play's UR as judged, and the map's levels. What is still to come is listed in the
// project note "oO!ps UI session request for the app session, the Timing page".

import { drawPlayDots, type DotSpot } from "../charts";
import { type Play, failed, mapLevel, mapName, modList, storedStats } from "../data/plays";
import { allPlays } from "./sessions";
import { median, weeklyMedians } from "./median";

const SAVED = "oops.timing";
let chosen = new Set<string>();
try {
  const v = JSON.parse(localStorage.getItem(SAVED) ?? "{}") as { skills?: string[] };
  chosen = new Set(v.skills ?? []);
} catch {
  // storage unavailable: no filters
}
const remember = () => {
  try {
    localStorage.setItem(SAVED, JSON.stringify({ skills: [...chosen] }));
  } catch {
    // not kept
  }
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const { class: cls, ...rest } = props;
  const node = Object.assign(document.createElement(tag), rest);
  if (cls) node.className = cls;
  node.append(...children);
  return node;
}

/** The map's top 3 skills for this play (map and mods), by the core's map level; empty when the map has no levels. */
export function topSkills(p: Play, skills: string[]): string[] {
  return skills
    .map((id) => ({ id, lv: mapLevel(p, id) }))
    .filter((x): x is { id: string; lv: number } => x.lv !== null)
    .sort((a, b) => b.lv - a.lv)
    .slice(0, 3)
    .map((x) => x.id);
}

const when = (t: number) => new Date(t * 1000).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });

/** The page's content below its heading. `repaint` redraws the whole page (after a filter changes). */
export function timingPage(skills: { id: string; name: string }[], from: number, to: number, repaint: () => void): HTMLElement[] {
  const ids = skills.map((s) => s.id);
  for (const id of chosen) if (!ids.includes(id)) chosen.delete(id);

  // plays in the range with a UR; failed plays are left out (their UR stops part-way)
  const inRange = allPlays().filter((p) => p.date >= from && p.date <= to && !failed(p) && typeof storedStats(p)?.unstable_rate === "number");
  const tops = new Map(inRange.map((p) => [p.replay_hash, topSkills(p, ids)]));
  const count = (id: string) => inRange.filter((p) => tops.get(p.replay_hash)!.includes(id)).length;
  const shown = chosen.size ? inRange.filter((p) => tops.get(p.replay_hash)!.some((id) => chosen.has(id))) : inRange;

  const chips = el("div", { class: "tm-chips" }, skills.map((s) => {
    const b = el("button", { type: "button", class: "tm-chip", textContent: `${s.name} (${count(s.id).toLocaleString("en-US")})` });
    b.setAttribute("aria-pressed", String(chosen.has(s.id)));
    b.title = `Plays on maps with ${s.name} among their top 3 skills`;
    b.addEventListener("click", () => {
      if (chosen.has(s.id)) chosen.delete(s.id);
      else chosen.add(s.id);
      remember();
      repaint();
    });
    return b;
  }));
  const clear = el("button", { type: "button", class: "tm-clear", textContent: "Clear filters" });
  clear.hidden = !chosen.size;
  clear.addEventListener("click", () => {
    chosen.clear();
    remember();
    repaint();
  });

  // the weekly median (weeks with 3+ plays) and the summary line: a count and medians, which a screen may take
  const ur = (p: Play) => storedStats(p)!.unstable_rate as number;
  const weeks = weeklyMedians(shown.map((p) => ({ t: p.date, v: ur(p) })));
  const byDate = [...shown].sort((a, b) => a.date - b.date);
  const half = Math.floor(byDate.length / 2);
  const f1 = (v: number | null) => (v === null ? "—" : v.toFixed(1));
  const summary =
    `${shown.length.toLocaleString("en-US")} ${shown.length === 1 ? "play" : "plays"}${chosen.size ? "" : " (all skills)"} · median UR ${f1(median(shown.map(ur)))}` +
    (half >= 1 ? ` · earlier half ${f1(median(byDate.slice(0, half).map(ur)))} → later half ${f1(median(byDate.slice(half).map(ur)))}` : "");
  const canvas = el("canvas", { class: "tm-canvas" });
  let spots: DotSpot[] = [];
  let width = -1;
  const draw = () => {
    spots = drawPlayDots(
      canvas,
      360,
      shown.map((p) => {
        const mods = modList(p);
        return { t: p.date, v: storedStats(p)!.unstable_rate as number, title: mapName(p), rows: [`${when(p.date)}${mods.length ? " · " + mods.join(" ") : ""}`, `UR ${(storedStats(p)!.unstable_rate as number).toFixed(1)}`] };
      }),
      from,
      to,
      (v) => String(Math.round(v)),
      weeks.map((w) => ({ t: w.t, v: w.v, title: `Week of ${new Date((w.t - 3.5 * 86400) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}: median of ${w.n} plays` })),
    );
  };
  // drawn when it has a width, and again when the width changes
  const watch = new ResizeObserver(() => {
    if (!canvas.isConnected) return watch.disconnect();
    if (canvas.clientWidth === 0 || canvas.clientWidth === width) return;
    width = canvas.clientWidth;
    draw();
  });
  watch.observe(canvas);
  canvas.addEventListener("click", (e) => {
    const r = canvas.getBoundingClientRect();
    const k = r.width ? canvas.clientWidth / r.width : 1; // the text-size setting scales the page
    const [x, y] = [(e.clientX - r.left) * k, (e.clientY - r.top) * k];
    const hit = spots.find((s) => Math.hypot(s.x - x, s.y - y) <= 6);
    if (hit) canvas.dispatchEvent(new CustomEvent("oops:inspect-play", { bubbles: true, detail: shown[hit.index] }));
  });

  return [
    el("section", { class: "ci-sub tm-filters" }, [el("h2", {}, ["Skills of the map"]), chips, clear]),
    el("section", { class: "ci-sub" }, [
      el("h2", {}, ["UR of every play"]),
      el("p", { class: "tm-summary" }, [summary]),
      el("div", { class: "tm-key" }, [el("span", { class: "tm-dot" }), "one play", el("span", { class: "tm-line" }), "weekly median (weeks with 3+ plays)"]),
      canvas,
    ]),
  ];
}
