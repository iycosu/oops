// The Play inspector's two prediction boxes (iyc 2026-12-17). Each fills itself when its answer arrives, so the
// inspector (shared ground) only places them. In the desktop app they stay empty until predictions are switched on.

import type { Play } from "../data/plays";
import { modList } from "../data/plays";
import { askKey, playPredictionsFor, predictionsFor, progressOf } from "../features/predictions";
import { currentPlayer } from "./player";
import { BOARDS } from "../data/worth";
import { bySkillOn } from "./by-skill";
import { ACCURACY_NOTE, PP_NOTE, TOO_FEW, bySkillTable, marksTable, nextAttempts, pastLimits, progressLine } from "./prediction";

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
    if (!g.ready) return tooFew(s, "Predicted and played");
    const pp = got?.get(p.replay_hash);
    s.append(h2("Predicted and played"));
    if (!pp) {
      const line = progressLine(g);
      s.append(line ?? hint("This play has no prediction: there were too few plays before it to make one."));
    } else {
      s.append(marksTable(pp.predicted, pp.played));
      if (!pp.played.complete) s.append(hint("This play stopped early, so what was played covers only the notes reached and is not set against the prediction."));
      s.append(hint(`Made before the play, from your plays before it, so it knows nothing of what happened in it. ${ACCURACY_NOTE}`));
    }
    s.hidden = false;
  })();
  return s;
}

/** Mods a prediction can be asked for: none with their own settings (a changed speed, say). */
function plainMods(p: Play): string | null {
  const m = modList(p);
  if (m.some((x) => x.length > 2)) return null;
  return m.sort().join("");
}

/** Map analysis: the prediction for your next play of this map under these mods. */
export function mapPredictionBox(p: Play, aloneMods: string | null): HTMLElement {
  const s = box("pi-map-predicted");
  const player = currentPlayer();
  const mods = aloneMods ?? plainMods(p);
  if (!player || !p.map_hash) return s;
  void (async () => {
    const g = await progressOf(player).catch(() => null);
    if (!g || !s.isConnected) return;
    if (!g.ready) return tooFew(s, "Predicted for your next play");
    s.append(h2("Predicted for your next play"));
    if (mods === null) {
      s.append(hint("No prediction for mods with their own settings, such as a changed speed."));
      s.hidden = false;
      return;
    }
    const ask = { map_hash: p.map_hash!, mods };
    const bySkill = bySkillOn(); // the map's "By skill" switch also splits the prediction by skill (iyc 2026-12-17)
    const got = await predictionsFor(player, [ask], bySkill).catch(() => null);
    const pr = got?.get(askKey(ask));
    if (!s.isConnected) return;
    if (!pr) {
      s.append(hint("No prediction for this map could be made."));
    } else {
      s.append(marksTable(pr));
      const next = nextAttempts(pr.next_attempts);
      if (next) s.append(next);
      else {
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

/** A new player's box: why it is empty. */
function tooFew(s: HTMLElement, title: string) {
  s.append(h2(title), hint(TOO_FEW));
  s.hidden = false;
}
