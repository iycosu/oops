import { describe, expect, it } from "vitest";
import { handleClaudeFile, type ClaudeSession, type LinkDeps } from "../src/data/claude-link";
import type { PredictionAnswers, PredictionAsk } from "../src/data/prediction-request";

const REQUEST = '{"oops_prediction_request": 1, "maps": [{"map": 123456, "mods": "hd"}, {"map": 777}]}';
const SESSION = '{"oops_training_session": 1, "title": "Dec 28", "tries": [{"map": 1234, "repeat": 2}]}';
const ANSWERS: PredictionAnswers = { oops_prediction_answers: 1, made_at: 5, model: "fit-v16 (core 1.0.25)", ready: true, maps: [{ map: 777, mods: "", name: null, reason: "not_in_library" }], file: "C:\\x\\prediction-answers.json" };

function setup(over: Partial<LinkDeps> = {}) {
  const replies: [string, string, unknown?][] = [];
  const asked: PredictionAsk[][] = [];
  const sessions: ClaudeSession[] = [];
  const deps: LinkDeps = {
    player: async () => ({ user_id: 1, username: "a player" }),
    predict: async (_p, asks) => (asked.push(asks), ANSWERS),
    session: (s) => void sessions.push(s),
    reply: async (id, status, more) => void replies.push(more ? [id, status, more] : [id, status]),
    ...over,
  };
  return { deps, replies, asked, sessions };
}
const file = (text: string | null, settled = true) => ({ id: "one", text, settled });

describe("a file from the Claude link folder", () => {
  it("that asks for predictions gets them without a click, as prediction-answers.json holds them", async () => {
    const { deps, replies, asked } = setup();
    expect(await handleClaudeFile(file(REQUEST, false), deps)).toEqual({ id: "one", kind: "predictions", status: "done" });
    expect(asked).toEqual([[{ map: 123456, mods: "HD" }, { map: 777, mods: "" }]]);
    const { file: _, ...answers } = ANSWERS;
    expect(replies).toEqual([["one", "working"], ["one", "done", { answers }]]);
  });

  it("with a training session is handed on before it is called done", async () => {
    const { deps, replies, sessions } = setup();
    deps.session = (s) => (expect(replies).toEqual([]), void sessions.push(s));
    expect(await handleClaudeFile(file(SESSION), deps)).toMatchObject({ kind: "session", status: "done" });
    expect(sessions[0].plan.tries).toHaveLength(2);
    expect(sessions[0].raw).toBe(SESSION);
    expect(replies).toEqual([["one", "done"]]);
  });

  it("that is cut off waits while it may still be being written, then gets an error reply", async () => {
    for (const text of [REQUEST.slice(0, 40), SESSION.slice(0, 40), "", null, '{"something": "else"}', "1876015 x2"]) {
      const { deps, replies } = setup();
      expect(await handleClaudeFile(file(text, false), deps)).toBeNull();
      expect(replies).toEqual([]);
      expect(await handleClaudeFile(file(text), deps)).toMatchObject({ status: "error" });
      expect(replies).toEqual([["one", "error", { error: expect.any(String) }]]);
    }
  });

  it("is held to the paste box's limits", async () => {
    const { deps, replies } = setup();
    await handleClaudeFile(file(JSON.stringify({ oops_prediction_request: 1, maps: Array.from({ length: 101 }, (_, i) => 1000 + i) })), deps);
    expect(replies).toEqual([["one", "error", { error: "That is 101 maps; the most one request can name is 100." }]]);
  });

  it("waits while no player is chosen or no screen takes sessions", async () => {
    const none = setup({ player: async () => null });
    expect(await handleClaudeFile(file(REQUEST), none.deps)).toBeNull();
    const screenless = setup({ session: null });
    expect(await handleClaudeFile(file(SESSION), screenless.deps)).toBeNull();
    expect([...none.replies, ...screenless.replies]).toEqual([]);
  });

  it("gets an error reply when the work itself fails", async () => {
    const core = setup({ predict: async () => { throw new Error("the core is missing"); } });
    expect(await handleClaudeFile(file(REQUEST), core.deps)).toMatchObject({ status: "error" });
    expect(core.replies.map((r) => r[1])).toEqual(["working", "error"]);
    const full = setup({ session: () => { throw new Error("no room"); } });
    expect(await handleClaudeFile(file(SESSION), full.deps)).toMatchObject({ kind: "session", error: "The session could not be loaded: no room" });
  });
});
