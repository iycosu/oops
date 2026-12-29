// The "Claude link folder" setting (iyc 2026-12-28): off until the player switches it on and names a folder.
// The folder's path is pasted, as the osu!stable folder's is.

import { claudeLinkStatus, loadClaudeLink, saveClaudeLink, type ClaudeLink, type ClaudeLinkStatus } from "../data/claude-link";

export const CLAUDE_LINK_NOTES = [
  "Choose a folder that already exists. The app makes two folders in it: \"to app\", where Claude puts its files, and \"from app\", where the app puts its replies.",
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

export function claudeLinkChooser(): HTMLElement {
  const box = el("div", "src-box");
  const seg = el("div", "ci-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Claude link folder");
  const [off, on] = [el("button", "", "Off"), el("button", "", "On")];
  off.type = on.type = "button";
  seg.append(off, on);

  const part = el("div", "src-stable");
  const label = el("label", "", "The folder to share with Claude");
  const input = el("input");
  input.type = "text";
  input.id = "claude-link-folder";
  input.autocomplete = "off";
  input.spellcheck = false;
  label.htmlFor = input.id;
  const use = el("button", "set-button", "Use this folder");
  use.type = "button";
  const row = el("div", "src-row");
  row.append(input, use);
  const notes = el("ul", "src-notes");
  notes.append(...CLAUDE_LINK_NOTES.map((t) => el("li", "", t)));
  part.append(label, row, notes);
  const status = el("p", "hint src-status");
  status.setAttribute("role", "status");
  box.append(seg, part, status);

  let saved: ClaudeLink = { on: false, folder: "" };
  let open = false; // the folder part is showing: the link is on, or about to be
  const paint = () => {
    off.setAttribute("aria-pressed", String(!open));
    on.setAttribute("aria-pressed", String(open));
    part.hidden = !open;
  };
  const say = (s: ClaudeLinkStatus) => {
    status.textContent = s.problem ? `Not working: ${s.problem}` : s.on && s.to_app && s.from_app ? `Working. Claude's files go in ${s.to_app}, and the replies are in ${s.from_app}.` : "";
  };
  const save = async (next: ClaudeLink) => {
    try {
      const s = await saveClaudeLink(next);
      saved = next;
      say(s);
    } catch (err) {
      status.textContent = `That could not be saved: ${err}`;
    }
  };

  off.addEventListener("click", () => {
    open = false;
    paint();
    status.textContent = "";
    if (saved.on) void save({ ...saved, on: false });
  });
  on.addEventListener("click", () => {
    open = true;
    paint();
    if (saved.on) return;
    if (saved.folder) void save({ ...saved, on: true });
    else {
      status.textContent = "Not on yet: paste the folder's path, then press Use this folder.";
      input.focus();
    }
  });
  const choose = () => {
    const folder = input.value.trim().replace(/^"(.*)"$/, "$1"); // Windows' "Copy as path" puts quotes around it
    if (!folder) return void (status.textContent = "Paste the folder's path first.");
    input.value = folder;
    void save({ on: true, folder });
  };
  use.addEventListener("click", choose);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") choose();
  });
  // the folder can go away, or come back, while the app runs
  document.addEventListener("oops:tab-shown", (e) => {
    if ((e as CustomEvent<string>).detail === "settings" && saved.on) void claudeLinkStatus().then(say, () => {});
  });

  paint();
  void (async () => {
    try {
      saved = await loadClaudeLink();
      open = saved.on;
      input.value = saved.folder;
      paint();
      if (saved.on) say(await claudeLinkStatus());
    } catch (err) {
      status.textContent = `This setting could not be read: ${err}`;
    }
  })();
  return box;
}
