// Tables of plays that are too wide for the window hide columns one at a time,
// in the order iyc chose, until they fit, and show them again when there is room.
// Used by Plays (sessions.ts) and Current session (session.ts).

/** Column keys in the order they step aside. A table hides only the ones it has. */
export type DropColumn = { key: string; label: string };

/**
 * Wrap a table in its scroll box, with a line under it naming what is hidden.
 * Every header and body cell must carry `data-col` set to its column key.
 */
export function fittedTable(table: HTMLTableElement, order: DropColumn[]): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ci-tablewrap";
  wrap.append(table);
  const note = document.createElement("p");
  note.className = "hint sb-hidden-note";
  note.hidden = true;
  // Re-fit whenever the box changes width (window resized, text size changed, tab shown).
  const watch = new ResizeObserver(() => {
    if (!wrap.isConnected) watch.disconnect(); // a newer table replaced this one
    else fit(wrap, table, note, order);
  });
  watch.observe(wrap);
  const box = document.createElement("div");
  box.append(wrap, note);
  return box;
}

function show(table: HTMLTableElement, key: string, on: boolean) {
  table.querySelectorAll<HTMLElement>(`[data-col="${key}"]`).forEach((cell) => (cell.style.display = on ? "" : "none"));
}

function fit(wrap: HTMLElement, table: HTMLTableElement, note: HTMLElement, order: DropColumn[]) {
  if (wrap.clientWidth === 0) return; // not on screen: fitted when it shows
  const present = order.filter((c) => table.querySelector(`th[data-col="${c.key}"]`));
  present.forEach((c) => show(table, c.key, true));
  const hidden: DropColumn[] = [];
  for (const c of present) {
    if (table.scrollWidth <= wrap.clientWidth) break;
    show(table, c.key, false);
    hidden.push(c);
  }
  table.dataset.hide = hidden.map((c) => c.key).join(" "); // for tests and checks
  note.hidden = hidden.length === 0;
  note.textContent = hidden.length
    ? `Hidden to fit the window: ${hidden.map((c) => c.label).join(", ")}. A wider window or smaller text shows them.`
    : "";
}
