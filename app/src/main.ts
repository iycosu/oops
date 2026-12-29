import { initGlossary, showTerm } from "./panels/glossary";
import { initPredictionStatus } from "./features/prediction-status";
import { initLibraryBackground } from "./features/library-background";
import { initSkills } from "./panels/skills";
import { initBoards } from "./panels/boards";
import { initTraining } from "./panels/training";
import { initSimilarKey } from "./features/similar-key";
import { startClaudeLink } from "./data/claude-link";
import { initStrain } from "./panels/strain";
import { strainOn } from "./data/strain";
import { getVersion } from "@tauri-apps/api/app";
import { checkedInToday, loadCheckins, today } from "./data/checkins";
import { initCheckin } from "./panels/checkin";
import { initSettings } from "./panels/settings";
import { initSession } from "./panels/session";
import { allPlays, initSessions, openSession } from "./panels/sessions";
import { initNav, keepPlace, recordPlace } from "./nav";
import { initInspector, inspect, inspectMap, inspectedPlay } from "./panels/inspector";
import type { Play } from "./data/plays";
import { initPlayer, playerLabel } from "./panels/player";
import {
  DEFAULT_TEXT_SIZE,
  applyRememberedTextSize,
  applyRememberedTheme,
  currentTextSize,
  saveTextSize,
  stepTextSize,
} from "./data/settings";

applyRememberedTheme(); // before anything is drawn, so the window doesn't flash another theme
applyRememberedTextSize();

// Ctrl + and Ctrl - change the text size, Ctrl 0 puts it back.
window.addEventListener("keydown", (e) => {
  if (!e.ctrlKey || e.altKey) return;
  let size: number | null = null;
  if (e.key === "+" || e.key === "=") size = stepTextSize(currentTextSize(), 1);
  else if (e.key === "-" || e.key === "_") size = stepTextSize(currentTextSize(), -1);
  else if (e.key === "0") size = DEFAULT_TEXT_SIZE;
  if (size === null) return;
  e.preventDefault();
  saveTextSize(size).catch(() => {}); // the size shows either way; Settings reports a failed save
});

function showTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  });
  document.querySelectorAll<HTMLElement>("[data-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== name;
  });
  // Screens that draw charts redraw when they come into view (a hidden screen has no size).
  document.dispatchEvent(new CustomEvent("oops:tab-shown", { detail: name }));
  recordPlace();
}

async function showVersion() {
  const el = document.querySelector("#version");
  if (!el) return;
  try {
    el.textContent = `oO!ps ${await getVersion()}`;
  } catch {
    // Outside the desktop app (a plain browser) there is no version to ask for.
    el.textContent = "oO!ps";
  }
}

// The app opens on Check-in until one has been saved today, then on Current session.
async function openFirstScreen() {
  try {
    showTab(checkedInToday(await loadCheckins()) ? "session" : "checkin");
  } catch {
    showTab("checkin"); // the check-in panel explains what went wrong
  }
}

window.addEventListener("DOMContentLoaded", () => {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((tab) => {
    tab.addEventListener("click", () => showTab(tab.dataset.tab ?? "session"));
  });
  showVersion();
  const checkin = document.querySelector<HTMLElement>("#checkin");
  if (checkin) initCheckin(checkin);
  const sessionPanel = document.querySelector<HTMLElement>("#session");
  if (sessionPanel) initSession(sessionPanel);
  const sessionsPanel = document.querySelector<HTMLElement>("#sessions");
  if (sessionsPanel) initSessions(sessionsPanel); // loads plays once the player is known
  const inspectorPanel = document.querySelector<HTMLElement>("#inspector");
  if (inspectorPanel) initInspector(inspectorPanel);
  // Clicking a play in Plays opens it in the Play inspector.
  document.addEventListener("oops:inspect-play", (e) => {
    showTab("inspector");
    inspect((e as CustomEvent<Play>).detail);
  });
  // Clicking a map's name in Training opens the map in Map analysis (a play of it, if there is one under those mods).
  document.addEventListener("oops:inspect-map", (e) => {
    const { map, mods } = (e as CustomEvent<{ map: Parameters<typeof inspectMap>[0]; mods: string }>).detail;
    showTab("inspector");
    inspectMap(map, mods);
  });
  // Back and forward walk the tabs and what was open in them.
  initNav(showTab);
  keepPlace("inspector", () => inspectedPlay()?.replay_hash ?? null, (hash) => {
    const play = allPlays().find((p) => p.replay_hash === hash);
    if (play && play.replay_hash !== inspectedPlay()?.replay_hash) inspect(play);
  });
  // Clicking a session's point on a skill graph opens that session in Plays.
  document.addEventListener("oops:open-session", (e) => {
    showTab("sessions");
    openSession((e as CustomEvent<number>).detail);
  });
  const skills = document.querySelector<HTMLElement>("#skills");
  if (skills) initSkills(skills);
  const boards = document.querySelector<HTMLElement>("#boards");
  if (boards) initBoards(boards);
  // The Strain tab is there only while the player has switched it on in Settings.
  const strain = document.querySelector<HTMLElement>("#strain");
  if (strain) initStrain(strain);
  const strainTab = document.querySelector<HTMLElement>('[data-tab="strain"]');
  const showStrainTab = () => {
    if (strainTab) strainTab.hidden = !strainOn();
  };
  showStrainTab();
  document.addEventListener("oops:strain-toggled", showStrainTab);
  const training = document.querySelector<HTMLElement>("#training");
  if (training) initTraining(training);
  initSimilarKey(); // the similar map hotkey, pressed anywhere (also inside osu!)
  initPredictionStatus(); // the history's progress in the top bar (iyc 2026-12-17)
  void initLibraryBackground(); // the steps of rating the whole library (iyc 2026-12-27)
  void startClaudeLink(); // files from the Claude link folder (iyc 2026-12-28); off until switched on in Settings
  const glossary = document.querySelector<HTMLElement>("#glossary");
  if (glossary) initGlossary(glossary);
  // An underlined word on any screen opens its entry in the Glossary.
  document.addEventListener("oops:glossary", (e) => {
    showTab("glossary");
    showTerm((e as CustomEvent<string>).detail);
  });
  const settings = document.querySelector<HTMLElement>("#settings");
  if (settings) initSettings(settings);
  openFirstScreen();
  // The footer names the player the app is set to.
  document.addEventListener("oops:player-changed", (e) => {
    const player = (e as CustomEvent).detail;
    const who = document.querySelector("#who");
    if (who) who.textContent = player ? `Player: ${playerLabel(player)}` : "";
  });
  initPlayer(); // asks "Which player are you?" on first run
  // Saving a new check-in for today moves on to Current session; editing one stays put.
  document.addEventListener("oops:checkin-saved", (e) => {
    const { isNew, date } = (e as CustomEvent<{ isNew: boolean; date: string }>).detail;
    if (isNew && date === today()) showTab("session");
  });
});
