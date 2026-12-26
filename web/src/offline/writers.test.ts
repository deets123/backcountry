// Everything that changes a saved trip can run while something else does. No change may undo another, and a trip that
// was deleted meanwhile stays deleted, on the phone and on the server.
import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, expect, it, vi } from "vitest";
import { recordSave, syncOnStart, type SyncDeps } from "../friends";
import { runOf, trip } from "../fixtures/trip";
import { acceptUpdate, declineUpdate } from "../panels/update";
import type { Notice, WebNotices } from "../types";
import { changeTrip, deleteTrip, getTrip, listTrips, putTrip, type SavedTrip } from "./db";
import { refreshLevels } from "./levels";

const run = runOf(trip(6, null, { notices: [] })), web = { status: "ready", month: "2026-12", checked_at: "2026-12-25T06:47:22Z", items: [] } as unknown as WebNotices;
const rec = (over: Partial<SavedTrip> = {}): SavedTrip => ({ id: "r1-1", savedAt: "x", startName: "S", run, index: 1, campsM: null, gpx: { whole: null, days: [] }, trails: { type: "FeatureCollection", attribution: "", features: [] },
  box: [0, 0, 1, 1], tiles: { cache: "c", total: 0, saved: 0, missingByZoom: {} }, bytes: 1, persisted: true, complete: true, problems: [], ...over });
/** The server's My trips, where telling it takes long enough for `meanwhile` to happen. */
function server(meanwhile: () => Promise<unknown>) {
  const has = new Set<string>(), gone = new Set<string>();
  const deps: SyncDeps = { put: async (id) => { await meanwhile(); has.add(id); }, del: async (id) => { has.delete(id); }, changeTrip, listTrips, deletes: { list: () => [...gone], add: (id) => { gone.add(id); }, remove: (id) => { gone.delete(id); } } };
  return { deps, has, gone };
}
beforeEach(async () => { globalThis.indexedDB = new IDBFactory(); await putTrip(rec()); });

it("a camp moved while My trips is told of a save stays", async () => {
  const s = server(() => changeTrip("r1-1", (t) => ({ ...t, campsM: [5000] }))); expect((await recordSave(rec(), s.deps))!.campsM).toEqual([5000]); expect(await getTrip("r1-1")).toMatchObject({ campsM: [5000], server: "done" });
});
it("a trip deleted while My trips is told of a save stays deleted, there too", async () => {
  const s = server(() => deleteTrip("r1-1", undefined)); expect(await recordSave(rec(), s.deps)).toBeNull(); expect(await getTrip("r1-1")).toBeUndefined(); expect([...s.has]).toEqual([]);
});
it("the same when the app sends it at start", async () => {
  const s = server(() => changeTrip("r1-1", (t) => ({ ...t, campsM: [5000] }))); expect(await syncOnStart(s.deps)).toBe(1); expect(await getTrip("r1-1")).toMatchObject({ campsM: [5000], server: "done" });
  await putTrip(rec()); const d = server(() => deleteTrip("r1-1", undefined)); expect(await syncOnStart(d.deps)).toBe(0); expect(await getTrip("r1-1")).toBeUndefined(); expect([...d.has]).toEqual([]);
});
it("park notices and a camp stored while levels are fetched stay", async () => {
  const closed = { kind: "closure", text: "NEW", matched: true, applies_to: null, source: null, links: [] } as Notice, old = rec({ run: { ...run, difficulty_rules: undefined } }); await putTrip(old);
  await refreshLevels([old], { change: changeTrip, now: () => "n", difficulty: vi.fn(async () => {
    await changeTrip("r1-1", (t) => ({ ...t, campsM: [1200], run: { ...t.run, candidates: t.run.candidates.map((c) => ({ ...c, notices: [closed] })) } })); return { terrain: [], days: [], level: "hard", rating: null, difficulty_rules: { version: 99 } } as never; }) });
  const now = (await getTrip("r1-1"))!; expect(now.run.candidates[0]).toMatchObject({ level: "hard", notices: [closed] }); expect(now).toMatchObject({ campsM: [1200], levelsRefreshedAt: "n" });
});
it("keeping a trip as it was changes only that", async () => { await changeTrip("r1-1", (t) => ({ ...t, campsM: [700] })); await declineUpdate("r1-1", "2026-12-01", { change: changeTrip }); expect(await getTrip("r1-1")).toMatchObject({ campsM: [700], declinedCut: "2026-12-01" }); });
it("an update to newer trail data keeps the web lines until new ones come", async () => {
  const got = await acceptUpdate(rec({ web }), { id: "r1-1", phase: "review", latest: "x", run: { ...run, run_id: "r2" }, changes: [] }, { put: putTrip, remove: async () => {}, save: async (r, n) => { const out = rec({ id: `${r.run_id}-${n}`, run: r }); await putTrip(out); return out; } });
  expect(got.web).toEqual(web); expect((await getTrip("r2-1"))!.web).toEqual(web);
});
