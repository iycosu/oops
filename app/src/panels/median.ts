// Counting and medians in a screen: iyc 2026-12-05 allowed a screen to count and take a median of
// numbers the core gave ("yes the page can calculate a median and a count., but the rest can stay
// in core"). Any other worked-out number still comes from the core.

/** The middle value (the mean of the two middle ones for an even count); null for none. */
export function median(values: number[]): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/** The Monday 00:00 (local time) that starts the week a moment falls in, in seconds. */
export function weekStart(seconds: number): number {
  const d = new Date(seconds * 1000);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d.getTime() / 1000;
}

/**
 * The median per week of some timed numbers, for weeks with at least `least` of them
 * (iyc's old page: weeks with 3+ plays). Each point sits at the middle of its week.
 */
export function weeklyMedians(points: { t: number; v: number }[], least = 3): { t: number; v: number; n: number }[] {
  const weeks = new Map<number, number[]>();
  for (const p of points) {
    const w = weekStart(p.t);
    weeks.set(w, [...(weeks.get(w) ?? []), p.v]);
  }
  return [...weeks.entries()]
    .filter(([, vs]) => vs.length >= least)
    .sort((a, b) => a[0] - b[0])
    .map(([w, vs]) => ({ t: w + 3.5 * 86400, v: median(vs) as number, n: vs.length }));
}
