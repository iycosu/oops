// The settings panel. For now: the theme.

import { STRAIN_WARNING, setStrainOn, strainOn } from "../data/strain";
import {
  DEFAULT_TEXT_SIZE,
  THEMES,
  ThemeId,
  currentTextSize,
  getSetting,
  loadTextSize,
  loadTheme,
  saveTextSize,
  saveTheme,
  showTextSize,
  showTheme,
  stepTextSize,
} from "../data/settings";
import { LIBRARY_BACKGROUND_SETTING } from "../data/library-background";
import { DISCORD, openLink } from "../data/links";
import { checkCore, loadLevels, exportPlays, guestPlaysOn, setGuestPlays, judgeWorkers, mostJudgeWorkers, saveJudgeWorkers, type ExportResult } from "../data/plays";
import { currentPlayer, openPlayerPicker, playerLabel } from "./player";
import { loadSizes, purgeRatings, sizeLines, sizeText, trimMaps, trimPlan, untrimAll } from "../data/storage";
import { loadTrainerData } from "../data/trainer";
import { sourceChooser } from "./source";
import { claudeLinkChooser } from "./claude-link";
import { statusChooser } from "./statuses";
import { SIMILAR_NOTES, hotkeyChooser } from "./hotkey";
import { SIMILAR_HOTKEY_SETTING } from "../data/hotkey";
import { lastSimilar } from "../features/similar-key";

export async function initSettings(panel: HTMLElement) {
  const status = document.createElement("p");
  status.className = "hint";
  status.setAttribute("role", "status");

  const choices = document.createElement("div");
  choices.className = "theme-choices";
  choices.setAttribute("role", "radiogroup");
  choices.setAttribute("aria-label", "Theme");

  const buttons = new Map<ThemeId, HTMLButtonElement>();
  const mark = (current: ThemeId) => {
    buttons.forEach((b, id) => b.setAttribute("aria-checked", String(id === current)));
  };

  for (const theme of THEMES) {
    const swatch = document.createElement("span");
    swatch.className = "theme-swatch";
    swatch.dataset.theme = theme.id; // drawn in that theme's own colours
    swatch.append(document.createElement("i"), document.createElement("i"));

    const name = document.createElement("strong");
    name.textContent = theme.label;
    const note = document.createElement("span");
    note.className = "theme-note";
    note.textContent = theme.note;

    const b = document.createElement("button");
    b.type = "button";
    b.className = "theme-choice";
    b.setAttribute("role", "radio");
    b.append(swatch, name, note);
    b.addEventListener("click", async () => {
      mark(theme.id);
      try {
        await saveTheme(theme.id);
        status.textContent = "";
      } catch (err) {
        status.textContent = `The theme is showing but could not be saved: ${err}`;
      }
    });
    buttons.set(theme.id, b);
    choices.append(b);
  }

  const heading = document.createElement("h1");
  heading.textContent = "Settings";
  const box = document.createElement("section");
  box.className = "ci-sub";
  const label = document.createElement("h2");
  label.textContent = "Theme";
  box.append(label, choices, status);

  // Player
  const playerBox = document.createElement("section");
  playerBox.className = "ci-sub";
  const playerHead = document.createElement("h2");
  playerHead.textContent = "Player";
  const playerNow = document.createElement("p");
  playerNow.className = "set-player";
  const playerNote = document.createElement("p");
  playerNote.className = "hint";
  playerNote.textContent = "All data in oO!ps comes only from this player.";
  const change = document.createElement("button");
  change.type = "button";
  change.className = "set-button";
  change.textContent = "Change player";
  change.addEventListener("click", () => openPlayerPicker(true));
  const showPlayer = () => {
    const p = currentPlayer();
    playerNow.textContent = p ? playerLabel(p) : "No player chosen yet.";
    change.textContent = p ? "Change player" : "Choose player";
  };
  document.addEventListener("oops:player-changed", showPlayer);
  showPlayer();
  // guest plays: beside the player choice, since it decides whose plays the app holds
  const guestRow = document.createElement("div");
  guestRow.className = "set-guests";
  const guestLabel = document.createElement("span");
  guestLabel.textContent = "Include guest plays";
  const guestSeg = document.createElement("div");
  guestSeg.className = "ci-seg";
  guestSeg.setAttribute("role", "group");
  guestSeg.setAttribute("aria-label", "Include guest plays");
  const guestButtons = [false, true].map((on) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = on ? "On" : "Off";
    b.setAttribute("aria-pressed", String(guestPlaysOn() === on));
    b.addEventListener("click", () => {
      setGuestPlays(on);
      guestButtons.forEach((x, i) => x.setAttribute("aria-pressed", String((i === 1) === on)));
    });
    return b;
  });
  guestSeg.append(...guestButtons);
  guestRow.append(change, guestLabel, guestSeg);
  const guestNote = document.createElement("p");
  guestNote.className = "hint";
  guestNote.textContent =
    "Plays saved while nobody was signed in. Switch on only if they were yours; they never move your levels or boards.";
  playerBox.append(playerHead, playerNow, playerNote, guestRow, guestNote);

  // Where plays are read from: osu!lazer, or an osu!stable installation
  const sourceBox = document.createElement("section");
  sourceBox.className = "ci-sub";
  const sourceHead = document.createElement("h2");
  sourceHead.textContent = "Where plays are read from";
  const sourceNote = document.createElement("p");
  sourceNote.className = "hint";
  sourceNote.textContent = "After a change, oO!ps asks which player you are again.";
  // a new source has its own players: the player must be chosen again, with no way round it
  sourceBox.append(sourceHead, sourceNote, sourceChooser(() => void openPlayerPicker(false), () => currentPlayer()?.username ?? null));

  // The "next map" hotkey for a pasted training session
  const hotkeyBox = document.createElement("section");
  hotkeyBox.className = "ci-sub";
  const hotkeyHead = document.createElement("h2");
  hotkeyHead.textContent = "Next map hotkey";
  hotkeyBox.append(hotkeyHead, hotkeyChooser());

  // The "similar map" hotkey (round 13; iyc 2026-12-13), with what its last press did
  const similarBox = document.createElement("section");
  similarBox.className = "ci-sub";
  const similarHead = document.createElement("h2");
  similarHead.textContent = "Similar map hotkey";
  const similarLast = document.createElement("p");
  similarLast.className = "hint";
  const showLast = () => {
    similarLast.textContent = lastSimilar() ? `Last press: ${lastSimilar().replace(/^Similar map: /, "")}` : "";
    similarLast.hidden = !lastSimilar();
  };
  showLast();
  document.addEventListener("oops:similar-said", showLast);
  similarBox.append(similarHead, hotkeyChooser(SIMILAR_HOTKEY_SETTING, SIMILAR_NOTES), similarLast);

  // The folder shared with Claude, in place of pasting (iyc 2026-12-28): off unless switched on
  const linkBox = document.createElement("section");
  linkBox.className = "ci-sub";
  const linkHead = document.createElement("h2");
  linkHead.textContent = "Claude link folder";
  const linkNote = document.createElement("p");
  linkNote.className = "hint";
  linkNote.textContent = "Lets Claude send a prediction request or a training session as a file. The app handles it as if you had pasted it.";
  linkBox.append(linkHead, linkNote, claudeLinkChooser());

  // Which maps count beyond ranked and approved: off unless ticked, with the disclaimer always in view
  const alsoBox = document.createElement("section");
  alsoBox.className = "ci-sub";
  const alsoHead = document.createElement("h2");
  alsoHead.textContent = "Maps that are not ranked";
  const alsoNote = document.createElement("p");
  alsoNote.className = "hint";
  alsoNote.textContent = "Only plays on ranked and approved maps count for your levels and top plays. Tick a kind of map to count plays on it as well.";
  const alsoSlot = document.createElement("div");
  alsoSlot.append(statusChooser(null));
  alsoBox.append(alsoHead, alsoNote, alsoSlot);
  // the statuses on offer come with the player's levels (they are the model release's list)
  const fillAlso = async () => {
    try {
      const who = currentPlayer();
      if (who) alsoSlot.replaceChildren(statusChooser(await loadLevels(who)));
    } catch {
      // the box keeps saying it is not available yet
    }
  };
  void fillAlso();
  document.addEventListener("oops:player-changed", () => void fillAlso());

  // Text size
  const sizeBox = document.createElement("section");
  sizeBox.className = "ci-sub";
  const sizeHead = document.createElement("h2");
  sizeHead.textContent = "Text size";
  const sizeRow = document.createElement("div");
  sizeRow.className = "set-size";
  const sizeNow = document.createElement("output");
  sizeNow.className = "set-size-now";
  const sizeStatus = document.createElement("p");
  sizeStatus.className = "hint";
  sizeStatus.setAttribute("role", "status");
  const sizeButton = (text: string, label: string, next: () => number) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "set-button";
    b.textContent = text;
    b.setAttribute("aria-label", label);
    b.addEventListener("click", async () => {
      try {
        await saveTextSize(next());
        sizeStatus.textContent = "";
      } catch (err) {
        sizeStatus.textContent = `The size is showing but could not be saved: ${err}`;
      }
    });
    return b;
  };
  const smaller = sizeButton("A−", "Smaller text", () => stepTextSize(currentTextSize(), -1));
  const bigger = sizeButton("A+", "Bigger text", () => stepTextSize(currentTextSize(), 1));
  const standard = sizeButton("Standard size", "Standard text size", () => DEFAULT_TEXT_SIZE);
  const showSize = () => {
    const s = currentTextSize();
    sizeNow.textContent = `${s}%`;
    smaller.disabled = stepTextSize(s, -1) === s;
    bigger.disabled = stepTextSize(s, 1) === s;
    standard.disabled = s === DEFAULT_TEXT_SIZE;
  };
  document.addEventListener("oops:text-size", showSize);
  showSize();
  sizeRow.append(smaller, sizeNow, bigger, standard);
  const sizeNote = document.createElement("p");
  sizeNote.className = "hint";
  sizeNote.textContent = "Also from the keyboard, on any screen: Ctrl + bigger, Ctrl - smaller, Ctrl 0 standard.";
  sizeBox.append(sizeHead, sizeRow, sizeNote, sizeStatus);

  // Judging speed
  const speedBox = document.createElement("section");
  speedBox.className = "ci-sub";
  const speedHead = document.createElement("h2");
  speedHead.textContent = "Judging speed";
  const speedRow = document.createElement("div");
  speedRow.className = "ci-seg";
  speedRow.setAttribute("role", "group");
  speedRow.setAttribute("aria-label", "Processor cores used for judging");
  const most = mostJudgeWorkers();
  const steps = [...new Set([1, 2, 4, 6, 8, 12, 16].filter((n) => n < most).concat(most))];
  const speedButtons = steps.map((n) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = n === 1 ? "1 core" : `${n} cores`;
    b.addEventListener("click", () => {
      saveJudgeWorkers(n);
      speedButtons.forEach((x, i) => x.setAttribute("aria-pressed", String(steps[i] === n)));
    });
    b.setAttribute("aria-pressed", String(n === judgeWorkers()));
    return b;
  });
  speedRow.append(...speedButtons);
  const speedNote = document.createElement("p");
  speedNote.className = "hint";
  speedNote.textContent = "Cores judging your plays at once. More is faster, but osu! may stutter if you play meanwhile.";
  speedBox.append(speedHead, speedRow, speedNote);

  // Strain: off unless the player switches it on, with the words it must carry
  const strainBox = document.createElement("section");
  strainBox.className = "ci-sub";
  const strainHead = document.createElement("h2");
  strainHead.textContent = "Strain tab (off unless you switch it on)";
  const strainNote = document.createElement("div");
  strainNote.className = "st-warn";
  for (const line of STRAIN_WARNING) {
    const p = document.createElement("p");
    p.textContent = line;
    strainNote.append(p);
  }
  const strainWhat = document.createElement("p");
  strainWhat.className = "hint";
  strainWhat.textContent = "The Strain tab estimates, from your replays, how much your tapping hand and your aiming hand were asked for in each session and day, against your own recent limits. Nothing is measured while it is off. Switching it on adds the tab and then measures your plays, the ones from before included, in the background (a minute or two for a long history).";
  const strainRow = document.createElement("div");
  strainRow.className = "ci-seg";
  strainRow.setAttribute("role", "group");
  strainRow.setAttribute("aria-label", "Strain tab");
  const strainButtons = [false, true].map((on) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = on ? "On: I have read the above" : "Off";
    b.setAttribute("aria-pressed", String(strainOn() === on));
    b.addEventListener("click", () => {
      setStrainOn(on);
      strainButtons.forEach((x, i) => x.setAttribute("aria-pressed", String((i === 1) === on)));
    });
    return b;
  });
  strainRow.append(...strainButtons);
  strainBox.append(strainHead, strainNote, strainWhat, strainRow);

  // Export
  const exportBox = document.createElement("section");
  exportBox.className = "ci-sub";
  const exportHead = document.createElement("h2");
  exportHead.replaceChildren("Send your plays to the ", Object.assign(document.createElement("span"), { className: "brand", textContent: "oO!ps" }), " model");
  const exportNote = document.createElement("p");
  exportNote.className = "hint";
  exportNote.textContent =
    "Puts your usable replays in a zip in your Downloads folder. oO!ps sends nothing; you pass the file on yourself (ask in the Discord where).";
  const exportStatus = document.createElement("p");
  exportStatus.className = "hint";
  exportStatus.setAttribute("role", "status");
  const exportButton = document.createElement("button");
  exportButton.type = "button";
  exportButton.className = "set-button";
  exportButton.textContent = "Make the file";
  const exportAgain = document.createElement("button");
  exportAgain.type = "button";
  exportAgain.className = "sb-link";
  exportAgain.textContent = "Start over: include everything again next time";
  exportAgain.hidden = true;
  const mb = (bytes?: number) => (typeof bytes === "number" ? `${(bytes / 1_048_576).toFixed(1)} MB` : "");
  const say = (r: ExportResult, made: boolean) => {
    const gone = r.files_gone ? ` ${r.files_gone} more can't be included because their files are no longer on this PC.` : "";
    const before = r.already_sent ? ` ${r.already_sent.toLocaleString("en-US")} went into earlier files.` : "";
    exportAgain.hidden = !r.already_sent;
    exportButton.disabled = !r.plays;
    if (!r.levels_known) return (exportStatus.textContent = "Your levels have not been worked out yet (open the Skills tab once your plays are judged); until then there is nothing to choose from.");
    const maps = r.maps ? ` and ${r.maps.toLocaleString("en-US")} beatmaps` : "";
    if (made && r.file) return (exportStatus.textContent = `Done: ${r.plays.toLocaleString("en-US")} plays${maps}, ${mb(r.bytes)}. The file is ${r.file}.${gone}`);
    exportStatus.textContent = r.plays
      ? `${r.plays.toLocaleString("en-US")} plays${maps} are ready to go into a file.${before}${gone}`
      : `Nothing new to send.${before}${gone}`;
  };
  const count = (forget = false) => {
    const p = currentPlayer();
    if (!p) return void (exportStatus.textContent = "Choose your player first.");
    exportStatus.textContent = "Counting…";
    exportPlays(p, true, forget)
      .then((r) => say(r, false))
      .catch((err) => (exportStatus.textContent = `This can't be counted right now: ${err}`));
  };
  exportButton.addEventListener("click", () => {
    const p = currentPlayer();
    if (!p) return;
    exportButton.disabled = true;
    exportStatus.textContent = "Making the file… a full history can take a minute.";
    exportPlays(p, false)
      .then((r) => say(r, true))
      .catch((err) => {
        exportStatus.textContent = `The file could not be made: ${err}`;
        exportButton.disabled = false;
      });
  });
  exportAgain.addEventListener("click", () => count(true));
  document.addEventListener("oops:tab-shown", (e) => {
    if ((e as CustomEvent<string>).detail === "settings") count();
  });
  exportBox.append(exportHead, exportNote, exportButton, exportStatus, exportAgain);

  // Data management: how much room the app takes, and the two ways to cut the library down
  const dataBox = document.createElement("section");
  dataBox.className = "ci-sub";
  const dataHead = document.createElement("h2");
  dataHead.textContent = "Data management";
  const dataBody = document.createElement("div");
  const dataStatus = document.createElement("p");
  dataStatus.className = "hint";
  dataStatus.setAttribute("role", "status");
  dataBox.append(dataHead, dataBody, dataStatus);
  let trimBelow = 100;
  let trimAbove = 400;
  /** A button that asks once more before it acts: the first click changes its words, the second does it. */
  const twice = (text: string, sure: string, act: () => Promise<void>) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "set-button";
    b.textContent = text;
    let armed = false;
    b.addEventListener("click", async () => {
      if (!armed) {
        armed = true;
        b.textContent = sure;
        b.classList.add("set-danger");
        window.setTimeout(() => {
          if (!b.isConnected) return;
          armed = false;
          b.textContent = text;
          b.classList.remove("set-danger");
        }, 6000);
        return;
      }
      b.disabled = true;
      try {
        await act();
      } catch (err) {
        dataStatus.textContent = String(err);
      }
      document.dispatchEvent(new CustomEvent("oops:library-changed"));
      void showData();
    });
    return b;
  };
  const showData = async () => {
    const p = currentPlayer();
    try {
      const [sizes, background] = await Promise.all([loadSizes(), getSetting<unknown>(LIBRARY_BACKGROUND_SETTING, false).then((v) => v === true)]);
      const { lines, total } = sizeLines(sizes);
      const table = document.createElement("table");
      table.className = "set-sizes";
      for (const l of [...lines, { what: "Total (estimate)", bytes: total }]) {
        const tr = document.createElement("tr");
        const [a, b] = [document.createElement("td"), document.createElement("td")];
        a.textContent = l.what;
        b.textContent = sizeText(l.bytes);
        b.className = "n";
        tr.append(a, b);
        table.append(tr);
      }
      table.lastElementChild?.classList.add("set-total");
      const sizeNote = document.createElement("p");
      sizeNote.className = "hint";
      sizeNote.textContent = "What the app's files hold, added up. osu! itself and its maps are not counted, and the app never changes them.";

      // Purge
      const purgeHead = document.createElement("h3");
      purgeHead.textContent = "Purge map ratings";
      const purgeNote = document.createElement("p");
      purgeNote.className = "hint";
      purgeNote.textContent = `Forgets the Training tab's ${sizes.ratings.toLocaleString("en-US")} map ratings; rating the library again takes as long as the first time. Nothing else is touched.${background ? " Rating in the background is switched on in the Training tab, so it starts over by itself." : ""}`;
      const purge = twice("Purge map ratings", `Really forget ${sizes.ratings.toLocaleString("en-US")} ratings? Click again`, async () => {
        const n = await purgeRatings();
        dataStatus.textContent = `${n.toLocaleString("en-US")} ratings forgotten.`;
      });
      purge.disabled = sizes.ratings === 0;

      // Trim
      const trimHead = document.createElement("h3");
      trimHead.textContent = "Trim library";
      const trimNote = document.createElement("p");
      trimNote.className = "hint";
      trimNote.textContent =
        "Leaves maps far from your level out of the Training tab until you bring them back. They stay in osu! and in your plays.";
      const box = (value: number, set: (v: number) => void) => {
        const i = document.createElement("input");
        i.type = "number";
        i.className = "cs-num";
        [i.min, i.max, i.step, i.value] = ["0", "3000", "50", String(value)];
        i.addEventListener("change", () => {
          set(Math.max(0, Math.min(3000, Math.round(Number(i.value) || 0))));
          void showData();
        });
        return i;
      };
      const bounds = document.createElement("p");
      bounds.append("Keep maps from ", box(trimBelow, (v) => (trimBelow = v)), " points below my level to ", box(trimAbove, (v) => (trimAbove = v)), " points above it.");
      const trimRow = document.createElement("p");
      const preview = document.createElement("p");
      preview.className = "hint";
      if (!p) preview.textContent = "Choose your player first.";
      else {
        const [data, levels] = await Promise.all([loadTrainerData(p), loadLevels(p)]);
        const plan = trimPlan(data, levels, trimBelow, trimAbove);
        if (!plan.rated) preview.textContent = "No rated maps yet: rate your library in the Training tab first.";
        else {
          preview.textContent = `${plan.out.length.toLocaleString("en-US")} of ${plan.rated.toLocaleString("en-US")} rated maps are outside these bounds and would be set aside; ${(plan.rated - plan.out.length).toLocaleString("en-US")} would stay.`;
          const trim = twice(`Trim ${plan.out.length.toLocaleString("en-US")} maps`, `Really set ${plan.out.length.toLocaleString("en-US")} maps aside? Click again`, async () => {
            const n = await trimMaps(plan.out);
            dataStatus.textContent = `${n.toLocaleString("en-US")} maps set aside.`;
          });
          trim.disabled = plan.out.length === 0;
          trimRow.append(trim, " ");
        }
      }
      const back = document.createElement("button");
      back.type = "button";
      back.className = "set-button";
      back.textContent = `Bring ${sizes.trimmed.toLocaleString("en-US")} trimmed maps back`;
      back.disabled = sizes.trimmed === 0;
      back.addEventListener("click", async () => {
        try {
          const n = await untrimAll();
          dataStatus.textContent = `${n.toLocaleString("en-US")} maps brought back.`;
        } catch (err) {
          dataStatus.textContent = String(err);
        }
        document.dispatchEvent(new CustomEvent("oops:library-changed"));
        void showData();
      });
      trimRow.append(back);
      dataBody.replaceChildren(table, sizeNote, purgeHead, purgeNote, purge, trimHead, trimNote, bounds, preview, trimRow);
    } catch (err) {
      dataBody.replaceChildren();
      dataStatus.textContent = `Data management can't be shown: ${err}`;
    }
  };
  dataBody.textContent = "Adding up the files…";
  void showData();
  document.addEventListener("oops:player-changed", () => void showData());

  // Community
  const talkBox = document.createElement("section");
  talkBox.className = "ci-sub";
  const talkHead = document.createElement("h2");
  talkHead.textContent = "Testers' Discord";
  const talkNote = document.createElement("p");
  talkNote.className = "hint";
  talkNote.textContent = "Questions, problems and new versions are posted in the oO!ps Discord. The button opens it in your browser.";
  const talkStatus = document.createElement("p");
  talkStatus.className = "hint";
  talkStatus.setAttribute("role", "status");
  const talk = document.createElement("button");
  talk.type = "button";
  talk.className = "set-button";
  talk.textContent = "Open the oO!ps Discord";
  talk.addEventListener("click", async () => {
    try {
      await openLink(DISCORD);
      talkStatus.textContent = "";
    } catch (err) {
      talkStatus.textContent = `${err}. The address is ${DISCORD}`;
    }
  });
  talkBox.append(talkHead, talkNote, talk, talkStatus);

  // This install
  const aboutBox = document.createElement("section");
  aboutBox.className = "ci-sub";
  const aboutHead = document.createElement("h2");
  aboutHead.textContent = "This install";
  const coreLine = document.createElement("p");
  coreLine.className = "hint";
  coreLine.setAttribute("role", "status");
  coreLine.textContent = "Scoring core: checking…";
  aboutBox.append(aboutHead, coreLine);
  checkCore()
    .then((v) => {
      const maths = v.numpy && v.numpy !== "broken" ? `maths library ${v.numpy} working` : "maths library NOT working (tell the developer)";
      const pp = v.pp_lazer_version ? ` pp follows osu!lazer ${v.pp_lazer_version}'s formula.` : "";
      const model = v.stamp_text ? ` Model: ${v.stamp_text}.` : ` The model can't run in this install: ${v.stamp_error ?? "no reason given"}.`;
      const checked = v.reference_check?.passed ? " This build passed the model's reference check." : " This build has NOT been through the model's reference check; treat oO!ps numbers as unconfirmed.";
      coreLine.textContent = `Scoring core: working (${maths}). It judges plays on this PC; nothing is sent anywhere.${model}${checked}${pp}`;
    })
    .catch((err) => {
      coreLine.textContent = `Scoring core: not working. ${err}`;
    });

  panel.replaceChildren(heading, playerBox, sourceBox, alsoBox, hotkeyBox, similarBox, linkBox, box, sizeBox, speedBox, strainBox, exportBox, dataBox, talkBox, aboutBox);

  try {
    showTextSize(await loadTextSize());
  } catch {
    // the remembered size stays; the theme's message below covers a settings file that won't load
  }

  try {
    const saved = await loadTheme();
    showTheme(saved);
    mark(saved);
  } catch (err) {
    mark((document.documentElement.dataset.theme as ThemeId) ?? "purple");
    status.textContent = `Settings could not be loaded: ${err}`;
  }
}
