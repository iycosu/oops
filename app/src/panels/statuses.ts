// The choice of which maps count beyond ranked and approved (Settings).
// Off for every status unless the player ticks it. iyc, 2026-12-07: "can we
// add an include loved/graveyarded maps in top plays boards in settings",
// then that it should cover levels too, for all statuses, with a disclaimer.

import type { Levels } from "../data/plays";
import { loadAlsoStatuses, saveAlsoStatuses, statusName } from "../data/statuses";

/** What the player is told. The model is fitted on ranked and approved maps only. */
export const STATUS_NOTES = [
  "oO!ps is built from plays on ranked and approved maps only. Levels from any other map are not trusted the same: nobody has checked those maps, and a map with broken timing or patterns that can't be played can give a level that means nothing.",
  "With a box ticked, plays on those maps count for your levels, their history and your top plays. Your numbers are then not comparable with a player who left the boxes empty.",
  "The trainers follow the same boxes: maps of a ticked kind in your library can be rated and suggested like ranked ones. They have to be rated first, in the Training tab, which takes as long per map as it did for the rest.",
  "It never changes which plays are sent for the model's fit: those stay ranked and approved only.",
];

/**
 * The tick boxes, one per status the model's release lets a player add (`levels.addable_map_statuses`).
 * `levels` may be null while they load or with an older core: then there is nothing to offer yet.
 */
export function statusChooser(levels: Levels | null): HTMLElement {
  const box = document.createElement("div");
  box.className = "set-also";
  const list = document.createElement("div");
  list.className = "set-also-list";
  const status = document.createElement("p");
  status.className = "hint";
  status.setAttribute("role", "status");
  const notes = document.createElement("ul");
  notes.className = "src-notes";
  notes.append(...STATUS_NOTES.map((t) => Object.assign(document.createElement("li"), { textContent: t })));
  box.append(list, status, notes);

  const addable = levels?.addable_map_statuses ?? [];
  if (!addable.length) {
    status.textContent = "Not available until your plays have been valued by this version's model.";
    return box;
  }
  // most familiar first: the order the release gives runs the other way
  const order = ["loved", "qualified", "pending", "wip", "graveyard", "not_submitted", "edited_locally"];
  const shown = [...addable].sort((a, b) => (order.indexOf(a) + 100) % 100 - (order.indexOf(b) + 100) % 100);
  const boxes = new Map<string, HTMLInputElement>();
  for (const s of shown) {
    const label = document.createElement("label");
    label.className = "set-also-item";
    const tick = document.createElement("input");
    tick.type = "checkbox";
    tick.addEventListener("change", async () => {
      const chosen = [...boxes].filter(([, b]) => b.checked).map(([name]) => name);
      try {
        await saveAlsoStatuses(chosen);
        // the trainers' library follows the same choice: what the Training tab holds is out of date
        document.dispatchEvent(new CustomEvent("oops:library-changed"));
        status.textContent = chosen.length
          ? `Also counting: ${chosen.map(statusName).join(", ")}. Levels and top plays are being worked out again.`
          : "Only ranked and approved maps count. Levels and top plays are being worked out again.";
      } catch (err) {
        tick.checked = !tick.checked;
        status.textContent = `That could not be saved: ${err}`;
      }
    });
    boxes.set(s, tick);
    label.append(tick, document.createTextNode(` ${statusName(s)}`));
    list.append(label);
  }
  void loadAlsoStatuses()
    .then((chosen) => {
      for (const [name, b] of boxes) b.checked = chosen.includes(name);
    })
    .catch(() => {});
  return box;
}
