import { describe, expect, it, vi } from "vitest";
import type { FormState } from "../request";
import { createStore, INITIAL, type State } from "../store";
import type { Trailhead } from "../types";
import { bindPlan, patchPlan, plainRefusal, renderPlan, tapMessage } from "./plan";

const NO_SEARCH = { showSearch() {}, async planHere() {}, retryOpen() {}, findFinishes() {} };
const th = (over: Partial<Trailhead>): Trailhead => ({ id: "x", name: "X", node: 1, source: "yaml", verified: false, in_graph: true,
  lat: 39, lon: -79, component: "C0", ...over });

describe("renderPlan", () => {
  it("lists trailheads and disables ones not on the network", () => {
    const html = renderPlan({ ...INITIAL, region: "dolly_sods", trailheads: [
      th({ id: "bear_rocks", name: "Bear Rocks Trailhead" }),
      th({ id: "gone", name: "Gone", in_graph: false, lat: null, lon: null }),
      th({ id: "155984740", name: "19 View Trail @ Dolly Sods Road", source: "data" }),
    ] });
    expect(html).toContain('<option value="bear_rocks"');
    expect(html).toMatch(/<option value="gone"[^>]*disabled[^>]*>Gone \(not on the trail network\)/);
    expect(html).toContain("(from the data, unverified)");
    expect(html).toContain('id="generate"');
    expect(html).not.toMatch(/\bsafe\b/i);
  });
  it("shows the error and status lines verbatim", () => {
    const html = renderPlan({ ...INITIAL, status: "Searching…", error: "total must look like 18-26" });
    expect(html).toContain("Searching…");
    expect(html).toContain("total must look like 18-26");
  });
  it("escapes HTML in names", () => {
    const html = renderPlan({ ...INITIAL, trailheads: [th({ id: "a", name: "<b>bold</b>" })] });
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
  });
});

describe("bindPlan", () => {
  it("hands field edits to editForm instead of writing the store itself", () => {
    const root = document.createElement("div");
    root.innerHTML = renderPlan({ ...INITIAL, region: "dolly_sods" });
    const edits: FormState[] = [];
    const store = createStore(INITIAL);
    bindPlan(root, store, { generate() {}, ...NO_SEARCH, backToCompare() {}, editForm: (f) => edits.push(f) });
    const total = root.querySelector<HTMLInputElement>('input[name="total"]')!;
    total.value = "26-18";
    total.dispatchEvent(new Event("change"));
    expect(edits.map((f) => f.total)).toEqual(["26-18"]);
    expect(store.get().form.total).toBe(INITIAL.form.total);
  });
});

describe("tapMessage", () => {
  it("says which trail the tapped start is on", () => {
    expect(tapMessage("Bear Rocks Trail")).toContain("Bear Rocks Trail");
    expect(tapMessage(null)).toContain("unnamed");
  });
});

describe("the day strip", () => {
  const form = (over: Partial<FormState> = {}): FormState => ({ ...INITIAL.form, nights: "3", daily: "6-11", perDay: true,
    days: [{ level: "easy", miles: "", maxGainFt: "", maxGradePct: "" }], ...over });
  const mount = (f: FormState) => {
    const root = document.createElement("div");
    root.innerHTML = renderPlan({ ...INITIAL, form: f });
    const edits: FormState[] = [];
    bindPlan(root, createStore({ ...INITIAL, form: f }), { generate() {}, ...NO_SEARCH, backToCompare() {}, editForm: (x) => edits.push(x) });
    return { root, edits };
  };

  it("the day strip has one block per day, labeled with its level", () => {
    const { root } = mount(form());
    const blocks = [...root.querySelectorAll<HTMLElement>(".day-block")];
    expect(blocks.map((b) => b.textContent!.trim())).toEqual(["D1 Easy", "D2 Any", "D3 Any", "D4 Any"]);
    expect(blocks[0]!.className).toContain("lvl-easy");
    expect(Number(blocks[0]!.style.flexGrow)).toBeLessThan(Number(blocks[1]!.style.flexGrow));  // 2-5 mi vs the trip's 6-11
  });
  it("tapping a block opens its editor", () => {
    const { root, edits } = mount(form());
    expect(root.querySelector(".day-editor")).toBeNull();
    root.querySelectorAll<HTMLElement>(".day-block")[1]!.click();
    const editor = root.querySelector(".day-editor")!;
    expect([...editor.querySelectorAll("[data-level]")].map((b) => b.textContent)).toEqual(["Easy", "Moderate", "Hard", "Strenuous"]);
    expect(editor.querySelectorAll("input[data-day-field]").length).toBe(3);
    editor.querySelector<HTMLElement>('[data-level="hard"]')!.click();
    expect(edits.at(-1)!.days[1]!.level).toBe("hard");
    expect(root.querySelectorAll(".day-block")[1]!.textContent!.trim()).toBe("D2 Hard");
    const miles = root.querySelector<HTMLInputElement>('.day-editor input[data-day-field="miles"]')!;
    expect(miles.placeholder).toBe("7-12");  // the hard row's numbers, as hints
    miles.value = "8-10";
    miles.dispatchEvent(new Event("change"));
    expect(edits.at(-1)!.days[1]).toEqual({ level: "hard", miles: "8-10", maxGainFt: "", maxGradePct: "" });
    expect(root.querySelectorAll(".day-block")[1]!.textContent!.trim()).toBe("D2 Hard, custom");
  });
  it("the switch shows the strip, and the strip is hidden without nights", () => {
    const off = mount(form({ perDay: false }));
    expect(off.root.querySelector(".day-strip")).toBeNull();
    const sw = off.root.querySelector<HTMLInputElement>('input[name="perDay"]')!;
    sw.checked = true;
    sw.dispatchEvent(new Event("change"));
    expect(off.edits.at(-1)!.perDay).toBe(true);
    expect(off.root.querySelectorAll(".day-block").length).toBe(4);
    const hike = mount(form({ nights: "" }));
    expect(hike.root.querySelector('input[name="perDay"]')).toBeNull();
    expect(hike.root.querySelector(".day-strip")).toBeNull();
  });
  it("has a trip level choice", () => {
    const { root, edits } = mount(form({ tripLevel: "moderate" }));
    const sel = root.querySelector<HTMLSelectElement>('select[name="tripLevel"]')!;
    expect(sel.value).toBe("moderate");
    expect([...sel.options].map((o) => o.text)).toEqual(["Any", "Easy", "Moderate", "Hard", "Strenuous"]);
    sel.value = "hard";
    sel.dispatchEvent(new Event("change"));
    expect(edits.at(-1)!.tripLevel).toBe("hard");
  });
});

describe("the planner's own fields", () => {
  const open = (over: Partial<FormState> = {}, state: object = {}) => {
    const store = createStore({ ...INITIAL, region: "dolly_sods", form: { ...INITIAL.form, ...over }, trailNames: [{ name: "Red Creek Trail", road: false }, { name: "Forest Road 19", road: true }], trailheads: [th({ id: "bear_rocks", name: "Bear Rocks Trailhead" }), th({ id: "402290253", name: null, source: "data" }), th({ id: "gone", name: "Bear Gone", in_graph: false })], ...state });
    const root = document.createElement("div"); document.body.replaceChildren(root); const draw = () => { root.innerHTML = renderPlan(store.get()); bindPlan(root, store, { generate() {}, ...NO_SEARCH, backToCompare() {}, editForm: (f, redraw) => { store.set({ form: f }); if (redraw) draw(); } }); }; draw();
    return { root, form: () => store.get().form, q: <T extends HTMLElement>(s: string) => root.querySelector<T>(s)! };
  };
  const type = (i: HTMLInputElement, v: string, event = "change") => { i.value = v; i.dispatchEvent(new Event(event, { bubbles: true })); };
  it("has everything the form had", () => {
    const { root } = open({ type: "loop" }); for (const n of ["trailhead", "nights", "total", "daily", "maxGainDay", "type", "direction", "perDay", "tripLevel", "noRoads", "avoidPermit", "campsAtSites"]) expect(root.querySelector(`[name="${n}"]`), n).not.toBeNull();
    for (const s of ['[data-picker="mustVisit"]', '[data-picker="avoid"]', "[data-camp]", "#generate", '[data-kind="day"]']) expect(root.querySelector(s), s).not.toBeNull(); expect(root.querySelector("textarea")).toBeNull();
  });
  it("day hike or backpacking redraws the questions, and keeps the nights for coming back", () => { const p = open({ nights: "3" }); p.q('[data-kind="day"]').click(); expect(p.form().dayHike).toBe(true); expect(p.root.querySelector('[name="nights"], [data-camp], [name="campsAtSites"]')).toBeNull(); p.q('[data-kind="backpacking"]').click(); expect(p.q<HTMLInputElement>('[name="nights"]').value).toBe("3"); });
  it("has a box for each night's camp, a blank one meaning the app chooses", () => {
    const p = open({ nights: "3" }); expect(p.root.querySelectorAll("[data-camp]")).toHaveLength(3); type(p.root.querySelectorAll<HTMLInputElement>("[data-camp]")[1]!, " 14 "); expect(p.form().camps).toEqual(["", "14", ""]);
    type(p.q('[name="nights"]'), "2"); expect([...p.root.querySelectorAll<HTMLInputElement>("[data-camp]")].map((i) => i.value)).toEqual(["", "14"]);
  });
  it("camps from an older trip still show, more of them than nights too, and as places on the map", () => { const p = open({ nights: "2", camps: ["6.5", "39.04,-79.38", "12"] }); expect([...p.root.querySelectorAll<HTMLInputElement>("[data-camp]")].map((i) => i.value)).toEqual(["6.5", "39.04,-79.38", "12"]); });
  it("trails are picked by name; a named trailhead can be included too, but not one off the network", () => {
    const p = open(), must = p.q<HTMLInputElement>("#pick-mustVisit"); type(must, "red", "input"); p.q("[data-pick]").click(); type(must, "bear", "input"); expect([...p.root.querySelectorAll<HTMLElement>("[data-pick]")].map((b) => b.textContent)).toEqual(["Bear Rocks Trailhead"]); p.q("[data-pick]").click();
    expect(p.form().mustVisit).toEqual(["Red Creek Trail", "bear_rocks"]); expect([...p.root.querySelectorAll('[data-picker="mustVisit"] .tag')].map((t) => t.textContent)).toEqual(["Red Creek Trail×", "Bear Rocks Trailhead×"]);  // the id is never shown
    type(p.q("#pick-avoid"), "road", "input"); p.q("[data-pick]").click(); expect(p.form().avoid).toEqual(["Forest Road 19"]);
  });
});

describe("bindPlan with outside changes", () => {
  it("an edit after a map tap keeps the tapped trailhead", () => {
    const root = document.createElement("div");
    const store = createStore({ ...INITIAL, form: { ...INITIAL.form, trailhead: "" } });
    root.innerHTML = renderPlan(store.get());
    const edits: FormState[] = [];
    bindPlan(root, store, { generate() {}, ...NO_SEARCH, backToCompare() {}, editForm: (f) => { edits.push(f); store.set({ form: f }); } });
    store.set({ form: { ...store.get().form, trailhead: "39.04,-79.38" } });  // the map tap, no re-render
    const total = root.querySelector<HTMLInputElement>('input[name="total"]')!;
    total.value = "20-30";
    total.dispatchEvent(new Event("change"));
    expect(edits.at(-1)).toMatchObject({ trailhead: "39.04,-79.38", total: "20-30" });
  });
});

describe("the area", () => {
  it("is named, and changed on Search or from the map", () => {
    const root = document.createElement("div"), regions = [{ id: "dolly_sods", name: "Dolly Sods" }] as never, store = createStore({ ...INITIAL, regions, region: "dolly_sods" }), showSearch = vi.fn(), planHere = vi.fn(async () => {});
    root.innerHTML = renderPlan(store.get()); expect(root.querySelector('select[name="region"]')).toBeNull(); expect(root.querySelector(".where")!.textContent).toBe("Planning in Dolly Sods");
    bindPlan(root, store, { ...NO_SEARCH, generate() {}, backToCompare() {}, editForm() {}, showSearch, planHere }); root.querySelector<HTMLElement>("#change-area")!.click(); root.querySelector<HTMLElement>("#plan-here")!.click(); expect(showSearch).toHaveBeenCalledTimes(1); expect(planHere).toHaveBeenCalledTimes(1);
  });
  it("a search that ended while they were elsewhere says how, and leads to its results", () => {
    const ended = renderPlan({ ...INITIAL, planNote: { text: "It <b>broke</b>.", results: false } }); expect(ended).toContain("It &lt;b&gt;broke&lt;/b&gt;."); expect(ended).not.toContain("back-to-compare"); expect(renderPlan({ ...INITIAL, results: {} as never })).toContain("back-to-compare");
  });
});

describe("elevation still coming", () => {
  it("Plan is disabled while elevation is coming, and says why", () => {
    const html = renderPlan({ ...INITIAL, region: "a1", elevationPending: true });
    expect(html).toMatch(/id="generate"[^>]*disabled/);
    expect(html).toContain("Adding elevation…");
    expect(renderPlan({ ...INITIAL, region: "a1" })).not.toMatch(/id="generate"[^>]*disabled/);
  });
  it("a failed open offers to try again", () => {
    const html = renderPlan({ ...INITIAL, error: "Couldn't get the trail data ready for this area. Try again later.", canRetryOpen: true });
    expect(html).toContain('id="retry-open"');
    expect(renderPlan({ ...INITIAL, error: "x" })).not.toContain('id="retry-open"');
  });
});

describe("trip shapes and destinations", () => {
  const ths = [th({ id: "a", name: "Far", to_destination_m: 50000 }), th({ id: "b", name: "Near", to_destination_m: 1000 }),
    th({ id: "c", name: "Cut off", to_destination_m: null }), th({ id: "d", name: "Mid", to_destination_m: 3000 })];
  it("type list has the five types", () => {
    const root = document.createElement("div");
    root.innerHTML = renderPlan(INITIAL);
    expect([...root.querySelectorAll<HTMLOptionElement>('select[name="type"] option')].map((o) => o.text))
      .toEqual(["Any", "Loop", "Lollipop", "Out and back", "One way"]);
  });
  it("with a destination, only starts in reach are listed, nearest first", () => {
    const html = renderPlan({ ...INITIAL, trailheads: ths, destination: { ref: "node/1", name: "Spur Top", center: [0, 0] },
      form: { ...INITIAL.form, total: "18-26" } });
    expect(html).toContain("Starts that reach Spur Top");
    const root = document.createElement("div");
    root.innerHTML = html;
    expect([...root.querySelectorAll<HTMLOptionElement>('select[name="trailhead"] option')].map((o) => o.value).filter(Boolean))
      .toEqual(["b", "d"]);  // 50 km is past half of 26 mi; the cut-off one can't reach it
  });
  it("one way allows starts as far as the whole trip", () => {
    const root = document.createElement("div");
    root.innerHTML = renderPlan({ ...INITIAL, trailheads: ths, destination: { ref: "node/1", name: "Spur Top", center: [0, 0] },
      form: { ...INITIAL.form, total: "18-40", type: "one_way" } });
    expect([...root.querySelectorAll<HTMLOptionElement>('select[name="trailhead"] option')].map((o) => o.value).filter(Boolean))
      .toEqual(["b", "d", "a"]);
  });
  it("one way lists suggested finishes and picking one sets the finish", () => {
    const finishes = [{ id: "f1", name: "Grotto Trailhead", node: 1, lat: 37, lon: -113, source: "data" as const, verified: false,
      length_m: 1609.344 * 14.2, gain_ft: 300, loss_ft: 3100, straight_line_m: 1609.344 * 8.4 }];
    const f = { ...INITIAL.form, type: "one_way" as const, trailhead: "a" };
    const root = document.createElement("div");
    root.innerHTML = renderPlan({ ...INITIAL, form: f, finishes });
    expect(root.textContent).toContain("Grotto Trailhead");
    expect(root.textContent).toContain("14.20 mi");
    expect(root.textContent).toContain("8.4 mi apart in a straight line");
    const edits: FormState[] = [];
    bindPlan(root, createStore({ ...INITIAL, form: f, finishes }), { generate() {}, ...NO_SEARCH, backToCompare() {}, editForm: (x) => edits.push(x) });
    root.querySelector<HTMLButtonElement>('[data-finish="f1"]')!.click();
    expect(edits.at(-1)!.finish).toBe("f1");
    const none = renderPlan({ ...INITIAL, form: { ...f, total: "18-26" }, finishes: [] });
    expect(none).toContain("No finishing trailhead fits 18–26 mi");
  });
  it("the day hike switch hides nights and miles per day", () => {
    const root = document.createElement("div");
    root.innerHTML = renderPlan({ ...INITIAL, form: { ...INITIAL.form, dayHike: true } });
    expect(root.querySelector('[data-kind="day"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector('input[name="nights"]')).toBeNull();
    expect(root.querySelector('input[name="daily"]')).toBeNull();
  });
});

describe("direction", () => {
  it("is only offered for trips that come back round", () => {
    for (const type of ["one_way", "out_and_back"] as const) expect(renderPlan({ ...INITIAL, form: { ...INITIAL.form, type } })).not.toContain('name="direction"');
    expect(renderPlan({ ...INITIAL, form: { ...INITIAL.form, type: "loop" } })).toContain('name="direction"');
  });
});

describe("names, not ids", () => {
  it("an unnamed start from the data is named in words, not by its node id", () => {
    const html = renderPlan({ ...INITIAL, trailheads: [th({ id: "402290253", name: null, source: "data" })] });
    expect(html).toContain("Unnamed start point (from the data, unverified)");
    expect(html).not.toContain(">402290253");
  });
  it("an unnamed finish is named in words too", () => {
    const finishes = [{ id: "402290253", name: null, node: 402290253, lat: 37, lon: -113, source: "data" as const, verified: false,
      length_m: 1609.344 * 14.2, gain_ft: null, loss_ft: null, straight_line_m: 1000 }];
    const html = renderPlan({ ...INITIAL, form: { ...INITIAL.form, type: "one_way", trailhead: "a" }, finishes });
    expect(html).toContain("Unnamed trailhead");
    expect(html).not.toContain("<b>402290253</b>");
  });
});

describe("avoid trails that need a permit", () => {
  it("has the switch, checked when the form says so", () => {
    expect(renderPlan({ ...INITIAL, region: "dolly_sods", trailheads: [th({ id: "a" })] })).toContain('name="avoidPermit"');
    expect(renderPlan({ ...INITIAL, region: "dolly_sods", trailheads: [th({ id: "a" })], form: { ...INITIAL.form, avoidPermit: true } }))
      .toMatch(/name="avoidPermit" checked> Avoid trails that need a permit/);
  });
});

describe("park notices on the plan screen", () => {
  it("shows the park line with a sheet of notices", () => {
    const parkNotices = { configured: true, park: { code: "zion", name: "Zion National Park" }, pending: false, stale: false, error: null,
      checked_at: "2026-11-26T10:04:00Z", notices: [{ kind: "closure" as const, text: "Watchman Trail closed: pending repairs.", applies_to: "park", matched: false,
        source: { name: "National Park Service", ref: null, as_of: "2026-09-29", checked_at: "2026-11-26T10:04:00Z" }, links: [] }] };
    const html = renderPlan({ ...INITIAL, region: "zion-x", trailheads: [th({ id: "a" })], parkNotices });
    expect(html).toContain("Park notices:");
    expect(html).toContain("1 closure");
    expect(html).toContain("Watchman Trail closed: pending repairs.");
    expect(renderPlan({ ...INITIAL, region: "dolly_sods", trailheads: [th({ id: "a" })] })).not.toContain("Park notices:");
  });
});

describe("the park-notices sheet", () => {
  it("stays open across a re-render once opened", () => {
    const parkNotices = { configured: true, park: { code: "zion", name: "Zion National Park" }, pending: false, stale: false, error: null,
      checked_at: "2026-11-26T10:04:00Z", notices: [{ kind: "closure" as const, text: "Watchman Trail closed.", applies_to: "park", matched: false,
        source: { name: "National Park Service", ref: null, as_of: "2026-09-29", checked_at: null }, links: [] }] };
    expect(renderPlan({ ...INITIAL, region: "zion-x", trailheads: [th({ id: "a" })], parkNotices, parkNoticesOpen: true })).toContain('<details id="park-notices" open>');
    expect(renderPlan({ ...INITIAL, region: "zion-x", trailheads: [th({ id: "a" })], parkNotices })).toContain('<details id="park-notices">');
  });
  it("records the open state when the sheet is toggled", () => {
    const parkNotices = { configured: true, park: { code: "zion", name: "Zion" }, pending: false, stale: false, error: null, checked_at: "2026-11-26T10:04:00Z", notices: [] };
    const store = createStore({ region: "zion-x", trailheads: [th({ id: "a" })], parkNotices });
    const root = document.createElement("div");
    root.innerHTML = renderPlan(store.get());
    bindPlan(root, store, { ...NO_SEARCH, editForm() {}, async generate() {}, pickTrailhead() {}, toSaved() {}, backToCompare() {} } as never);
    const d = root.querySelector<HTMLDetailsElement>("#park-notices")!;
    d.open = true;
    d.dispatchEvent(new Event("toggle"));
    expect(store.get().parkNoticesOpen).toBe(true);
  });
});

describe("signed-in note", () => {
  it("shows who is signed in only in beta mode", () => {
    expect(renderPlan({ ...INITIAL, me: { beta: true, login: "a@x.com", name: "Ann" } })).toContain("Signed in as Ann (Tailscale)");
    expect(renderPlan({ ...INITIAL, me: { beta: true, login: "a@x.com", name: null } })).toContain("Signed in as a@x.com (Tailscale)");
    expect(renderPlan({ ...INITIAL, me: { beta: false, login: null, name: null } })).not.toContain("Signed in as");
    expect(renderPlan({ ...INITIAL, me: null })).not.toContain("Signed in as");
  });

  it("can't search for trips offline", () => {
    expect(renderPlan({ ...INITIAL, offline: true })).toMatch(/id="generate" disabled/); expect(renderPlan(INITIAL)).not.toMatch(/id="generate" disabled/);
  });

  it("escapes the name", () => {
    expect(renderPlan({ ...INITIAL, me: { beta: true, login: "a@x.com", name: "<b>x" } })).toContain("Signed in as &lt;b&gt;x");
  });
});

it("a start too far from a junction is refused in plain words, and other refusals stay as they are", () => {
  expect(plainRefusal("36.14931,-80.98891 is 1,610 ft from the nearest graph node (osm:node/1004); the limit is 656 ft")).toBe("That start is 1,610 ft from the nearest trail junction. Tap within 650 ft of one.");
  expect(plainRefusal("total must look like 18-26")).toBe("total must look like 18-26");
});

describe("what arrives while the planner is open", () => {
  const start = th({ id: "123456789", name: "Bear Rocks Trailhead", source: "data", to_destination_m: 900 });
  const open: State = { ...INITIAL, region: "zion", form: { ...INITIAL.form, type: "one_way", trailhead: "a", mustVisit: ["123456789", "Red Creek Trail"] } };
  const finish = { id: "f1", name: "Grotto Trailhead", node: 1, lat: 37, lon: -113, source: "data" as const, verified: false, length_m: 9000, gain_ft: 300, loss_ft: 3100, straight_line_m: 5000 };
  const run = { run_id: "r1", candidates: [] } as never;
  // Everything the page is drawn from except the form itself, which has the page drawn again.
  const late: [string, Partial<State>][] = [["the starts, and with them an included trailhead's name", { trailheads: [start] }], ["the area's name", { regions: [{ id: "zion", name: "Zion", bbox: { south: 1, west: 1, north: 2, east: 2 } } as never] }],
    ["the place", { destination: { ref: "node/7", name: "Lion's Head", center: [-79, 39] }, trailheads: [start] }], ["the finishes", { finishes: [finish] }], ["no finishes", { finishes: [] }], ["finishes that couldn't be looked up, with why", { finishes: "failed", error: "It broke." }],
    ["who is signed in", { me: { beta: true, login: "a@x.com", name: "Ann" } }], ["the park's notices", { parkNotices: { configured: true, park: { code: "zion", name: "Zion" }, pending: true, stale: false, error: null, checked_at: null, notices: [] } as never }],
    ["how it's going", { status: "Loading trails…", error: "No.", busy: true, areaBusy: true, elevationPending: true, canRetryOpen: true }], ["results", { results: run, planNote: { text: "Ready.", results: true } }]];
  it.each(late)("%s: reads as it would on a page drawn afresh", (_, arrives) => {
    const page = document.createElement("div"), afresh = document.createElement("div"), now = { ...open, ...arrives };
    page.innerHTML = renderPlan(open); const before = page.innerHTML; expect(patchPlan(page, now)).toBe(true); afresh.innerHTML = renderPlan(now);
    expect(page.innerHTML).toBe(afresh.innerHTML); expect(page.innerHTML).not.toBe(before);
  });
  it("finishes that couldn't be looked up aren't called missing, and can be asked for again", () => {
    const root = document.createElement("div"), again = vi.fn(), state: State = { ...open, finishes: "failed" }; root.innerHTML = renderPlan(state); const box = root.querySelector("#finishes-box")!;
    expect(box.textContent).toContain("Couldn't look up where a one-way trip can finish."); expect(box.textContent).not.toMatch(/No finishing trailhead|Finding where/);
    bindPlan(root, createStore(state), { generate() {}, ...NO_SEARCH, findFinishes: again, backToCompare() {}, editForm() {} }); box.querySelector<HTMLElement>("#finishes-again")!.click(); expect(again).toHaveBeenCalledTimes(1);
  });
});
