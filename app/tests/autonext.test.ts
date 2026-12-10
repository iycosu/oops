import { describe, expect, it } from "vitest";
import { Playing, cancelOpen, openWhenFree, tryToOpen } from "../src/data/autonext";

const tries = [{ map: 1 }, { map: 1 }, { map: 2 }, { map: 3 }];
const F = false;
const T = true;

describe("opening the next map by itself", () => {
  it("opens the next try only when a play ticked one off and the next is on another map", () => {
    // nothing new ticked: nothing opens
    expect(tryToOpen(tries, [F, F, F, F], [F, F, F, F], [F, F, F, F])).toBeNull();
    // first try played; the next is the same map again: the player is already on it
    expect(tryToOpen(tries, [F, F, F, F], [T, F, F, F], [T, F, F, F])).toBeNull();
    // second try played; the next is another map
    expect(tryToOpen(tries, [T, F, F, F], [T, T, F, F], [T, T, F, F])).toBe(2);
    // a try skipped by hand is not opened: the first one still to do is
    expect(tryToOpen(tries, [T, F, F, F], [T, T, F, F], [T, T, T, F])).toBe(3);
    // a tick set by hand alone opens nothing
    expect(tryToOpen(tries, [T, F, F, F], [T, F, F, F], [T, T, F, F])).toBeNull();
    // the last try played: nothing left
    expect(tryToOpen(tries, [T, T, T, F], [T, T, T, T], [T, T, T, T])).toBeNull();
    // played out of order: the first try still to do, if it is another map than the one just played
    expect(tryToOpen(tries, [F, F, F, F], [F, F, T, F], [F, F, T, F])).toBe(0);
  });

  it("waits until no play is going on, then opens the map's osu:// link once", async () => {
    const play = (in_play: boolean): Playing => ({ known: true, in_play, since: null, map_text: null });
    const opened: string[] = [];
    const open = async (url: string) => void opened.push(url);
    const none = async () => {};
    let looks = 0;
    const busyTwice = async () => play(++looks <= 2);
    expect(await openWhenFree(5837965, busyTwice, open, none)).toBe("opened");
    expect(looks).toBe(3);
    expect(opened).toEqual(["osu://b/5837965"]);
    // nothing known about osu! (no log to read): it does not wait for ever, it opens
    expect(await openWhenFree(7, async () => ({ known: false, in_play: false, since: null, map_text: null }), open, none)).toBe("opened");
    // a look that fails is treated the same
    expect(await openWhenFree(8, async () => Promise.reject(new Error("no")), open, none)).toBe("opened");
    expect(opened.length).toBe(3);
    // no number to open the map by
    expect(await openWhenFree(null, busyTwice, open, none)).toBe("unknown_map");
  });

  it("is cancelled by a newer request or by switching it off, and gives up on a play that never ends", async () => {
    const opened: string[] = [];
    const open = async (url: string) => void opened.push(url);
    const busy = async (): Promise<Playing> => ({ known: true, in_play: true, since: 1, map_text: null });
    let turns = 0;
    const offAfterThree = async () => {
      if (++turns === 3) cancelOpen();
    };
    expect(await openWhenFree(1, busy, open, offAfterThree)).toBe("cancelled");
    expect(await openWhenFree(2, busy, open, async () => {})).toBe("gave_up");
    expect(opened).toEqual([]);
  });
});

describe("how often the app asks osu! for new plays", () => {
  it("asks every 20 seconds, and every second while a session opens its next map by itself", async () => {
    const { askDue, readDue, quickWatch, setQuickWatch } = await import("../src/data/autonext");
    expect(quickWatch()).toBe(false);
    expect([askDue(1000), askDue(19_999), askDue(20_000)]).toEqual([false, false, true]);
    expect(readDue(0)).toBe(true); // at the slow pace every change is read
    setQuickWatch(true);
    expect([askDue(999), askDue(1000)]).toEqual([false, true]);
    // reading the plays again is the heavier part: two readings stay five seconds apart
    expect([readDue(1000), readDue(4999), readDue(5000)]).toEqual([false, false, true]);
    setQuickWatch(false);
    expect(askDue(1000)).toBe(false);
  });
});
