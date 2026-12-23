import { describe, expect, it } from "vitest";
import { INITIAL } from "../store";
import type { Candidate, Run } from "../types";
import { cardHtml, renderCompare, segmentNames } from "./compare";

const cand = (over: Partial<Candidate>): Candidate => ({
  index: 1, kind: "loop", length_m: 1609.344 * 19.02, gain_ft: 2023, loss_ft: 2023, road_m: 1609.344 * 0.81, last_resort_m: 0,
  repeated_m: 0, penalty: 0.81, segments: [{ label: "Bear Rocks Trail", highway: "path", is_road: false, last_resort: false, length_m: 1, sources: [] },
  { label: "Bear Rocks Trail", highway: "path", is_road: false, last_resort: false, length_m: 1, sources: [] },
  { label: "Raven Ridge Trail", highway: "path", is_road: false, last_resort: false, length_m: 1, sources: [] }],
  geometry: { type: "LineString", coordinates: [] }, pieces: [], waypoints: [], plan: null, features: [], profile: null,
  title: "t", description: "d", notes: [], ...over });

const NONE = { search: {} } as unknown as Run;

describe("compare", () => {
  it("merges consecutive trail names", () => {
    expect(segmentNames(cand({}))).toEqual(["Bear Rocks Trail", "Raven Ridge Trail"]);
  });
  it("renders a card in miles and feet with the day status", () => {
    const html = cardHtml(NONE, cand({ plan: { ok: false } as never }), true);
    expect(html).toContain("19.02 mi"); expect(html).toContain("+2,023 / −2,023 ft"); expect(html).toContain("0.81 mi");
    expect(html).toContain("Misses a setting"); expect(html).toContain('class="card selected"');
    expect(cardHtml(NONE, cand({ gain_ft: null, loss_ft: null }), false)).toContain("unknown");
  });
  it("shows engine notes verbatim and the diff when present", () => {
    const run = { candidates: [cand({})], search: { notes: ["With these settings the start sits on a dead-end spur"], must_visit_notes: ["must-visit X: 3 of 9 loops"], widened: true, truncated: false, scored: 9, via_pairs_tried: 100, seconds: 1.2 },
      diff: "# What changed\n- Candidate 1: unchanged", request: { trailhead: "bear_rocks", total: [18, 26] }, known_gaps: [] } as unknown as Run;
    const html = renderCompare({ ...INITIAL, run, view: "compare" });
    expect(html).toContain("dead-end spur"); expect(html).toContain("must-visit X"); expect(html).toMatch(/wider/i);
    expect(html).toContain("What changed"); expect(html).toContain("Bear Rocks and Raven Ridge loop: unchanged");
    expect(html).toContain('id="open-trip"');
  });
  it("explains an empty run", () => {
    const run = { candidates: [], search: { notes: ["No loop or lollipop fits"], must_visit_notes: [], widened: true, truncated: false, scored: 0, via_pairs_tried: 0, seconds: 0 }, diff: null, request: { trailhead: "x", total: [1, 2] }, known_gaps: [] } as unknown as Run;
    expect(renderCompare({ ...INITIAL, run })).toContain("No loop or lollipop fits");
  });
});

describe("compare heading", () => {
  const base = { candidates: [], search: { notes: [], must_visit_notes: [], widened: false, truncated: false, scored: 0, via_pairs_tried: 0, seconds: 0 }, diff: null, known_gaps: [] };
  const th = { id: "402290253", name: "Wilderness Way Trailhead", node: 402290253, source: "data" as const, verified: false, in_graph: true, lat: 39, lon: -79, component: "C0" };
  it("names the start instead of showing a bare node id", () => {
    const run = { ...base, request: { trailhead: "402290253", total: [18, 26] } } as unknown as Run;
    const html = renderCompare({ ...INITIAL, run, trailheads: [th] });
    expect(html).toContain("Wilderness Way Trailhead, 18–26 mi"); expect(html).not.toContain("<h1>402290253");
  });
  it("calls a lat,lon start a map point", () => {
    const run = { ...base, request: { trailhead: "39.04000,-79.38000", total: [18, 26] } } as unknown as Run;
    expect(renderCompare({ ...INITIAL, run, trailheads: [th] })).toContain("Map point 39.04000,-79.38000, 18–26 mi");
  });
});

describe("levels on cards", () => {
  it("cards show the trip level", () => {
    expect(cardHtml(NONE, cand({ level: "hard" }), false)).toContain("Hard");
    expect(cardHtml(NONE, cand({ level: null }), false)).toContain("Difficulty unknown");
    expect(cardHtml(NONE, cand({}), false)).not.toMatch(/difficulty/i);  // a run saved before levels existed shows none
  });
});

describe("a partial run", () => {
  it("says it's still looking and waits before a trip can be opened", () => {
    const run = { partial: true, candidates: [cand({})], search: { notes: [], must_visit_notes: [], widened: false, truncated: false, scored: 4, via_pairs_tried: 10, seconds: 8.1 },
      diff: null, request: { trailhead: "x", total: [18, 26] }, known_gaps: [] } as unknown as Run;
    const html = renderCompare({ ...INITIAL, run });
    expect(html).toContain("Still looking for better trips…");
    expect(html).toMatch(/id="open-trip"[^>]*disabled/);
  });
});

describe("startLabel", () => {
  it("never shows a node id", async () => {
    const { startLabel } = await import("./compare");
    const th = { id: "402290253", name: null, node: 402290253, source: "data" as const, verified: false, in_graph: true, lat: 39, lon: -79, component: "C0" };
    expect(startLabel("402290253", [th])).toBe("an unnamed start point");
    expect(startLabel("402290253", [])).toBe("an unnamed start point");
    expect(startLabel("39.04,-79.38", [])).toBe("Map point 39.04,-79.38");
  });
});

describe("notice chips", () => {
  it("shows a chip for a matched permit, ticket or closure notice", () => {
    const notice = { kind: "permit" as const, text: "Permit to hike Angels Landing Trail, 0.4 mi of this trip.", applies_to: "trail: Angels Landing Trail",
      matched: true, source: { name: "OpenStreetMap", ref: null, as_of: "2026-10-26", checked_at: null }, links: [] };
    expect(cardHtml(NONE, cand({ notices: [notice] }), false)).toContain('class="chip chip-permit"');
    expect(cardHtml(NONE, cand({ notices: [{ ...notice, matched: false }] }), false)).not.toContain("chip-permit");
    expect(cardHtml(NONE, cand({}), false)).not.toContain("chip");
  });
});

describe("results in a hiker's words", () => {
  const visible = (html: string) => { const el = document.createElement("div"); el.innerHTML = html; return el.textContent!; };
  const run = { candidates: [cand({}), cand({ index: 2 })], diff: "# What changed\n\n## Request\n\n- `total`: [18, 26] -> [10, 26]\n\n## Candidates\n\n- **Candidate 2: changed** (was candidate 1, 80% of edges shared): 19.02 mi -> 18.00 mi.",
    search: { notes: [], must_visit_notes: [], widened: true, truncated: false, scored: 9, via_pairs_tried: 100, seconds: 1.2 }, request: { trailhead: "x", total: [18, 26] }, known_gaps: [] } as unknown as Run;
  it("names trips and never says candidate, penalty or waypoint pairs", () => {
    const t = visible(renderCompare({ ...INITIAL, run, selected: 2 }));
    expect(t).toContain("Bear Rocks and Raven Ridge loop"); expect(t).toContain("Open this trip");
    expect(t).not.toMatch(/candidate|penalty|waypoint pairs|of edges/i); expect(t).toMatch(/25% wider/);
  });
  it("says nights, and can be picked from a keyboard", () => {
    const html = cardHtml(NONE, cand({ plan: { ok: true, nights: 2 } as never }), true);
    expect(visible(html)).toContain("2 nights"); expect(html).toContain('role="button"'); expect(html).toContain('aria-pressed="true"');
  });
});
