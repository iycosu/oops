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

/** The saved theme (the record in settings.json). */
export async function loadTheme(): Promise<ThemeId> {
  const saved = await getSetting<unknown>("theme", DEFAULT_THEME);
  return isTheme(saved) ? saved : DEFAULT_THEME;
}

export async function saveTheme(theme: ThemeId): Promise<void> {
  showTheme(theme);
  await setSetting("theme", theme);
}
