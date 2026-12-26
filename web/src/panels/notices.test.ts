import type { SavedTrip } from "../offline/db";
import { describe, expect, it } from "vitest";
import type { Notice, NoticeKind, ParkNotices } from "../types";
import { ApiError } from "../api";
import { chipsHtml, noticeKey, noticesHtml, parkLineHtml, refreshNotices, whilePreparing } from "./notices";

const n = (kind: NoticeKind, text: string, matched = false, links: string[] = []): Notice => ({
  kind, text, applies_to: matched ? "trail: X" : "park", matched,
  source: { name: "National Park Service", ref: null, as_of: "2026-09-16", checked_at: "2026-11-26T10:04:00Z" }, links,
});

describe("notices", () => {
  it("escapes text and keeps only http links", () => {
    const html = noticesHtml([n("info", "<img src=x onerror=alert(1)> & more", false, ["javascript:x", "https://www.nps.gov/a"])]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
    expect(html).toContain('href="https://www.nps.gov/a"');
    expect(html).not.toContain("javascript:");
  });
  it("marks new notices and shows attachment and dates", () => {
    const one = n("closure", "Watchman Trail closed", true);
    const html = noticesHtml([one], new Set([noticeKey(one)]));
    expect(html).toContain("new since you saved");
    expect(html).toContain("Attached to: trail: X");
    expect(html).toContain("2026-09-16");
    expect(html).toContain("National Park Service");
  });
  it("renders the unknown line plainly", () => {
    const html = noticesHtml([n("unknown", "Everything else: unknown")]);
    expect(html).toContain("Everything else: unknown");
    expect(html).not.toContain("Attached to");
  });
  it("chips only for matched permit, ticket and closure", () => {
    expect(chipsHtml([n("permit", "p", true), n("closure", "c", false), n("fee", "f", true)])).toBe('<span class="chip chip-permit">permit</span>');
    expect(chipsHtml([n("ticket", "t", true), n("closure", "c", true)])).toBe('<span class="chip chip-ticket">ticket</span><span class="chip chip-closure">closure</span>');
    expect(chipsHtml(undefined)).toBe("");
  });
  it("park line counts closures and says when it is checking", () => {
    const checking: ParkNotices = { configured: true, park: { code: "zion", name: "Zion National Park" }, pending: true, stale: false, error: null, checked_at: null, notices: [] };
    expect(parkLineHtml(checking, false)).toContain("Checking park notices…");
    const p: ParkNotices = { configured: true, park: { code: "zion", name: "Zion National Park" }, pending: false, stale: false, error: null,
      checked_at: "2026-11-26T10:04:00Z", notices: [n("closure", "a"), n("closure", "b"), n("fee", "c")] };
    const html = parkLineHtml(p, false);
    expect(html).toContain("2 closures, 1 more");
    expect(html).toContain("National Park Service");
    expect(html).toContain("<details");
    expect(parkLineHtml(null, false)).toBe("");
    expect(parkLineHtml({ ...p, park: null, pending: false, notices: [] }, false)).toBe("");
    expect(parkLineHtml({ ...p, stale: true, error: "HTTP 429" }, false)).toContain("could not refresh");
  });
});

describe("refreshNotices", () => {
  const unknown: Notice = { kind: "unknown", text: "Everything else: unknown", applies_to: null, matched: false, source: null, links: [] };
  const base = (notices: Notice[] | undefined) => ({
    run_id: "r1", region: "zion-x", request: { trailhead: "a", total: [5, 8] as [number, number], daily: null }, generated_at: "", start: { node: 1, how: "x", snap_m: 0 },
    search: { loops_found: 0, lollipops_found: 0, stems_tried: 0, via_pairs_tried: 0, scored: 0, seconds: 0, widened: false, truncated: false, avoided_edges: 0, notes: [], must_visit_notes: [], notices_pending: true },
    candidates: [{ index: 1, kind: "loop" as const, length_m: 1, gain_ft: null, loss_ft: null, road_m: 0, last_resort_m: 0, repeated_m: 0, penalty: 0, segments: [],
      geometry: { type: "LineString" as const, coordinates: [] }, pieces: [], waypoints: [], plan: null, features: [], profile: null, title: "", description: "", notes: [],
      ...(notices ? { notices } : {}) }],
    data_sources: [], known_gaps: [], diff: null,
  });
  it("replaces the candidate's notices, clears pending and marks what the saved copy lacked", async () => {
    const fresh = [n("closure", "Watchman Trail closed", true), n("fee", "Entrance fee"), unknown];
    const puts: unknown[] = [];
    const rec = { id: "r1-1", run: base([n("fee", "Entrance fee"), unknown]), index: 1 } as unknown as import("../offline/db").SavedTrip;
    const out = await refreshNotices(base([n("fee", "Entrance fee"), unknown]), 1, rec, {
      getRunNotices: async () => ({ notices: fresh, pending: false, checked_at: "2026-11-26T10:04:00Z" }),
      update: async (_id, change) => { puts.push(change(rec)); return true; },
    });
    expect(out?.run.candidates[0]?.notices).toEqual(fresh);
    expect(out?.run.search.notices_pending).toBe(false);
    expect(out?.noticesNew).toEqual([noticeKey(fresh[0]!)]);
    expect(puts).toHaveLength(1);
  });
  it("stores the notices with the trip as it is now: a camp moved meanwhile stays, a deleted trip stays deleted", async () => {
    const run = base([n("fee", "Entrance fee")]), before = { id: "r1-1", run, index: 1, campsM: null } as unknown as SavedTrip;
    const puts: SavedTrip[] = [], fresh = [n("closure", "Trail closed")];
    const deps = (now: SavedTrip | undefined) => ({ getRunNotices: async () => ({ notices: fresh, pending: false, checked_at: null }), update: async (_id: string, change: (t: SavedTrip) => SavedTrip) => { if (now) puts.push(change(now)); return !!now; } });
    await refreshNotices(run, 1, before, deps({ ...before, campsM: [1200] }));
    expect(puts[0]!.campsM).toEqual([1200]); expect(puts[0]!.run.candidates[0]!.notices).toEqual(fresh);
    await refreshNotices(run, 1, before, deps(undefined)); expect(puts).toHaveLength(1);
  });
  it("does nothing for a snapshot run and stores nothing for an unsaved trip", async () => {
    expect(await refreshNotices({ ...base(undefined), run_id: "partial" }, 1, null, { getRunNotices: async () => { throw new Error("not called"); } })).toBeNull();
    const puts: unknown[] = [];
    const out = await refreshNotices(base(undefined), 1, null, { getRunNotices: async () => ({ notices: [unknown], pending: false, checked_at: null }), update: async (_id, change) => { puts.push(change); return true; } });
    expect(out?.noticesNew).toEqual([]);
    expect(puts).toHaveLength(0);
  });
});

describe("review fixes", () => {
  it("shows no park line for an area without a park, even when the server sends the no-feed info line", () => {
    const p: ParkNotices = { configured: true, park: null, pending: false, stale: false, error: null, checked_at: null,
      notices: [n("info", "No official notice feed for this area.")] };
    expect(parkLineHtml(p, false)).toBe("");
  });
  it("never stores a pending flag into a saved trip", async () => {
    const unknown: Notice = { kind: "unknown", text: "Everything else: unknown", applies_to: null, matched: false, source: null, links: [] };
    const puts: any[] = [];
    const run = { run_id: "r1", region: "zion-x", request: { trailhead: "a", total: [5, 8] as [number, number], daily: null }, generated_at: "", start: { node: 1, how: "x", snap_m: 0 },
      search: { loops_found: 0, lollipops_found: 0, stems_tried: 0, via_pairs_tried: 0, scored: 0, seconds: 0, widened: false, truncated: false, avoided_edges: 0, notes: [], must_visit_notes: [], notices_pending: true },
      candidates: [{ index: 1, kind: "loop" as const, length_m: 1, gain_ft: null, loss_ft: null, road_m: 0, last_resort_m: 0, repeated_m: 0, penalty: 0, segments: [],
        geometry: { type: "LineString" as const, coordinates: [] }, pieces: [], waypoints: [], plan: null, features: [], profile: null, title: "", description: "", notes: [], notices: [unknown] }],
      data_sources: [], known_gaps: [], diff: null };
    const rec = { id: "r1-1", run, index: 1 } as unknown as import("../offline/db").SavedTrip;
    const out = await refreshNotices(run, 1, rec, { getRunNotices: async () => ({ notices: [unknown], pending: true, checked_at: null }), update: async (_id, change) => { puts.push(change(rec)); return true; } });
    expect(out?.pending).toBe(true);
    expect(out?.run.search.notices_pending).toBe(true);  // the live view may keep polling
    expect(puts[0].run.search.notices_pending).toBe(false);  // the offline copy never says "Checking…"
  });
});

describe("Recreation.gov on the park line", () => {
  const rg = (text: string): Notice => ({ kind: "permit", text, applies_to: "park", matched: false,
    source: { name: "Recreation.gov", ref: "1", as_of: "2026-02-25", checked_at: "2026-12-13T10:00:00Z" }, links: ["https://www.recreation.gov/permits/1"] });
  const base: ParkNotices = { configured: false, park: null, pending: false, stale: false, error: null, checked_at: null, notices: [],
    rec: { configured: true, pending: false, error: null, checked_at: "2026-12-13T10:00:00Z", count: 1 } };
  it("shows the line for an area with no NPS park when Recreation.gov lists permits", () => {
    const html = parkLineHtml({ ...base, notices: [rg("Enchantment Permit Area Daily Lottery (Recreation.gov).")] }, false);
    expect(html).toContain("Park notices: 0 closures, 1 more · Recreation.gov, checked");
    expect(html).not.toContain("National Park Service");
  });
  it("names both sources when both answered", () => {
    const p: ParkNotices = { ...base, configured: true, park: { code: "zion", name: "Zion National Park" }, checked_at: "2026-12-13T10:00:00Z",
      notices: [n("closure", "Watchman Trail closed"), rg("Angels Landing (Recreation.gov): permits by season: Spring.")] };
    expect(parkLineHtml(p, false)).toContain("· National Park Service and Recreation.gov, checked");
  });
  it("stays hidden when neither source has anything", () => {
    expect(parkLineHtml({ ...base, rec: { ...base.rec!, count: 0 } }, false)).toBe("");
  });
});

describe("review leftovers on the park line", () => {
  const rg = (text: string): Notice => ({ kind: "permit", text, applies_to: "park", matched: false,
    source: { name: "Recreation.gov", ref: "1", as_of: "2026-02-25", checked_at: "2026-12-13T10:00:00Z" }, links: [] });
  const setup = (text: string): Notice => ({ kind: "info", text, applies_to: "park", matched: false, source: null, links: [] });
  const recOnly: ParkNotices = { configured: false, park: null, pending: false, stale: false, error: null, checked_at: null,
    notices: [setup("Park notices from the National Park Service aren't set up on this server."), rg("Enchantment Permit Area Daily Lottery (Recreation.gov).")],
    rec: { configured: true, pending: false, error: null, checked_at: "2026-12-13T10:00:00Z", count: 1 } };
  it("doesn't count a source's own setup line as a notice", () => {
    expect(parkLineHtml(recOnly, false)).toContain("Park notices: 0 closures, 1 more · Recreation.gov");
  });
  it("says checking while only Recreation.gov is pending", () => {
    expect(parkLineHtml({ ...recOnly, notices: [], pending: true, rec: { ...recOnly.rec!, pending: true, count: 0 } }, false)).toContain("Checking park notices…");
  });
  it("reflects a Recreation.gov failure when both sources answered", () => {
    const both: ParkNotices = { ...recOnly, configured: true, park: { code: "zion", name: "Zion National Park" }, checked_at: "2026-12-13T10:00:00Z",
      rec: { ...recOnly.rec!, error: "HTTP Error 503" } };
    expect(parkLineHtml(both, false)).toContain("could not refresh");
  });
});

describe("whilePreparing", () => {
  const preparing = () => new ApiError("This trip's area is being set up again. Try again in a minute or two.", 503);
  it("asks again while the trip's area is being set up again, saying so", async () => {
    let calls = 0, t = 0;
    const said: string[] = [];
    const out = await whilePreparing(async () => { if (++calls < 3) throw preparing(); return "notices"; },
      { wait: async (ms) => { t += ms; }, now: () => t, onWait: (m) => said.push(m) });
    expect(out).toEqual({ value: "notices", waited: true });
    expect(calls).toBe(3);
    expect(said[0]).toContain("being set up again");
  });
  it("passes other errors straight on, and gives up after two minutes", async () => {
    await expect(whilePreparing(async () => { throw new ApiError("No run", 404); },
      { wait: async () => {}, now: () => 0, onWait: () => {} })).rejects.toThrow("No run");
    let t = 0;
    await expect(whilePreparing(async () => { throw preparing(); },
      { wait: async (ms) => { t += ms; }, now: () => t, onWait: () => {} })).rejects.toThrow("being set up again");
    expect(t).toBeGreaterThanOrEqual(120_000);
  });
  it("answers at once when the area is ready", async () => {
    expect(await whilePreparing(async () => 1, { wait: async () => {}, now: () => 0, onWait: () => {} })).toEqual({ value: 1, waited: false });
  });
});
