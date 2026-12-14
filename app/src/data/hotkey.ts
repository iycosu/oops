// The hotkeys: "next map" (iyc, 2026-12-09) and "similar map" (iyc,
// 2026-12-13). Each is one key or mouse side button the player binds in
// Settings, which works while osu! has the screen.
//
// The desktop side notices the press (src-tauri/hotkey): it asks Windows
// whether that one key is down, a few dozen times a second. Nothing is put
// in the way of the keyboard or mouse, no other key is looked at, and the
// game gets the press as well, so the player should bind something osu!
// does nothing with.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { getSetting, setSetting } from "./settings";

/** The setting's id. The desktop side reads the same one (`SETTING` in the hotkey crate). */
export const HOTKEY_SETTING = "next_map_hotkey";

/** The "similar map" hotkey's setting id (`SIMILAR_SETTING` in the hotkey crate). */
export const SIMILAR_HOTKEY_SETTING = "similar_map_hotkey";

/** The event the desktop side sends for each hotkey's press. */
const EVENTS: Record<string, string> = { [HOTKEY_SETTING]: "oops:hotkey-next", [SIMILAR_HOTKEY_SETTING]: "oops:hotkey-similar" };

/** A bound key: Windows' number for it, the modifiers held with it, and its name for the screen. */
export interface Hotkey {
  vk: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  label: string;
}

/** Keys with a name of their own: what the browser calls the key -> [Windows' number, the name shown]. */
const NAMED: Record<string, [number, string]> = {
  Space: [0x20, "Space"],
  Tab: [0x09, "Tab"],
  Backquote: [0xc0, "`"],
  Minus: [0xbd, "-"],
  Equal: [0xbb, "="],
  BracketLeft: [0xdb, "["],
  BracketRight: [0xdd, "]"],
  Backslash: [0xdc, "\\"],
  Semicolon: [0xba, ";"],
  Quote: [0xde, "'"],
  Comma: [0xbc, ","],
  Period: [0xbe, "."],
  Slash: [0xbf, "/"],
  Insert: [0x2d, "Insert"],
  Delete: [0x2e, "Delete"],
  Home: [0x24, "Home"],
  End: [0x23, "End"],
  PageUp: [0x21, "Page Up"],
  PageDown: [0x22, "Page Down"],
  ArrowLeft: [0x25, "Left"],
  ArrowUp: [0x26, "Up"],
  ArrowRight: [0x27, "Right"],
  ArrowDown: [0x28, "Down"],
  Pause: [0x13, "Pause"],
  ScrollLock: [0x91, "Scroll Lock"],
  NumpadMultiply: [0x6a, "Numpad *"],
  NumpadAdd: [0x6b, "Numpad +"],
  NumpadSubtract: [0x6d, "Numpad -"],
  NumpadDecimal: [0x6e, "Numpad ."],
  NumpadDivide: [0x6f, "Numpad /"],
};

/** The key of a key press, as [Windows' number, name]; null for a key that can't be bound (a modifier alone, Escape, Enter...). */
export function keyOf(code: string): [number, string] | null {
  let m = /^Key([A-Z])$/.exec(code);
  if (m) return [m[1].charCodeAt(0), m[1]];
  m = /^Digit([0-9])$/.exec(code);
  if (m) return [0x30 + Number(m[1]), m[1]];
  m = /^Numpad([0-9])$/.exec(code);
  if (m) return [0x60 + Number(m[1]), `Numpad ${m[1]}`];
  m = /^F([0-9]{1,2})$/.exec(code);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 24) return [0x6f + Number(m[1]), `F${m[1]}`];
  return NAMED[code] ?? null;
}

/**
 * The button of a mouse press, as [Windows' number, name]. Only the middle button and the two side buttons:
 * the left and right buttons can't be bound, every click in the game would be a press.
 */
export function buttonOf(button: number): [number, string] | null {
  if (button === 1) return [0x04, "Middle mouse button"];
  if (button === 3) return [0x05, "Mouse 4"];
  if (button === 4) return [0x06, "Mouse 5"];
  return null;
}

/** A binding from a key press or a mouse press in the app's window; null when that key can't be bound. */
export function hotkeyFrom(e: { code?: string; button?: number; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): Hotkey | null {
  const key = e.code !== undefined ? keyOf(e.code) : e.button !== undefined ? buttonOf(e.button) : null;
  if (!key) return null;
  const mods = [e.ctrlKey ? "Ctrl" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : ""].filter(Boolean);
  return { vk: key[0], ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, label: [...mods, key[1]].join(" + ") };
}

export function readHotkey(saved: unknown): Hotkey | null {
  const h = saved as Partial<Hotkey> | null;
  if (!h || typeof h.vk !== "number" || !Number.isInteger(h.vk) || h.vk < 3 || h.vk > 254) return null;
  return { vk: h.vk, ctrl: Boolean(h.ctrl), alt: Boolean(h.alt), shift: Boolean(h.shift), label: typeof h.label === "string" && h.label ? h.label : `key ${h.vk}` };
}

export async function loadHotkey(setting = HOTKEY_SETTING): Promise<Hotkey | null> {
  return readHotkey(await getSetting<unknown>(setting, null));
}

/** The same key with the same modifiers. */
export const sameKey = (a: Hotkey | null, b: Hotkey | null) => !!a && !!b && a.vk === b.vk && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift;

/** Save the binding (null clears it) and have the desktop side start watching the new key. */
export async function saveHotkey(hotkey: Hotkey | null, setting = HOTKEY_SETTING): Promise<void> {
  await setSetting(setting, hotkey);
  if (isTauri()) await invoke("hotkey_reload");
  document.dispatchEvent(new CustomEvent("oops:hotkey-changed"));
}

/** Call `pressed` each time the bound key is pressed, wherever the player is (also inside osu!). */
export async function onHotkey(pressed: () => void, setting = HOTKEY_SETTING): Promise<void> {
  if (!isTauri()) return; // outside the desktop app nothing watches the key
  const { listen } = await import("@tauri-apps/api/event");
  await listen(EVENTS[setting] ?? "oops:hotkey-next", () => pressed());
}
