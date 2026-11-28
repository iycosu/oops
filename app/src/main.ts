import { getVersion } from "@tauri-apps/api/app";
import { checkedInToday, loadCheckins, today } from "./data/checkins";
import { initCheckin } from "./panels/checkin";
import { initSettings } from "./panels/settings";
import { applyRememberedTheme } from "./data/settings";

applyRememberedTheme(); // before anything is drawn, so the window doesn't flash another theme

function showTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((tab) => {
    tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  });
  document.querySelectorAll<HTMLElement>("[data-panel]").forEach((panel) => {
    panel.hidden = panel.dataset.panel !== name;
  });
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
  const settings = document.querySelector<HTMLElement>("#settings");
  if (settings) initSettings(settings);
  openFirstScreen();
  // Saving a new check-in for today moves on to Current session; editing one stays put.
  document.addEventListener("oops:checkin-saved", (e) => {
    const { isNew, date } = (e as CustomEvent<{ isNew: boolean; date: string }>).detail;
    if (isNew && date === today()) showTab("session");
  });
});
