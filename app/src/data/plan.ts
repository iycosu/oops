// A training session pasted into the app: an ordered list of tries, each a beatmap id
// with an optional mod, role and note. The app does not build these; it reads what
// was pasted (from Claude or typed by hand), lists it, and ticks tries off as they are played.

export interface PlanTry {
  /** the difficulty's beatmap id (osu.ppy.sh/b/<id>) */
  map: number;
  /** mod letters as written, upper case; "" for no mods */
  mods: string;
  /** what the try is for: "warm-up", "aim", "push: slider tech" */
  role: string;
  /** anything more about it */
  note: string;
  /** the map's name as pasted, used only when the map is not in the library */
  name: string;
}

export interface Plan {
  title: string;
  /** how to play it, as pasted */
  note: string;
  tries: PlanTry[];
}

export const PLAN_MARK = "oops_training_session";
/** The format's number, written as the mark's value. Raise it when the block changes shape. */
export const PLAN_FORMAT = 1;
export const PLAN_MAX_TRIES = 100;

const text = (v: unknown, most = 300) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, most) : "");
export const cleanMods = (v: unknown) => {
  const m = text(v, 40).toUpperCase().replace(/^\+/, "");
  return m === "NM" || m === "NONE" || m === "NOMOD" || m === "NO MODS" ? "" : m.replace(/[^A-Z0-9 .]/g, "").trim();
};

/** A beatmap id from a number, or from a link to one difficulty. Null when there is none. */
export function beatmapId(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v > 0 ? v : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  const m = /osu:\/\/b\/(\d+)/i.exec(s) ?? /osu\.ppy\.sh\/(?:b|beatmaps)\/(\d+)/i.exec(s) ?? /beatmapsets\/\d+#(?:osu|taiko|fruits|mania)\/(\d+)/i.exec(s) ?? /^#?(\d{1,9})$/.exec(s);
  return m ? Number(m[1]) || null : null;
}

function fromJson(o: Record<string, unknown>): Plan {
  const list = o.tries ?? o.maps;
  if (!Array.isArray(list) || !list.length) throw new Error("The session has no list of tries.");
  const tries: PlanTry[] = [];
  list.forEach((row, i) => {
    const r = (typeof row === "object" && row !== null ? row : { map: row }) as Record<string, unknown>;
    const map = beatmapId(r.map ?? r.beatmap_id ?? r.id ?? r.link);
    if (!map) throw new Error(`Try ${i + 1} has no beatmap id.`);
    const times = Math.max(1, Math.min(10, Math.round(Number(r.repeat ?? 1)) || 1));
    for (let k = 0; k < times; k++) tries.push({ map, mods: cleanMods(r.mods), role: text(r.role ?? r.for, 80), note: text(r.note ?? r.why), name: text(r.name, 160) });
  });
  return { title: text(o.title, 160) || "Training session", note: text(o.note ?? o.how, 2000), tries };
}

function fromLines(pasted: string): Plan {
  let title = "";
  const tries: PlanTry[] = [];
  const notes: string[] = [];
  for (const raw of pasted.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const link = /(?:https?:\/\/)?osu\.ppy\.sh\/\S+|osu:\/\/\S+/i.exec(line);
    const bare = link ? null : /^(?:\d+[.)]\s+)?#?(\d{4,9})\b/.exec(line);
    const map = link ? beatmapId(link[0]) : bare ? Number(bare[1]) : null;
    if (!map) {
      if (link) throw new Error(`"${line.slice(0, 80)}" is not a link to one difficulty. Use the link of the difficulty itself (osu.ppy.sh/b/ and a number).`);
      if (!tries.length && !title) title = line.replace(/^#+\s*/, "").slice(0, 160);
      else notes.push(line);
      continue;
    }
    let rest = (link ? line.replace(link[0], " ") : line.replace(bare![0], " ")).trim();
    const times = /(?:^|\s)x\s?(\d{1,2})(?=\s|$)/i.exec(rest);
    if (times) rest = rest.replace(times[0], " ");
    const mods = /(?:^|\s)\+([A-Za-z]{2,12})(?=\s|$)/.exec(rest);
    if (mods) rest = rest.replace(mods[0], " ");
    const role = rest.replace(/^[\s\-–—:|,.·]+|[\s\-–—:|,·]+$/g, "").replace(/\s+/g, " ").slice(0, 160);
    const n = Math.max(1, Math.min(10, times ? Number(times[1]) : 1));
    for (let k = 0; k < n; k++) tries.push({ map, mods: cleanMods(mods?.[1] ?? ""), role, note: "", name: "" });
  }
  if (!tries.length) throw new Error("No maps found. Paste a session from Claude, or one map link (or beatmap id) per line.");
  return { title: title || "Training session", note: notes.join(" ").slice(0, 2000), tries };
}

/**
 * Read a pasted session. Two forms are taken: the JSON block Claude is asked to
 * write (marked with "oops_training_session"), anywhere in the pasted text, or
 * plain lines with one map link or beatmap id each. Throws with a plain message.
 */
export function parsePlan(pasted: string): Plan {
  const all = pasted.trim();
  if (!all) throw new Error("Nothing was pasted.");
  let plan: Plan | null = null;
  if (all.includes(PLAN_MARK)) {
    const [a, b] = [all.indexOf("{"), all.lastIndexOf("}")];
    let o: unknown = null;
    try {
      o = JSON.parse(all.slice(a, b + 1));
    } catch {
      throw new Error("The session block is cut off or damaged: copy it again, from the first { to the last }.");
    }
    if (typeof o !== "object" || o === null) throw new Error("The session block is not in the form the app reads.");
    plan = fromJson(o as Record<string, unknown>);
  } else plan = fromLines(all);
  if (plan.tries.length > PLAN_MAX_TRIES) throw new Error(`That is ${plan.tries.length} tries; the most a session can hold is ${PLAN_MAX_TRIES}.`);
  return plan;
}

/** "try 2 of 3" for each row: its place among the rows of the same map and mods. */
export function tryCounts(tries: PlanTry[]): { n: number; of: number }[] {
  const total = new Map<string, number>();
  const key = (t: PlanTry) => `${t.map}+${t.mods}`;
  for (const t of tries) total.set(key(t), (total.get(key(t)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return tries.map((t) => {
    const n = (seen.get(key(t)) ?? 0) + 1;
    seen.set(key(t), n);
    return { n, of: total.get(key(t)) ?? 1 };
  });
}

/**
 * Which play belongs to which try: of the plays of a map made since the session
 * was loaded, the first goes to the map's first row, the second to its second, and so on.
 * A play under other mods than the row asks still counts as the try.
 */
export function matchPlays<P extends { beatmap_id: number | null; date: number }>(tries: PlanTry[], plays: P[], since: number): (P | null)[] {
  const byMap = new Map<number, P[]>();
  for (const p of plays) {
    if (p.beatmap_id === null || p.date < since) continue;
    if (!byMap.has(p.beatmap_id)) byMap.set(p.beatmap_id, []);
    byMap.get(p.beatmap_id)!.push(p);
  }
  for (const list of byMap.values()) list.sort((a, b) => a.date - b.date);
  const used = new Map<number, number>();
  return tries.map((t) => {
    const k = used.get(t.map) ?? 0;
    used.set(t.map, k + 1);
    return byMap.get(t.map)?.[k] ?? null;
  });
}
