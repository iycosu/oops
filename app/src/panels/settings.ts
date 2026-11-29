// The settings panel. For now: the theme.

import { THEMES, ThemeId, loadTheme, saveTheme, showTheme } from "../data/settings";
import { DISCORD, openLink } from "../data/links";
import { currentPlayer, openPlayerPicker, playerLabel } from "./player";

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

  // Player
  const playerBox = document.createElement("section");
  playerBox.className = "ci-sub";
  const playerHead = document.createElement("h2");
  playerHead.textContent = "Player";
  const playerNow = document.createElement("p");
  playerNow.className = "set-player";
  const playerNote = document.createElement("p");
  playerNote.className = "hint";
  playerNote.textContent = "All data in oO!ps comes only from this player.";
  const change = document.createElement("button");
  change.type = "button";
  change.className = "set-button";
  change.textContent = "Change player";
  change.addEventListener("click", () => openPlayerPicker(true));
  const showPlayer = () => {
    const p = currentPlayer();
    playerNow.textContent = p ? playerLabel(p) : "No player chosen yet.";
    change.textContent = p ? "Change player" : "Choose player";
  };
  document.addEventListener("oops:player-changed", showPlayer);
  showPlayer();
  playerBox.append(playerHead, playerNow, playerNote, change);

  // Community
  const talkBox = document.createElement("section");
  talkBox.className = "ci-sub";
  const talkHead = document.createElement("h2");
  talkHead.textContent = "Testers' Discord";
  const talkNote = document.createElement("p");
  talkNote.className = "hint";
  talkNote.textContent = "Questions, problems and new versions are posted in the oO!ps Discord. The button opens it in your browser.";
  const talkStatus = document.createElement("p");
  talkStatus.className = "hint";
  talkStatus.setAttribute("role", "status");
  const talk = document.createElement("button");
  talk.type = "button";
  talk.className = "set-button";
  talk.textContent = "Open the oO!ps Discord";
  talk.addEventListener("click", async () => {
    try {
      await openLink(DISCORD);
      talkStatus.textContent = "";
    } catch (err) {
      talkStatus.textContent = `${err}. The address is ${DISCORD}`;
    }
  });
  talkBox.append(talkHead, talkNote, talk, talkStatus);

  panel.replaceChildren(heading, playerBox, box, talkBox);

  try {
    const saved = await loadTheme();
    showTheme(saved);
    mark(saved);
  } catch (err) {
    mark((document.documentElement.dataset.theme as ThemeId) ?? "purple");
    status.textContent = `Settings could not be loaded: ${err}`;
  }
}
