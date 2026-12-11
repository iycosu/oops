// The "Which player are you?" window. Shown on first run, and again from Settings.

import { FoundPlayer, Player, SIGNED_OUT_ID, findPlayers, loadPlayer, playerLabel, savePlayer } from "../data/player";
import { sourceChooser } from "./source";

let overlay: HTMLElement | null = null;
let current: Player | null = null;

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

const count = (n: number, one: string, many: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The player the app is set to, or null before one is chosen. */
export function currentPlayer(): Player | null {
  return current;
}

function announce() {
  document.dispatchEvent(new CustomEvent("oops:player-changed", { detail: current }));
}

function close() {
  overlay?.remove();
  overlay = null;
}

async function choose(player: Player, status: HTMLElement) {
  try {
    await savePlayer(player);
    current = player;
    close();
    announce();
  } catch (err) {
    status.textContent = `That could not be saved: ${err}`;
  }
}

function playerButton(p: FoundPlayer, status: HTMLElement): HTMLElement {
  const signedOut = p.user_id === SIGNED_OUT_ID;
  const b = el("button", { type: "button", class: "pl-choice" }, [
    el("span", { class: "pl-name" }, [p.username || "(no name saved)"]),
    el("span", { class: "pl-id" }, [signedOut ? "Plays made while signed out" : p.user_id === 0 ? "Plays made as osu!lazer's Guest" : p.user_id < 0 ? "osu!stable player" : `ID ${p.user_id}`]),
    el("span", { class: "pl-count" }, [count(p.with_replay, "replay", "replays")]),
  ]);
  if (current?.user_id === p.user_id) b.classList.add("current");
  b.addEventListener("click", () => choose({ user_id: p.user_id, username: p.username }, status));
  return b;
}

/** Open the window. `canCancel` is false on first run, when a player must be chosen. */
export async function openPlayerPicker(canCancel: boolean) {
  close();
  const status = el("p", { class: "hint pl-status" });
  status.setAttribute("role", "status");
  const list = el("div", { class: "pl-list" }, [el("p", { class: "hint" }, ["Looking through your osu! data…"])]);
  const idInput = el("input", { type: "text", id: "pl-id", inputMode: "numeric", placeholder: "e.g. 1234567", autocomplete: "off" });
  const useId = el("button", { type: "button", class: "pl-use", textContent: "Use this ID" });
  let found: FoundPlayer[] = [];

  const submitId = () => {
    const text = idInput.value.trim();
    if (!/^\d{1,10}$/.test(text)) {
      status.textContent = "A player ID is a number, with no letters or spaces.";
      return;
    }
    const id = Number(text);
    const match = found.find((p) => p.user_id === id);
    choose({ user_id: id, username: match?.username ?? null }, status);
  };
  useId.addEventListener("click", submitId);
  idInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") submitId();
  });

  const intro = el("p", {}, ["These are the players with replays saved in your osu!lazer data, most replays first. Pick yourself."]);
  // the other game: a player who only has osu!stable can't get past this window without it
  const other = el("details", { class: "src-details" }, [
    el("summary", {}, ["Playing on osu!stable? Read from it instead of osu!lazer"]),
    sourceChooser(() => void openPlayerPicker(canCancel), () => current?.username ?? null),
  ]);
  const box = el("div", { class: "pl-box" }, [
    el("h1", { id: "pl-title" }, ["Which player are you?"]),
    intro,
    el("p", { class: "pl-only" }, [
      "All data in oO!ps will come only from this player: everything it shows and tracks.",
    ]),
    list,
    el("div", { class: "pl-manual" }, [
      el("label", { htmlFor: "pl-id" }, ["Not in the list? Enter your player ID number"]),
      el("div", { class: "pl-manualrow" }, [idInput, useId]),
      el("p", { class: "hint" }, ["Your ID is the number at the end of your profile's address on the osu! website."]),
    ]),
    other,
    status,
  ]);
  if (canCancel) {
    const cancel = el("button", { type: "button", class: "pl-cancel", textContent: "Cancel" });
    cancel.addEventListener("click", close);
    box.append(cancel);
  }
  overlay = el("div", { class: "pl-overlay" }, [box]);
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");
  overlay.setAttribute("aria-labelledby", "pl-title");
  if (canCancel) {
    overlay.addEventListener("keydown", (e) => {
      if (e.key === "Escape") close();
    });
  }
  document.body.append(overlay);

  try {
    const result = await findPlayers();
    if (result.source === "stable") {
      intro.textContent = "These are the players with replays saved by osu!stable, most replays first. Pick yourself.";
      other.querySelector("summary")!.textContent = "Reading from osu!stable. Change where plays are read from";
    }
    found = result.players.filter((p) => p.with_replay > 0);
    if (found.length) {
      list.replaceChildren(...found.map((p) => playerButton(p, status)));
      (list.querySelector<HTMLElement>(".current") ?? list.querySelector<HTMLElement>("button"))?.focus();
    } else {
      list.replaceChildren(
        el("p", { class: "hint" }, [`No saved replays were found in ${result.osu_folder}. You can still enter your player ID below.`]),
      );
      idInput.focus();
    }
  } catch (err) {
    const retry = el("button", { type: "button", class: "pl-use", textContent: "Try again" });
    retry.addEventListener("click", () => openPlayerPicker(canCancel));
    list.replaceChildren(
      el("p", { class: "pl-error" }, [`Your osu! data could not be read: ${err}`]),
      el("p", { class: "hint" }, ["You can still enter your player ID below, or try again."]),
      retry,
    );
  }
}

/** Load the saved player; on first run, ask. */
export async function initPlayer() {
  try {
    current = await loadPlayer();
  } catch {
    current = null;
  }
  announce();
  if (!current) await openPlayerPicker(false);
}

export { playerLabel };
