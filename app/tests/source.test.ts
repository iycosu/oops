import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { SOURCE_SETTING, readSource, sameName } from "../src/data/source";

describe("where plays are read from", () => {
  it("is osu!lazer unless an osu!stable folder was saved", () => {
    expect(readSource(null)).toEqual({ kind: "lazer" });
    expect(readSource(undefined)).toEqual({ kind: "lazer" });
    expect(readSource("stable")).toEqual({ kind: "lazer" });
    expect(readSource({ kind: "stable" })).toEqual({ kind: "lazer" });
    expect(readSource({ kind: "stable", folder: "   " })).toEqual({ kind: "lazer" });
    expect(readSource({ kind: "lazer", folder: "C:\\osu!" })).toEqual({ kind: "lazer" });
    expect(readSource({ kind: "stable", folder: " D:\\Games\\osu! " })).toEqual({ kind: "stable", folder: "D:\\Games\\osu!" });
  });

  it("can be both: osu!lazer, with an osu!stable folder read as well under the names the player ticked", () => {
    expect(readSource({ kind: "both", folder: " D:\\osu! ", names: ["iyc", " old name ", "", 7] })).toEqual({ kind: "both", folder: "D:\\osu!", names: ["iyc", "old name"] });
    // no names chosen yet is not the same as none ticked: until then the app goes by the osu!lazer name
    expect(readSource({ kind: "both", folder: "D:\\osu!" })).toEqual({ kind: "both", folder: "D:\\osu!", names: null });
    expect(readSource({ kind: "both", folder: "D:\\osu!", names: [] })).toEqual({ kind: "both", folder: "D:\\osu!", names: [] });
    expect(readSource({ kind: "both", folder: " " })).toEqual({ kind: "lazer" });
    expect(sameName(" IYC", "iyc ")).toBe(true);
    expect(sameName("iyc", "i y c")).toBe(false);
    // the desktop side reads the same shape
    const rust = readFileSync(new URL("../src-tauri/stable-reader/src/lib.rs", import.meta.url), "utf8");
    expect(rust).toContain(`value["kind"] != "both"`);
    expect(rust).toContain(`value["names"]`);
  });

  it("is saved under the name the desktop side reads", () => {
    const rust = readFileSync(new URL("../src-tauri/stable-reader/src/lib.rs", import.meta.url), "utf8");
    expect(rust).toContain(`pub const SOURCE_SETTING: &str = "${SOURCE_SETTING}";`);
  });

  it("tells the player what iyc asked to be said about osu!stable", () => {
    // read as text: the chooser itself needs a page to draw on
    const text = readFileSync(new URL("../src/panels/source.ts", import.meta.url), "utf8");
    expect(text).toMatch(/judged by osu!lazer's rules/);
    expect(text).toMatch(/not actively maintained, because osu!stable itself is no longer actively maintained/);
    // and never writes into the game's folder: the screen has no way to ask for that
    expect(text).not.toMatch(/invoke\(/);
  });
});
