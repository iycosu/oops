// The Claude link folder (iyc 2026-12-28): Claude drops a prediction request or a training session as a file
// in "to app", and the app handles it as if it had been pasted and answers with a file in "from app".
//
// The desktop side (src-tauri/claude-link) looks in the folder once a second, reads the files as text, writes
// the replies and remembers which ids were handled, also after a restart. It deletes the link's own files 48 hours after they were handled. Here the text is read with the
// Pasted session box's own parsers, a prediction request is worked out, and a training session is handed to
// the screen that keeps sessions (`onClaudeSession`). Off until the player switches it on and names a folder.

import { invoke, isTauri } from "@tauri-apps/api/core";
import { PLAN_MARK, parsePlan, type Plan } from "./plan";
import { loadPlayer, type Player } from "./player";
import { answerPredictionRequest, isPredictionRequest, parsePredictionRequest, type PredictionAnswers, type PredictionAsk } from "./prediction-request";
import { getSetting, setSetting } from "./settings";
import { librarySync } from "./trainer";

/** The saved setting's id; its value is a ClaudeLink. */
export const CLAUDE_LINK_SETTING = "claude_link";
/** Heard on the page after each file that was handled, with a ClaudeFileHandled as its detail. */
export const CLAUDE_FILE_HANDLED = "oops:claude-file-handled";

export interface ClaudeLink {
  on: boolean;
  /** the folder's whole path; "to app" and "from app" are made inside it */
  folder: string;
}

export interface ClaudeLinkStatus {
  on: boolean;
  /** the two folders, once the link is open */
  to_app: string | null;
  from_app: string | null;
  /** why it does not work, in words for the player; null while it does */
  problem: string | null;
}

export interface ClaudeFile {
  id: string;
  /** null when the file is not readable as text */
  text: string | null;
  /** unchanged for a few seconds: no longer being written */
  settled: boolean;
}

export interface ClaudeSession {
  id: string;
  /** the file's text, as it would have been pasted */
  raw: string;
  plan: Plan;
}

export interface ClaudeFileHandled {
  id: string;
  kind: "predictions" | "session" | "unknown";
  status: "done" | "error";
  error?: string;
}

/** What the handling of one file needs, apart so it can be tested without the desktop app. */
export interface LinkDeps {
  player: () => Promise<Player | null>;
  predict: (player: Player, asks: PredictionAsk[]) => Promise<PredictionAnswers | null>;
  /** null while no screen has said it takes sessions: the file then waits */
  session: ((s: ClaudeSession) => Promise<void> | void) | null;
  reply: (id: string, status: "working" | "done" | "error", more?: { error?: string; answers?: unknown }) => Promise<void>;
}

const words = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Handle one file. Null when it has to wait: it may still be being written, no player is chosen yet, or no
 * screen takes sessions yet. Throws only when a reply could not be written.
 */
export async function handleClaudeFile(file: ClaudeFile, deps: LinkDeps): Promise<ClaudeFileHandled | null> {
  const { id, text } = file;
  const fail = async (kind: ClaudeFileHandled["kind"], error: string): Promise<ClaudeFileHandled> => {
    await deps.reply(id, "error", { error });
    return { id, kind, status: "error", error };
  };
  let work: { asks: PredictionAsk[] } | { plan: Plan };
  const kind = text === null ? "unknown" : isPredictionRequest(text) ? "predictions" : text.includes(PLAN_MARK) ? "session" : "unknown";
  try {
    if (text === null) throw new Error("The file could not be read as text (it should be UTF-8).");
    // the paste box also takes plain lines of map links; a file has to hold one of the two marked blocks
    if (kind === "unknown") throw new Error("The file holds neither an oops_prediction_request nor an oops_training_session block.");
    work = kind === "predictions" ? { asks: parsePredictionRequest(text) } : { plan: parsePlan(text) };
  } catch (err) {
    return file.settled ? fail(kind, words(err)) : null;
  }
  const player = await deps.player();
  if (!player) return null;
  if ("plan" in work) {
    if (!deps.session) return null;
    try {
      await deps.session({ id, raw: text as string, plan: work.plan });
    } catch (err) {
      return fail(kind, `The session could not be loaded: ${words(err)}`);
    }
    await deps.reply(id, "done");
    return { id, kind, status: "done" };
  }
  await deps.reply(id, "working");
  let got: PredictionAnswers | null;
  try {
    got = await deps.predict(player, work.asks);
    if (!got) throw new Error("no answer");
  } catch (err) {
    return fail(kind, `The predictions could not be worked out: ${words(err)}`);
  }
  const { file: _where, ...answers } = got; // the content of prediction-answers.json, which does not name its own place
  await deps.reply(id, "done", { answers });
  return { id, kind, status: "done" };
}

let takesSessions: LinkDeps["session"] = null;

/**
 * Say what to do with a training session from the folder. Called once per session, one at a time. When it
 * returns, the session counts as loaded or queued: "done" is written and the file is never read again, so a
 * queued session must be saved before that. Throwing writes an error reply. Sessions wait until this is called.
 */
export function onClaudeSession(take: (s: ClaudeSession) => Promise<void> | void): void {
  takesSessions = take;
}

export async function loadClaudeLink(): Promise<ClaudeLink> {
  const v = await getSetting<Partial<ClaudeLink> | null>(CLAUDE_LINK_SETTING, null);
  return { on: v?.on === true, folder: typeof v?.folder === "string" ? v.folder : "" };
}

/** Save the setting and start or stop at once. The answer's `problem` says when the folder can't be used. */
export async function saveClaudeLink(link: ClaudeLink): Promise<ClaudeLinkStatus> {
  await setSetting(CLAUDE_LINK_SETTING, { on: link.on, folder: link.folder.trim() });
  if (isTauri()) return invoke<ClaudeLinkStatus>("claude_link_reload");
  return claudeLinkStatus();
}

/** Whether the link is on and working. Outside the desktop app it says where the folders would be. */
export async function claudeLinkStatus(): Promise<ClaudeLinkStatus> {
  if (isTauri()) return invoke<ClaudeLinkStatus>("claude_link_status");
  const { on, folder } = await loadClaudeLink();
  const open = on && folder !== "";
  return { on: open, to_app: open ? `${folder}\\to app` : null, from_app: open ? `${folder}\\from app` : null, problem: null };
}

/** After a reply that could not be written, the file is left alone this long before it is tried again. */
const AGAIN_MS = 60_000;

/** Start handling the files, one after another. Does nothing outside the desktop app. */
export async function startClaudeLink(): Promise<void> {
  if (!isTauri()) return;
  const { listen } = await import("@tauri-apps/api/event");
  const deps: Omit<LinkDeps, "session"> = {
    player: loadPlayer,
    predict: async (player, asks) => {
      // the library is otherwise read only when the Training tab opens: without this, a map downloaded since would be "not in the library"
      await librarySync([""]).catch(() => undefined);
      return answerPredictionRequest(player, asks);
    },
    reply: (id, status, more = {}) => invoke("claude_link_reply", { id, status, error: more.error ?? null, answers: more.answers ?? null }),
  };
  const notBefore = new Map<string, number>();
  let busy = false;
  await listen("oops:claude-files", async () => {
    // said once a second while a file waits, so nothing is missed while one is being worked out
    if (busy) return;
    busy = true;
    try {
      for (const file of await invoke<ClaudeFile[]>("claude_link_files")) {
        if ((notBefore.get(file.id) ?? 0) > Date.now()) continue;
        try {
          const done = await handleClaudeFile(file, { ...deps, session: takesSessions });
          if (done) document.dispatchEvent(new CustomEvent<ClaudeFileHandled>(CLAUDE_FILE_HANDLED, { detail: done }));
        } catch (err) {
          notBefore.set(file.id, Date.now() + AGAIN_MS);
          console.error(`Claude link: ${file.id}: ${words(err)}`);
        }
      }
    } catch (err) {
      console.error(`Claude link: ${words(err)}`); // the folder can't be read just now; claudeLinkStatus says why
    } finally {
      busy = false;
    }
  });
}
