import { describe, expect, it } from "vitest";
import { DISCORD, beatmapPage } from "../src/data/links";

describe("links", () => {
  it("links a map only when it has a real osu! website id", () => {
    expect(beatmapPage(129891)).toBe("https://osu.ppy.sh/b/129891");
    for (const id of [null, 0, -1, 1.5, NaN]) expect(beatmapPage(id)).toBeNull();
  });
  it("keeps the Discord address the app is allowed to open", () => {
    expect(DISCORD).toBe("https://discord.gg/STrZucbvQg"); // must match src-tauri/links
  });
});
