import { describe, expect, it } from "vitest";
import { SKILLS_APPROVED, TERMS, searchTerms, skillTerm } from "../src/data/glossary";
import { NO_PP_REASONS, ppText, type Play } from "../src/data/plays";

describe("the glossary", () => {
  it("gives every entry its own id, a name and some text", () => {
    expect(new Set(TERMS.map((t) => t.id)).size).toBe(TERMS.length);
    for (const t of TERMS) {
      expect(t.id).toMatch(/^[a-z][a-z-]*$/);
      expect(t.name.length).toBeGreaterThan(0);
      expect(t.text.join("").length).toBeGreaterThan(40);
    }
  });
  it("says that pp is an estimate and not official", () => {
    const pp = TERMS.find((t) => t.id === "pp")!.text.join(" ");
    expect(pp).toContain("estimate");
    expect(pp).toContain("official");
  });
  it("finds entries by name, other names and text", () => {
    expect(searchTerms("unstable")[0].id).toBe("ur");
    expect(searchTerms("performance points").map((t) => t.id)).toContain("pp");
    expect(searchTerms("").length).toBe(TERMS.length);
    expect(searchTerms("zzzz")).toEqual([]);
  });
  it("has an entry for every word the screens link", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const dir = new URL("../src/panels/", import.meta.url);
    const linked = readdirSync(dir).flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/termLink\("([a-z-]+)"/g)].map((m) => m[1]));
    expect(linked.length).toBeGreaterThan(0);
    for (const id of linked) expect(TERMS.map((t) => t.id)).toContain(id);
  });
});

describe("pp as shown", () => {
  const play = (pp: number | null, pp_why: string | null) => ({ pp, pp_why }) as Play;
  it("is a whole number, a dash when the play has none, and empty while waiting", () => {
    expect(ppText(play(287.49, null))).toBe("287");
    expect(ppText(play(287.5, null))).toBe("288");
    expect(ppText(play(null, "failed"))).toBe("—");
    expect(ppText(play(null, null))).toBe("");
  });
  it("has words for every reason the app stores", () => {
    for (const why of ["failed", "mod", "map", "map_gone", "score"]) expect(NO_PP_REASONS[why]).toBeTruthy();
  });
});

describe("the skill entries", () => {
  const file = async (path: string) => (await import("node:fs")).readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const AGAIN =
    "The skill entries in app/src/data/glossary.ts say what each skill measures, and iyc approved them for the core and release in SKILLS_APPROVED. Redraft them from the new release, show iyc the drafts, and only after iyc approves, update the entries and SKILLS_APPROVED.";

  it("were approved by iyc for the core's current version", async () => {
    const now = /CORE_VERSION = '([^']+)'/.exec(await file("core/oops.py"))?.[1];
    expect(SKILLS_APPROVED.core_version, `The core is now ${now}. ${AGAIN}`).toBe(now);
  });

  it("were approved by iyc for the model release the core uses", async () => {
    const { readdirSync } = await import("node:fs");
    const releases = readdirSync(new URL("../../core/release/", import.meta.url), { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
    expect(releases, `The release is now ${releases.join(", ")}. ${AGAIN}`).toEqual([SKILLS_APPROVED.release]);
  });

  it("cover every board, and each opens from Top plays", async () => {
    const boards = /Boards \(ids\): (.+)\./.exec(await file("core/FIELDS.md"))?.[1].replace(/`/g, "").split(", ") ?? [];
    expect(boards.length).toBeGreaterThanOrEqual(9);
    const ids = TERMS.map((t) => t.id);
    for (const board of boards) expect(ids, `The board "${board}" has no skill entry. ${AGAIN}`).toContain(skillTerm(board));
  });
});
