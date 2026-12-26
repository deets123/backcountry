import { describe, expect, it, vi } from "vitest";
import type { Feed } from "../feed";
import { DEFAULT_FILTERS, type Filters } from "../filters";
import { feedPage, feedTrip, trips } from "../fixtures/feed";
import { runOf, trip } from "../fixtures/trip";
import type { SavedTrip } from "../offline/db";
import { INITIAL, type State } from "../store";
import type { FeedPage } from "../types";
import { bindExplore, type ExploreActions, patchExplore, renderExplore } from "./explore";

const el = (html: string) => { const d = document.createElement("div"); d.innerHTML = html; return d; };
const text = (d: Element) => d.textContent!.replace(/\s+/g, " ");
const asked = (over: Partial<Filters> = {}): State["asked"] => ({ region: "dolly_sods", regionName: "Dolly Sods Wilderness, WV", filters: { ...DEFAULT_FILTERS, ...over }, destination: null });
const feed = (p: Partial<FeedPage> | null, over: Partial<Feed> = {}): Feed => ({ id: "f1", key: "k", region: "dolly_sods", regionName: "Dolly Sods Wilderness, WV", page: 1, pages: p ? { 1: feedPage(p) } : {}, phase: "live", problem: null, opened: {}, ...over });
const st = (f: Feed | null, over: Partial<State> = {}): State => ({ ...INITIAL, view: "explore", asked: asked(), feed: f, ...over });
const show = (f: Feed | null, over: Partial<State> = {}) => el(renderExplore(st(f, over)));
const buttons = (d: Element) => [...d.querySelectorAll("button")].map((b) => b.textContent!.trim()).filter(Boolean);

describe("Explore", () => {
  it("heads the list with the search, which opens Search", () => {
    const d = show(feed({ trips: trips(2) }), { asked: { ...asked({ levels: ["hard"] })!, destination: { ref: "node/1", name: "Angels Landing", center: [0, 0] } } });
    expect(d.querySelector("#to-search b")!.textContent).toBe("Angels Landing"); expect(text(d.querySelector("#to-search")!)).toContain("In Dolly Sods Wilderness, WV. Backpacking, 2 nights");
    expect([...d.querySelectorAll(".x-chips [data-search]")].map((x) => x.textContent)).toEqual(["6 to 11 mi a day", "Hard"]); expect(show(feed({})).querySelector("#to-search b")!.textContent).toBe("Dolly Sods Wilderness, WV"); expect(d.querySelector("h1")).not.toBeNull();
  });
  it("getting a big area ready says so, by name", () => expect(text(show(feed(null, { phase: "starting", id: null })))).toContain("Getting the trails ready in Dolly Sods Wilderness, WV"));
  it("while it searches: how far it is, and the trips so far", () => {
    const d = show(feed({ trips: trips(2) })); expect(text(d)).toContain("Looking for trips. Searched 3 of 25 starts."); expect(d.querySelectorAll(".feed-card")).toHaveLength(2); expect(buttons(d)).not.toContain("Next page");
    expect(text(d)).toContain("Trails © OpenStreetMap contributors. Aerial imagery: USGS The National Map.");
    expect(text(show(feed({ trips: [] })))).not.toContain("OpenStreetMap");  // nothing shown to credit yet
  });
  it("offers the next page once this one has ten, and the pages there are", () => {
    const d = show(feed({ trips: trips(10), status: "paused", pages_ready: 2, more: "yes" })); expect(text(d)).not.toContain("Looking for"); expect(buttons(d.querySelector(".pager")!)).toEqual(["1", "2", "Next page"]);
    expect(d.querySelector('.pager [aria-current="page"]')!.textContent).toBe("1"); expect(buttons(show(feed({ trips: trips(10), more: "maybe" })))).toContain("Next page");
    const two = show({ ...feed(null), page: 2, pages: { 1: feedPage({ trips: trips(10), pages_ready: 1 }), 2: feedPage({ page: 2, trips: trips(3, 11) }) } }); expect(buttons(two.querySelector(".pager")!)).toEqual(["1", "2"]); expect(two.querySelectorAll(".feed-card")).toHaveLength(3);
  });
  it("at the end says that's all, from how many starts, with the filter to try without", () => {
    const end = { trips: trips(3), status: "done" as const, more: "no" as const, pages_ready: 1, starts: { searched: 25, total: 25 }, notes: ["1 trailhead couldn't be searched."] };
    const d = show(feed(end), { asked: asked({ levels: ["strenuous"] }) }); expect(text(d)).toContain("That's every trip we found, from 25 starts."); expect(buttons(d)).toContain('Search without "Strenuous"'); expect(text(d)).toContain("1 trailhead couldn't be searched.");
    expect(buttons(show(feed(end)))).toContain("Change the search"); expect(text(show(feed({ ...end, starts: { searched: 1, total: 1 } })))).toContain("from 1 start.");
  });
  it("nothing at all is said plainly, never as if none exist", () => {
    const d = show(feed({ status: "done", more: "no", starts: { searched: 25, total: 25 } }), { asked: asked({ kind: "day_hike", levels: ["strenuous"] }) });
    expect(text(d)).toContain("No trips fit these settings in Dolly Sods Wilderness, WV. We searched from 25 starts."); expect(d.querySelector("#drop-filter")).not.toBeNull();
    expect(text(show({ ...feed(null), page: 2, pages: { 1: feedPage({ trips: trips(10) }), 2: feedPage({ page: 2, status: "done", more: "no" }) } }))).toContain("That's every trip we found");  // page 2 came up empty
  });
  it("a list that ended keeps its trips, and offers to search again", () => {
    const d = show(feed({ trips: trips(2) }, { phase: "lost", problem: "This list has ended." })); expect(d.querySelectorAll(".feed-card")).toHaveLength(2); expect(text(d)).toContain("This list has ended."); expect(buttons(d)).toContain("Search again"); expect(text(d)).not.toContain("Looking for");
  });
  it("no signal, a failed start and a failed search each say what happened", () => {
    const d = show(feed({ trips: trips(2) }, { problem: "Can't reach the server. Trying again." })); expect(text(d)).toContain("Can't reach the server. Trying again."); expect(text(d)).not.toContain("Looking for trips");
    const f = show(feed(null, { phase: "failed", problem: "<b>No trail</b>", id: null })); expect(text(f)).toContain("<b>No trail</b>"); expect(buttons(f)).toEqual(expect.arrayContaining(["Search again", "Change the search"]));
    const s = show(feed({ status: "failed", more: "no", trips: trips(1) }, { phase: "failed", problem: "Couldn't search this area. Try again." })); expect(text(s)).toContain("Couldn't search this area."); expect(buttons(s)).toContain("Search again"); expect(text(s)).not.toContain("No trips fit"); expect(s.querySelectorAll(".feed-card")).toHaveLength(1);
  });
  it("offline without a list says what still works, and can be tried again", () => { const again = show(null, { offline: true, canRetryOpen: true }); expect(again.querySelector("#retry-open")).not.toBeNull(); expect(again.querySelector("#to-saved")).toBeNull();
    const d = show(null, { offline: true, saved: [{ id: "a-1" } as SavedTrip] }); expect(text(d)).toContain("Explore needs a connection. Your saved trips work offline."); expect(d.querySelector("#to-saved")).not.toBeNull(); expect(show(feed({ trips: trips(1) }), { offline: true }).querySelectorAll(".feed-card")).toHaveLength(1); });
  it("a planner search that ended elsewhere is a row to tap, over the list rather than pushing it down", () => { expect(show(feed({}), { planNote: { text: "x", results: true } }).querySelector(".x-say #plan-note")).not.toBeNull(); expect(text(show(feed({}), { planNote: { text: "Your trips from a trailhead are ready.", results: true } }).querySelector("#plan-note")!)).toContain("Your trips from a trailhead are ready."); expect(show(feed({})).querySelector("#plan-note")).toBeNull(); });
});

describe("a list for a place", () => {
  const place = { asked: { ...asked()!, destination: { ref: "node/1", name: "Alum <b>Cave</b>", center: [0, 0] as [number, number] } } }, to = feedTrip("t1", { nearby: false }), near = (id: string) => feedTrip(id, { nearby: true });
  const order = (d: Element) => [...d.querySelector(".x-cards")!.children].map((x) => (x as HTMLElement).dataset.card ?? x.textContent);
  it("has the trips to it first, then the ones near it under their own heading", () => {
    expect(order(show(feed({ trips: [to, near("t2"), near("t3")] }), place))).toEqual(["t1", "Trails near Alum <b>Cave</b>", "t2", "t3"]);
    expect(order(show(feed({ trips: [to] }), place))).toEqual(["t1"]); expect(order(show(feed({ trips: [feedTrip("t1"), feedTrip("t2")] }), place))).toEqual(["t1", "t2"]);  // a server that doesn't say
  });
  it("puts the heading in once when nearby trips arrive, moving no card", () => {
    const s = st(feed({ trips: [to] }), place), d = show(s.feed, place), first = d.querySelector(".feed-card"); expect(patchExplore(d, { ...s, feed: feed({ trips: [to, near("t2")] }) })).toBe(true); patchExplore(d, { ...s, feed: feed({ trips: [to, near("t2"), near("t3")] }) });
    expect(order(d)).toEqual(["t1", "Trails near Alum <b>Cave</b>", "t2", "t3"]); expect(d.querySelector(".feed-card")).toBe(first);
  });
  it("says so when no trip goes to the place itself, but only once the list has begun with nearby ones", () => {
    const none = "We found no trip to Alum <b>Cave</b> itself that fits these settings."; expect(text(show(feed({ trips: [near("t2")] }), place))).toContain(none); expect(text(show(feed({ trips: [to, near("t2")] }), place))).not.toContain(none); expect(text(show(feed({ trips: [] }), place))).not.toContain(none);
    const two = { ...feed(null), page: 2, pages: { 1: feedPage({ trips: [to] }), 2: feedPage({ page: 2, trips: [near("t2")] }) } }; expect(text(show(two, place))).not.toContain(none);  // page 1 had them
  });
  it("nothing at all names the place", () => { expect(text(show(feed({ status: "done", more: "no", starts: { searched: 9, total: 9 } }), place))).toContain("No trips to or near Alum <b>Cave</b> fit these settings. We searched from 9 starts."); });
});

describe("Save on a card", () => {
  const c = trip(5, null), rec = { id: "r9-1", run: runOf(c, { run_id: "r9" }), index: 1 } as SavedTrip;
  const label = (over: Partial<State>, f = feed({ trips: trips(2) }, { opened: { t1: "r9" } })) => show(f, over).querySelector('[data-save-trip="t1"]')!;
  it("is on a trip saved from an earlier search, though this one gave it another id", () => {
    const c = trip(18, [6, 12], { gain_ft: 2023.3 }), old = { id: "old-1", index: 1, run: runOf(c, { run_id: "old" }) } as unknown as SavedTrip;
    const again = feedTrip("t1", { kind: c.kind, length_m: c.length_m, days: c.plan!.days.map((d, i) => ({ ...feedTrip("t1").days[i]!, length_m: d.length_m, line: c.pieces[i]!.points.map(([lon, lat]) => [lon, lat] as [number, number]) })) });
    const d = show(feed({ trips: [again, feedTrip("t2")] }), { saved: [old] }); expect([...d.querySelectorAll(".card-save")].map((b) => b.classList.contains("on"))).toEqual([true, false]);
  });
  it("is on the trip that was saved, and counts while saving", () => {
    expect(label({}).classList.contains("on")).toBe(false); expect(label({ saved: [rec] }).classList.contains("on")).toBe(true);
    expect(label({ savingCard: "t1" }).textContent).toContain("0%"); expect(label({ savingCard: "t1", saving: { id: "r9-1", done: 30, total: 60, failed: 0 } }).textContent).toContain("50%");
    expect(label({ saving: { id: "r9-1", done: 30, total: 60, failed: 0 } }).textContent).toContain("50%");  // saved from its own page
    expect(label({ saving: { id: "other-1", done: 30, total: 60, failed: 0 } }).textContent!.trim()).toBe("");
  });
});

describe("updating in place", () => {
  it("adds below and changes words, and the cards already there stay the same elements", () => {
    const before = st(feed({ trips: trips(2) })), root = el(renderExplore(before)), img = root.querySelectorAll("img")[0], open = root.querySelectorAll(".card-open")[1], next = root.querySelector(".x-pager");
    const after = st(feed({ trips: [feedTrip("t1"), feedTrip("t2", { name: "Trail t2 loop, 19 mi" }), feedTrip("t3")], starts: { searched: 9, total: 25 } })); expect(patchExplore(root, after)).toBe(true);
    expect(root.querySelectorAll("img")[0]).toBe(img); expect(root.querySelectorAll(".card-open")[1]).toBe(open); expect(open!.textContent).toBe("Trail t2 loop, 19 mi"); expect(root.querySelectorAll(".feed-card")).toHaveLength(3); expect(text(root)).toContain("Searched 9 of 25"); expect(root.querySelector(".x-pager")).toBe(next);
  });
  it("another page, or another list, is drawn afresh", () => {
    const f = feed({ trips: trips(2) }), root = el(renderExplore(st(f)));
    expect(patchExplore(root, st({ ...f, page: 2, pages: { ...f.pages, 2: feedPage({ page: 2 }) } }))).toBe(false); expect(patchExplore(root, st({ ...f, id: "f2" }))).toBe(false); expect(patchExplore(el(""), st(f))).toBe(false);
  });
  it("a pager being tapped isn't replaced when only the count of starts changes", () => {
    const p = { trips: trips(10), status: "searching" as const, more: "yes" as const, pages_ready: 1 }, root = el(renderExplore(st(feed(p)))), b = root.querySelector("[data-page]");
    patchExplore(root, st(feed({ ...p, starts: { searched: 8, total: 25 } }))); expect(root.querySelector("[data-page]")).toBe(b);
  });
});

it("every button does its one thing, also on cards that came later", () => {
  const a = Object.fromEntries(["toSearch", "openFeedTrip", "saveFeedTrip", "showFeedPage", "searchAgain", "dropFilter", "openPlanNote", "showSaved", "retryOpen"].map((k) => [k, vi.fn()])) as unknown as Record<keyof ExploreActions, ReturnType<typeof vi.fn>>;
  const s = st(feed({ trips: trips(10), status: "paused", more: "yes", pages_ready: 2 }), { planNote: { text: "x", results: true } }), root = el(renderExplore({ ...s, feed: feed({ trips: trips(9), status: "paused", more: "yes", pages_ready: 2 }) }));
  bindExplore(root, a as unknown as ExploreActions); patchExplore(root, s); const click = (q: string) => root.querySelector<HTMLElement>(q)!.click();
  click("#to-search"); click(".x-chips [data-search]"); expect(a.toSearch).toHaveBeenCalledTimes(2); click('[data-trip="t10"]'); expect(a.openFeedTrip).toHaveBeenCalledWith("t10"); click('[data-save-trip="t2"]'); expect(a.saveFeedTrip).toHaveBeenCalledWith("t2"); expect(a.openFeedTrip).toHaveBeenCalledTimes(1);
  click('[data-page="2"]'); expect(a.showFeedPage).toHaveBeenCalledWith(2); click("#plan-note"); expect(a.openPlanNote).toHaveBeenCalled();
});
