import { beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "../fixtures/hikelog.json";
import type { HikeRecord } from "../hike";
import type { SavedTrip } from "../offline/db";
import { INITIAL, type State } from "../store";
import type { LoggedHike, Region, Run } from "../types";
import { bindStats, patchStats, renderStats, type StatsActions } from "./stats";

const run = fixture.run as unknown as Run, listed = fixture.list.hikes as unknown as LoggedHike[], planned = listed[5]!, noFeet = listed[1]!, dayHike = listed[0]!;
const saved = (n: number): SavedTrip => ({ id: `${run.run_id}-${n}`, run, index: n, campsM: null } as unknown as SavedTrip);
const record = (over: Partial<HikeRecord> = {}, body: Partial<HikeRecord["body"]> = {}): HikeRecord => ({ hike_id: "mine", tripId: `${run.run_id}-1`, sent: false, by: null, body: { run_id: run.run_id, candidate: 1, started_on: "2026-12-20", finished_on: "2026-12-22", walked_m: null, day_ends_m: null, ...body }, ...over });
const state = (over: Partial<State> = {}): State => ({ ...INITIAL, view: "stats", me: { beta: false, login: null, name: null }, who: null, ...over });
const log = (hikes: LoggedHike[]) => ({ login: null, hikes, at: "2026-12-24T18:00:00Z" });
let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = '<div id="panel"></div>'; root = document.querySelector("#panel")!; });
const draw = (s: State) => { root.innerHTML = renderStats(s); return root; };
const text = (el: Element | null | undefined) => el?.textContent!.replace(/\s+/g, " ").trim() ?? "";
const total = (label: string) => text([...root.querySelectorAll(".st-totals dt")].find((d) => d.textContent === label)?.nextElementSibling);
const ENDS = "Miles and climbing come from the planned routes, not a GPS recording.";

describe("the Stats page", () => {
  it("says the miles, the hikes and the totals", () => {
    draw(state({ log: log([planned, dayHike].map((h, i) => ({ ...h, length_m: (i + 1) * 16093.44, gain_ft: 1500.4, region: `r${i}` }))) }));
    expect(text(root.querySelector("h1"))).toBe("30.0 miles hiked"); expect(text(root.querySelector(".st-head"))).toContain("2 hikes, end to end");
    expect(total("Climbing")).toBe("3,001 ft"); expect(total("Nights out")).toBe("2"); expect(total("Areas visited")).toBe("2"); expect(total("Longest day")).toBe("2.5 mi"); expect(total("Hardest trip")).toBe("Col 0 and Row 2 loop Hard");
    expect(text(root.querySelector("#stats")).endsWith(ENDS)).toBe(true);
  });
  it("lists each hike with its dates, numbers and area", () => {
    draw(state({ log: log([dayHike, planned]) })); const [day, trip] = root.querySelectorAll(".st-hike");
    expect(text(trip)).toContain("Col 0 and Row 2 loop"); expect(text(trip)).toContain("Oct 9 to Oct 11, 2025"); expect(text(trip)).toContain("5.0 mi, 1,029 ft up, 2 nights, hard"); expect(text(trip)).toContain("Dolly Sods Wilderness, WV");
    expect(text(day)).toContain("Sep 5, 2026"); expect(text(day)).toContain("2.5 mi, 501 ft up, easy"); expect(text(day)).not.toContain("night");
  });
  it("counts one as one", () => {
    draw(state({ log: log([{ ...planned, nights: 1 }]) })); expect(text(root.querySelector(".st-head"))).toContain("1 hike"); expect(text(root.querySelector(".st-head"))).not.toContain("hikes"); expect(text(root.querySelector(".st-hike"))).toContain("1 night,");
  });
  it("says what isn't known, and never as 0", () => {
    draw(state({ log: log([noFeet, planned]) })); expect(total("Climbing")).toBe("1,029 ft, and 1 hike with unknown climbing"); expect(text(root.querySelector(".st-hike"))).toContain("5.0 mi, climbing unknown, 2 nights, difficulty unknown");
    draw(state({ log: log([noFeet]) })); expect(total("Climbing")).toBe("unknown"); expect(total("Hardest trip")).toBe("unknown"); expect(text(root)).not.toMatch(/\b0 ft\b/);
  });
  it("one cut short says how much of it was walked", () => { draw(state({ log: log([listed[3]!]) })); expect(text(root.querySelector(".st-hike"))).toContain("Stopped early, 2.0 of 5.0 mi"); });
  it("before the first hike says how to add one", () => {
    draw(state({ log: log([]) })); expect(text(root.querySelector("h1"))).toBe("No hikes yet"); expect(text(root)).toContain("Tap Start hike on a trip when you set off, or I hiked this on a saved trip you've already done."); expect(root.querySelector("#to-saved")).not.toBeNull(); expect(text(root)).not.toMatch(/\b0(\.0)? miles/);
  });
  it.each<[string, Partial<State>]>([["not asked yet", {}], ["on its way", { logState: "loading" }], ["on its way, with a hike of this phone's", { logState: "loading", hikes: [record()], saved: [saved(1)] }], ["nobody known yet", { me: null, who: "me@x.com", log: { ...log([planned]), login: "me@x.com" } }]])(
    "never says 0 miles while it isn't known: %s", (_, over) => { draw(state(over)); expect(text(root)).toContain("Getting your hikes."); expect(text(root)).not.toMatch(/miles hiked|No hikes/); expect(root.querySelector(".st-hike")).toBeNull(); });
  it("with no signal and no copy says so, then the hikes on this phone", () => {
    draw(state({ me: null, offline: true, logState: "failed", hikes: [record()], saved: [saved(1)] }));
    expect(text(root)).toContain("Stats need a connection the first time."); expect(text(root)).not.toContain("miles hiked"); expect(root.querySelectorAll(".st-hike")).toHaveLength(1); expect(text(root.querySelector(".st-hike"))).toContain("Dec 20 to Dec 22, 2026"); expect(text(root)).toContain("Not sent yet.");
  });
  it("with a copy says how old it is, and counts today's hike too", () => {
    draw(state({ me: null, offline: true, logState: "failed", log: log([planned]), hikes: [record()], saved: [saved(1)] }));
    expect(text(root)).toContain("Can't reach the server. This is from Dec 24"); expect(text(root.querySelector("h1"))).toBe("9.9 miles hiked"); expect(text(root)).toContain("Not sent yet.");
  });
  it("a log the server can't read is its own words, never an empty log", () => {
    draw(state({ logState: "failed", logProblem: "Your hike log can't be read right now." })); expect(text(root)).toContain("Your hike log can't be read right now."); expect(text(root)).not.toMatch(/No hikes yet|0 miles|need a connection/); expect(root.querySelector("#stats-again")).not.toBeNull();
  });
  it("lists nobody's hikes when the server answers but doesn't say who is signed in", () => {
    const s = state({ me: null, who: "me@x.com", logState: "failed", logProblem: "This login isn't on the list.", hikes: [record({ by: "me@x.com" })], saved: [saved(1)] });
    draw(s); expect(root.querySelector(".st-hike")).toBeNull(); expect(text(root)).toContain("This login isn't on the list."); expect(text(root)).not.toContain("On this phone");
    patchStats(root, { ...s, logState: "again" }); expect(root.querySelector(".st-hike")).toBeNull(); expect(text(root)).toContain("Getting your hikes.");
  });
  it("a hike whose numbers aren't known here is listed, and said not to be counted", () => {
    draw(state({ log: log([planned]), hikes: [record({ tripId: "gone-1" })] })); expect(text(root.querySelector("h1"))).toBe("5.0 miles hiked"); expect(text(root)).toContain("1 hike waiting to be sent isn't counted yet."); expect(text(root.querySelector(".st-hike"))).toContain("Dec 20 to Dec 22, 2026"); expect(text(root.querySelector(".st-hike"))).not.toMatch(/0\.0 mi|undefined|unknown/);
    draw(state({ log: log([]), hikes: [record({ tripId: "gone-1" })] })); expect(text(root)).not.toMatch(/0\.0 miles|No hikes yet/); expect(root.querySelectorAll(".st-hike")).toHaveLength(1);
  });
  it("a hike the server refused isn't said to be waiting", () => {
    draw(state({ log: log([planned]), hikes: [record({ tripId: "gone-1", sent: "refused" })] })); expect(text(root)).toContain("1 hike kept on this phone only isn't counted."); expect(text(root)).not.toContain("waiting to be sent");
  });
  it("says when the hardest trip is only the hardest of those whose difficulty is known", () => {
    draw(state({ log: log([dayHike, noFeet, planned]) })); expect(total("Hardest trip")).toBe("Col 0 and Row 2 loop Hard, of the 2 with a known difficulty"); draw(state({ log: log([dayHike, planned]) })); expect(total("Hardest trip")).toBe("Col 0 and Row 2 loop Hard");
  });
  it("shows only the hikes of whoever is signed in", () => {
    const s = state({ me: { beta: true, login: "kim@x.com", name: null }, who: "kim@x.com", log: { ...log([planned]), login: "me@x.com" }, hikes: [record({ by: "me@x.com" })], saved: [saved(1)], logState: "loading" });
    draw(s); expect(root.querySelector(".st-hike")).toBeNull(); expect(text(root)).toContain("Getting your hikes.");
  });
  it("a hike's trip opens from here or the server; with neither its name isn't a button", () => {
    const gone = { ...planned, trip: { ...planned.trip, available: false } };
    draw(state({ log: log([planned]) })); expect(root.querySelector("[data-logged]")).not.toBeNull();
    draw(state({ log: log([gone]) })); expect(root.querySelector("[data-logged]")).toBeNull(); expect(text(root)).toContain("Its trip is no longer on the server.");
    draw(state({ log: log([gone]), saved: [saved(1)] })); expect(root.querySelector("[data-logged]")).not.toBeNull();
  });
  it("names this phone's areas for a hike the server hasn't seen, and leaves out one it can't name", () => {
    const s = state({ log: log([]), hikes: [record()], saved: [saved(1)] }); draw(s); expect(text(root)).not.toMatch(/dolly_sods|this area/);
    draw({ ...s, regions: [{ id: "dolly_sods", name: "Dolly Sods" } as Region] }); expect(text(root.querySelector(".st-hike"))).toContain("Dolly Sods");
  });
  it("an area the server only knows by its id is left unnamed, or named by this phone", () => {
    const h = { ...planned, region: "zion-national-park-r5758583", region_name: "zion-national-park-r5758583" }, s = state({ log: log([h]) }); draw(s); expect(text(root)).not.toContain("r5758583");
    draw({ ...s, recentAreas: [{ id: h.region, name: "Zion National Park", type_label: null, state: null, bbox: { west: 0, south: 0, east: 1, north: 1 } }] }); expect(text(root.querySelector(".st-hike"))).toContain("Zion National Park");
  });
  it("text from the server is text", () => {
    draw(state({ log: log([{ ...planned, name: "<img src=x onerror=alert(1)>", region_name: "<b>x</b>" }]) })); expect(root.querySelector("img, b")).toBeNull(); expect(text(root)).toContain("<img src=x onerror=alert(1)>");
  });
});

describe("an answer arriving while it's open", () => {
  it("leaves alone what didn't change, and puts new hikes in their place", () => {
    const s = state({ log: log([planned]) }); draw(s); const row = root.querySelector(".st-hike")!, button = row.querySelector("button")!; button.focus();
    expect(patchStats(root, { ...s, log: log([dayHike, noFeet, planned]) })).toBe(true); expect([...root.querySelectorAll<HTMLElement>(".st-hike")].map((e) => e.dataset.hike)).toEqual([dayHike, noFeet, planned].map((h) => h.hike_id));
    expect(root.querySelectorAll(".st-hike")[2]).toBe(row); expect(document.activeElement).toBe(button); expect(text(root.querySelector("h1"))).toBe("12.4 miles hiked");
    patchStats(root, { ...s, log: log([planned, dayHike].map((h) => h)) }); expect(root.querySelectorAll(".st-hike")).toHaveLength(2); expect(row.isConnected).toBe(true); expect(row.querySelector("button")).toBe(button);
  });
  it("goes from asking to the hikes", () => { const s = state({ logState: "loading" }); draw(s); patchStats(root, { ...s, logState: null, log: log([planned]) }); expect(text(root)).not.toContain("Getting"); expect(root.querySelectorAll(".st-hike")).toHaveLength(1); });
  it("asking again leaves the hikes on this phone, and a form being filled in, where they are", () => {
    const s = state({ me: null, offline: true, logState: "failed", hikes: [record()], saved: [saved(1)], editHike: "mine" }); draw(s); const box = root.querySelector<HTMLInputElement>('[name="walked"]')!; box.value = "1.1";
    for (const next of [{ logState: "again" as const }, { logState: "again" as const, offline: false }, { logState: "again" as const, offline: false, me: { beta: false, login: null, name: null } }, { logState: null, log: log([]), offline: false, me: { beta: false, login: null, name: null } }]) patchStats(root, { ...s, ...next });
    expect(root.querySelector('[name="walked"]')).toBe(box); expect(box.value).toBe("1.1"); patchStats(root, { ...s, logState: "again" }); expect(text(root)).toContain("Getting your hikes.");
  });
  it("is drawn afresh when it isn't the page shown", () => { root.innerHTML = "<p>x</p>"; expect(patchStats(root, state())).toBe(false); });
});

describe("the skyline on the page", () => {
  it("is under the miles, one picture to a screen reader, with its heights in words", () => {
    draw(state({ log: log([dayHike, planned]) })); const sky = root.querySelector(".sky")!; expect(sky.getAttribute("role")).toBe("img"); expect(sky.getAttribute("aria-label")).toBe("Elevation of every hike, end to end"); expect(sky.querySelectorAll("svg")).toHaveLength(2); expect(text(root.querySelector(".sky-note"))).toMatch(/^[\d,]+ to [\d,]+ ft$/);
    draw(state({ log: log([]) })); expect(root.querySelector(".sky")!.innerHTML).toBe("");
  });
  it("opens at the newest; an update keeps the place, or stays at the newest", () => {
    const s = state({ log: log([planned]) }); draw(state({ logState: "loading" })); const sky = root.querySelector(".sky")!; bindStats(root, () => s, {} as StatsActions);
    Object.defineProperty(sky, "clientWidth", { configurable: true, get: () => 100 }); Object.defineProperty(sky, "scrollWidth", { configurable: true, get: () => [100, 500, 600, 700][sky.querySelectorAll(".sky-hike").length] });
    patchStats(root, s); expect(sky.scrollLeft).toBe(500);
    sky.scrollLeft = 40; patchStats(root, { ...s, log: log([dayHike, planned]) }); expect(sky.scrollLeft).toBe(40);
    sky.scrollLeft = 500; patchStats(root, { ...s, log: log([dayHike, noFeet, planned]) }); expect(sky.scrollLeft).toBe(700);
  });
  it("tapping a hike in it shows that one in the list", () => {
    const s = state({ log: log([dayHike, planned]) }); draw(s); bindStats(root, () => s, {} as StatsActions); const row = root.querySelectorAll<HTMLElement>(".st-hike")[1]!; row.scrollIntoView = vi.fn(); root.querySelector(".sky-hike svg")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); expect(row.scrollIntoView).toHaveBeenCalled();
  });
});

describe("its buttons", () => {
  const actions = () => ({ openLogged: vi.fn(), showSaved: vi.fn(), askLog: vi.fn(), removeHike: vi.fn() }) as unknown as StatsActions & Record<string, ReturnType<typeof vi.fn>>;
  it("open a trip, lead to Saved, and ask again, also after the page was redrawn", () => {
    const a = actions(); let s = state({ log: log([]) }); draw(s); bindStats(root, () => s, a); root.querySelector<HTMLElement>("#to-saved")!.click(); expect(a.showSaved).toHaveBeenCalled();
    s = state({ log: log([planned]) }); patchStats(root, s); root.querySelector<HTMLElement>("[data-logged]")!.click(); expect(a.openLogged).toHaveBeenCalledWith(planned.hike_id);
    s = state({ logState: "failed", logProblem: "No." }); patchStats(root, s); root.querySelector<HTMLElement>("#stats-again")!.click(); expect(a.askLog).toHaveBeenCalled();
  });
  it("the hardest trip leads to that hike in the list", () => {
    const s = state({ log: log([dayHike, planned]) }); draw(s); bindStats(root, () => s, actions()); const row = root.querySelectorAll<HTMLElement>(".st-hike")[1]!; row.scrollIntoView = vi.fn();
    root.querySelector<HTMLElement>("#hardest")!.click(); expect(row.scrollIntoView).toHaveBeenCalled(); expect(row.contains(document.activeElement)).toBe(true);
  });
});

describe("fixing or removing a hike", () => {
  const early = listed[3]!, open = (h: LoggedHike, over: Partial<State> = {}) => { const s = state({ log: log([h]), editHike: h.hike_id, ...over }); draw(s); return s; };
  const field = (name: string, value?: string) => root.querySelector<HTMLInputElement>(`.edit-hike [name="${name}"]${value ? `[value="${value}"]` : ""}`)!;
  const type = (el: HTMLInputElement, value: string) => { el.value = value; el.dispatchEvent(new Event("input", { bubbles: true })); };
  const bound = (s: State) => { const a = { editHike: vi.fn(), saveHike: vi.fn(), removeHike: vi.fn() }; bindStats(root, () => s, a as unknown as StatsActions); return a; };
  it.each(listed.map((h) => [h.started_on, h] as const))("the form starts as the hike is: %s", (_, h) => {
    open(h); expect(field("started").value).toBe(h.started_on); expect(field("finished").value).toBe(h.finished_on); expect(field("far", "all").checked).toBe(h.complete); expect(field("far", "early").checked).toBe(!h.complete);
    expect(field("walked").value).toBe(h.complete ? "" : (h.walked_m! / 1609.344).toFixed(1)); expect(text(root.querySelector(".edit-hike"))).toContain(`All of it, ${(h.trip.length_m / 1609.344).toFixed(1)} mi`);
  });
  it("is closed until asked for, one at a time", () => {
    const s = state({ log: log([dayHike, planned]) }); draw(s); const a = bound(s); expect(root.querySelector(".edit-hike")).toBeNull(); root.querySelectorAll<HTMLElement>("[data-edit]")[1]!.click(); expect(a.editHike).toHaveBeenCalledWith(planned.hike_id);
    patchStats(root, { ...s, editHike: planned.hike_id }); expect(root.querySelectorAll(".edit-hike")).toHaveLength(1); expect(root.querySelectorAll(".st-hike")[1]!.querySelector(".edit-hike")).not.toBeNull(); expect(root.querySelector('[data-edit][aria-expanded="true"]')).not.toBeNull();
    patchStats(root, s); expect(root.querySelector(".edit-hike")).toBeNull();
  });
  it("moving the start moves the finish with it, until that's set by hand", () => {
    bound(open(planned)); type(field("started"), "2025-10-01"); expect(field("finished").value).toBe("2025-10-03"); type(field("finished"), "2025-10-05"); type(field("started"), "2025-10-02"); expect(field("finished").value).toBe("2025-10-05");
  });
  it("typing miles means stopped early; what's saved is what's picked", () => {
    const a = bound(open(planned)); type(field("walked"), "3.1"); expect(field("far", "early").checked).toBe(true); root.querySelector<HTMLElement>("#edit-save")!.click();
    expect(a.saveHike).toHaveBeenCalledWith(planned.hike_id, { startedOn: "2025-10-09", finishedOn: "2025-10-11", walkedM: 3.1 * 1609.344 });
    field("far", "all").click(); root.querySelector<HTMLElement>("#edit-save")!.click(); expect(a.saveHike).toHaveBeenLastCalledWith(planned.hike_id, expect.objectContaining({ walkedM: null })); root.querySelector<HTMLElement>("#edit-cancel")!.click(); expect(a.editHike).toHaveBeenCalledWith(null);
    field("far", "early").click(); type(field("walked"), ""); root.querySelector<HTMLElement>("#edit-save")!.click(); expect(a.saveHike).toHaveBeenLastCalledWith(planned.hike_id, expect.objectContaining({ walkedM: NaN }));
  });
  it("an answer that arrives never empties what's being typed", () => {
    const s = open(early); type(field("started"), "2026-06-10"); field("walked").value = "1.9"; field("walked").focus(); const box = field("walked");
    patchStats(root, { ...s, log: log([dayHike, { ...early, finished_on: "2026-06-14", region_name: "Elsewhere" }]) }); expect(field("walked")).toBe(box); expect(box.value).toBe("1.9"); expect(field("started").value).toBe("2026-06-10"); expect(document.activeElement).toBe(box); expect(text(root)).toContain("Elsewhere");
  });
  it("one whose trip this phone doesn't have offers its dates only, and keeps how far", () => {
    const s = state({ log: log([]), hikes: [record({ hike_id: "x", tripId: "gone-1" }, { walked_m: 3000 })], editHike: "x" }); draw(s); const a = bound(s); expect(field("started")).not.toBeNull(); expect(root.querySelector('[name="far"]')).toBeNull(); root.querySelector<HTMLElement>("#edit-save")!.click(); expect(a.saveHike).toHaveBeenCalledWith("x", { startedOn: "2026-12-20", finishedOn: "2026-12-22", walkedM: 3000 });
  });
  it("starts from the change that isn't sent yet, not from what the server has", () => {
    const h = { ...planned, trip: { ...planned.trip, run_id: "elsewhere" } }, r = record({ hike_id: h.hike_id, tripId: "elsewhere-1" }, { run_id: "elsewhere", started_on: h.started_on, finished_on: h.finished_on, walked_m: 3218.688 });
    open(h, { hikes: [r] }); expect(field("far", "early").checked).toBe(true); expect(field("walked").value).toBe("2.0");
  });
  it("what's wrong is said in the form, not over its buttons", () => {
    const s = open(planned); patchStats(root, { ...s, error: "The finish can't be before the start." }); expect(text(root.querySelector(".edit-hike [role=alert]"))).toBe("The finish can't be before the start."); expect(root.querySelector(".x-message")).toBeNull(); type(field("started"), "2025-10-01");
    patchStats(root, s); expect(text(root.querySelector(".edit-hike [role=alert]"))).toBe(""); expect(field("started").value).toBe("2025-10-01"); patchStats(root, { ...s, editHike: null, error: "No." }); expect(text(root.querySelector(".x-message"))).toBe("No.");
  });
  it("closing the form or removing a hike leaves the focus by the hike", () => {
    const s = state({ log: log([dayHike, planned]), editHike: dayHike.hike_id }); draw(s); root.querySelector<HTMLElement>("#edit-save")!.focus(); patchStats(root, { ...s, editHike: null }); expect(document.activeElement).toBe(root.querySelector(`[data-edit="${dayHike.hike_id}"]`));
    root.querySelector<HTMLElement>(`[data-remove-hike="${dayHike.hike_id}"]`)!.focus(); patchStats(root, { ...s, editHike: null, log: log([planned]) }); expect(document.activeElement).toBe(root.querySelector(`[data-edit="${planned.hike_id}"]`));
  });
  it("each button says which hike it's for", () => {
    draw(state({ log: log([planned]) })); expect(root.querySelector("[data-edit]")!.getAttribute("aria-label")).toBe("Edit Col 0 and Row 2 loop, Oct 9 to Oct 11, 2025"); expect(root.querySelector("[data-remove-hike]")!.getAttribute("aria-label")).toBe("Remove Col 0 and Row 2 loop, Oct 9 to Oct 11, 2025");
  });
  it("a date from the server is text in the form too", () => { open({ ...planned, started_on: '"><img src=x>' }); expect(root.querySelector("img")).toBeNull(); });
  it("removes the one asked for", () => { const s = state({ log: log([dayHike, planned]) }); draw(s); const a = bound(s); root.querySelectorAll<HTMLElement>("[data-remove-hike]")[0]!.click(); expect(a.removeHike).toHaveBeenCalledWith(dayHike.hike_id); });
});
