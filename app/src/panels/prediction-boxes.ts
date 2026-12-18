// The Play inspector's two prediction boxes (iyc 2026-12-17). Each fills itself when its answer arrives, so the
// inspector (shared ground) only places them. In the desktop app they stay empty until predictions are switched on.

import type { Play } from "../data/plays";
import { modList } from "../data/plays";
import { predictionKey } from "../data/predictions";
import { playPredictionsFor, predictionsFor, progressOf } from "../features/predictions";
import { currentPlayer } from "./player";
import { BOARDS } from "../data/worth";
import { bySkillOn } from "./by-skill";
import { ACCURACY_NOTE, PP_NOTE, bySkillTable, lowConfidence, notReadyText, marksTable, nextAttempts, pastLimits, progressLine } from "./prediction";

function box(id: string): HTMLElement {
  const s = document.createElement("section");
  s.className = "ci-sub pr-section";
  s.id = id;
  s.hidden = true; // shown once there is something to show
  return s;
}

function h2(text: string): HTMLElement {
  const h = document.createElement("h2");
  h.textContent = text;
  return h;
}

function hint(text: string): HTMLElement {
  const p = document.createElement("p");
  p.className = "hint";
  p.textContent = text;
  return p;
}

/** This play: what was predicted for it from the plays before it, and what was played. */
export function playPredictionBox(p: Play): HTMLElement {
  const s = box("pi-predicted");
  const player = currentPlayer();
  if (!player || !p.replay_hash) return s;
  void (async () => {
    const [got, g] = await Promise.all([playPredictionsFor(player, [p.replay_hash]).catch(() => null), progressOf(player).catch(() => null)]);
    if (!g || !s.isConnected) return;
    if (!g.ready) return tooFew(s, "Predicted and played", g);
    const pp = got?.get(p.replay_hash);
    s.append(h2("Predicted and played"));
    if (!pp) {
      const line = progressLine(g);
      s.append(line ?? hint("This play has no prediction: there were too few plays before it to make one."));
    } else {
      const low = lowConfidence(pp.predicted);
      if (low) s.append(low);
      s.append(marksTable(pp.predicted, pp.played));
      if (!pp.played.complete) s.append(hint("This play stopped early, so what was played covers only the notes reached and is not set against the prediction."));
      s.append(hint(`Made before the play, from your plays before it, so it knows nothing of what happened in it. ${ACCURACY_NOTE}`));
    }
    s.hidden = false;
  })();
  return s;
}

/** The play's mods as the trainers write them ("HDDT"), without their settings. */
const modLetters = (p: Play) => modList(p).map((x) => x.slice(0, 2)).sort().join("");
const hasSettings = (p: Play) => modList(p).some((x) => x.length > 2);

/**
 * The settings of mods with their own (a changed speed, say), exactly as the core's map key has them: the third part
 * of this play's stored prediction key (app session, Dec 17). Null when the play has no stored prediction.
 */
async function settingsOf(player: NonNullable<ReturnType<typeof currentPlayer>>, p: Play): Promise<string | null> {
  if (!p.replay_hash) return null;
  const got = await playPredictionsFor(player, [p.replay_hash]).catch(() => null);
  return got?.get(p.replay_hash)?.predicted.key[2] || null;
}

/** Map analysis: the prediction for your next play of this map under these mods. */
export function mapPredictionBox(p: Play, aloneMods: string | null): HTMLElement {
  const s = box("pi-map-predicted");
  const player = currentPlayer();
  const mods = aloneMods ?? modLetters(p);
  if (!player || !p.map_hash) return s;
  void (async () => {
    const g = await progressOf(player).catch(() => null);
    if (!g || !s.isConnected) return;
    if (!g.ready) return tooFew(s, "Predicted for your next play", g);
    s.append(h2("Predicted for your next play"));
    // mods with their own settings are asked with the settings of this play's stored prediction (not yet tried on a real play)
    const settings = aloneMods === null && hasSettings(p) ? await settingsOf(player, p) : "";
    if (settings === null) {
      s.append(hint("No prediction yet for these mod settings: it comes once this play has its own prediction."));
      s.hidden = false;
      return;
    }
    const ask = { map_hash: p.map_hash!, mods, ...(settings ? { settings } : {}) };
    const bySkill = bySkillOn(); // the map's "By skill" switch also splits the prediction by skill (iyc 2026-12-17)
    const got = await predictionsFor(player, [ask], bySkill).catch(() => null);
    const pr = got?.get(predictionKey(ask));
    if (!s.isConnected) return;
    if (!pr) {
      s.append(hint("No prediction for this map could be made."));
    } else {
      // on a map played before, the next attempts are the better guess of the next play, so they come first
      // (model session round 17; iyc 2026-12-17: "YES"); the model session's sentences under each
      const next = nextAttempts(pr.next_attempts);
      if (next) s.append(next, hint("Your next attempts: the same as below, moved by how your earlier plays of this map went and by how much a repeat usually helps. On a map you have played, this is the better guess of your next play."));
      const low = lowConfidence(pr);
      if (low) s.append(low);
      s.append(marksTable(pr));
      s.append(hint("Predicted for you: what your play of a map like this is expected to be, not counting your earlier plays of this map."));
      if (!next) {
        const line = progressLine(g);
        if (line) s.append(hint("Your next attempts show once every earlier play of this map is worked through."), line);
      }
      const skills = bySkill ? bySkillTable(pr, new Map(BOARDS.map((b) => [b.id, b.name]))) : null;
      if (skills) s.append(skills);
      const limits = pastLimits(pr);
      if (limits) s.append(limits);
      s.append(hint(typeof pr.predicted_for_this_player.pp === "number" ? `${ACCURACY_NOTE} ${PP_NOTE}` : ACCURACY_NOTE));
    }
    s.hidden = false;
  })();
  return s;
}

/** Why the box is empty: too few plays, or the own numbers still to be made. Nothing when the work is off. */
function tooFew(s: HTMLElement, title: string, g: Parameters<typeof notReadyText>[0]) {
  const t = notReadyText(g);
  if (!t) return;
  s.append(h2(title), hint(t));
  s.hidden = false;
}
