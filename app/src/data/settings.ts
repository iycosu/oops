// The app's settings, saved on this PC in `settings.json` in the app's data folder.
//
// The file is the record. The theme is also remembered in the window's own
// storage, only so it can be applied the instant the window opens.

import { invoke, isTauri } from "@tauri-apps/api/core";

export const THEMES = [
  { id: "purple", label: "Purple", note: "The standard look." },
  { id: "day", label: "Day", note: "Light, for a bright room." },
  { id: "night", label: "Night", note: "Dark and neutral." },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];
export const DEFAULT_THEME: ThemeId = "purple";

interface Setting {
  id: string;
  value: unknown;
}

const BROWSER_KEY = "oops.settings";
const THEME_HINT = "oops.theme";

async function loadAll(): Promise<Setting[]> {
  if (isTauri()) return invoke<Setting[]>("settings_load");
  return JSON.parse(localStorage.getItem(BROWSER_KEY) ?? "[]");
}

export async function getSetting<T>(id: string, fallback: T): Promise<T> {
  const found = (await loadAll()).find((s) => s.id === id);
  return found === undefined ? fallback : (found.value as T);
}

export async function setSetting(id: string, value: unknown): Promise<void> {
  if (isTauri()) {
    await invoke("settings_save", { setting: { id, value } });
    return;
  }
  const all = await loadAll();
  const i = all.findIndex((s) => s.id === id);
  if (i >= 0) all[i] = { id, value };
  else all.push({ id, value });
  localStorage.setItem(BROWSER_KEY, JSON.stringify(all));
}

function isTheme(value: unknown): value is ThemeId {
  return THEMES.some((t) => t.id === value);
}

export function showTheme(theme: ThemeId) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_HINT, theme);
  } catch {
    // The hint is a convenience; the saved setting still applies a moment later.
  }
}

/** Apply the theme the window remembers, straight away. */
export function applyRememberedTheme() {
  let hint: string | null = null;
  try {
    hint = localStorage.getItem(THEME_HINT);
  } catch {
    hint = null;
  }
  document.documentElement.dataset.theme = isTheme(hint) ? hint : DEFAULT_THEME;
}

// ---- text size ---------------------------------------------------------------

/** Text sizes, as a percentage of the standard size. Ctrl + and Ctrl - step through them. */
export const TEXT_SIZES = [80, 90, 100, 110, 125, 140, 160, 180] as const;
export const DEFAULT_TEXT_SIZE = 100;
const TEXT_HINT = "oops.textSize";

/** The allowed size closest to `value`. */
export function nearestTextSize(value: unknown): number {
  const n = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_TEXT_SIZE;
  return TEXT_SIZES.reduce((best, s) => (Math.abs(s - n) < Math.abs(best - n) ? s : best), DEFAULT_TEXT_SIZE);
}

/** One size bigger (+1) or smaller (-1), stopping at the ends. */
export function stepTextSize(current: number, direction: 1 | -1): number {
  const i = TEXT_SIZES.indexOf(nearestTextSize(current) as (typeof TEXT_SIZES)[number]);
  return TEXT_SIZES[Math.min(TEXT_SIZES.length - 1, Math.max(0, i + direction))];
}

export function currentTextSize(): number {
  return nearestTextSize(Number(document.documentElement.dataset.textSize ?? DEFAULT_TEXT_SIZE));
}

/** Show everything at this size. The whole window scales, so layouts keep their proportions. */
export function showTextSize(size: number) {
  const s = nearestTextSize(size);
  document.documentElement.dataset.textSize = String(s);
  document.documentElement.style.setProperty("zoom", String(s / 100));
  try {
    localStorage.setItem(TEXT_HINT, String(s));
  } catch {
    // only a convenience, as with the theme
  }
  document.dispatchEvent(new CustomEvent("oops:text-size", { detail: s }));
}

export function applyRememberedTextSize() {
  let hint: string | null = null;
  try {
    hint = localStorage.getItem(TEXT_HINT);
  } catch {
    hint = null;
  }
  showTextSize(hint === null ? DEFAULT_TEXT_SIZE : Number(hint));
}

export async function loadTextSize(): Promise<number> {
  return nearestTextSize(await getSetting<unknown>("text_size", DEFAULT_TEXT_SIZE));
}

export async function saveTextSize(size: number): Promise<void> {
  showTextSize(size);
  await setSetting("text_size", nearestTextSize(size));
}

/** The saved theme (the record in settings.json). */
export async function loadTheme(): Promise<ThemeId> {
  const saved = await getSetting<unknown>("theme", DEFAULT_THEME);
  return isTheme(saved) ? saved : DEFAULT_THEME;
}

export async function saveTheme(theme: ThemeId): Promise<void> {
  showTheme(theme);
  await setSetting("theme", theme);
}
