import { expect, test } from "vitest";
import { readQueue, takeIn, takeOut, type SessionQueue } from "../src/features/session-queue";

const s = (id: string) => ({ id, raw: id, plan: { title: id, note: "", tries: [{ map: 1, mods: "", role: "", note: "", name: "" }] } });
const empty: SessionQueue = { waiting: [], taken: [] };

test("a session loads at once only when it replaces nothing and none waits before it", () => {
  expect(takeIn(empty, s("a"), true).what).toBe("load");
  const one = takeIn(empty, s("a"), false);
  expect(one.what).toBe("wait");
  const two = takeIn(one.queue, s("b"), true); // free, but "a" came first
  expect(two.what).toBe("wait");
  expect(two.queue.waiting.map((w) => w.id)).toEqual(["a", "b"]);
  expect(takeOut(two.queue).session?.id).toBe("a");
  expect(takeOut(two.queue).queue.waiting.map((w) => w.id)).toEqual(["b"]);
});

test("the same file handed over again changes nothing, also after it was loaded or dropped", () => {
  const { queue } = takeIn(empty, s("a"), false);
  expect(takeIn(queue, s("a"), true)).toEqual({ queue, what: "again" });
  expect(takeIn(takeOut(queue).queue, s("a"), true).what).toBe("again");
});

test("the queue survives being saved, and a damaged one reads as empty", () => {
  const { queue } = takeIn(empty, s("a"), false);
  expect(readQueue(JSON.stringify(queue))).toEqual(queue);
  for (const bad of [null, "", "{", "null", "[]", '{"waiting":[null,{"id":1}],"taken":3}']) expect(readQueue(bad)).toEqual(empty);
});
