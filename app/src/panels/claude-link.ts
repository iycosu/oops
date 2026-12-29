// The "Claude link folder" setting (iyc 2026-12-28): off until the player switches it on. The app makes the folder
// itself and shows where it is (iyc 2026-12-29).

import { claudeLinkStatus, setClaudeLink, type ClaudeLinkStatus } from "../data/claude-link";

export const CLAUDE_LINK_NOTES = [
  "Give Claude access to this folder. It puts its files in \"to app\", and the app puts its replies in \"from app\".",
  "A prediction request is answered by itself. A training session is loaded in the Training tab; if you are in the middle of one, the app asks before replacing it.",
  "The files are only read, never run, and each is handled once. A file over 1 MB is ignored, with no reply.",
  "Files the app has handled are deleted after 48 hours, with their replies. A session that waits for you is kept by the app itself.",
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

export function claudeLinkSwitch(): HTMLElement {
  const box = el("div", "src-box");
  const seg = el("div", "ci-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Claude link folder");
  const [off, on] = [el("button", "", "Off"), el("button", "", "On")];
  off.type = on.type = "button";
  seg.append(off, on);

  const part = el("div", "src-stable");
  const label = el("p", "", "The folder the app made");
  const path = el("code", "src-path"); // text and not a field: the whole path shows, over two lines if need be
  const copy = el("button", "set-button", "Copy");
  copy.type = "button";
  copy.addEventListener("click", async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(path.textContent ?? "");
      ok = true;
    } catch {
      window.getSelection()?.selectAllChildren(path); // the clipboard is not open to the page: copy the text itself
      ok = document.execCommand("copy");
    }
    copy.textContent = ok ? "Copied" : "Could not copy";
    window.setTimeout(() => (copy.textContent = "Copy"), 2500);
  });
  const row = el("div", "src-row");
  row.append(path, copy);
  const notes = el("ul", "src-notes");
  notes.append(...CLAUDE_LINK_NOTES.map((t) => el("li", "", t)));
  part.append(label, row, notes);
  const status = el("p", "hint src-status");
  status.setAttribute("role", "status");
  box.append(seg, part, status);

  let isOn = false;
  const show = (s: ClaudeLinkStatus) => {
    isOn = s.on;
    off.setAttribute("aria-pressed", String(!s.on));
    on.setAttribute("aria-pressed", String(s.on));
    part.hidden = !s.on;
    path.textContent = s.folder ?? "";
    status.textContent = s.on && s.problem ? `Not working: ${s.problem}` : "";
  };
  const turn = async (to: boolean) => {
    if (to === isOn) return;
    try {
      show(await setClaudeLink(to));
    } catch (err) {
      status.textContent = `That could not be saved: ${err}`;
    }
  };
  off.addEventListener("click", () => void turn(false));
  on.addEventListener("click", () => void turn(true));

  const read = () =>
    claudeLinkStatus().then(show, (err) => {
      status.textContent = `This setting could not be read: ${err}`;
    });
  // something can go wrong with the folder, or come right, while the app runs
  document.addEventListener("oops:tab-shown", (e) => {
    if ((e as CustomEvent<string>).detail === "settings") void read();
  });
  show({ on: false, folder: null, problem: null });
  void read();
  return box;
}
