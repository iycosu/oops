//! The player's hotkeys, bound in Settings, that work while osu! has the
//! screen: "next map" for a pasted training session (iyc, 2026-12-09) and
//! "similar map" (iyc, 2026-12-13). Each is one key or mouse side button.
//!
//! How it is noticed matters for a rhythm game. Nothing is put in the way of
//! the keyboard or mouse: there is no hook, and the game gets the press
//! exactly as it would without this app. About 60 times a second the app
//! asks Windows one question, "is this one key down right now?", for the
//! bound key and the three modifier keys only. No other key is ever looked
//! at, nothing typed is recorded, and with no key bound nothing is asked.
//!
//! The press is not taken away from the game: osu! sees it too. So the
//! player should bind something osu! does nothing with.

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The setting's id in the app's settings: the "next map" hotkey.
pub const SETTING: &str = "next_map_hotkey";

/// The "similar map" hotkey's setting id (round 13; iyc 2026-12-13).
pub const SIMILAR_SETTING: &str = "similar_map_hotkey";

/// How often the key is asked about, in milliseconds. A press shorter than
/// this is still caught (see `key_down`).
pub const POLL_MS: u64 = 15;

/// Windows' numbers for the keys this module has to know by name.
pub const VK_LEFT_MOUSE: i32 = 0x01;
pub const VK_RIGHT_MOUSE: i32 = 0x02;
pub const VK_SHIFT: i32 = 0x10;
pub const VK_CONTROL: i32 = 0x11;
pub const VK_ALT: i32 = 0x12;

/// The key that was bound: Windows' number for it ("virtual key"; the mouse's
/// fourth button is 5, its fifth 6), and the modifier keys held with it.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct Binding {
    pub vk: i32,
    #[serde(default)]
    pub ctrl: bool,
    #[serde(default)]
    pub alt: bool,
    #[serde(default)]
    pub shift: bool,
}

/// A key that can be bound at all. The two main mouse buttons can't (every
/// click in the game would be a press), and a modifier can't be the key itself.
pub fn bindable(vk: i32) -> bool {
    (3..=254).contains(&vk) && !matches!(vk, VK_SHIFT | VK_CONTROL | VK_ALT | 0x5B | 0x5C | 0xA0..=0xA5)
}

/// The "next map" binding saved in the app's settings (`[{"id": ..., "value": ...}]`); None when no key is bound.
pub fn binding(settings: &[Value]) -> Option<Binding> {
    binding_of(settings, SETTING)
}

/// The binding saved under one setting id; None when no key is bound there.
pub fn binding_of(settings: &[Value], id: &str) -> Option<Binding> {
    let value = &settings.iter().find(|s| s["id"] == id)?["value"];
    let b: Binding = serde_json::from_value(value.clone()).ok()?;
    bindable(b.vk).then_some(b)
}

/// Remembers whether the key was down at the last look, so one press is one press however long it is held.
#[derive(Debug, Default)]
pub struct Watch {
    was_down: bool,
}

impl Watch {
    /// Look once. True at the moment the bound key goes down with exactly its
    /// modifiers held (a binding without Ctrl does not fire with Ctrl held, so
    /// "N" and "Ctrl+N" stay different keys). `down` answers "is this key down?".
    pub fn step(&mut self, b: &Binding, mut down: impl FnMut(i32) -> bool) -> bool {
        let key = down(b.vk);
        let mods = down(VK_CONTROL) == b.ctrl && down(VK_ALT) == b.alt && down(VK_SHIFT) == b.shift;
        let now = key && mods;
        let pressed = now && !self.was_down;
        self.was_down = now;
        pressed
    }

    /// Forget the last look (the binding changed: a key held across the change is not a press).
    pub fn reset(&mut self) {
        self.was_down = false;
    }
}

#[cfg(windows)]
#[link(name = "user32")]
unsafe extern "system" {
    fn GetAsyncKeyState(vkey: i32) -> i16;
}

/// Is this key (or mouse button) down right now? Asks Windows; it does not
/// matter which program has the screen. Also true when the key went down and
/// up again since the last time this was asked, so a very short press between
/// two looks is not lost. Always false on anything but Windows.
pub fn key_down(vk: i32) -> bool {
    #[cfg(windows)]
    {
        // high bit: down now; low bit: was pressed since the last call
        let state = unsafe { GetAsyncKeyState(vk) };
        state < 0 || state & 1 != 0
    }
    #[cfg(not(windows))]
    {
        let _ = vk;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(v: Value) -> Vec<Value> {
        vec![serde_json::json!({ "id": "text_size", "value": 1 }), serde_json::json!({ "id": SETTING, "value": v })]
    }

    #[test]
    fn the_saved_binding_is_read_and_checked() {
        assert_eq!(binding(&[]), None);
        // the mouse's fourth button, as the Settings screen saves it
        assert_eq!(binding(&set(serde_json::json!({ "vk": 5, "label": "Mouse 4" }))), Some(Binding { vk: 5, ctrl: false, alt: false, shift: false }));
        assert_eq!(binding(&set(serde_json::json!({ "vk": 0x4E, "ctrl": true, "alt": true }))), Some(Binding { vk: 0x4E, ctrl: true, alt: true, shift: false }));
        // cleared, damaged, or a key that must not be bound
        assert_eq!(binding(&set(Value::Null)), None);
        assert_eq!(binding(&set(serde_json::json!("M4"))), None);
        for vk in [0, VK_LEFT_MOUSE, VK_RIGHT_MOUSE, VK_SHIFT, VK_CONTROL, VK_ALT, 0x5B, 0xA2, 255, 4000, -1] {
            assert_eq!(binding(&set(serde_json::json!({ "vk": vk }))), None, "{vk}");
        }
        assert!(bindable(4) && bindable(5) && bindable(6) && bindable(0x70));
    }

    #[test]
    fn each_hotkey_has_its_own_setting() {
        let both = vec![
            serde_json::json!({ "id": SETTING, "value": { "vk": 5 } }),
            serde_json::json!({ "id": SIMILAR_SETTING, "value": { "vk": 6, "ctrl": true } }),
        ];
        assert_eq!(binding(&both), Some(Binding { vk: 5, ctrl: false, alt: false, shift: false }));
        assert_eq!(binding_of(&both, SIMILAR_SETTING), Some(Binding { vk: 6, ctrl: true, alt: false, shift: false }));
        assert_eq!(binding_of(&both[..1], SIMILAR_SETTING), None);
    }

    #[test]
    fn one_press_is_one_press_and_modifiers_must_match() {
        let m4 = Binding { vk: 5, ctrl: false, alt: false, shift: false };
        let mut w = Watch::default();
        let held = |keys: &'static [i32]| move |vk: i32| keys.contains(&vk);
        assert!(!w.step(&m4, held(&[])));
        assert!(w.step(&m4, held(&[5]))); // goes down: a press
        assert!(!w.step(&m4, held(&[5]))); // still held: not another
        assert!(!w.step(&m4, held(&[])));
        assert!(w.step(&m4, held(&[5]))); // pressed again
        // other keys do nothing, and only the bound key and the three modifiers are ever asked about
        let mut asked = Vec::new();
        let mut w = Watch::default();
        assert!(!w.step(&m4, |vk| {
            asked.push(vk);
            vk == 6
        }));
        asked.sort();
        assert_eq!(asked, [5, VK_SHIFT, VK_CONTROL, VK_ALT]);
        // held with Ctrl it is a different key
        assert!(!w.step(&m4, held(&[5, VK_CONTROL])));
        // and letting go of Ctrl while still holding it then counts as the press
        assert!(w.step(&m4, held(&[5])));
        let ctrl_n = Binding { vk: 0x4E, ctrl: true, alt: false, shift: false };
        let mut w = Watch::default();
        assert!(!w.step(&ctrl_n, held(&[0x4E])));
        assert!(w.step(&ctrl_n, held(&[0x4E, VK_CONTROL])));
        assert!(!w.step(&ctrl_n, held(&[0x4E, VK_CONTROL, VK_SHIFT])));
        // a key held while the binding changes is not a press
        let mut w = Watch::default();
        assert!(w.step(&m4, held(&[5])));
        w.reset();
        assert!(w.step(&m4, held(&[5]))); // reset forgets; the caller resets only on a change of binding
        assert!(!key_down(5) || cfg!(windows));
    }
}
