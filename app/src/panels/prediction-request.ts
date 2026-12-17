// An AI agent's prediction request, pasted where a session is pasted (iyc 2026-12-17: "a place for the ai session
// to create a short list of maps it would like real predictions on, in the pasted session area", up to 100 maps).
//
// The player pastes the request; the app works the predictions out, writes them where an agent with access to the
// app's data folder reads them, and offers a copy for an agent without. The request does not replace a session:
// the player pastes the session itself a moment later.

import { parsePredictionRequest, type PredictionAnswer, type PredictionAnswers, type PredictionAsk } from "../data/prediction-request";
import type { Player } from "../data/player";
import { answerRequest } from "../features/predictions";
import { osuButton } from "../osu-link";
import { ACCURACY_NOTE } from "./prediction";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { class?: string } = {}, children: (Node | string)[] = []): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  Object.assign(node, rest);
  if (cls) node.className = cls;
  node.append(...children);
  return node;
}

let asked: PredictionAsk[] = [];
let answers: PredictionAnswers | null = null;
let working = false;
let problem = "";
let run = 0;

/** Read a pasted request and work it out; `repaint` is called as it goes. Throws nothing: a problem is shown. */
export async function runRequest(player: Player, pasted: string, repaint: () => void) {
  try {
    asked = parsePredictionRequest(pasted);
  } catch (err) {
    [problem, answers] = [err instanceof Error ? err.message : String(err), null];
    return repaint();
  }
  const mine = ++run;
  [working, problem, answers] = [true, "", null];
  repaint();
  try {
    const got = await answerRequest(player, asked);
    if (mine !== run) return;
    answers = got;
    if (!got) problem = "Predictions can only be worked out in the desktop app.";
  } catch (err) {
    if (mine !== run) return;
    problem = `The predictions could not be worked out: ${err}`;
  }
  working = false;
  repaint();
}

export function clearRequest() {
  run++;
  [asked, answers, working, problem] = [[], null, false, ""];
}

const REASON: Record<NonNullable<PredictionAnswer["reason"]>, string> = {
  not_in_library: "Not on this PC: download it in osu!, then paste the request again",
  no_prediction: "No prediction: the map's file is gone, or the model doesn't score it under these mods",
  not_ready: "No prediction yet: your own numbers aren't made",
};

const label = (a: PredictionAnswer) => a.name ?? `Beatmap ${a.map}`;

/** Copy text, through the clipboard or the page. */
function copyButton(text: string): HTMLButtonElement {
  const b = el("button", { type: "button", class: "set-button", textContent: "Copy the answers" });
  b.addEventListener("click", async () => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const area = el("textarea", { value: text });
      document.body.append(area);
      area.select();
      ok = document.execCommand("copy");
      area.remove();
    }
    b.textContent = ok ? "Copied" : "Could not copy";
    window.setTimeout(() => (b.textContent = "Copy the answers"), 2500);
  });
  return b;
}

/** What came back, or the working state; null when no request is in hand. */
export function requestBox(repaint: () => void): HTMLElement | null {
  if (!working && !answers && !problem) return null;
  const close = el("button", { type: "button", class: "sb-link", textContent: "Close" });
  close.addEventListener("click", () => (clearRequest(), repaint()));
  const parts: (Node | string)[] = [el("div", { class: "pq-head" }, [el("h2", {}, ["Prediction request"]), close])];
  if (working) {
    parts.push(el("progress", { class: "tr-bar" }), el("p", { class: "hint" }, [`Working out predictions for ${asked.length} ${asked.length === 1 ? "map" : "maps"}. A map not predicted before takes about half a second, so this can take up to a minute.`]));
    return el("section", { class: "ci-sub pq-box" }, parts);
  }
  if (problem) {
    parts.push(el("p", { class: "cs-warn" }, [problem]));
    return el("section", { class: "ci-sub pq-box" }, parts);
  }
  const a = answers!;
  const got = a.maps.filter((m) => m.prediction);
  const missing = a.maps.filter((m) => !m.prediction);
  parts.push(el("p", { class: "pq-sum" }, [el("strong", {}, [`${got.length} of ${a.maps.length}`]), ` ${a.maps.length === 1 ? "map has" : "maps have"} a prediction.`]));
  if (!a.ready) parts.push(el("p", { class: "cs-warn" }, ["Your own numbers aren't made yet, so no map could be predicted. Predictions switch on in a later update."]));
  if (missing.length && a.ready) {
    const rows = missing.map((m) => {
      const link = m.reason === "not_in_library" ? osuButton(m.map) : null;
      return el("li", {}, [el("strong", {}, [label(m)]), m.mods ? ` +${m.mods}` : "", `: ${REASON[m.reason ?? "no_prediction"]}`, ...(link ? [" ", link] : [])]);
    });
    parts.push(el("span", { class: "pr-head" }, ["Without a prediction"]), el("ul", { class: "pq-missing" }, rows));
  }
  const { file, ...forAgent } = a; // what an agent expects: the file's content
  parts.push(
    el("p", { class: "hint" }, ["The answers are saved in ", el("code", {}, [file]), ". If your AI can read that folder, just tell it you're done. If not, copy the answers and paste them to it."]),
    copyButton(JSON.stringify(forAgent)),
  );
  if (got.length) {
    const body = got.map((m) => {
      const f = m.prediction!.predicted_for_this_player;
      return el("tr", {}, [
        el("td", {}, [label(m)]),
        el("td", {}, [m.mods || "No mod"]),
        el("td", { class: "n" }, [`${f.accuracy.toFixed(2)}%`]),
        el("td", { class: "n" }, [f.misses.toFixed(1)]),
        el("td", { class: "n" }, [f.ur === null ? "—" : f.ur.toFixed(1)]),
      ]);
    });
    parts.push(
      el("details", { class: "tr-format" }, [
        el("summary", {}, ["What was predicted for you"]),
        el("table", { class: "pr-table" }, [
          el("thead", {}, [el("tr", {}, ["Map", "Mods", "Accuracy (notes only)", "Misses", "UR"].map((h, i) => el("th", { class: i > 1 ? "n" : "" }, [h])))]),
          el("tbody", {}, body),
        ]),
        el("p", { class: "hint" }, [ACCURACY_NOTE]),
      ]),
    );
  }
  parts.push(el("p", { class: "hint" }, ["When your AI sends the session, paste it in the box below."]));
  return el("section", { class: "ci-sub pq-box" }, parts);
}
