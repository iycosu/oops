// Training sessions Claude sends through the link folder (iyc 2026-12-28): which one loads at once, which one
// waits, and what is kept. A session that waits is saved here before the file is answered, because the file is
// never read again after that (data/claude-link.ts, `onClaudeSession`). The player is asked in the Training tab.

import type { Plan } from "../data/plan";

export interface WaitingSession {
  id: string;
  raw: string;
  plan: Plan;
}

export interface SessionQueue {
  /** oldest first */
  waiting: WaitingSession[];
  /** ids already taken in, newest last: a file whose reply could not be written is handed over again */
  taken: string[];
}

/** How many taken ids are remembered. */
const TAKEN_MAX = 200;
export const queueKey = (player: number) => `oops.session.queue.${player}`;

export function readQueue(saved: string | null): SessionQueue {
  try {
    const v = JSON.parse(saved ?? "null") as Partial<SessionQueue> | null;
    const waiting = Array.isArray(v?.waiting) ? v.waiting.filter((s) => typeof s?.id === "string" && Array.isArray(s.plan?.tries)) : [];
    const taken = Array.isArray(v?.taken) ? v.taken.filter((id) => typeof id === "string") : [];
    return { waiting, taken };
  } catch {
    return { waiting: [], taken: [] };
  }
}

/**
 * Take a session in. It is loaded at once only when nothing would be replaced (`free`: no session is held, or
 * every try of it is done) and none is waiting before it; otherwise it goes to the end of the queue. An id
 * taken before changes nothing.
 */
export function takeIn(queue: SessionQueue, session: WaitingSession, free: boolean): { queue: SessionQueue; what: "load" | "wait" | "again" } {
  if (queue.taken.includes(session.id)) return { queue, what: "again" };
  const taken = [...queue.taken, session.id].slice(-TAKEN_MAX);
  if (free && !queue.waiting.length) return { queue: { waiting: [], taken }, what: "load" };
  return { queue: { waiting: [...queue.waiting, session], taken }, what: "wait" };
}

/** Take the oldest waiting session out of the queue, to load it or to drop it. */
export function takeOut(queue: SessionQueue): { queue: SessionQueue; session: WaitingSession | null } {
  const [session = null, ...waiting] = queue.waiting;
  return { queue: { ...queue, waiting }, session };
}
