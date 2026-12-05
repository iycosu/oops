// The colour of a grade, used for the grade letter and the play's accuracy (iyc 2026-12-05):
// S and SS gold, S and SS with Hidden or Flashlight silver, A green, B yellow, C orange, D and F red.
// The colours themselves are in base.css (.tone-*), one set per theme.

import { grade, type Play } from "../data/plays";

export type Tone = "gold" | "silver" | "green" | "yellow" | "orange" | "red";

/** The tone of a grade letter as the app writes it ("S+" and "SS+" are the silver grades); null for none. */
export function toneOf(letter: string): Tone | null {
  if (letter === "S" || letter === "SS") return "gold";
  if (letter === "S+" || letter === "SS+") return "silver";
  return ({ A: "green", B: "yellow", C: "orange", D: "red", F: "red" } as Record<string, Tone>)[letter] ?? null;
}

/** The class that colours a play's grade and accuracy, or "" when the play has no grade. */
export function toneClass(play: Play): string {
  const t = toneOf(grade(play));
  return t ? `tone-${t}` : "";
}
