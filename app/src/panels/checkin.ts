// The check-in panel: fill it in each time you sit down to play.

import {
  BODY_AREAS,
  BODY_START,
  Checkin,
  GENERAL,
  GENERAL_START,
  NERVE_SIGNS,
  SENSATIONS,
  ScoreKey,
  bodyBand,
  generalBand,
  loadCheckins,
  saveCheckin,
} from "../data/checkins";

const NEW = "__new__";
const CARRY_OVER: ScoreKey[] = ["sleep_quality", "caffeine"]; // kept from the day's earlier check-in
const KEEP_EDITING_MS = 60 * 60 * 1000; // reopen a check-in saved in the last hour

// The history table: general feeling first, then every body area, then the rest.
const HISTORY_COLS: { key: ScoreKey; short: string; body: boolean }[] = [
  { key: GENERAL[0].key, short: GENERAL[0].short, body: false },
  ...BODY_AREAS.map((a) => ({ key: a.key as ScoreKey, short: a.short, body: true })),
  ...GENERAL.slice(1).map((g) => ({ key: g.key as ScoreKey, short: g.short, body: false })),
];

const WHY_CHECK_IN =
  "osu! loads the same few muscles and tendons thousands of times a session, and overuse problems usually build up quietly before they hurt. " +
  "Rating each area when you sit down makes a number that keeps creeping up visible early, while an easier day or a rest is still enough to settle it. " +
  "It helps with frustration too: when a session goes badly and you can see that sleep, focus or a sore wrist was off that day, it reads as an off day, not as getting worse.";

let all: Checkin[] = [];
let draft: Checkin;
let isNew = true;
// Body areas of a new check-in that haven't been answered yet. Each one has
// to be set, even if the answer is 0, so every area gets a moment's thought.
// General scores don't need an answer: 5 is an accepted baseline.
let unset = new Set<ScoreKey>();
let root: HTMLElement;
let loadFailed = false; // history couldn't be read, so nothing may be saved over it

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {},
  children: (Node | string)[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) node.className = cls;
  Object.assign(node, rest);
  node.append(...children);
  return node;
}

const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;

function ofDay(date: string): Checkin[] {
  return all.filter((c) => c.date === date);
}

function blank(date: string, time: string): Checkin {
  const scores = {} as Record<ScoreKey, number>;
  for (const a of BODY_AREAS) scores[a.key] = BODY_START;
  for (const g of GENERAL) scores[g.key] = GENERAL_START;
  const earlier = ofDay(date)[0];
  unset = new Set(BODY_AREAS.map((a) => a.key as ScoreKey));
  if (earlier) for (const k of CARRY_OVER) scores[k] = earlier.scores[k] ?? scores[k];
  return { id: "", date, time, at: "", scores, sensations: { tap: [], aim: [] }, notes: "", updated_at: "" };
}

function copy(c: Checkin): Checkin {
  const out: Checkin = JSON.parse(JSON.stringify(c));
  // A check-in saved before an area or score existed opens with its starting value.
  for (const a of BODY_AREAS) out.scores[a.key] ??= BODY_START;
  for (const g of GENERAL) out.scores[g.key] ??= GENERAL_START;
  return out;
}

// ---- building the panel ----------------------------------------------------

/** What a score means in words: the tag that follows the pointer along a slider. */
function scoreWords(body: boolean, v: number): string {
  if (body) return v === 0 ? "nothing" : v <= 2 ? "barely noticeable" : v <= 4 ? "mild" : v <= 6 ? "clearly there" : v === 7 ? "you'd hesitate to stress it" : v <= 9 ? "painful" : "can't play";
  return v < 5 ? "worse than normal" : v === 5 ? "normal" : "better than normal";
}

function slider(key: ScoreKey, label: string): HTMLElement {
  const value = el("output", { class: "ci-value" });
  const input = el("input", { type: "range", min: "0", max: "10", step: "1", id: `ci-${key}` });
  input.dataset.score = key;
  const set = () => {
    draft.scores[key] = Number(input.value);
    unset.delete(key);
    paintScores();
    touched();
  };
  input.addEventListener("input", set);
  // Clicking the slider where it already sits, or pressing a key on it, also counts as an answer.
  input.addEventListener("pointerup", set);
  input.addEventListener("keyup", (e) => {
    if (e.key !== "Tab" && e.key !== "Shift") set();
  });
  const text = el("label", { class: "ci-label", htmlFor: `ci-${key}` }, [label]);
  // The tag: the score under the pointer and what it means, shown while the pointer is on the slider.
  const tag = el("span", { class: "ci-tag", hidden: true });
  const body = BODY_AREAS.some((a) => a.key === key);
  const showTag = (v: number, share: number) => {
    tag.textContent = `${v} · ${scoreWords(body, v)}`;
    tag.classList.toggle("ci-tag-strong", body && v >= 7);
    tag.style.left = `${input.offsetLeft + share * input.offsetWidth}px`;
    tag.hidden = false;
  };
  input.addEventListener("pointermove", (e) => {
    const r = input.getBoundingClientRect();
    const share = Math.max(0, Math.min(1, r.width ? (e.clientX - r.left) / r.width : 0));
    // while dragging: the score being set; otherwise the score a click here would give
    showTag(e.buttons ? Number(input.value) : Math.round(share * 10), share);
  });
  input.addEventListener("pointerleave", () => (tag.hidden = true));
  // with the keyboard: the tag sits at the score just set
  input.addEventListener("keyup", () => showTag(Number(input.value), Number(input.value) / 10));
  input.addEventListener("blur", () => (tag.hidden = true));
  const row = el("div", { class: "ci-row" }, [text, input, value, tag]);
  row.dataset.row = key;
  return row;
}

function sensationButtons(hand: "tap" | "aim"): HTMLElement {
  const wrap = el("div", { class: "ci-seg" });
  wrap.setAttribute("role", "group");
  for (const s of SENSATIONS) {
    const b = el("button", { type: "button", textContent: s });
    b.dataset.hand = hand;
    b.dataset.sensation = s;
    b.addEventListener("click", () => {
      const list = draft.sensations[hand];
      const i = list.indexOf(s);
      if (i >= 0) list.splice(i, 1);
      else list.push(s);
      paintSensations();
      touched();
    });
    wrap.append(b);
  }
  return wrap;
}

function build() {
  const tap = el("div", { class: "ci-group" }, [el("h3", {}, ["Tapping"])]);
  const aim = el("div", { class: "ci-group" }, [el("h3", {}, ["Aiming"])]);
  for (const a of BODY_AREAS) (a.group === "tap" ? tap : aim).append(slider(a.key, a.label));
  const general = el("div", { class: "ci-groups" }, [
    el("div", { class: "ci-group" }, GENERAL.slice(0, 3).map((g) => slider(g.key, g.label))),
    el("div", { class: "ci-group" }, GENERAL.slice(3).map((g) => slider(g.key, g.label))),
  ]);

  root.replaceChildren(
    el("div", { class: "ci-head" }, [
      el("div", {}, [el("h1", {}, ["Check-in"])]),
      el("div", { class: "ci-pick" }, [
        el("label", {}, ["Date ", el("input", { type: "date", id: "ci-date" })]),
        el("label", {}, ["Time ", el("input", { type: "time", id: "ci-time" })]),
        el("label", {}, ["Check-in ", el("select", { id: "ci-which" })]),
      ]),
    ]),
    el("section", { class: "ci-sub" }, [
      el("h2", {}, ["Body"]),
      el("div", { class: "ci-groups" }, [tap, aim]),
    ]),
    el("section", { class: "ci-sub" }, [
      el("div", { class: "ci-subhead" }, [el("h2", {}, ["General"])]),
      general,
    ]),
    el("section", { class: "ci-sub" }, [
      el("h2", {}, ["How it feels"]),
      el("div", { class: "ci-sens" }, [el("span", { class: "ci-senslab" }, ["Tap hand"]), sensationButtons("tap")]),
      el("div", { class: "ci-sens" }, [el("span", { class: "ci-senslab" }, ["Aim hand"]), sensationButtons("aim")]),
      el("div", { class: "ci-alert", id: "ci-nerve", hidden: true }, [
        "Tingling or numbness is different from normal soreness. Rest that hand, and if it keeps happening, get it checked by a doctor or physical therapist.",
      ]),
      el("label", { class: "ci-notes" }, [
        el("span", {}, ["Notes"]),
        el("textarea", { id: "ci-notes", placeholder: "Anything else: caffeine amounts, warm-up, how sleep went…" }),
      ]),
    ]),
    el("div", { class: "ci-savebar" }, [
      el("button", { type: "button", id: "ci-save", class: "ci-save", textContent: "Save check-in" }),
      el("span", { class: "ci-status", id: "ci-todo" }),
      el("span", { class: "ci-status", id: "ci-status" }),
    ]),
    el("section", { class: "ci-sub" }, [
      el("h2", {}, ["Recent check-ins"]),
      el("div", { class: "ci-tablewrap" }, [
        el("table", {}, [
          el("thead", {}, [
            el(
              "tr",
              {},
              ["Date", "Time", ...HISTORY_COLS.map((c) => c.short)].map((h) => el("th", {}, [h])),
            ),
          ]),
          el("tbody", { id: "ci-hist" }),
        ]),
      ]),
      el("p", { class: "hint" }, ["Click a row to open and edit that check-in."]),
    ]),
    el("section", { class: "ci-why", id: "ci-why" }, [
      el("h2", {}, ["Why check in"]),
      el("p", {}, [WHY_CHECK_IN]),
    ]),
    // how to fill it in: at the bottom of the page (iyc 2026-12-08)
    el("p", { class: "hint ci-how", id: "ci-how" }, [
      "Fill it in each time you sit down to play. The first one of the day also covers how yesterday's play left you. All scores 0–10. Answer every Body slider to save, even if the answer is 0: click it where it sits.",
    ]),
  );
  // The first time the app is opened, "Why check in" stands at the top in large type until the player clicks OK;
  // after that it lives at the bottom, as above.
  if (!whyRead()) {
    const why = q("#ci-why");
    const ok = el("button", { type: "button", class: "primary", textContent: "OK, I read this" });
    ok.addEventListener("click", () => {
      setWhyRead();
      ok.remove();
      why.classList.remove("ci-why-first");
      root.insertBefore(why, q("#ci-how")); // the how-to stays last
    });
    why.classList.add("ci-why-first");
    why.append(ok);
    root.prepend(why);
  }
  q("#ci-status").setAttribute("role", "status");

  q<HTMLInputElement>("#ci-date").addEventListener("change", (e) => {
    const date = (e.target as HTMLInputElement).value;
    if (date) openDay(date);
  });
  q<HTMLInputElement>("#ci-time").addEventListener("change", (e) => {
    draft.time = (e.target as HTMLInputElement).value || draft.time;
    timeByHand = true;
    touched();
  });
  q<HTMLSelectElement>("#ci-which").addEventListener("change", (e) => {
    const id = (e.target as HTMLSelectElement).value;
    const found = all.find((c) => c.id === id);
    if (found) open(found);
    else startNew(draft.date, dateByHand || draft.date !== localDate(new Date()));
  });
  q<HTMLTextAreaElement>("#ci-notes").addEventListener("input", (e) => {
    draft.notes = (e.target as HTMLTextAreaElement).value;
    touched();
  });
  q<HTMLButtonElement>("#ci-save").addEventListener("click", save);
}

// ---- showing the current check-in -----------------------------------------

function paintScores() {
  root.querySelectorAll<HTMLInputElement>("input[data-score]").forEach((input) => {
    const key = input.dataset.score as ScoreKey;
    const v = draft.scores[key];
    input.value = String(v);
    const row = input.closest<HTMLElement>(".ci-row")!;
    const waiting = unset.has(key);
    row.querySelector("output")!.textContent = waiting ? "–" : String(v);
    row.classList.toggle("unset", waiting);
    const band = waiting ? null : BODY_AREAS.some((a) => a.key === key) ? bodyBand(v) : generalBand(v);
    if (band) row.dataset.band = band;
    else delete row.dataset.band;
    if (key === "caffeine") row.classList.toggle("ci-buzz", !waiting && v === 10);
  });
  paintSaveButton();
}

/** Save stays greyed out until every body area of a new check-in is answered. */
function paintSaveButton() {
  const left = BODY_AREAS.filter((a) => unset.has(a.key));
  q<HTMLButtonElement>("#ci-save").disabled = left.length > 0 || loadFailed;
  const names = left.map((a) => `${a.group === "tap" ? "tap" : "aim"} ${a.label.toLowerCase()}`);
  q("#ci-todo").textContent = left.length ? `Still to answer: ${names.join(", ")}` : "";
}

function paintSensations() {
  root.querySelectorAll<HTMLButtonElement>("button[data-sensation]").forEach((b) => {
    const on = draft.sensations[b.dataset.hand as "tap" | "aim"].includes(b.dataset.sensation!);
    b.setAttribute("aria-pressed", String(on));
  });
  const nerve = [...draft.sensations.tap, ...draft.sensations.aim].some((s) => NERVE_SIGNS.includes(s));
  q("#ci-nerve").hidden = !nerve;
}

function paintPicker() {
  const which = q<HTMLSelectElement>("#ci-which");
  const day = ofDay(draft.date);
  which.replaceChildren(
    ...day.map((c, i) => el("option", { value: c.id, textContent: i === 0 ? `First (${c.time || "no time"})` : `#${i + 1} (${c.time})` })),
    el("option", { value: NEW, textContent: "New check-in" }),
  );
  which.value = isNew ? NEW : draft.id;
}

function paintHistory() {
  const body = q("#ci-hist");
  const rows = [...all].reverse().slice(0, 30).map((c) => {
    const tr = el("tr", {}, [el("td", {}, [c.date]), el("td", {}, [c.time || ""])]);
    for (const col of HISTORY_COLS) {
      const v = c.scores[col.key];
      const known = v !== undefined && v !== null;
      const td = el("td", { class: "n" }, [known ? String(v) : ""]);
      const band = !known ? null : col.body ? bodyBand(v) : generalBand(v);
      if (band) td.dataset.band = band;
      tr.append(td);
    }
    tr.tabIndex = 0;
    tr.addEventListener("click", () => open(c));
    tr.addEventListener("keydown", (e) => {
      if (e.key === "Enter") open(c);
    });
    if (!isNew && c.id === draft.id) tr.classList.add("current");
    return tr;
  });
  if (!rows.length) rows.push(el("tr", {}, [el("td", { colSpan: HISTORY_COLS.length + 2, class: "none" }, ["No check-ins yet."])]));
  body.replaceChildren(...rows);
}

function paint(status = "") {
  q<HTMLInputElement>("#ci-date").value = draft.date;
  q<HTMLInputElement>("#ci-time").value = draft.time;
  q<HTMLTextAreaElement>("#ci-notes").value = draft.notes;
  paintPicker();
  paintScores();
  paintSensations();
  paintHistory();
  q("#ci-status").textContent = status;
  q<HTMLButtonElement>("#ci-save").textContent = isNew ? "Save check-in" : "Save changes";
}

function touched() {
  q("#ci-status").textContent = "Not saved yet.";
}

// ---- choosing which check-in is open --------------------------------------

function open(c: Checkin) {
  draft = copy(c);
  unset = new Set();
  isNew = false;
  paint(`Saved ${c.date}${c.time ? " " + c.time : ""}.`);
}

function whyRead(): boolean {
  try {
    return localStorage.getItem("oops.checkin.why") === "read";
  } catch {
    return false;
  }
}

function setWhyRead() {
  try {
    localStorage.setItem("oops.checkin.why", "read");
  } catch {
    // it is shown on top again next time
  }
}

// A new check-in's time (and date) follow the clock until it is saved, unless the player set them by hand:
// the app may have been open for hours before the check-in is filled in.
let timeByHand = false;
let dateByHand = false;

/** Bring a new, unsaved check-in's time and date up to now, leaving alone what was set by hand. */
function followClock() {
  if (!isNew || !draft) return;
  const now = new Date();
  if (!timeByHand) draft.time = localTime(now);
  if (!dateByHand) draft.date = localDate(now);
  const [dateBox, timeBox] = [root?.querySelector<HTMLInputElement>("#ci-date"), root?.querySelector<HTMLInputElement>("#ci-time")];
  if (timeBox && document.activeElement !== timeBox && timeBox.value !== draft.time) timeBox.value = draft.time;
  if (dateBox && document.activeElement !== dateBox && dateBox.value !== draft.date) dateBox.value = draft.date;
}

function startNew(date: string, byHand = false) {
  const now = new Date();
  draft = blank(date, localTime(now));
  isNew = true;
  timeByHand = false;
  dateByHand = byHand;
  paint(ofDay(date).length ? "New check-in. Sleep and caffeine are carried over from earlier today." : "New check-in.");
}

function openDay(date: string) {
  const day = ofDay(date);
  if (day.length) open(day[day.length - 1]);
  else startNew(date, true); // the player picked this day
}

function openDefault() {
  const now = new Date();
  const today = ofDay(localDate(now));
  const last = today[today.length - 1];
  if (last && now.getTime() - new Date(last.updated_at || last.at).getTime() < KEEP_EDITING_MS) open(last);
  else startNew(localDate(now));
}

// ---- saving -----------------------------------------------------------------

async function save() {
  const button = q<HTMLButtonElement>("#ci-save");
  followClock(); // a new check-in is stamped with the moment it is saved, not the moment the form was opened
  const now = new Date().toISOString();
  const entry = copy(draft);
  if (isNew) {
    const day = ofDay(entry.date);
    entry.id = day.length ? `${entry.date}_${entry.time.replace(":", "")}` : entry.date;
    while (all.some((c) => c.id === entry.id)) entry.id += "b";
    entry.at = now;
  }
  entry.updated_at = now;
  button.disabled = true;
  try {
    const wasNew = isNew;
    await saveCheckin(entry);
    all = await loadCheckins();
    open(all.find((c) => c.id === entry.id) ?? entry);
    q("#ci-status").textContent = "Saved.";
    // Tell the rest of the app. A new check-in for today sends the player on to the session screen.
    root.dispatchEvent(new CustomEvent("oops:checkin-saved", { bubbles: true, detail: { isNew: wasNew, date: entry.date } }));
  } catch (err) {
    q("#ci-status").textContent = `Not saved: ${err}`;
  } finally {
    paintSaveButton();
  }
}

export async function initCheckin(panel: HTMLElement) {
  root = panel;
  build();
  draft = blank(localDate(new Date()), localTime(new Date()));
  window.setInterval(followClock, 15000);
  try {
    all = await loadCheckins();
    openDefault();
  } catch (err) {
    loadFailed = true;
    paint(`Check-ins could not be loaded: ${err}`);
  }
}
