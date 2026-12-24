import { describe, expect, it } from "vitest";
import { startHike } from "../hike";
import type { SavedTrip } from "../offline/db";
import { INITIAL } from "../store";
import type { Candidate, Run } from "../types";
import { renderSaved } from "./saved";

const savedRun = (c: Partial<Candidate>) => ({ search: {}, candidates: [{ segments: [], waypoints: [], plan: null, ...c }] }) as unknown as Run;
const t = (over: Partial<SavedTrip> = {}): SavedTrip => ({ id: "r1-1", savedAt: "2026-10-14T12:00:00Z", startName: "Bear Rocks Trailhead",
  run: savedRun({ kind: "loop", length_m: 1609.344 * 19.02 }), index: 1, campsM: null, gpx: { whole: null, days: [] },
  trails: { type: "FeatureCollection", attribution: "", features: [] }, box: [0, 0, 1, 1], tiles: { cache: "trip-r1-1", total: 1, saved: 1, missingByZoom: {} },
  bytes: 16_000_000, persisted: true, complete: true, problems: [], ...over });

describe("renderSaved", () => {
  it("lists saved trips with size, completeness and storage status", () => {
    const html = renderSaved({ ...INITIAL, view: "saved", saved: [t(), t({ id: "r2-1", complete: false, persisted: false, campsM: [100] })] });
    expect(html).toContain("Unnamed loop"); expect(html).toContain("19.0 mi, from Bear Rocks Trailhead"); expect(html).toContain("Saved Oct 14, 2026 · 16 MB · complete · storage kept");
    expect(html).toContain("<b>incomplete</b>"); expect(html).toContain("may be cleared if the phone runs low on storage");
    expect(html).toContain("camps moved by you"); expect(html).toContain('data-open="r2-1"'); expect(html).toContain('data-delete="r1-1"');
    expect(html).toContain("Map tiles for saved trips: 32 MB");
  });
  it("offers no Delete for the trip being hiked", () => {
    const html = renderSaved({ ...INITIAL, view: "saved", saved: [t(), t({ id: "r2-1" })], hike: startHike("r1-1", new Date(), "u") });
    expect(html).not.toContain('data-delete="r1-1"'); expect(html).toContain("Hiking now"); expect(html).toContain('data-delete="r2-1"');
  });
  it("says when nothing is saved", () => {
    const html = renderSaved({ ...INITIAL, view: "saved", offline: true });
    expect(html).toContain("No saved trips yet");
  });
});

describe("trip shapes in the list", () => {
  it("says \"out and back\", not out_and_back", () => {
    const html = renderSaved({ ...INITIAL, view: "saved", saved: [t({ run: savedRun({ kind: "out_and_back", length_m: 1609.344 }) })] });
    expect(html).toContain("Unnamed out and back");
    expect(html).not.toContain("out_and_back");
  });
});

describe("saved trips and friends (private beta)", () => {
  const me = { beta: true, login: "me@x.com", name: null };
  const mine = (id: string, visible: boolean) => ({ trip_id: id, run_id: "r1", n: 1, name: "x", visible, saved_at: "", summary: null });
  it("shows the visible-to-friends toggle, and unsent trips", () => {
    const html = renderSaved({ ...INITIAL, view: "saved", me, saved: [t(), t({ id: "r2-1" }), t({ id: "r3-1", server: "pending" })],
      myTrips: [mine("r1-1", true), mine("r2-1", false), { ...mine("r9-1", true), name: "From the laptop", run_id: "r9", summary: { region: "a", kind: "loop", length_m: 1609.344, gain_ft: 1, days: 1 } }] });
    expect(html).toMatch(/<input type="checkbox" data-visible="r1-1" checked>\s*Visible to friends/);
    expect(html).toMatch(/<input type="checkbox" data-visible="r2-1">/);
    expect(html).toContain("Not in My trips yet");
    expect(html).toContain("From the laptop"); expect(html).toContain('data-open-mine="r9-1"');
    expect(html).toContain('data-remove-mine="r9-1"'); expect(html).toMatch(/data-visible="r9-1" checked/);
  });
  it("shows none of it outside the beta", () => {
    const html = renderSaved({ ...INITIAL, view: "saved", saved: [t({ server: "pending" })] });
    expect(html).not.toContain("Visible to friends"); expect(html).not.toContain("Not in My trips yet");
  });
});
