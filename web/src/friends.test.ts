import { describe, expect, it, vi } from "vitest";
import { recordDelete, recordReplace, recordSave, syncOnStart, type SyncDeps } from "./friends";
import type { SavedTrip } from "./offline/db";

const trip = (id: string, server?: "done" | "pending"): SavedTrip =>
  ({ id, startName: `Start ${id}`, savedAt: "2026-01-01", ...(server ? { server } : {}) }) as unknown as SavedTrip;

function deps(over: Partial<SyncDeps> = {}) {
  const stored: SavedTrip[] = [];
  const d: SyncDeps = {
    put: vi.fn(async () => ({})), del: vi.fn(async () => ({ ok: true })),
    putTrip: vi.fn(async (r: SavedTrip) => { stored.push(r); }), listTrips: vi.fn(async () => []), ...over,
  };
  return { d, stored };
}

describe("keeping My trips in step with the phone", () => {
  it("marks a save done when the server took it, pending when it didn't", async () => {
    const ok = deps();
    expect((await recordSave(trip("r-1"), ok.d)).server).toBe("done");
    expect(ok.d.put).toHaveBeenCalledWith("r-1", { name: "Start r-1" });
    const down = deps({ put: vi.fn(async () => { throw new Error("offline"); }) });
    expect((await recordSave(trip("r-2"), down.d)).server).toBe("pending");
    expect(down.stored.map((r) => r.server)).toEqual(["pending"]);
  });

  it("on start: uploads old trips as private, retries pending ones, leaves done ones", async () => {
    const { d } = deps({ listTrips: vi.fn(async () => [trip("old-1"), trip("p-1", "pending"), trip("d-1", "done")]) });
    expect(await syncOnStart(d)).toBe(2);
    expect(d.put).toHaveBeenCalledWith("old-1", { name: "Start old-1", visible: false });
    expect(d.put).toHaveBeenCalledWith("p-1", { name: "Start p-1" });
    expect(d.put).not.toHaveBeenCalledWith("d-1", expect.anything());
    expect((d.putTrip as ReturnType<typeof vi.fn>).mock.calls.map((c) => (c[0] as SavedTrip).server)).toEqual(["done", "done"]);
  });

  it("a trip the server refuses on start (its plan is gone) stays as it was", async () => {
    const { d } = deps({ listTrips: vi.fn(async () => [trip("p-1", "pending")]), put: vi.fn(async () => { throw new Error("No trip"); }) });
    expect(await syncOnStart(d)).toBe(0);
    expect(d.putTrip).not.toHaveBeenCalled();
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
    expect(rec.server).toBe("done");
  });
});
