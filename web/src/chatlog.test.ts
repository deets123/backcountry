import { describe, expect, it } from "vitest";
import { forTrip, foundText, historyFor, suggestions } from "./chatlog";
import { MI, runOf, trip } from "./fixtures/trip";
import type { ChatMessage } from "./types";

const m = (role: "user" | "assistant", text: string, tripKey = "r1-1", over: Partial<ChatMessage> = {}): ChatMessage => ({ role, text, tripKey, ...over });

describe("a trip's conversation", () => {
  const chat = [m("user", "a"), m("assistant", "b"), m("user", "other option", "r1-2"), m("assistant", "", "r1-1", { withheld: "x" }), ...Array.from({ length: 6 }, (_, i) => m("user", `q${i}`))];
  it("is its own, even between two options of one search, and keeps each message's place", () => {
    expect(forTrip(chat, "r1-2").map((x) => [x.i, x.m.text])).toEqual([[2, "other option"]]); expect(forTrip(chat, "r1-1")).toHaveLength(9);
  });
  it("gives the model the last six messages with words in them", () => {
    expect(historyFor(chat, "r1-1").map((x) => x.text)).toEqual(["q0", "q1", "q2", "q3", "q4", "q5"]); expect(historyFor(chat.slice(0, 4), "r1-1").map((x) => x.text)).toEqual(["a", "b"]);
  });
});

describe("the trip a search came back with", () => {
  const mine = trip(19, [6, 12]);
  const found = (miles: number, camps: number[] | null = [5, 11]) => runOf(trip(miles, camps), { run_id: "r2" });
  it("is compared with yours by its miles", () => {
    expect(foundText(found(17.8), mine)).toBe("Here's one: 17.8 miles, 1.2 shorter than yours."); expect(foundText(found(20), mine)).toBe("Here's one: 20.0 miles, 1.0 longer than yours.");
    expect(foundText(found(19.02), mine)).toBe("Here's one: 19.0 miles, the same length as yours.");
  });
  it("says when it's the trip you already have, or nothing", () => {
    expect(foundText(runOf(trip(19, [6, 12]), { run_id: "r2" }), mine)).toBe("The best match is the trip you already have.");
    expect(foundText({ ...found(5), candidates: [] }, mine)).toBeNull();
  });
});

describe("suggested questions", () => {
  it("fit the trip", () => {
    const c = trip(19, [5, 13], { road_m: 0 }); expect(suggestions(c)).toEqual(["Which day is hardest?", "Add a night", "Make the whole trip easy"]);
    expect(suggestions({ ...c, level: "easy", road_m: 0.5 * MI })).toEqual(["Which day is hardest?", "Add a night", "Avoid roads"]);
    expect(suggestions(trip(6, null))).toEqual(["Is a permit needed?", "Make the whole trip easy"]);
  });
});
