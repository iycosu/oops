import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALSO_STATUSES_SETTING, STATUS_NAMES, readStatuses, statusName } from "../src/data/statuses";

const file = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("maps that are not ranked", () => {
  it("count only when the player saved a list of statuses", () => {
    expect(readStatuses(null)).toEqual([]);
    expect(readStatuses("loved")).toEqual([]);
    expect(readStatuses(["loved", " graveyard ", "loved", "", 3])).toEqual(["graveyard", "loved"]);
  });

  it("are saved under the name the desktop side reads", () => {
    expect(file("app/src-tauri/core-runner/src/lib.rs")).toContain(`pub const ALSO_STATUSES_SETTING: &str = "${ALSO_STATUSES_SETTING}";`);
  });

  it("have a plain name for every status the model's release lets a player add", () => {
    const releases = "core/release/fit-v15-reduced/boards.json";
    const addable: string[] = JSON.parse(file(releases)).addable_map_statuses;
    expect(addable.length).toBeGreaterThan(1);
    for (const s of addable) expect(STATUS_NAMES[s], s).toBeTruthy();
    expect(statusName("something_new")).toBe("something new");
  });

  it("come with the disclaimer iyc asked for", () => {
    const text = file("app/src/panels/statuses.ts");
    expect(text).toMatch(/ranked and approved maps only/);
    expect(text).toMatch(/not trusted the same/);
    expect(text).toMatch(/never changes which plays are sent for the model's fit/);
  });
});
