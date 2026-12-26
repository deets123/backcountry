import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FILTERS, type Filters } from "../filters";
import { createStore, type State, type Store } from "../store";
import type { RecentArea, Region } from "../types";
import { bindSearchPage, patchSearchPage, renderSearchPage, type SearchPageActions } from "./searchpage";

const bbox = { south: 39, west: -79.5, north: 39.1, east: -79.3 };
const dolly = { id: "dolly_sods", name: "Dolly Sods Wilderness, WV", bbox } as Region, zion: RecentArea = { id: "zion-r1", name: "Zion National Park", type_label: "National Park", state: "Utah", bbox };
let store: Store, root: HTMLElement, a: Record<string, ReturnType<typeof vi.fn>>;
/** The page as the app runs it: every change to the store updates it in place. */
function open(over: Partial<State> = {}) {
  store = createStore({ view: "search", regions: [dolly], recentAreas: [zion, { ...zion, id: "dolly_sods", name: "Dolly again" }], region: "dolly_sods", trailNames: [{ name: "Red Creek Trail", road: false }, { name: "Forest Road 19", road: true }], ...over });
  a = Object.fromEntries(["setQuery", "searchAreas", "openTarget", "openRecent", "openKnown", "planHere", "retryOpen", "showTrips", "toPlanner", "clearPlace", "openPlanNote"].map((k) => [k, vi.fn()]));
  root = document.createElement("div"); document.body.replaceChildren(root); root.innerHTML = renderSearchPage(store.get());
  const actions = { ...a, setFilters: (f: Filters) => store.set({ filters: f }), pickArea: (on: boolean) => store.set({ pickingArea: on }) } as unknown as SearchPageActions;
  bindSearchPage(root, store.get, actions); store.subscribe((s) => { patchSearchPage(root, s, store.get, actions); });
}
beforeEach(() => open());
const f = () => store.get().filters, q = <T extends HTMLElement>(s: string) => root.querySelector<T>(s)!;
const chip = (label: string, set: string) => [...root.querySelectorAll<HTMLElement>(`[data-set="${set}"]`)].find((b) => b.textContent === label)!;
const only = (over: Partial<Filters>) => expect(f()).toEqual({ ...DEFAULT_FILTERS, ...over });
const show = () => q<HTMLButtonElement>("#show-trips");

describe("each control changes its own choice, and shows it", () => {
  it("day hike or backpacking, with the questions that go with it", () => {
    expect(root.textContent).toContain("Miles per day"); expect(q("[data-nights]")).not.toBeNull(); chip("Day hikeBack by night", "kind").click(); only({ kind: "day_hike" }); expect(show().textContent).toBe("Show day hikes");
    expect(q("[data-nights]")).toBeNull(); expect(root.textContent).toContain("Total miles"); expect(root.textContent).not.toContain("mapped campsites"); chip("BackpackingCamp along the way", "kind").click(); only({}); expect(show().textContent).toBe("Show backpacking trips");
  });
  it("nights from 1 to 14", () => {
    q('[data-nights="1"]').click(); only({ nights: 3 }); expect(q("#nights").textContent).toBe("3"); q('[data-nights="-1"]').click(); q('[data-nights="-1"]').click(); only({ nights: 1 }); expect(q<HTMLButtonElement>('[data-nights="-1"]').disabled).toBe(true);
    store.set({ filters: { ...f(), nights: 14 } }); expect(q<HTMLButtonElement>('[data-nights="1"]').disabled).toBe(true);
  });
  it("miles, difficulty (several), shape and climbing", () => {
    chip("Under 6", "miles").click(); only({ perDay: "under" }); chip("Hard", "level").click(); chip("Easy", "level").click(); expect(f().levels).toEqual(["easy", "hard"]); chip("Hard", "level").click(); expect(f().levels).toEqual(["easy"]); expect(chip("Easy", "level").getAttribute("aria-pressed")).toBe("true");
    chip("Loop", "type").click(); expect(f().type).toBe("loop"); chip("2,500 ft", "gain").click(); expect(f().maxGain).toBe(2500); chip("Any", "gain").click(); expect(f().maxGain).toBeNull();
    chip("Day hikeBack by night", "kind").click(); chip("Over 10", "miles").click(); expect(f()).toMatchObject({ total: "over", perDay: "under" });
  });
  it("the switches and the trails, counted on the closed row", () => {
    q<HTMLInputElement>('input[name="noRoads"]').click(); q<HTMLInputElement>('input[name="avoidPermit"]').click(); q<HTMLInputElement>('input[name="campsAtSites"]').click(); only({ noRoads: true, avoidPermit: true, campsAtSites: true }); expect(q("summary").textContent).toContain("3 on");
    const box = q<HTMLInputElement>("#pick-mustVisit"); box.value = "road"; box.dispatchEvent(new Event("input", { bubbles: true })); expect(root.querySelector("[data-pick]")).toBeNull();  // a road can only be avoided
    const no = q<HTMLInputElement>("#pick-avoid"); no.value = "road"; no.dispatchEvent(new Event("input", { bubbles: true })); q("[data-pick]").click(); expect(f().avoid).toEqual(["Forest Road 19"]); expect(q("summary").textContent).toContain("4 on");
  });
  it("one way is the planner's: it says why, and the button leads there", () => { chip("One way", "type").click(); expect(root.textContent).toContain("One-way trips need a finish, so you plan them from a trailhead."); expect(show().textContent).toBe("Plan a one-way trip"); show().click(); expect(a.showTrips).toHaveBeenCalledTimes(1); });
});

describe("keeping someone's place", () => {
  it("the tapped chip keeps the focus, and More filters stays open", () => { q<HTMLDetailsElement>("details").open = true; const c = chip("Hard", "level"); c.focus(); c.click(); expect(document.activeElement!.textContent).toBe("Hard"); expect(document.activeElement!.getAttribute("aria-pressed")).toBe("true"); expect(q<HTMLDetailsElement>("details").open).toBe(true); });
  it("the area box keeps its text and keyboard while areas, trails and messages arrive", () => {
    open({ pickingArea: true }); const box = q<HTMLInputElement>("#area-search"); box.focus(); box.value = "zi"; store.set({ searchQuery: "zi" }); store.set({ status: "Loading trails…" }); store.set({ recentAreas: [] }); store.set({ trailNames: [] });
    expect(q("#area-search")).toBe(box); expect(document.activeElement).toBe(box); expect(box.value).toBe("zi"); expect(root.textContent).toContain("Loading trails…");
  });
  it("a trail half typed stays when something else changes", () => { const t = q<HTMLInputElement>("#pick-mustVisit"); t.value = "red"; store.set({ status: "x" }); store.set({ filters: { ...f(), noRoads: true } }); expect(q("#pick-mustVisit")).toBe(t); expect(t.value).toBe("red"); });
});

describe("where", () => {
  it("shows the chosen area, and the areas there are when changing it, each once", () => {
    expect(q("#change-area").textContent).toContain("Dolly Sods Wilderness, WV"); expect(root.querySelector("#area-search")).toBeNull(); q("#change-area").click(); expect(document.activeElement).toBe(q("#area-search"));
    expect([...root.querySelectorAll(".r-name")].map((x) => x.textContent)).toEqual(["Dolly Sods Wilderness, WV", "Zion National Park"]); q('[data-known="zion-r1"]').click(); expect(a.openKnown).toHaveBeenCalledWith("zion-r1");
  });
  it("with no area yet it asks for one, and can't search", () => { open({ region: null }); expect(q("#area-search")).not.toBeNull(); expect(show().disabled).toBe(true); });
  it("waits while the area is being prepared, in its words, and can try again when that failed", () => {
    open({ areaBusy: true, status: "Finding trails in Zion National Park…" }); expect(show().disabled).toBe(true); expect(root.textContent).toContain("Finding trails in Zion"); store.set({ areaBusy: false, status: "", elevationPending: true }); expect(show().disabled).toBe(true); expect(root.textContent).toContain("Adding elevation…");
    store.set({ elevationPending: false, error: "That area couldn't be set up.", canRetryOpen: true }); expect(show().disabled).toBe(false); q("#retry-open").click(); expect(a.retryOpen).toHaveBeenCalled(); store.set({ busy: true }); expect(show().disabled).toBe(false);  // a planner search is its own business
  });
  it("a searched place is the heading, with its area under it, until the whole area is searched instead", () => {
    store.set({ destination: { ref: "node/1", name: "Angels <i>Landing</i>", center: [0, 0] } }); expect(q("#change-area b").textContent).toBe("Angels <i>Landing</i>"); expect(q("#change-area").textContent).toContain("In Dolly Sods Wilderness, WV. Change where");
    expect(q("#clear-place").textContent).toBe("Search all of Dolly Sods Wilderness, WV instead"); q("#clear-place").click(); expect(a.clearPlace).toHaveBeenCalled(); store.set({ destination: null }); expect(q("#change-area b").textContent).toBe("Dolly Sods Wilderness, WV"); expect(root.querySelector("#clear-place")).toBeNull();
  });
  it("offline there's nothing to search, and it can be tried again however they came here", () => { store.set({ offline: true, canRetryOpen: true, error: null }); expect(show().disabled).toBe(true); expect(root.textContent).toContain("Search needs a connection."); expect(q("#retry-open")).not.toBeNull(); });
});

it("another area's trails replace the picked ones on the page too", () => { store.set({ filters: { ...f(), mustVisit: ["Red Creek Trail"] } }); expect(q('[data-unpick="Red Creek Trail"]')).not.toBeNull(); store.set({ region: "zion-r1", filters: { ...f(), mustVisit: [] } }); expect(root.querySelector("[data-unpick]")).toBeNull(); expect(q("#change-area").textContent).toContain("Zion"); });
it("a planner search that ended elsewhere is a row here too: before the first search this page is what Explore shows", () => { store.set({ planNote: { text: "Your trips from a trailhead are ready.", results: true } }); q("#plan-note").click(); expect(a.openPlanNote).toHaveBeenCalled(); });
it("the planner is a row away", () => { q("#to-planner").click(); expect(a.toPlanner).toHaveBeenCalled(); });
