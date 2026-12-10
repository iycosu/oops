// The choice of where plays are read from: osu!lazer, an osu!stable
// installation, or both. One piece, used in Settings and in the "Which player
// are you?" window (a player with only stable can't get past that window otherwise).

import { FileSource, StableName, checkStable, loadSource, sameName, saveSource, stableNames } from "../data/source";

/** What the player is told before using stable. iyc's wording, 2026-12-08. */
export const STABLE_NOTES = [
  "Every replay is judged by osu!lazer's rules, whichever game it was played in. Hits, misses and accuracy here can differ from what osu!stable showed you.",
  "Reading from osu!stable is not actively maintained, because osu!stable itself is no longer actively maintained. It may stop working without notice.",
  "Only plays osu!stable saved a replay for are read, which leaves out failed and abandoned plays. The trainer's map library is not read from osu!stable.",
  "Nothing in the osu! folder is changed. The app copies the replay and beatmap files it needs into its own data folder.",
];

/** What the player is told about reading both. iyc asked for it 2026-12-10: one player, both games, no play twice. */
export const BOTH_NOTES = [
  "osu!lazer stays the main source: the player list, the map library, plays started and the next-map hotkey all come from it.",
  "The replays osu!stable saved under the names you tick above are added to the same player. Tick every name you have played under.",
  "A play that is in both games is kept once, as osu!lazer has it.",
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
export function sourceChooser(changed: (source: FileSource) => void, lazerName: () => string | null = () => null): HTMLElement {
  const box = el("div", "src-box");
  const seg = el("div", "ci-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Where plays are read from");
  const lazer = el("button", "", "osu!lazer");
  const stable = el("button", "", "osu!stable");
  const both = el("button", "", "Both");
  lazer.type = stable.type = both.type = "button";
  seg.append(lazer, stable, both);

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
  // "both" only: which names in stable's replays are this player's
  const namesBox = el("fieldset", "src-names");
  namesBox.append(el("legend", "", "Your names in osu!stable"));
  const namesList = el("div", "src-names-list");
  const namesStatus = el("p", "hint src-status");
  namesStatus.setAttribute("role", "status");
  namesBox.append(namesList, namesStatus);
  const bothNotes = el("ul", "src-notes");
  bothNotes.append(...BOTH_NOTES.map((t) => el("li", "", t)));
  stableBox.append(label, row, status, namesBox, bothNotes, notes);
  box.append(seg, stableBox);

  let saved: FileSource = { kind: "lazer" };
  let showing: "lazer" | "stable" | "both" = "lazer";
  const paint = () => {
    lazer.setAttribute("aria-pressed", String(showing === "lazer"));
    stable.setAttribute("aria-pressed", String(showing === "stable"));
    both.setAttribute("aria-pressed", String(showing === "both"));
    stableBox.hidden = showing === "lazer";
    namesBox.hidden = bothNotes.hidden = !(showing === "both" && saved.kind === "both");
    use.textContent = showing === "both" ? "Read this folder as well" : "Use this folder";
  };
  /** The plays have to be read again, but the players to pick from are the same (osu!lazer's). */
  const reread = () => document.dispatchEvent(new CustomEvent("oops:source-changed"));
  /** After a change of source: ask who the player is again only when the list of players changed. */
  const tell = (before: FileSource) => {
    if (before.kind === "stable" || saved.kind === "stable") changed(saved);
    else reread();
  };
  let namesRun = 0;
  const fillNames = async () => {
    if (saved.kind !== "both") return;
    const run = ++namesRun;
    const folder = saved.folder;
    namesList.replaceChildren();
    namesStatus.textContent = "Reading the names in osu!stable's replays…";
    let found: StableName[];
    try {
      found = (await stableNames(folder)).filter((n) => n.username);
    } catch (err) {
      if (run === namesRun) namesStatus.textContent = `The names could not be read: ${err}`;
      return;
    }
    if (run !== namesRun || saved.kind !== "both" || saved.folder !== folder) return;
    if (!found.length) {
      namesStatus.textContent = "No osu!standard replays were found in that folder.";
      return;
    }
    // until the player chooses, the app goes by their osu!lazer name: show that as ticked
    const mine = lazerName();
    const ticked = (name: string) => (saved.kind === "both" && saved.names ? saved.names.some((n) => sameName(n, name)) : mine !== null && sameName(mine, name));
    const boxes = found.map((n) => {
      const name = n.username as string;
      const tick = el("input");
      tick.type = "checkbox";
      tick.checked = ticked(name);
      const line = el("label", "src-name");
      line.append(tick, ` ${name} `, el("span", "hint", `${n.with_replay.toLocaleString("en-US")} ${n.with_replay === 1 ? "replay" : "replays"}`));
      tick.addEventListener("change", async () => {
        if (saved.kind !== "both") return;
        const names = boxes.filter((b) => b.tick.checked).map((b) => b.name);
        if (await store({ kind: "both", folder: saved.folder, names })) {
          say();
          reread();
        } else tick.checked = !tick.checked;
      });
      namesList.append(line);
      return { name, tick };
    });
    const say = () => {
      const n = boxes.filter((b) => b.tick.checked).length;
      namesStatus.textContent = n ? `Reading osu!stable replays saved under ${n === 1 ? "this name" : `these ${n} names`}.` : "No name is ticked, so nothing is read from osu!stable.";
    };
    say();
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
    const before = saved;
    if (saved.kind !== "lazer" && (await store({ kind: "lazer" }))) tell(before);
  });
  const offerFolder = async (kind: "stable" | "both") => {
    showing = kind;
    paint();
    if (!input.value.trim()) {
      // offer the usual place; nothing is used until the button is pressed
      try {
        const guess = await checkStable(null);
        if (!input.value.trim()) input.value = guess.folder;
        status.textContent = guess.usable ? `osu!stable was found in the usual place. Press ${use.textContent} to read from it.` : "Paste the folder's path here.";
      } catch {
        status.textContent = "Paste the folder's path here.";
      }
    }
    input.focus();
  };
  stable.addEventListener("click", () => void offerFolder("stable"));
  both.addEventListener("click", () => void offerFolder("both"));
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
      const before = saved;
      // the names ticked for a folder stay with that folder
      const next: FileSource = showing === "both" ? { kind: "both", folder: found.folder, names: before.kind === "both" && before.folder === found.folder ? before.names : null } : { kind: "stable", folder: found.folder };
      if (!(await store(next))) return;
      status.textContent = `${showing === "both" ? "Reading this folder as well as osu!lazer" : "Reading from this folder"}: ${found.replay_files.toLocaleString("en-US")} saved replay files. Maps are looked for in ${found.songs_folder}.`;
      paint();
      void fillNames();
      tell(before);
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
      if (s.kind !== "lazer") {
        input.value = s.folder;
        status.textContent = s.kind === "both" ? "The app reads this folder as well as osu!lazer." : "The app reads from this folder.";
      }
      paint();
      void fillNames();
    })
    .catch(() => {});
  return box;
}
