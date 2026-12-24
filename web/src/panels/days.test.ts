import { describe, expect, it, vi } from "vitest";
import { feature, MI, rating, trip } from "../fixtures/trip";
import { withCamps } from "../resplit";
import type { Camp } from "../types";
import { bindDays, daysHtml, patchDayMarkers } from "./days";

const opts = { editable: false, markerM: null };
function dom(html: string): HTMLElement { const el = document.createElement("div"); el.innerHTML = html; return el; }
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const three = () => trip(18, [6, 12], { features: [feature("stream crossing", 2, "Red Creek"), feature("spring", 8), feature("camp_site", 14)] });

describe("day buttons", () => {
  it("All shows every day without stops; a day shows only its own", () => {
    const all = dom(daysHtml(three(), null, opts)), two = dom(daysHtml(three(), 2, opts));
    expect([...all.querySelectorAll("[data-day]")].map(text)).toEqual(["All", "Day 1", "Day 2", "Day 3"]);
    expect(all.querySelector('[data-day="all"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(all.querySelectorAll("section.day")).toHaveLength(3); expect(all.querySelectorAll(".stops")).toHaveLength(0);
    expect(two.querySelectorAll("section.day")).toHaveLength(1);
    expect(text(two.querySelector(".stops"))).toContain("Spring"); expect(text(two.querySelector(".stops"))).toContain("Camp 2");
    expect(text(two.querySelector(".stops"))).not.toContain("Red Creek crossing");
    expect(two.querySelector('[data-day="2"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(two.querySelector('[data-day="all"]')!.getAttribute("aria-pressed")).toBe("false");
  });
  it("a day hike has no day buttons and shows its stops and difficulty", () => {
    const el = dom(daysHtml(trip(6, null, { features: [feature("spring", 3)], rating: rating({ level: "hard", reasons: ["steep"] }) }), null, opts));
    expect(el.querySelectorAll("[data-day]")).toHaveLength(0);
    expect(text(el.querySelector(".stops"))).toContain("Spring"); expect(text(el)).toContain("Hard: steep"); expect(text(el)).not.toContain("Day 1");
  });
  it("a day the trip doesn't have falls back to All", () => {
    expect(dom(daysHtml(three(), 4, opts)).querySelectorAll("section.day")).toHaveLength(3);
  });
  it("tells the app which day was tapped", () => {
    const el = dom(daysHtml(three(), null, opts)), pickDay = vi.fn();
    bindDays(el, { pickDay });
    el.querySelector<HTMLElement>('[data-day="3"]')!.click(); el.querySelector<HTMLElement>('[data-day="all"]')!.click();
    expect(pickDay.mock.calls).toEqual([[3], [null]]);
  });
});

describe("a day's facts", () => {
  it("are miles and climbing, or say climbing is unknown", () => {
    const c = three();
    c.plan!.days[1] = { ...c.plan!.days[1]!, gain_ft: 1403.4, loss_ft: 792 }; c.plan!.days[2] = { ...c.plan!.days[2]!, gain_ft: null, loss_ft: null };
    const el = dom(daysHtml(c, null, opts)), day = (n: number) => text(el.querySelector(`section[data-index="${n}"]`));
    expect(day(2)).toContain("6.0 mi, 1,403 ft up, 792 ft down"); expect(day(3)).toContain("6.0 mi, climbing unknown");
  });
  it("open to what's behind the difficulty, and never guess one", () => {
    const c = three();
    c.plan!.days[0]!.rating = rating({ level: "hard", reasons: ["steep", "scramble (tagged)"], effort: 151.6, untagged_share: 0.82,
      steep: { grade_pct: 18.4, start_m: 4.2 * MI, end_m: 4.6 * MI }, tagged: [{ start_m: 5 * MI, end_m: 7 * MI, reason: "scramble (tagged)", sources: ["osm:way/9"] }] });
    c.plan!.days[1]!.rating = rating({ level: null, effort: null }); c.plan!.days[2]!.rating = null;
    const el = dom(daysHtml(c, null, opts)), day = (n: number) => text(el.querySelector(`section[data-index="${n}"]`));
    expect(day(1)).toContain("Hard: steep, scramble (tagged)"); expect(day(1)).toContain("Effort score 152");
    expect(day(1)).toContain("Steepest climb: 18% for 0.4 mi at mile 4.2"); expect(day(1)).toContain("Terrain unknown for 82% of this day");
    expect(day(1)).toContain("scramble from mile 5.0 to 6.0");  // clipped to the day
    expect(day(1)).not.toContain("osm:way/9");
    expect(day(2)).toContain("Difficulty unknown"); expect(day(2)).toContain("no elevation data for this day");
    expect(day(3)).not.toMatch(/difficulty/i);  // saved before levels existed
  });
});

describe("stops", () => {
  it("open to the evidence, and never say water is there", () => {
    const c = trip(18, [6, 12], { features: [feature("spring", 8)] });
    const camp: Camp = { ...c.plan!.camps[1]!, pinned: true, nearest_water: { source: "osm:way/2", kind: "stream crossing", name: "Red Creek", distance_m: 61 } };
    c.plan!.camps[1] = camp;
    const t = text(dom(daysHtml(c, 2, opts)));
    expect(t).toContain("8.0 mi"); expect(t).toContain("Existence, status, and (for water) presence are unknown");
    expect(t).toContain("pinned by you"); expect(t).toContain("Red Creek Trail"); expect(t).toContain("Location unverified"); expect(t).toContain("200 ft");
    expect(t).toContain("presence unknown"); expect(t).toContain("Legality and water: unknown"); expect(t).not.toMatch(/\bsafe\b|osm:way/i);
  });
  it("say a camp chosen for mileage is that", () => {
    expect(text(dom(daysHtml(three(), 1, opts)))).toContain("chosen for mileage");
  });
  it("escape names from the data", () => {
    const html = daysHtml(trip(18, [6, 12], { features: [feature("spring", 8, "<img src=x>")] }), 2, opts);
    expect(html).not.toContain("<img"); expect(html).toContain("&lt;img src=x&gt;");
  });
  it("say so when the data lists nothing on a day", () => {
    expect(text(dom(daysHtml(trip(18, [6, 12]), 2, opts)))).toContain("No campsites or water in the data within 492 ft of this day's route.");
  });
  it("say a crossing is near the day's route, not on it", () => {
    const near = { ...feature("stream crossing", 2, "Red Creek"), lon: -79.4 + 100 / (111195.08 * Math.cos((39 * Math.PI) / 180)), lat: 39 + (8 * MI) / 111195.08 };
    const t = text(dom(daysHtml(trip(12, [6], { features: [near] }), 2, opts)));
    expect(t).toContain("stream crossing within 492 ft of this day's route, but not on it"); expect(t).not.toContain("No campsites or water"); expect(t).not.toContain("starts or ends");
  });
  it("don't say there's nothing when it's listed at the camp on the next day", () => {
    const spring = { ...feature("spring", 6), lon: -79.4, lat: 39 + (6 * MI) / 111195.08 };
    const t = text(dom(daysHtml(trip(12, [6], { features: [spring] }), 1, opts)));
    expect(t).not.toContain("No campsites or water"); expect(t).toContain("listed with the day before or after");
  });
});

describe("the plan's own notes", () => {
  it("keep misses, notes and the suggestion word for word", () => {
    const c = three();
    c.plan = { ...c.plan!, ok: false, notes: ["note A"], violations: ["Day 2: 12.40 mi is over the 11.00 mi daily max"] };
    c.suggestion = { text: "Allowing day 2 up to 12 mi would fix it.", days: [] };
    const t = text(dom(daysHtml(c, null, opts)));
    expect(t).toContain("note A"); expect(t).toContain("Constraint not met: Day 2: 12.40 mi is over the 11.00 mi daily max"); expect(t).toContain("Allowing day 2 up to 12 mi would fix it.");
  });
  it("offer moving camps only where they can be moved, and Reset only after a move", () => {
    const c = three(), moved = withCamps(c, [5 * MI, 12 * MI]);
    expect(daysHtml(c, null, opts)).not.toContain("Drag a camp");
    expect(daysHtml(c, null, { ...opts, editable: true })).toContain("Drag a camp"); expect(daysHtml(c, null, { ...opts, editable: true })).not.toContain('id="reset-camps"');
    expect(daysHtml(moved, null, { ...opts, editable: true })).toContain('id="reset-camps"'); expect(daysHtml(moved, 1, opts)).toContain("moved by you");
  });
});

describe("where you are", () => {
  it("shows only on the day you're in, and moves without a redraw", () => {
    const c = three(), el = dom(daysHtml(c, null, { ...opts, markerM: 8 * MI }));
    expect(el.querySelectorAll(".you")).toHaveLength(1); expect(el.querySelector('section[data-index="2"] .you')).not.toBeNull();
    const button = el.querySelector("[data-day]");
    patchDayMarkers(el, c, 13 * MI);
    expect(el.querySelectorAll(".you")).toHaveLength(1); expect(el.querySelector('section[data-index="3"] .you')).not.toBeNull();
    expect(el.querySelector("[data-day]")).toBe(button);
    patchDayMarkers(el, c, null);
    expect(el.querySelectorAll(".you")).toHaveLength(0);
  });
});
