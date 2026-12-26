import { describe, expect, it } from "vitest";
import { INITIAL, type State, type View } from "../store";
import { layoutOf, renderTabs, showTabs, tabOf } from "./tabs";

const dom = (html: string) => { const el = document.createElement("div"); el.innerHTML = html; return el; };
const beta = { beta: true, login: "a@x.com", name: null };

describe("views and tabs", () => {
  it.each<[View, "map" | "page", string, boolean]>([
    ["explore", "page", "explore", true], ["search", "page", "explore", true], ["plan", "map", "explore", true], ["compare", "page", "explore", true], ["trip", "map", "explore", false], ["before", "page", "explore", false],
    ["saved", "page", "saved", true], ["stats", "page", "stats", true], ["friends", "page", "friends", true], ["friend-trip", "map", "friends", false],
  ])("%s", (view, layout, tab, tabs) => {
    expect(layoutOf(view)).toBe(layout); expect(tabOf({ ...INITIAL, view })).toBe(tab); expect(showTabs(view)).toBe(tabs);
  });
  it("a saved trip belongs to Saved", () => {
    expect(tabOf({ ...INITIAL, view: "trip", savedId: "r1-1" })).toBe("saved"); expect(tabOf({ ...INITIAL, view: "before", savedId: "r1-1" })).toBe("saved");
    expect(tabOf({ ...INITIAL, view: "compare", savedId: "r1-1" })).toBe("explore");
  });
  it("marks the current tab, and shows Friends only in the beta", () => {
    const names = (s: State) => [...dom(renderTabs(s)).querySelectorAll("button")].map((b) => b.textContent!.trim());
    expect(names({ ...INITIAL, me: beta })).toEqual(["Explore", "Saved", "Stats", "Friends"]);
    expect(names(INITIAL)).toEqual(["Explore", "Saved", "Stats"]); expect(names({ ...INITIAL, me: { ...beta, beta: false } })).toEqual(["Explore", "Saved", "Stats"]);
    const current = dom(renderTabs({ ...INITIAL, view: "saved" })).querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1); expect(current[0]!.textContent).toContain("Saved");
  });
});
