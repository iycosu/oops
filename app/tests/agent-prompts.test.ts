import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DESCRIBES, PROMPT_APP, PROMPT_SESSION } from "../src/data/agent-prompts";
import { BODY_AREAS, GENERAL } from "../src/data/checkins";
import { PLAN_FORMAT, PLAN_MARK, parsePlan } from "../src/data/plan";
import { PREDICTION_REQUEST_MARK, parsePredictionRequest } from "../src/data/prediction-request";

// The prompts players hand to an AI agent describe the app's data. When the data changes shape, they
// go stale without anyone noticing, so each check here names what moved.
const FIX = "Read both prompts in app/src/data/agent-prompts.ts again, correct what changed, then update DESCRIBES there.";
const file = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("the prompts for an AI agent", () => {
  const db = file("app/src-tauri/db/src/lib.rs");

  it("were checked against the database's current format", () => {
    const now = Math.max(...[...db.matchAll(/PRAGMA user_version = (\d+);\s+COMMIT/g)].map((m) => Number(m[1])));
    expect(DESCRIBES.data_format, `The database format is now ${now}. ${FIX}`).toBe(now);
  });

  it("name every table the database has", () => {
    const made = [...db.matchAll(/CREATE TABLE (\w+)/g)].map((m) => m[1]);
    const dropped = new Set([...db.matchAll(/DROP TABLE IF EXISTS (\w+)/g)].map((m) => m[1]));
    for (const table of new Set(made.filter((t) => !dropped.has(t)))) {
      expect(PROMPT_APP, `The table "${table}" is not described. ${FIX}`).toMatch(new RegExp(`(^|[\\s,])${table}[:,]`, "m"));
    }
  });

  it("were checked against the core's current version", () => {
    const now = /CORE_VERSION = '([^']+)'/.exec(file("core/oops.py"))?.[1];
    expect(DESCRIBES.core_version, `The core is now ${now}: its fields or boards may have changed. ${FIX}`).toBe(now);
  });

  it("name every board and every check-in score", () => {
    const boards = /Boards \(ids\): (.+)\./.exec(file("core/FIELDS.md"))?.[1].replace(/`/g, "").split(", ") ?? [];
    expect(boards.length).toBeGreaterThanOrEqual(9);
    for (const id of boards) expect(PROMPT_APP, `The board "${id}" is not named. ${FIX}`).toContain(id);
    for (const key of [...BODY_AREAS, ...GENERAL].map((s) => s.key)) expect(PROMPT_APP, `The check-in score "${key}" is not named. ${FIX}`).toContain(key);
  });

  it("show the session block the app really reads", () => {
    expect(DESCRIBES.session_format, `The pasted-session format is now ${PLAN_FORMAT}. ${FIX}`).toBe(PLAN_FORMAT);
    expect(PROMPT_SESSION).toContain(`"${PLAN_MARK}": ${PLAN_FORMAT}`);
    // the block in the prompt, with its placeholders filled in, loads
    const block = PROMPT_SESSION.slice(PROMPT_SESSION.indexOf(`{"${PLAN_MARK}"`), PROMPT_SESSION.indexOf("]}") + 2)
      .replace(/<beatmap_id>/, "123456").replace(/<tries in a row, or leave out for 1>/, "2").replace(/<[^>]*>/g, "text");
    expect(parsePlan(block).tries.map((t) => t.map)).toEqual([123456, 123456]);
  });

  it("show the prediction request the app really reads", () => {
    const from = PROMPT_SESSION.indexOf(`{"${PREDICTION_REQUEST_MARK}"`);
    const block = PROMPT_SESSION.slice(from, PROMPT_SESSION.indexOf("]}", from) + 2).replace(/<beatmap_id>/, "123456").replace(/<[^>]*>/g, "HD");
    expect(parsePredictionRequest(block)).toEqual([{ map: 123456, mods: "HD" }]);
  });

  it("name the Claude link folder as the app makes it", () => {
    const rust = file("app/src-tauri/claude-link/src/lib.rs");
    const name = (what: string) => new RegExp(`pub const ${what}: &str = "([^"]+)"`).exec(rust)![1];
    for (const prompt of [PROMPT_APP, PROMPT_SESSION]) expect(prompt, FIX).toContain(`%APPDATA%\\app.oops.desktop\\${name("FOLDER")}`);
    for (const inside of ["TO_APP", "FROM_APP"]) expect(PROMPT_SESSION, FIX).toContain(`"${name(inside)}"`);
    expect(PROMPT_APP, FIX).toContain(name("SETTING"));
  });

  it("say nothing about a particular player", () => {
    for (const word of ["iyc", "4049894"]) expect((PROMPT_APP + PROMPT_SESSION).toLowerCase()).not.toContain(word);
    // no path into somebody's own user folder: the prompts name the data folder by %APPDATA% only
    expect(PROMPT_APP + PROMPT_SESSION).not.toMatch(/[A-Za-z]:\\Users\\/i);
  });
});
