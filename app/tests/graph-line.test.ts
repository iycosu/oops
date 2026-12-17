import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// iyc 2026-12-09: "make it a rule for all future graphs". Every graph shows an upright line
// that follows the pointer, with the graph's values there (setProbe in src/charts.ts).
// A new drawing function in charts.ts, or a canvas drawn in a screen, that sets no probe fails here.
//
// The only exceptions, each with its reason. Add one only with iyc's word.
const EXEMPT: Record<string, string> = {
  drawShares: "horizontal bars that print every value on the bar; nothing lies across an axis",
  drawLanding: "a picture of where presses land around a note, with its shares written in place; not across an axis",
  drawShapeRadar: "a round chart has no left to right; pointing near a spoke reads that skill instead (iyc 2026-12-17: \"yes I am ok with that exception\")",
};

const charts = readFileSync(join(__dirname, "../src/charts.ts"), "utf8");

/** Each exported draw function's body, up to the next top-level declaration. */
function bodies(src: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /^export function (draw\w+)\(/gm;
  const starts = [...src.matchAll(re)];
  starts.forEach((m, i) => {
    const from = m.index ?? 0;
    const rest = src.slice(from + 1);
    const next = rest.search(/^(export )?(function|const|interface|type|let) /m);
    out.set(m[1], src.slice(from, next < 0 ? src.length : from + 1 + next));
  });
  return out;
}

describe("every graph has the upright line that follows the pointer", () => {
  it("each drawing function in charts.ts sets a probe, or is a named exception", () => {
    const missing = [...bodies(charts)].filter(([name, body]) => !EXEMPT[name] && !/setProbe\(\s*canvas\s*,\s*\(/.test(body)).map(([name]) => name);
    expect(missing, `These draw functions show no line with the pointer: ${missing.join(", ")}. Give each a setProbe(canvas, (x) => ...) like drawTime's (iyc 2026-12-09: every graph has it).`).toEqual([]);
  });
  it("the exceptions still exist, so the list stays honest", () => {
    const names = new Set(bodies(charts).keys());
    expect(Object.keys(EXEMPT).filter((n) => !names.has(n))).toEqual([]);
  });
});
