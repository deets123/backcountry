import { runOf, trip as planned } from "./fixtures/trip";
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { initBeta, recordDelete, recordReplace, recordSave, syncOnStart, visibleAfterUpdate, type SyncDeps } from "./friends";
import type { SavedTrip } from "./offline/db";

const trip = (id: string, server?: "done" | "pending"): SavedTrip =>
  ({ id, startName: `Start ${id}`, savedAt: "2026-01-01", ...(server ? { server } : {}) }) as unknown as SavedTrip;

/** `now`: the trip as the phone has it by the time the server has answered. */
function deps(over: Partial<SyncDeps> = {}, now: (id: string) => SavedTrip | undefined = (id) => trip(id)) {
  const stored: SavedTrip[] = [];
  const gone = new Set<string>();
  const d: SyncDeps = {
    put: vi.fn(async () => ({})), del: vi.fn(async () => ({ ok: true })),
    changeTrip: vi.fn(async (id: string, change: (t: SavedTrip) => SavedTrip) => { const t = now(id); if (t) stored.push(change(t)); return !!t; }), listTrips: vi.fn(async () => []),
    deletes: { list: () => [...gone], add: (id: string) => { gone.add(id); }, remove: (id: string) => { gone.delete(id); } }, ...over,
  };
  return { d, stored, gone };
}

describe("keeping My trips in step with the phone", () => {
  it("marks a save done when the server took it, pending when it didn't", async () => {
    const ok = deps();
    expect((await recordSave(trip("r-1"), ok.d))!.server).toBe("done");
    expect(ok.d.put).toHaveBeenCalledWith("r-1", { name: "Start r-1" });
    const down = deps({ put: vi.fn(async () => { throw new Error("offline"); }) });
    expect((await recordSave(trip("r-2"), down.d))!.server).toBe("pending");
    expect(down.stored.map((r) => r.server)).toEqual(["pending"]);
  });

  it("on start: uploads old trips as private, retries pending ones, leaves done ones", async () => {
    const { d, stored } = deps({ listTrips: vi.fn(async () => [trip("old-1"), trip("p-1", "pending"), trip("d-1", "done")]) });
    expect(await syncOnStart(d)).toBe(2);
    expect(d.put).toHaveBeenCalledWith("old-1", { name: "Start old-1", visible_if_new: false });
    expect(d.put).toHaveBeenCalledWith("p-1", { name: "Start p-1" });
    expect(d.put).not.toHaveBeenCalledWith("d-1", expect.anything());
    expect(stored.map((t) => t.server)).toEqual(["done", "done"]);
  });

  it("a trip the server refuses on start (its plan is gone) stays as it was", async () => {
    const { d } = deps({ listTrips: vi.fn(async () => [trip("p-1", "pending")]), put: vi.fn(async () => { throw new Error("No trip"); }) });
    expect(await syncOnStart(d)).toBe(0);
    expect(d.changeTrip).not.toHaveBeenCalled();
  });

  it("reports a delete the server missed", async () => {
    expect(await recordDelete("r-1", deps().d)).toBe(true);
    expect(await recordDelete("r-1", deps({ del: vi.fn(async () => { throw new Error("x"); }) }).d)).toBe(false);
  });

  it("an updated trip replaces the old one, keeping whether friends see it", async () => {
    const { d } = deps();
    const rec = await recordReplace("old-1", trip("new-1"), d, false);
    expect(d.put).toHaveBeenCalledWith("new-1", { name: "Start new-1", visible: false });
    expect(d.del).toHaveBeenCalledWith("old-1");
    expect(rec!.server).toBe("done");
  });
});

describe("a delete the server missed", () => {
  it("is remembered and sent again on the next start", async () => {
    const down = deps({ del: vi.fn(async () => { throw new ApiError("offline", 0); }) });
    expect(await recordDelete("r-1", down.d)).toBe(false);
    expect(down.gone.has("r-1")).toBe(true);
    const up = deps();
    up.d.deletes.add("r-1");
    await syncOnStart(up.d);
    expect(up.d.del).toHaveBeenCalledWith("r-1");
    expect(up.gone.size).toBe(0);
  });
  it("is remembered before the server answers, so closing the app then can't leave the trip shared", async () => {
    let answer!: () => void; const { d, gone } = deps({ del: vi.fn(() => new Promise<void>((r) => { answer = r; })) });
    const deleting = recordDelete("r-1", d); expect(gone.has("r-1")).toBe(true);
    answer(); expect(await deleting).toBe(true); expect(gone.size).toBe(0);
  });
  it("counts \"not on the server\" as done", async () => {
    const { d, gone } = deps({ del: vi.fn(async () => { throw new ApiError("No trip", 404); }) });
    expect(await recordDelete("r-1", d)).toBe(true);
    expect(gone.size).toBe(0);
  });
  it("keeps it remembered while the server is still unreachable at start", async () => {
    const { d, gone } = deps({ del: vi.fn(async () => { throw new ApiError("offline", 0); }) });
    d.deletes.add("r-1");
    await syncOnStart(d);
    expect(gone.has("r-1")).toBe(true);
  });
});

describe("who sees a trip after it's updated to newer data", () => {
  it("keeps the old trip's setting, and is private when that isn't known", () => {
    const mine = (id: string, visible: boolean) => ({ trip_id: id, run_id: "r", n: 1, name: "x", visible, saved_at: "", summary: null });
    expect(visibleAfterUpdate([mine("old-1", true)], "old-1")).toBe(true);
    expect(visibleAfterUpdate([mine("old-1", false)], "old-1")).toBe(false);
    expect(visibleAfterUpdate(null, "old-1")).toBe(false);
    expect(visibleAfterUpdate([], "old-1")).toBe(false);
  });
});

describe("a private trip whose update didn't reach the server", () => {
  it("is retried as private, not with the server's default", async () => {
    const down = deps({ put: vi.fn(async () => { throw new Error("offline"); }) });
    await recordReplace("old-1", trip("new-1"), down.d, false);
    const pending = down.stored.at(-1)!;
    expect(pending.server).toBe("pending");
    const up = deps({ listTrips: vi.fn(async () => [pending]) });
    await syncOnStart(up.d);
    expect(up.d.put).toHaveBeenCalledWith("new-1", { name: "Start new-1", visible: false });
  });
});

describe("a trip deleted offline, then saved again", () => {
  it("forgets the queued delete, so the next start doesn't remove it", async () => {
    const { d, gone } = deps();
    d.deletes.add("r-1");
    await recordSave(trip("r-1"), d);
    expect(gone.has("r-1")).toBe(false);
  });
});

describe("start-up sync while the trip changes", () => {
  it("marks the trip as it is now, keeping changes made during the upload", async () => {
    const now = { ...trip("p-1", "pending"), campsM: [1200] } as SavedTrip;
    const { d, stored } = deps({ listTrips: vi.fn(async () => [trip("p-1", "pending")]) }, () => now);
    await syncOnStart(d);
    expect(stored).toEqual([{ ...now, server: "done" }]);
  });
  it("doesn't bring back a trip deleted during the upload", async () => {
    const { d, stored } = deps({ listTrips: vi.fn(async () => [trip("p-1", "pending")]) }, () => undefined);
    await syncOnStart(d);
    expect(stored).toEqual([]);
  });
});

describe("starting the friends side once the server answers", () => {
  it("learns who is signed in and syncs, in beta mode only", async () => {
    const { d } = deps({ listTrips: vi.fn(async () => [trip("p-1", "pending")]) });
    const seen: unknown[] = [];
    const after = vi.fn(async () => {});
    await initBeta({ getMe: async () => ({ beta: true, login: "a@x.com", name: null }), setMe: (m) => seen.push(m), sync: d, after });
    expect(seen).toHaveLength(1); expect(d.put).toHaveBeenCalled(); expect(after).toHaveBeenCalledWith(1);
    const off = deps({ listTrips: vi.fn(async () => [trip("p-1", "pending")]) });
    await initBeta({ getMe: async () => ({ beta: false, login: null, name: null }), setMe: () => {}, sync: off.d, after });
    expect(off.d.put).not.toHaveBeenCalled();
  });
});

describe("what friends see a trip called", () => {
  it("is the trip's own name, not where it starts", async () => {
    const put = vi.fn(async () => ({})), rec = { id: "r1-1", startName: "bear_rocks", run: runOf(planned(12, [6])), index: 1 } as unknown as SavedTrip;
    await recordSave(rec, { put, del: vi.fn(), changeTrip: async () => true, listTrips: async () => [], deletes: { list: () => [], add: () => {}, remove: () => {} } });
    expect(put).toHaveBeenCalledWith("r1-1", { name: "Red Creek loop" });
  });
});
