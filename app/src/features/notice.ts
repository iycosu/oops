// A short notice in a corner of the app's window, gone after a few seconds: for what a hotkey did while osu!
// had the screen. Shared by every feature that needs one.

const SHOW_MS = 9000;
let timer: number | null = null;

export function notice(text: string): void {
  let box = document.querySelector<HTMLElement>(".app-notice");
  if (!box) {
    box = document.createElement("div");
    box.className = "app-notice";
    box.setAttribute("role", "status");
    document.body.append(box);
  }
  box.textContent = text;
  box.hidden = false;
  if (timer !== null) window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    if (box) box.hidden = true;
  }, SHOW_MS);
}
