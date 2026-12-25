import { describe, expect, it, vi } from "vitest";
import { runOf, trip } from "../fixtures/trip";
import type { SavedTrip } from "../offline/db";
import { createStore, INITIAL, type State } from "../store";
import type { Candidate, Run } from "../types";
import { bindCompare, patchCompare, renderCompare, startLabel } from "./compare";

const el = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; return d; };
const named = (index: number, over: Partial<Candidate> = {}) => trip(19, [7, 13], { index, name: `Trip ${index} loop`, ...over });
const search = (over: object = {}): Run["search"] => ({ ...runOf(trip(1, null)).search, seconds: 1.2, ...over });
const run = (over: Partial<Run> = {}, cands = [named(1), named(2), named(3)]) => runOf(cands[0]!, { candidates: cands, search: search(), ...over });
const show = (r: Run, over: Partial<State> = {}) => el(renderCompare({ ...INITIAL, view: "compare", run: r, ...over }));
const words = (d: Element) => d.textContent!.replace(/\s+/g, " ");

describe("the planner's results", () => {
  it("are large cards, best first, and tapping one opens it", () => {
    const store = createStore({ view: "compare", run: run() }), openTrip = vi.fn(), saveFound = vi.fn(), d = el(renderCompare(store.get())); bindCompare(d, store, { openTrip, saveFound, replan() {} });
    expect([...d.querySelectorAll(".card-open")].map((b) => b.textContent)).toEqual(["Trip 1 loop", "Trip 2 loop", "Trip 3 loop"]); expect(d.querySelectorAll(".feed-map")).toHaveLength(3); d.querySelectorAll<HTMLElement>(".card-open")[1]!.click(); expect(openTrip).toHaveBeenCalledWith(2);
    d.querySelectorAll<HTMLElement>(".card-save")[2]!.click(); expect(saveFound).toHaveBeenCalledWith(3); expect(openTrip).toHaveBeenCalledTimes(1);
  });
  it("say the start, the miles, how the search went, and what changed since the last one", () => {
    const r = run({ search: search({ notes: ["The start sits on a <dead-end> spur"], must_visit_notes: ["must-visit X: 3 of 9 loops"], widened: true }), diff: "# What changed\n\n## Request\n\n- `total`: [18, 26] -> [10, 26]\n\n## Candidates\n\n- **Candidate 2: changed** (was candidate 1, 80% of edges shared): 19.02 mi -> 18.00 mi." });
    const d = show(r), t = words(d); expect(t).toContain("From Bear Rocks Trailhead"); expect(t).toContain("18–26 mi"); expect(t).toContain("The start sits on a <dead-end> spur"); expect(t).toContain("must-visit X"); expect(t).toMatch(/25% wider/); expect(t).toContain("What changed since last time"); expect(t).toContain("Trip 2 loop");
    expect(t).not.toMatch(/candidate|penalty|waypoint pairs|of edges|\bsafe\b/i);
  });
  it("say what each trip misses, its roads, what's walked twice, and its notices", () => {
    const notice = { kind: "permit" as const, text: "Permit to hike X", applies_to: "trail: X", matched: true, source: { name: "OpenStreetMap", ref: null, as_of: null, checked_at: null }, links: [] }, c = named(1, { road_m: 1609.344, repeated_m: 3218.7, notices: [notice] }); c.plan!.ok = false; c.plan!.violations = ["Day 1: 7.0 mi is over your 6.0 mi maximum"];
    const card = show(run({}, [c])).querySelector(".feed-card")!; expect(card.querySelector(".feed-notes")!.textContent).toBe("Day 1: 7.0 mi is over your 6.0 mi maximum"); expect(words(card)).toContain("1.0 mi on roads, 2.0 mi walked twice"); expect(card.querySelector(".chip-permit")).not.toBeNull();
  });
  it("nothing found is explained, with the way back to the settings", () => { const d = show(run({ candidates: [], search: search({ notes: ["No loop or lollipop fits"] }) })); expect(words(d)).toContain("No loop or lollipop fits"); expect(words(d)).toContain("No trips found."); expect(d.querySelector("#replan")).not.toBeNull(); });
  it("before the search ends they can be read but not opened or saved, and say so", () => { const d = show(run({ partial: true, run_id: "partial" })); expect(words(d)).toContain("Still looking for better trips. You can open one when the search ends."); expect(d.querySelector(".card-open, .card-save")).toBeNull(); expect(d.querySelectorAll(".feed-card")).toHaveLength(3); });
  it("Save shows on the card it's for, and changes in place", () => {
    const r = run(), s = { ...INITIAL, view: "compare" as const, run: r }, d = el(renderCompare(s)), save = d.querySelectorAll(".card-save")[1]!, img = d.querySelector("img");
    expect(patchCompare(d, { ...s, saving: { id: `${r.run_id}-2`, done: 5, total: 10, failed: 0 } })).toBe(true); expect(save.textContent).toContain("50%"); expect(d.querySelectorAll(".card-save")[0]!.textContent!.trim()).toBe("");
    patchCompare(d, { ...s, saved: [{ id: `${r.run_id}-2` } as SavedTrip], status: "Saved Trip 2 loop for offline." }); expect(save.classList.contains("on")).toBe(true); expect(d.querySelector("img")).toBe(img); expect(words(d)).toContain("Saved Trip 2 loop for offline."); expect(patchCompare(d, { ...s, run: run({ run_id: "r2" }) })).toBe(false);
  });
});

describe("the start's name", () => {
  const th = { id: "402290253", name: "Wilderness Way Trailhead", node: 402290253, source: "data" as const, verified: false, in_graph: true, lat: 39, lon: -79, component: "C0" };
  it("is the trailhead's, else the trip's own, else a map point, and never a node id", () => {
    const at = (trailhead: string) => run({ request: { trailhead, total: [18, 26], daily: null } }); expect(words(show(at("402290253"), { trailheads: [th] }))).toContain("From Wilderness Way Trailhead"); expect(words(show(at("bear_rocks")))).toContain("From Bear Rocks Trailhead");  // another area is open
    expect(startLabel("402290253", [{ ...th, name: null }])).toBe("an unnamed start point"); expect(startLabel("402290253", [])).toBe("an unnamed start point"); expect(startLabel("39.04,-79.38", [])).toBe("Map point 39.04,-79.38");
  });
});
