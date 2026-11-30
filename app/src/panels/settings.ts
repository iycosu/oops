// The settings panel. For now: the theme.

import {
  DEFAULT_TEXT_SIZE,
  THEMES,
  ThemeId,
  currentTextSize,
  loadTextSize,
  loadTheme,
  saveTextSize,
  saveTheme,
  showTextSize,
  showTheme,
  stepTextSize,
} from "../data/settings";
import { DISCORD, openLink } from "../data/links";
import { checkCore, judgeWorkers, mostJudgeWorkers, saveJudgeWorkers } from "../data/plays";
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

  // Text size
  const sizeBox = document.createElement("section");
  sizeBox.className = "ci-sub";
  const sizeHead = document.createElement("h2");
  sizeHead.textContent = "Text size";
  const sizeRow = document.createElement("div");
  sizeRow.className = "set-size";
  const sizeNow = document.createElement("output");
  sizeNow.className = "set-size-now";
  const sizeStatus = document.createElement("p");
  sizeStatus.className = "hint";
  sizeStatus.setAttribute("role", "status");
  const sizeButton = (text: string, label: string, next: () => number) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "set-button";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", async () => {
      try {
        await saveTextSize(next());
        sizeStatus.textContent = "";
      } catch (err) {
        sizeStatus.textContent = `The size is showing but could not be saved: ${err}`;
      }
    });
    return b;
  };
  const smaller = sizeButton("A−", "Smaller text", () => stepTextSize(currentTextSize(), -1));
  const bigger = sizeButton("A+", "Bigger text", () => stepTextSize(currentTextSize(), 1));
  const standard = sizeButton("Standard size", "Standard text size", () => DEFAULT_TEXT_SIZE);
  const showSize = () => {
    const s = currentTextSize();
    sizeNow.textContent = `${s}%`;
    smaller.disabled = stepTextSize(s, -1) === s;
    bigger.disabled = stepTextSize(s, 1) === s;
    standard.disabled = s === DEFAULT_TEXT_SIZE;
  };
  document.addEventListener("oops:text-size", showSize);
  showSize();
  sizeRow.append(smaller, sizeNow, bigger, standard);
  const sizeNote = document.createElement("p");
  sizeNote.className = "hint";
  sizeNote.textContent = "Also from the keyboard, on any screen: Ctrl + bigger, Ctrl - smaller, Ctrl 0 standard.";
  sizeBox.append(sizeHead, sizeRow, sizeNote, sizeStatus);

  // Judging speed
  const speedBox = document.createElement("section");
  speedBox.className = "ci-sub";
  const speedHead = document.createElement("h2");
  speedHead.textContent = "Judging speed";
  const speedRow = document.createElement("div");
  speedRow.className = "ci-seg";
  speedRow.setAttribute("role", "group");
  speedRow.setAttribute("aria-label", "Processor cores used for judging");
  const most = mostJudgeWorkers();
  const steps = [...new Set([1, 2, 4, 6, 8, 12, 16].filter((n) => n < most).concat(most))];
  const speedButtons = steps.map((n) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = n === 1 ? "1 core" : `${n} cores`;
    b.addEventListener("click", () => {
      saveJudgeWorkers(n);
      speedButtons.forEach((x, i) => x.setAttribute("aria-pressed", String(steps[i] === n)));
    });
    b.setAttribute("aria-pressed", String(n === judgeWorkers()));
    return b;
  });
  speedRow.append(...speedButtons);
  const speedNote = document.createElement("p");
  speedNote.className = "hint";
  speedNote.textContent = "How many processor cores judge your plays at once. More cores finish a full re-judge sooner; the work still runs at the lowest priority, but the PC will run warmer and osu! may stutter if you play meanwhile. A change takes effect within a few seconds, even while judging is running.";
  speedBox.append(speedHead, speedRow, speedNote);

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

  // This install
  const aboutBox = document.createElement("section");
  aboutBox.className = "ci-sub";
  const aboutHead = document.createElement("h2");
  aboutHead.textContent = "This install";
  const coreLine = document.createElement("p");
  coreLine.className = "hint";
  coreLine.setAttribute("role", "status");
  coreLine.textContent = "Scoring core: checking…";
  aboutBox.append(aboutHead, coreLine);
  checkCore()
    .then((v) => {
      const maths = v.numpy && v.numpy !== "broken" ? `maths library ${v.numpy} working` : "maths library NOT working (tell the developer)";
      const pp = v.pp_lazer_version ? ` pp follows osu!lazer ${v.pp_lazer_version}'s formula.` : "";
      const model = v.stamp_text ? ` Model: ${v.stamp_text}.` : ` The model can't run in this install: ${v.stamp_error ?? "no reason given"}.`;
      const checked = v.reference_check?.passed ? " This build passed the model's reference check." : " This build has NOT been through the model's reference check; treat oO!ps numbers as unconfirmed.";
      coreLine.textContent = `Scoring core: working (${maths}). It judges plays on this PC; nothing is sent anywhere.${model}${checked}${pp}`;
    })
    .catch((err) => {
      coreLine.textContent = `Scoring core: not working. ${err}`;
    });

  panel.replaceChildren(heading, playerBox, box, sizeBox, speedBox, talkBox, aboutBox);

  try {
    showTextSize(await loadTextSize());
  } catch {
    // the remembered size stays; the theme's message below covers a settings file that won't load
  }

  try {
    const saved = await loadTheme();
    showTheme(saved);
    mark(saved);
  } catch (err) {
    mark((document.documentElement.dataset.theme as ThemeId) ?? "purple");
    status.textContent = `Settings could not be loaded: ${err}`;
  }
}
