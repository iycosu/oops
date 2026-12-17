import { describe, expect, it } from "vitest";
import { PREDICTION_REQUEST_FORMAT, PREDICTION_REQUEST_MAX, isPredictionRequest, parsePredictionRequest } from "../src/data/prediction-request";
import { parsePlan } from "../src/data/plan";
import { PROMPT_APP } from "../src/data/agent-prompts";
import * as prompts from "../src/data/agent-prompts";

const block = (maps: unknown) => `Here is the list.\n\`\`\`\n${JSON.stringify({ oops_prediction_request: PREDICTION_REQUEST_FORMAT, maps })}\n\`\`\`\nPaste it into oO!ps.`;

describe("a pasted prediction request", () => {
  it("is read from the block wherever it sits in the text, with mods cleaned up and repeats dropped", () => {
    const asks = parsePredictionRequest(block([{ map: 123456 }, { map: 123456, mods: "+hd" }, { map: "https://osu.ppy.sh/b/777" , mods: "NM" }, 123456, { map: 123456, mods: "HD" }]));
    expect(asks).toEqual([{ map: 123456, mods: "" }, { map: 123456, mods: "HD" }, { map: 777, mods: "" }]);
  });

  it("is told apart from a training session", () => {
    expect(isPredictionRequest(block([1234]))).toBe(true);
    expect(isPredictionRequest('{"oops_training_session": 1, "tries": [{"map": 1234}]}')).toBe(false);
    expect(parsePlan('{"oops_training_session": 1, "tries": [{"map": 1234}]}').tries).toHaveLength(1);
  });

  it("says plainly what is wrong", () => {
    expect(() => parsePredictionRequest("just some text")).toThrow(/not a prediction request/);
    expect(() => parsePredictionRequest('{"oops_prediction_request": 1, "maps": [{"map": 12')).toThrow(/cut off or damaged/);
    expect(() => parsePredictionRequest(block([]))).toThrow(/no list of maps/);
    expect(() => parsePredictionRequest(block([{ mods: "HD" }]))).toThrow(/Map 1 of the request has no beatmap id/);
  });

  it("takes 100 maps and refuses 101", () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ map: 10000 + i }));
    expect(parsePredictionRequest(block(many(PREDICTION_REQUEST_MAX)))).toHaveLength(100);
    expect(() => parsePredictionRequest(block(many(101)))).toThrow(/101 maps; the most one request can name is 100/);
  });

  it("is described to the agent in the form the app reads, with the same cap", () => {
    const all = Object.values(prompts).filter((v): v is string => typeof v === "string").join("\n");
    expect(PROMPT_APP.length).toBeGreaterThan(0);
    expect(all).toContain(`{"oops_prediction_request": ${PREDICTION_REQUEST_FORMAT},`);
    expect(all).toContain(`At most ${PREDICTION_REQUEST_MAX} maps.`);
    expect(all).toContain("prediction-answers.json");
    const shown = /\{"oops_prediction_request": 1,[\s\S]*?\n \]\}/.exec(all)![0].replace("<beatmap_id>", "4242").replace("<letters, or leave out for none>", "HD");
    expect(parsePredictionRequest(shown)).toEqual([{ map: 4242, mods: "HD" }]);
  });
});
