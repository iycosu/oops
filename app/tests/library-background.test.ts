import { expect, test } from "vitest";
import { libraryBackground, libraryBackgroundLine } from "../src/features/library-background";

test("the line says how far it is, and that nothing runs while the box is not ticked", () => {
  const mods = ["", "HR", "DT", "HT", "EZ", "EZDT", "EZHT", "HD", "HDHR", "HDDT", "EZHD", "EZHDDT"];
  expect(libraryBackgroundLine({ mods, on: true, remaining: 7410, total: 9600 })).toBe("2,190 of 9,600 ratings done, counting all 12 mod combinations.");
  expect(libraryBackgroundLine({ mods, on: false, remaining: 7410, total: 9600 })).toMatch(/Not running/);
  expect(libraryBackgroundLine({ mods, on: true, remaining: 0, total: 9600 })).toMatch(/^Every map is rated/);
  expect(libraryBackgroundLine({ mods, on: true, remaining: 0, total: 0 })).toBeNull();
});

test("it is off until ticked, and Hidden comes last", async () => {
  const store = new Map<string, string>();
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) } });
  const s = await libraryBackground();
  expect(s.on).toBe(false);
  expect(s.mods).toEqual(["", "HR", "DT", "HT", "EZ", "EZDT", "EZHT", "HD", "HDHR", "HDDT", "EZHD", "EZHDDT"]);
});
