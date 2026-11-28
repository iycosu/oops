// The settings panel. For now: the theme.

import { THEMES, ThemeId, loadTheme, saveTheme, showTheme } from "../data/settings";

export async function initSettings(panel: HTMLElement) {
  const status = document.createElement("p");
  status.className = "hint";
  status.setAttribute("role", "status");

  const choices = document.createElement("div");
  choices.className = "theme-choices";
  choices.setAttribute("role", "radiogroup");
  choices.setAttribute("aria-label", "Theme");

  const buttons = new Map<ThemeId, HTMLButtonElement>();
  const mark = (current: ThemeId) => {
    buttons.forEach((b, id) => b.setAttribute("aria-checked", String(id === current)));
  };

  for (const theme of THEMES) {
    const swatch = document.createElement("span");
    swatch.className = "theme-swatch";
    swatch.dataset.theme = theme.id; // drawn in that theme's own colours
    swatch.append(document.createElement("i"), document.createElement("i"));

    const name = document.createElement("strong");
    name.textContent = theme.label;
    const note = document.createElement("span");
    note.className = "theme-note";
    note.textContent = theme.note;

    const b = document.createElement("button");
    b.type = "button";
    b.className = "theme-choice";
    b.setAttribute("role", "radio");
    b.append(swatch, name, note);
    b.addEventListener("click", async () => {
      mark(theme.id);
      try {
        await saveTheme(theme.id);
        status.textContent = "";
      } catch (err) {
        status.textContent = `The theme is showing but could not be saved: ${err}`;
      }
    });
    buttons.set(theme.id, b);
    choices.append(b);
  }

  const heading = document.createElement("h1");
  heading.textContent = "Settings";
  const box = document.createElement("section");
  box.className = "ci-sub";
  const label = document.createElement("h2");
  label.textContent = "Theme";
  box.append(label, choices, status);
  panel.replaceChildren(heading, box);

  try {
    const saved = await loadTheme();
    showTheme(saved);
    mark(saved);
  } catch (err) {
    mark((document.documentElement.dataset.theme as ThemeId) ?? "purple");
    status.textContent = `Settings could not be loaded: ${err}`;
  }
}
