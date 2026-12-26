import { describe, expect, it, vi } from "vitest";
import { runOf, trip } from "../fixtures/trip";
import { onTrip, openTripId } from "../selectors";
import { INITIAL, type State } from "../store";
import type { Notice, NoticeKind } from "../types";
import { beforeSummary, bindBefore, renderBefore, routeNoticesHtml } from "./before";
import { tripOnMap } from "./friends";
import { renderTrip } from "./trip";

const UNKNOWN = "Everything else (water, conditions, permits and closures the sources don't list): unknown.";
const notice = (kind: NoticeKind, text: string, matched = false, over: Partial<Notice> = {}): Notice => ({ kind, text, matched,
  applies_to: matched ? "trail: Angels Landing Trail" : null, source: { name: "National Park Service", ref: null, as_of: "2026-10-26", checked_at: null }, links: [], ...over });
const unknown: Notice = notice("unknown", UNKNOWN, false, { source: null });
const state = (notices: Notice[] | undefined, over: Partial<State> = {}): State =>
  ({ ...INITIAL, run: runOf(trip(6, null, notices ? { notices } : {})), selected: 1, view: "before", ...over });
function dom(html: string): HTMLElement { const el = document.createElement("div"); el.innerHTML = html; return el; }
const text = (html: string) => dom(html).textContent!.replace(/\s+/g, " ");

describe("the Before you go page", () => {
  it("groups notices in order, with the ones about this route first, and ends with what's unknown", () => {
    const html = renderBefore(state([notice("info", "Info A"), notice("closure", "Park closure"), notice("fee", "Fee A"), notice("closure", "Route closure", true),
      notice("ticket", "Ticket A"), notice("rule", "Rule A"), notice("caution", "Caution A"), notice("camp", "Camp A"), unknown]));
    expect([...dom(html).querySelectorAll("h2")].map((h) => h.textContent)).toEqual(["Permits", "Closures", "Rules and fees", "Good to know", "Found on the web", "Still unknown"]);
    const t = text(html), order = ["Ticket A", "Route closure", "Park closure", "Rule A", "Caution A", UNKNOWN].map((x) => t.indexOf(x));
    expect(order.every((i) => i >= 0)).toBe(true); expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(t).toContain("Fee A"); expect(t).toContain("Camp A"); expect(t).toContain("Info A");
  });
  it("says the permit is unknown when nothing lists one", () => {
    expect(text(renderBefore(state([notice("rule", "Rule A"), unknown])))).toContain("Unknown. The sources we check don't say whether this trip needs one.");
  });
  it("says when nothing was checked, and still that the permit is unknown", () => {
    const t = text(renderBefore(state(undefined)));
    expect(t).toContain("Permits and closures weren't checked when this trip was planned. Open it online to check."); expect(t).toContain("PermitsUnknown. Not checked when this trip was planned."); expect(t).not.toContain("The sources we check");
  });
  it("keeps the source, date, link and what's new, and escapes the text", () => {
    const n = notice("permit", "<script>x</script> needed", true, { links: ["https://www.nps.gov/zion"] });
    const html = renderBefore(state([n, unknown], { noticesNew: [`permit|${n.text}`] }));
    expect(html).toContain("&lt;script&gt;"); expect(html).not.toContain("<script>"); expect(html).toContain('href="https://www.nps.gov/zion"');
    expect(text(html)).toContain("new since you saved"); expect(text(html)).toContain("National Park Service, 2026-10-26"); expect(text(html)).toContain("Attached to: trail: Angels Landing Trail");
  });
  it("says it is checking while the park's notices are pending", () => {
    const s = state([unknown]); s.run!.search.notices_pending = true;
    expect(renderBefore(s)).toContain("Checking park notices…");
    expect(text(renderBefore(s))).not.toContain("don't say whether this trip needs one");  // not known yet: the sources haven't answered
  });
  it("goes back to the trip", () => {
    const root = dom(renderBefore(state([unknown]))), closeBefore = vi.fn();
    bindBefore(root, { closeBefore, webMonth: vi.fn(), webAgain: vi.fn() });
    root.querySelector<HTMLElement>("#close-before")!.click();
    expect(closeBefore).toHaveBeenCalled();
  });
});

describe("notices on the trip page", () => {
  const route = notice("closure", "Trail closed between A and B", true), park = notice("closure", "Another road closed");
  it("shows a closure or permit on this route itself, above the days, but not park-wide ones", () => {
    const html = renderTrip(state([route, park, notice("permit", "Permit for this trail", true), notice("rule", "A rule here", true), unknown], { view: "trip" }));
    expect(html).toContain(route.text); expect(html).toContain("Permit for this trail"); expect(html).not.toContain(park.text); expect(html).not.toContain("A rule here");
    expect(html.indexOf(route.text)).toBeLessThan(html.indexOf('class="days"'));
  });
  it("draws nothing when no closure or permit is on the route", () => {
    expect(routeNoticesHtml([park, unknown])).toBe(""); expect(routeNoticesHtml(undefined)).toBe("");
  });
  it("sums up without good news", () => {
    const p = notice("permit", "P"), f = notice("fee", "F");
    expect(beforeSummary([route, p, p, f, unknown], false)).toBe("1 closure, 2 permits, 1 more");
    expect(beforeSummary([route, f, unknown], false)).toBe("1 closure, 1 more; permits unknown");
    expect(beforeSummary([p, unknown], false)).toBe("1 permit; closures unknown");
    expect(beforeSummary([f, unknown], false)).toBe("1 notice; permits and closures unknown");
    expect(beforeSummary([unknown], false)).toBe("Nothing listed; permits and closures unknown");
    expect(beforeSummary([notice("info", "No official notice feed for this area.", false, { source: null }), unknown], false)).toBe("Nothing listed; permits and closures unknown");
    expect(beforeSummary(undefined, false)).toBe("Not checked"); expect(beforeSummary([unknown], true)).toBe("Checking park notices…");
  });
  it("never says no permit is needed, or safe", () => {
    const all = [state([unknown]), state(undefined), state([route, unknown])].map((s) => text(renderBefore(s) + renderTrip({ ...s, view: "trip" }))).join(" ");
    expect(all).not.toMatch(/no permit (is )?(needed|required)|\bsafe\b/i);
  });
});

describe("a trip is open on both its pages", () => {
  it("for the map, the saved copy and the notices refresh", () => {
    expect(onTrip("trip")).toBe(true); expect(onTrip("before")).toBe(true); expect(onTrip("compare")).toBe(false); expect(onTrip("friend-trip")).toBe(false);
    expect(openTripId(state([unknown]))).toBe("r1-1"); expect(tripOnMap(state([unknown]))).not.toBeNull();
  });
});
