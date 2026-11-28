// The check-in panel: fill it in each time you sit down to play.

import {
  BODY_AREAS,
  BODY_THRESHOLD,
  Checkin,
  GENERAL,
  NERVE_SIGNS,
  SENSATIONS,
  ScoreKey,
  areasAtThreshold,
  dataFolder,
  loadCheckins,
  saveCheckin,
} from "../data/checkins";

const NEW = "__new__";
const CARRY_OVER: ScoreKey[] = ["sleep_quality", "caffeine"]; // kept from the day's earlier check-in
const KEEP_EDITING_MS = 60 * 60 * 1000; // reopen a check-in saved in the last hour

let all: Checkin[] = [];
let draft: Checkin;
let isNew = true;
let root: HTMLElement;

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
  for (const a of BODY_AREAS) scores[a.key] = 0;
  for (const g of GENERAL) scores[g.key] = g.start;
  const earlier = ofDay(date)[0];
  if (earlier) for (const k of CARRY_OVER) scores[k] = earlier.scores[k];
  return { id: "", date, time, at: "", scores, sensations: { tap: [], aim: [] }, notes: "", updated_at: "" };
}

function copy(c: Checkin): Checkin {
  return JSON.parse(JSON.stringify(c));
}

// ---- building the panel ----------------------------------------------------

function slider(key: ScoreKey, label: string, ends?: string): HTMLElement {
  const value = el("output", { class: "ci-value" });
  const input = el("input", { type: "range", min: "0", max: "10", step: "1", id: `ci-${key}` });
  input.dataset.score = key;
  input.addEventListener("input", () => {
    draft.scores[key] = Number(input.value);
    paintScores();
    touched();
  });
  const text = el("label", { class: "ci-label", htmlFor: `ci-${key}` }, [label]);
  if (ends) text.append(el("span", { class: "ci-ends" }, [ends]));
  const row = el("div", { class: "ci-row" }, [text, input, value]);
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
    el("div", { class: "ci-group" }, GENERAL.slice(0, 3).map((g) => slider(g.key, g.label, `0 ${g.low} · 10 ${g.high}`))),
    el("div", { class: "ci-group" }, GENERAL.slice(3).map((g) => slider(g.key, g.label, `0 ${g.low} · 10 ${g.high}`))),
  ]);

  root.replaceChildren(
    el("div", { class: "ci-head" }, [
      el("div", {}, [
        el("h1", {}, ["Check-in"]),
        el("p", { class: "hint" }, [
          "Fill it in each time you sit down to play. The first one of the day also covers how yesterday's play left you. All scores 0–10.",
        ]),
      ]),
      el("div", { class: "ci-pick" }, [
        el("label", {}, ["Date ", el("input", { type: "date", id: "ci-date" })]),
        el("label", {}, ["Time ", el("input", { type: "time", id: "ci-time" })]),
        el("label", {}, ["Check-in ", el("select", { id: "ci-which" })]),
      ]),
    ]),
    el("section", { class: "ci-sub" }, [
      el("div", { class: "ci-subhead" }, [el("h2", {}, ["Body"]), el("div", { class: "ci-ready", id: "ci-ready" })]),
      el("div", { class: "ci-groups" }, [tap, aim]),
      el("p", { class: "hint" }, [
        "0 nothing · 1–2 barely noticeable · 3–4 mild · 5–6 clearly there · ",
        el("strong", {}, ["7 you'd hesitate to stress it"]),
        " · 8–9 painful · 10 can't play",
      ]),
    ]),
    el("section", { class: "ci-sub" }, [el("h2", {}, ["General"]), general]),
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
              ["Date", "Time", "Feel", "T-fing", "T-wrist", "T-arm", "T-shldr", "A-wrist", "A-arm", "Fatigue", "Focus", "Motiv", "Sleep", "Caff"].map(
                (h) => el("th", {}, [h]),
              ),
            ),
          ]),
          el("tbody", { id: "ci-hist" }),
        ]),
      ]),
      el("p", { class: "hint" }, ["Click a row to open and edit that check-in."]),
      el("p", { class: "hint", id: "ci-where" }),
    ]),
  );
  q("#ci-status").setAttribute("role", "status");

  q<HTMLInputElement>("#ci-date").addEventListener("change", (e) => {
    const date = (e.target as HTMLInputElement).value;
    if (date) openDay(date);
  });
  q<HTMLInputElement>("#ci-time").addEventListener("change", (e) => {
    draft.time = (e.target as HTMLInputElement).value || draft.time;
    touched();
  });
  q<HTMLSelectElement>("#ci-which").addEventListener("change", (e) => {
    const id = (e.target as HTMLSelectElement).value;
    const found = all.find((c) => c.id === id);
    if (found) open(found);
    else startNew(draft.date);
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
    row.querySelector("output")!.textContent = String(v);
    const body = BODY_AREAS.some((a) => a.key === key);
    row.classList.toggle("high", body && v >= BODY_THRESHOLD);
  });
  const ready = q("#ci-ready");
  const high = areasAtThreshold(draft);
  ready.textContent = high.length
    ? `${BODY_THRESHOLD}+ in: ${high.join(", ")}. Go light on that area today.`
    : `No area at ${BODY_THRESHOLD} or above.`;
  ready.classList.toggle("warn", high.length > 0);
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
  const cols: ScoreKey[] = [
    "general_feeling", "tap_finger", "tap_wrist", "tap_arm", "tap_shoulder", "aim_wrist", "aim_arm",
    "fatigue", "focus", "motivation", "sleep_quality", "caffeine",
  ];
  const rows = [...all].reverse().slice(0, 30).map((c) => {
    const tr = el("tr", {}, [el("td", {}, [c.date]), el("td", {}, [c.time || ""])]);
    for (const k of cols) {
      const v = c.scores[k];
      const td = el("td", { class: "n" }, [v === undefined || v === null ? "" : String(v)]);
      if (BODY_AREAS.some((a) => a.key === k) && v >= BODY_THRESHOLD) td.classList.add("high");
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
  if (!rows.length) rows.push(el("tr", {}, [el("td", { colSpan: 14, class: "none" }, ["No check-ins yet."])]));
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
  isNew = false;
  paint(`Saved ${c.date}${c.time ? " " + c.time : ""}.`);
}

function startNew(date: string) {
  const now = new Date();
  draft = blank(date, localTime(now));
  isNew = true;
  paint(ofDay(date).length ? "New check-in. Sleep and caffeine are carried over from earlier today." : "New check-in.");
}

function openDay(date: string) {
  const day = ofDay(date);
  if (day.length) open(day[day.length - 1]);
  else startNew(date);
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
    await saveCheckin(entry);
    all = await loadCheckins();
    open(all.find((c) => c.id === entry.id) ?? entry);
    q("#ci-status").textContent = "Saved.";
  } catch (err) {
    q("#ci-status").textContent = `Not saved: ${err}`;
  } finally {
    button.disabled = false;
  }
}

export async function initCheckin(panel: HTMLElement) {
  root = panel;
  build();
  draft = blank(localDate(new Date()), localTime(new Date()));
  try {
    all = await loadCheckins();
    openDefault();
  } catch (err) {
    paint(`Check-ins could not be loaded: ${err}`);
    q<HTMLButtonElement>("#ci-save").disabled = true;
  }
  const where = await dataFolder().catch(() => null);
  q("#ci-where").textContent = where
    ? `Check-ins are kept on this PC only, in ${where}. They are never uploaded.`
    : "Check-ins are kept on this PC only. They are never uploaded.";
}
