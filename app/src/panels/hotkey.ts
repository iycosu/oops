// Settings: binding a hotkey ("next map", "similar map"). One piece, like the other choosers.

import { HOTKEY_SETTING, Hotkey, SIMILAR_HOTKEY_SETTING, hotkeyFrom, loadHotkey, sameKey, saveHotkey } from "../data/hotkey";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

/** What the player is told about the key. */
export const HOTKEY_NOTES = [
  "Press it inside osu! to go to the next map of your pasted training session: the tries left on the current map are ticked off and the next map is opened, between plays only.",
  "osu! gets the press too, so pick a key or mouse button osu! does nothing with. The left and right mouse buttons can't be used.",
  "oO!ps only ever checks whether this one key is down. It does not sit between your keyboard or mouse and the game, so it adds no input delay.",
];

/** What the player is told about the similar map key (iyc 2026-12-13). */
export const SIMILAR_NOTES = [
  "Press it inside osu! to go to the map in your library most like the one you last started: the same make-up and about the same levels. It is sent between plays only.",
  "osu! gets the press too, so pick a key or mouse button osu! does nothing with, and not the Next map key.",
];

const OTHER: Record<string, [string, string]> = { [HOTKEY_SETTING]: [SIMILAR_HOTKEY_SETTING, "Similar map"], [SIMILAR_HOTKEY_SETTING]: [HOTKEY_SETTING, "Next map"] };

export function hotkeyChooser(setting = HOTKEY_SETTING, noteLines = HOTKEY_NOTES): HTMLElement {
  const box = el("div", "set-hotkey");
  const now = el("p", "set-hotkey-now");
  const set = el("button", "set-button", "Set key");
  const clear = el("button", "set-button", "Clear");
  set.type = clear.type = "button";
  const row = el("div", "set-hotkey-row");
  row.append(now, set, clear);
  const status = el("p", "hint");
  status.setAttribute("role", "status");
  const notes = el("ul", "src-notes");
  notes.append(...noteLines.map((t) => el("li", "", t)));
  // the key is read through Windows; elsewhere the desktop side never sees it, so say so and do not offer a dead setting as live
  if (!/Windows/i.test(navigator.userAgent)) notes.prepend(el("li", "", "The hotkey only works on Windows for now. On Linux it can be set here but does nothing yet."));
  box.append(row, status, notes);

  let bound: Hotkey | null = null;
  let listening = false;
  const paint = () => {
    now.textContent = listening ? "Press a key or a mouse side button… (Esc to cancel)" : bound ? bound.label : "No key set";
    set.textContent = bound ? "Change key" : "Set key";
    clear.hidden = !bound || listening;
    set.disabled = listening;
  };
  const stop = () => {
    listening = false;
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("mousedown", onMouse, true);
    paint();
  };
  const take = async (h: Hotkey | null) => {
    if (!h) {
      status.textContent = "That key can't be used. Try another.";
      return; // keep listening
    }
    // one key can't be both hotkeys: the press would do both things at once
    const [otherId, otherName] = OTHER[setting] ?? ["", ""];
    if (otherId && sameKey(h, await loadHotkey(otherId).catch(() => null))) {
      status.textContent = `${h.label} is already the ${otherName} key. Try another.`;
      return; // keep listening
    }
    stop();
    try {
      await saveHotkey(h, setting);
      bound = h;
      status.textContent = `Set to ${h.label}.`;
    } catch (err) {
      status.textContent = `That could not be saved: ${err}`;
    }
    paint();
  };
  function onKey(e: KeyboardEvent) {
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") {
      status.textContent = "";
      return stop();
    }
    if (["ControlLeft", "ControlRight", "AltLeft", "AltRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"].includes(e.code)) return; // a modifier on its way to a key
    void take(hotkeyFrom({ code: e.code, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey }));
  }
  function onMouse(e: MouseEvent) {
    if (e.button === 0 || e.button === 2) return; // an ordinary click somewhere else: not a key to bind
    e.preventDefault();
    e.stopPropagation();
    void take(hotkeyFrom({ button: e.button, ctrlKey: e.ctrlKey, altKey: e.altKey, shiftKey: e.shiftKey }));
  }
  set.addEventListener("click", () => {
    listening = true;
    status.textContent = "";
    // after this click is over, so the click itself is not taken for the key
    setTimeout(() => {
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("mousedown", onMouse, true);
    }, 0);
    paint();
  });
  clear.addEventListener("click", async () => {
    try {
      await saveHotkey(null, setting);
      bound = null;
      status.textContent = "No key is watched now.";
    } catch (err) {
      status.textContent = `That could not be saved: ${err}`;
    }
    paint();
  });
  paint();
  void loadHotkey(setting)
    .then((h) => {
      bound = h;
      paint();
    })
    .catch(() => {});
  return box;
}
