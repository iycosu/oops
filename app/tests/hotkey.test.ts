import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { nextMap } from "../src/data/autonext";
import { HOTKEY_SETTING, buttonOf, hotkeyFrom, keyOf, readHotkey } from "../src/data/hotkey";

const none = { ctrlKey: false, altKey: false, shiftKey: false };

describe("the next map hotkey", () => {
  it("can be a key or a mouse side button, never the two main mouse buttons", () => {
    expect(hotkeyFrom({ button: 3, ...none })).toEqual({ vk: 5, ctrl: false, alt: false, shift: false, label: "Mouse 4" });
    expect(hotkeyFrom({ button: 4, ...none })?.vk).toBe(6);
    expect(hotkeyFrom({ button: 1, ...none })?.label).toBe("Middle mouse button");
    expect(hotkeyFrom({ button: 0, ...none })).toBeNull();
    expect(hotkeyFrom({ button: 2, ...none })).toBeNull();
    expect(hotkeyFrom({ code: "KeyN", ctrlKey: true, altKey: true, shiftKey: false })).toEqual({ vk: 0x4e, ctrl: true, alt: true, shift: false, label: "Ctrl + Alt + N" });
    expect([keyOf("F1"), keyOf("F24"), keyOf("Digit0"), keyOf("Numpad9"), keyOf("Backquote")]).toEqual([[0x70, "F1"], [0x87, "F24"], [0x30, "0"], [0x69, "Numpad 9"], [0xc0, "`"]]);
    // keys that must not be bound: a modifier alone, Escape (cancels), Enter, F25
    for (const code of ["ControlLeft", "ShiftRight", "Escape", "Enter", "F25", "F0", "MetaLeft", ""]) expect(keyOf(code), code).toBeNull();
    expect(buttonOf(5)).toBeNull();
  });

  it("is read back from the settings, and anything damaged means no key", () => {
    expect(readHotkey({ vk: 5, label: "Mouse 4" })).toEqual({ vk: 5, ctrl: false, alt: false, shift: false, label: "Mouse 4" });
    expect(readHotkey({ vk: 0x4e, ctrl: true })?.label).toBe("key 78");
    for (const bad of [null, undefined, "M4", { vk: 1 }, { vk: 2 }, { vk: 255 }, { vk: 5.5 }, { label: "x" }]) expect(readHotkey(bad)).toBeNull();
  });

  it("is saved under the name the desktop side reads, and every key it can name is one the desktop side accepts", () => {
    const rust = readFileSync(new URL("../src-tauri/hotkey/src/lib.rs", import.meta.url), "utf8");
    expect(rust).toContain(`pub const SETTING: &str = "${HOTKEY_SETTING}";`);
    // the desktop side refuses 1, 2, the modifiers and the Windows keys; nothing the screen can produce is one of those
    const refused = new Set([1, 2, 0x10, 0x11, 0x12, 0x5b, 0x5c, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5]);
    const codes = ["Space", "Tab", "Insert", "Delete", "Home", "End", "PageUp", "PageDown", "ArrowLeft", "Pause", "ScrollLock", "NumpadAdd", "Slash", ...Array.from({ length: 26 }, (_, i) => `Key${String.fromCharCode(65 + i)}`), ...Array.from({ length: 24 }, (_, i) => `F${i + 1}`)];
    for (const code of codes) {
      const key = keyOf(code);
      expect(key, code).not.toBeNull();
      expect(refused.has(key![0]) || key![0] < 3 || key![0] > 254, code).toBe(false);
    }
  });

  it("goes to the next map: the tries left on the current map are ticked, the next map is opened", () => {
    const tries = [{ map: 1 }, { map: 1 }, { map: 2 }, { map: 2 }, { map: 3 }];
    // on the first map with both tries to do: both ticked, the next map opened
    expect(nextMap(tries, [false, false, false, false, false])).toEqual({ tick: [0, 1], open: 2 });
    // one try of the map already played: the other is ticked
    expect(nextMap(tries, [true, false, false, false, false])).toEqual({ tick: [1], open: 2 });
    // the last map: ticked, nothing left to open
    expect(nextMap(tries, [true, true, true, true, false])).toEqual({ tick: [4], open: null });
    // everything done: nothing happens
    expect(nextMap(tries, [true, true, true, true, true])).toEqual({ tick: [], open: null });
    // a map that comes back later in the session is not ticked ahead of time
    expect(nextMap([{ map: 1 }, { map: 2 }, { map: 1 }], [false, false, false])).toEqual({ tick: [0], open: 1 });
    // a try skipped earlier is where the player is taken next
    expect(nextMap(tries, [false, true, true, false, false])).toEqual({ tick: [0], open: 3 });
  });
});
