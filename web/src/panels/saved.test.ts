import { describe, expect, it, vi } from "vitest";
import { runOf, trip } from "../fixtures/trip";
import { startHike, type HikeRecord } from "../hike";
import type { SavedTrip } from "../offline/db";
import { INITIAL, type State } from "../store";
import fixture from "../fixtures/hikelog.json";
import type { FriendTripItem, LoggedHike, MyTrip } from "../types";
import { currentCandidate } from "../selectors";
import { cardMap } from "./tripcard";
import { bindSaved, renderSaved } from "./saved";

const t = (id = "r1-1", over: Partial<SavedTrip> = {}): SavedTrip => ({ id, savedAt: new Date(2026, 9, 14, 12).toISOString(), startName: "Bear Rocks Trailhead", run: runOf(trip(19, [6, 13]), { run_id: id.split("-")[0]! }), index: 1, campsM: null,
  gpx: { whole: null, days: [] }, trails: { type: "FeatureCollection", attribution: "", features: [] }, box: [0, 0, 1, 1], tiles: { cache: "c", total: 1, saved: 1, missingByZoom: {}, basemaps: ["topo", "satellite"] },
  bytes: 16_000_000, persisted: true, complete: true, problems: [], ...over });
const hiked = (tripId: string, over: Partial<HikeRecord> = {}): HikeRecord => ({ hike_id: "h-" + tripId, tripId, sent: true, body: { run_id: "r", candidate: 1, started_on: "2026-10-09", finished_on: "2026-10-11", walked_m: null, day_ends_m: null }, ...over });
const NOW = new Date(2026, 9, 20);
const state = (over: Partial<State> = {}): State => ({ ...INITIAL, view: "saved", saved: [t(), t("r2-1")], ...over });
const dom = (s: State) => { const el = document.createElement("div"); el.innerHTML = renderSaved(s, NOW); return el; };
const names = (s: State) => [...dom(s).querySelectorAll("[data-open]")].map((b) => (b as HTMLElement).dataset.open);
const text = (s: State) => dom(s).textContent!.replace(/\s+/g, " ").trim();
const beta = { beta: true, login: "me@x.com", name: "Me" };

describe("the list", () => {
  it("shows each trip as a card with its map, facts and where it starts", () => {
    const el = dom(state()); expect(el.querySelectorAll(".trip-card svg.card-map")).toHaveLength(2);
    expect(text(state())).toContain("Red Creek loop"); expect(text(state())).toContain("19.0 mi, 2 nights, moderate"); expect(text(state())).toContain("From Bear Rocks Trailhead");
    expect(text(state())).toContain("Maps: USGS The National Map"); expect(text(state())).toContain("32 MB");
  });
  it("a trip saved before aerial imagery was uses its Topo tiles; others the map in use", () => {
    const old = t("r3-1", { tiles: { cache: "c", total: 1, saved: 1, missingByZoom: {} } });
    const kinds = (s: State) => [...dom(s).querySelectorAll("image")].map((i) => /USGSTopo/.test(i.getAttribute("href")!) ? "topo" : "aerial");
    expect(new Set(kinds(state({ saved: [old] })))).toEqual(new Set(["topo"])); expect(new Set(kinds(state({ saved: [t()] })))).toEqual(new Set(["aerial"])); expect(new Set(kinds(state({ saved: [t()], basemap: "topo" })))).toEqual(new Set(["topo"]));
  });
  it("filters by hiked or not, and says how to fill an empty one", () => {
    const s = state({ hikes: [hiked("r2-1")] });
    expect(names(s)).toEqual(["r1-1", "r2-1"]); expect(names({ ...s, savedFilter: "to-hike" })).toEqual(["r1-1"]); expect(names({ ...s, savedFilter: "hiked" })).toEqual(["r2-1"]);
    expect(text(state({ savedFilter: "hiked" }))).toContain("No hiked trips yet. Tap I hiked this on a trip you've done."); expect(text(state({ saved: [] }))).toContain("No saved trips yet. Open a trip and tap Save for offline.");
    expect(text({ ...state({ hikes: [hiked("r1-1"), hiked("r2-1")] }), savedFilter: "to-hike" })).toContain("You've hiked every trip you saved.");
  });
  it("has Friends only in the beta, with friends' trips under it", () => {
    expect(dom(state()).querySelector('[data-filter="friends"]')).toBeNull();
    const trips = [{ trip_id: "f1-1", owner: { login: "sam@x.com", name: "Sam" }, name: "Zion loop", saved_at: "", summary: { region: "z", kind: "loop", length_m: 16093, gain_ft: null, days: 2 } }] as FriendTripItem[];
    const s = state({ me: beta, savedFilter: "friends", friendTrips: trips }); expect(text(s)).toContain("Sam's Zion loop"); expect(names(s)).toEqual([]);
  });
  it("shows trips from other devices without a map", () => {
    const mine = [{ trip_id: "r9-1", run_id: "r9", n: 1, name: "Far loop", visible: true, saved_at: "", summary: { region: "z", kind: "loop", length_m: 16093.44, gain_ft: null, days: 2 } }] as MyTrip[];
    const el = dom(state({ me: beta, myTrips: mine })); expect(el.textContent).toContain("From your other devices"); expect(el.querySelector('[data-open-mine="r9-1"]')).not.toBeNull(); expect(el.querySelector('[data-remove-mine="r9-1"]')).not.toBeNull();
  });
});

describe("a card", () => {
  it("says when it was hiked, and whether the server has it", () => {
    const s = state({ saved: [t()], hikes: [hiked("r1-1")] }); expect(text(s)).toContain("Hiked Oct 9 to Oct 11, 2026"); expect(text(s)).toContain("Hiked it again"); expect(text(s)).not.toContain("Not sent yet");
    expect(text(state({ saved: [t()], hikes: [hiked("r1-1", { sent: false })] }))).toContain("Not sent yet."); expect(text(state({ saved: [t()], hikes: [hiked("r1-1", { sent: "refused" })] }))).toContain("Kept on this phone only: the server no longer has this trip.");
  });
  it("shows a problem without opening its options, and everything else in them", () => {
    const bad = t("r1-1", { complete: false, persisted: false, campsM: [1, 2], problems: ["z16: 3 missing"] });
    expect(text(state({ saved: [bad] }))).toContain("Offline map incomplete"); expect(text(state({ saved: [bad] }))).toContain("camps moved by you"); expect(dom(state({ saved: [bad] })).querySelector("[data-delete]")).toBeNull();
    const open = dom(state({ saved: [bad], cardOpen: "r1-1", me: beta, myTrips: [{ trip_id: "r1-1", visible: true } as MyTrip] }));
    for (const q of ["[data-delete]", "[data-visible]:checked", "[data-resave]"]) expect(open.querySelector(q), q).not.toBeNull();
    for (const w of ["Saved Oct 14, 2026", "16 MB", "may be cleared if the phone runs low on storage", "z16: 3 missing"]) expect(open.textContent).toContain(w);
    expect(dom(state({ saved: [t()], cardOpen: "r1-1" })).querySelector("[data-resave]")).toBeNull();
  });
  it("being hiked now offers neither delete nor I hiked this", () => {
    const el = dom(state({ saved: [t()], cardOpen: "r1-1", hike: startHike("r1-1", NOW, "u") })); expect(el.textContent).toContain("Hiking now"); expect(el.querySelector("[data-delete],[data-hiked]")).toBeNull();
  });
  it("rates and colors the days as they are after camps were moved", () => {
    const x = t(); x.campsM = [1000, 21000]; const c = currentCandidate({ ...INITIAL, run: x.run, selected: 1, campsM: x.campsM })!;
    const paths = (el: HTMLElement) => [...el.querySelectorAll("path[data-day]")].map((p) => p.getAttribute("d")); const want = document.createElement("div"); want.innerHTML = cardMap(c, "satellite");
    expect(paths(dom(state({ saved: [x] })))).toEqual(paths(want));
  });
  it("names the start from the route, not by an id it was saved under", () => { expect(text(state({ saved: [t("r1-1", { startName: "bear_rocks" })] }))).toContain("From Bear Rocks Trailhead"); });
  it("escapes names", () => { const x = t(); x.run.candidates[0]!.name = "<img src=x>"; x.startName = "<img src=y>"; expect(dom(state({ saved: [x] })).querySelector("img")).toBeNull(); });
});

describe("Saved agrees with Stats", () => {
  const far = (over: Partial<LoggedHike> = {}): LoggedHike => ({ ...(fixture.list.hikes[5] as unknown as LoggedHike), hike_id: "far", started_on: "2026-08-01", finished_on: "2026-08-03", trip: { run_id: "r1", candidate: 1, available: true, length_m: 9 }, ...over }), log = (hikes: LoggedHike[]) => ({ login: null, hikes, at: "x" });
  it("a trip hiked on another device is under Hiked, with its dates", () => {
    const s = state({ who: null, log: log([far()]) }); expect(names({ ...s, savedFilter: "hiked" })).toEqual(["r1-1"]); expect(names({ ...s, savedFilter: "to-hike" })).toEqual(["r2-1"]); expect(text(s)).toContain("Hiked Aug 1 to Aug 3, 2026"); expect(text(s)).toContain("Hiked it again");
  });
  it("one removed there isn't, and one not sent yet still is", () => {
    const s = state({ who: null, log: log([]), savedFilter: "hiked", hikes: [hiked("r1-1", { by: null }), hiked("r2-1", { by: null, sent: false })] }); expect(names(s)).toEqual(["r2-1"]);
  });
  it("a hike whose dates are being changed shows the new ones", () => {
    const s = state({ who: null, log: log([far()]), hikes: [{ ...hiked("r1-1", { by: null, sent: false }), hike_id: "far" }] }); expect(text(s)).toContain("Hiked Oct 9 to Oct 11, 2026 Your change isn't sent yet."); expect(text(s)).not.toContain("Aug 1");
  });
  it("shows nobody else's, and the server's reasons as text", () => {
    expect(text(state({ who: "kim@x.com", hikes: [hiked("r1-1", { by: "me@x.com" })] }))).not.toContain("Hiked Oct 9");
    expect(dom(state({ hikes: [hiked("r1-1", { sent: "refused", why: "<img src=x>" })] })).querySelector("img")).toBeNull();
  });
});

describe("I hiked this", () => {
  it("fills in the finish from the nights, until it's changed by hand", () => {
    const s = state({ saved: [t()], hikedForm: "r1-1" }), el = dom(s), record = vi.fn(); bindSaved(el, () => s, { recordPast: record } as never);
    const [start, finish] = ["started", "finished"].map((n) => el.querySelector<HTMLInputElement>(`[name="${n}"]`)!) as [HTMLInputElement, HTMLInputElement];
    expect(start.value).toBe("2026-10-18"); expect(finish.value).toBe("2026-10-20");  // done by today
    start.value = "2026-09-30"; start.dispatchEvent(new Event("input")); expect(finish.value).toBe("2026-10-02");
    finish.value = "2026-10-03"; finish.dispatchEvent(new Event("input")); start.value = "2026-09-29"; start.dispatchEvent(new Event("input")); expect(finish.value).toBe("2026-10-03");
    el.querySelector<HTMLElement>("#hiked-save")!.click(); expect(record).toHaveBeenCalledWith("r1-1", "2026-09-29", "2026-10-03");
  });
});
