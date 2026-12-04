// Which number a play shows in the lists: pp, or its oO!ps value, and for
// oO!ps which boards. One choice for the whole app: Plays and Current session
// show the same, and it is remembered when the app is closed.
import { LEFT_OUT_REASONS, NO_PP_REASONS, Play, boardValue, boardValues, ppText, storedStats } from "./plays";

export type Worth = "pp" | "oops";
export type OopsShow = "general" | "top3" | "all";

// The model's nine boards, with short names for column headings. The ids are the core's own.
export const BOARDS: { id: string; name: string; short: string }[] = [
  { id: "general", name: "General", short: "Gen" },
  { id: "aim", name: "Aim", short: "Aim" },
  { id: "aim_control", name: "Cursor control", short: "CurC" }, // the core's id and its name for it is "Aim control"; see SHOWN_AS in plays.ts
  { id: "speed", name: "Speed", short: "Spd" },
  { id: "streams", name: "Streams", short: "Str" },
  { id: "spaced_streams", name: "Spaced streams", short: "SpStr" },
  { id: "finger_control", name: "Finger control", short: "Finger" }, // never "FC": that means full combo,
  { id: "reading", name: "Reading", short: "Read" },
  { id: "slider_tech", name: "Slider tech", short: "Sld" },
];

const KEY = "oops.worth";

function remembered(): { worth: Worth; oopsShow: OopsShow } {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as { worth?: string; oopsShow?: string };
    return {
      worth: v.worth === "oops" ? "oops" : "pp",
      oopsShow: v.oopsShow === "top3" || v.oopsShow === "all" ? v.oopsShow : "general",
    };
  } catch {
    return { worth: "pp", oopsShow: "general" }; // nothing remembered, or storage can't be read
  }
}

/** pp, or the play's oO!ps value. Read it where it is used; it changes with `setWorth`. */
export let worth: Worth = remembered().worth;
/** With oO!ps chosen: one board, the play's best three, or all nine. */
export let oopsShow: OopsShow = remembered().oopsShow;

function changed() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ worth, oopsShow }));
  } catch {
    // not remembered this time; the choice still holds while the app is open
  }
  if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("oops:worth-changed"));
}

export function setWorth(v: Worth) {
  if (v === worth) return;
  worth = v;
  changed();
}

export function setOopsShow(v: OopsShow) {
  if (v === oopsShow) return;
  oopsShow = v;
  changed();
}

/** A play's counted board values, highest first. */
export function bestBoards(p: Play): { board: (typeof BOARDS)[number]; value: number }[] {
  return BOARDS.map((board) => ({ board, value: boardValue(p, board.id) }))
    .filter((x): x is { board: (typeof BOARDS)[number]; value: number } => x.value !== null)
    .sort((a, b) => b.value - a.value);
}

/** A play's oO!ps value on the General board: points, a dash when it has none, nothing while waiting. */
export function oopsText(p: Play): string {
  const v = boardValue(p, "general");
  if (v !== null) return String(Math.round(v));
  return storedStats(p) ? "—" : "";
}

/** Why a play has no oO!ps value on a board, for the cell's hover text. */
export function oopsWhy(p: Play, board = "general"): string {
  if (boardValue(p, board) !== null) return "";
  const st = storedStats(p);
  if (!st) return "";
  const reasons = (st.reasons ?? []).map((r) => LEFT_OUT_REASONS[r] ?? r);
  if (reasons.length) return `No value: ${reasons.join(", ")}`;
  return boardValues(p) ? `The map has too little for the ${BOARDS.find((b) => b.id === board)?.name ?? board} board` : "No value";
}

function cell(text: (Node | string)[], title = "", cls = "n"): HTMLTableCellElement {
  const td = document.createElement("td");
  td.className = cls;
  if (title) td.title = title;
  td.append(...text);
  return td;
}

/** The cell for the single worth column: pp, the General value, or the best three boards named. */
export function worthCell(p: Play): HTMLTableCellElement {
  if (worth === "pp") return cell([ppText(p)], p.pp_why ? (NO_PP_REASONS[p.pp_why] ?? "") : "");
  if (oopsShow !== "top3") return cell([oopsText(p)], oopsWhy(p));
  const best = bestBoards(p).slice(0, 3);
  if (!best.length) return cell([storedStats(p) ? "—" : ""], oopsWhy(p));
  return cell(
    best.flatMap((x, i) => {
      const name = document.createElement("span");
      name.className = "sb-board";
      name.textContent = x.board.name;
      return [i ? " · " : "", name, ` ${Math.round(x.value)}`];
    }),
    "",
    "n sb-top3",
  );
}

/** The cell for one board's column: a number when the board counts the play, a dash when it doesn't, nothing while waiting. */
export function boardCell(p: Play, board: string): HTMLTableCellElement {
  const v = boardValue(p, board);
  return cell([v !== null ? String(Math.round(v)) : storedStats(p) ? "—" : ""], v === null ? oopsWhy(p, board) : "");
}

/** The headings of the worth columns as they stand: one, or nine with oO!ps "All". `board` is set for a board's own column. */
export function worthColumns(): { label: string; title: string; board?: string }[] {
  if (worth === "pp") return [{ label: "pp", title: "" }];
  if (oopsShow === "all") return BOARDS.map((b) => ({ label: b.short, title: `The play's oO!ps value on the ${b.name} board`, board: b.id }));
  if (oopsShow === "top3") return [{ label: "Top 3 boards", title: "The play's three highest oO!ps values, and on which boards" }];
  return [{ label: "General", title: "The play's oO!ps value on the General board" }];
}

function segment(label: string, options: [string, string, string][], current: () => string, pick: (v: string) => void): HTMLElement {
  const seg = document.createElement("div");
  seg.className = "ci-seg";
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", label);
  for (const [value, text, title] of options) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = text;
    b.title = title;
    b.dataset.value = value;
    b.addEventListener("click", () => pick(value));
    seg.append(b);
  }
  const mark = () => seg.querySelectorAll<HTMLButtonElement>("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.value === current())));
  mark();
  document.addEventListener("oops:worth-changed", mark);
  return seg;
}

/** The two choices as buttons: pp or oO!ps, and with oO!ps which boards. Every copy on any screen stays in step. */
export function worthPicker(): HTMLElement {
  const first = segment(
    "Which number each play shows",
    [
      ["pp", "pp", "Show each play's pp"],
      ["oops", "oO!ps", "Show each play's oO!ps value"],
    ],
    () => worth,
    (v) => setWorth(v as Worth),
  );
  const second = segment(
    "Which boards each play shows",
    [
      ["general", "General", "Each play's value on the General board"],
      ["top3", "Top 3", "Each play's three highest board values, named"],
      ["all", "All", "Each play's value on all nine boards"],
    ],
    () => oopsShow,
    (v) => setOopsShow(v as OopsShow),
  );
  const show = () => (second.hidden = worth !== "oops"); // the board choice shows only with oO!ps chosen
  show();
  document.addEventListener("oops:worth-changed", show);
  const box = document.createElement("span");
  box.className = "worth-pick";
  box.append(first, second);
  return box;
}
