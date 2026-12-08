// The choice of where plays are read from: osu!lazer or an osu!stable
// installation. One piece, used in Settings and in the "Which player are
// you?" window (a player with only stable can't get past that window otherwise).

import { FileSource, checkStable, loadSource, saveSource } from "../data/source";

/** What the player is told before using stable. iyc's wording, 2026-12-08. */
export const STABLE_NOTES = [
  "Every replay is judged by osu!lazer's rules, whichever game it was played in. Hits, misses and accuracy here can differ from what osu!stable showed you.",
  "Reading from osu!stable is not actively maintained, because osu!stable itself is no longer actively maintained. It may stop working without notice.",
  "Only plays osu!stable saved a replay for are read, which leaves out failed and abandoned plays. The trainer's map library is not read from osu!stable.",
  "Nothing in the osu! folder is changed. The app copies the replay and beatmap files it needs into its own data folder.",
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = ""): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}

/**
 * The chooser. `changed` is called after a new choice has been saved, so the caller can ask which player
 * the app is for again (the players of one game are not the players of the other).
 */
export function sourceChooser(changed: (source: FileSource) => void): HTMLElement {
  const box = el("div", "src-box");
  const seg = el("div", "ci-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Where plays are read from");
  const lazer = el("button", "", "osu!lazer");
  const stable = el("button", "", "osu!stable");
  lazer.type = stable.type = "button";
  seg.append(lazer, stable);

  const stableBox = el("div", "src-stable");
  const label = el("label", "", "The osu!stable folder (the one that holds osu!.exe and osu!.db)");
  const input = el("input");
  input.type = "text";
  input.id = `src-folder-${Math.random().toString(36).slice(2, 8)}`;
  input.autocomplete = "off";
  input.spellcheck = false;
  label.htmlFor = input.id;
  const use = el("button", "set-button", "Use this folder");
  use.type = "button";
  const row = el("div", "src-row");
  row.append(input, use);
  const status = el("p", "hint src-status");
  status.setAttribute("role", "status");
  const notes = el("ul", "src-notes");
  notes.append(...STABLE_NOTES.map((t) => el("li", "", t)));
  stableBox.append(label, row, status, notes);
  box.append(seg, stableBox);

  let saved: FileSource = { kind: "lazer" };
  let showing: "lazer" | "stable" = "lazer";
  const paint = () => {
    lazer.setAttribute("aria-pressed", String(showing === "lazer"));
    stable.setAttribute("aria-pressed", String(showing === "stable"));
    stableBox.hidden = showing !== "stable";
  };
  const store = async (next: FileSource) => {
    try {
      await saveSource(next);
    } catch (err) {
      status.textContent = `That could not be saved: ${err}`;
      return false;
    }
    saved = next;
    return true;
  };

  lazer.addEventListener("click", async () => {
    showing = "lazer";
    paint();
    if (saved.kind !== "lazer" && (await store({ kind: "lazer" }))) changed(saved);
  });
  stable.addEventListener("click", async () => {
    showing = "stable";
    paint();
    if (!input.value.trim()) {
      // offer the usual place; nothing is used until the button is pressed
      try {
        const guess = await checkStable(null);
        if (!input.value.trim()) input.value = guess.folder;
        status.textContent = guess.usable ? "osu!stable was found in the usual place. Press Use this folder to read from it." : "Paste the folder's path here.";
      } catch {
        status.textContent = "Paste the folder's path here.";
      }
    }
    input.focus();
  });
  const tryFolder = async () => {
    const folder = input.value.trim().replace(/^"(.*)"$/, "$1");
    if (!folder) {
      status.textContent = "Paste the folder's path first.";
      return;
    }
    status.textContent = "Looking…";
    try {
      const found = await checkStable(folder);
      if (!found.usable) {
        status.textContent = found.problem || "That folder can't be used.";
        return;
      }
      if (!(await store({ kind: "stable", folder: found.folder }))) return;
      status.textContent = `Reading from this folder: ${found.replay_files.toLocaleString("en-US")} saved replay files. Maps are looked for in ${found.songs_folder}.`;
      changed(saved);
    } catch (err) {
      status.textContent = `That folder could not be looked at: ${err}`;
    }
  };
  use.addEventListener("click", () => void tryFolder());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") void tryFolder();
  });

  paint();
  void loadSource()
    .then((s) => {
      saved = s;
      showing = s.kind;
      if (s.kind === "stable") {
        input.value = s.folder;
        status.textContent = "The app reads from this folder.";
      }
      paint();
    })
    .catch(() => {});
  return box;
}
