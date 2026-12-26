import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import type { Candidate, Run, TrailFeatureCollection } from "../types";
import { changeTrip, deleteTrip, getTrip, putTrip, type SavedTrip } from "./db";
import { saveTrip, trailsInBox, type SaveDeps, type SaveProgress } from "./save";
import { tileList, tripBox } from "./tiles";

const cand = { index: 1, length_m: 1000, geometry: { type: "LineString", coordinates: [[-79.4, 39], [-79.4, 39.004]] },
  plan: { days: [{ index: 1 }, { index: 2 }] } } as unknown as Candidate;
const run = { run_id: "r1", region: "dolly_sods", candidates: [cand] } as unknown as Run;
const tiles = tileList(tripBox(cand)!);
const trails: TrailFeatureCollection = { type: "FeatureCollection", attribution: "© OSM", features: [
  { type: "Feature", geometry: { type: "LineString", coordinates: [[-79.4, 39.001], [-79.401, 39.002]] }, properties: { name: "Near Trail" } as never },
  { type: "Feature", geometry: { type: "LineString", coordinates: [[-80.5, 38], [-80.6, 38.1]] }, properties: { name: "Far Trail" } as never }] };

function deps(opts: { failUrl?: string; quotaAfter?: number } = {}) {
  const stored = new Map<string, Map<string, Response>>();
  let puts = 0;
  const caches = {
    open: async (name: string) => {
      if (!stored.has(name)) stored.set(name, new Map());
      const m = stored.get(name)!;
      return { put: async (k: string, r: Response) => {
        if (++puts > (opts.quotaAfter ?? Infinity)) throw new DOMException("full", "QuotaExceededError");
        m.set(k, r);
      }, match: async (k: string) => m.get(k)?.clone() } as unknown as Cache;
    },
    has: async (name: string) => stored.has(name),
    delete: async (name: string) => stored.delete(name),
  } as unknown as CacheStorage;
  const d: SaveDeps = {
    fetch: async (url) => url === opts.failUrl ? new Response("", { status: 500 })
      : url.includes("/tile/") ? new Response(new Uint8Array(100), { headers: { "content-type": "image/jpeg" } })
      : url.includes(".gpx") ? new Response(`<gpx>${url}</gpx>`) : new Response("", { status: 404 }),
    caches, persist: async () => true, now: () => new Date("2026-10-14T12:00:00Z"), trails: async () => trails,
  };
  return { d, stored };
}

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

describe("saveTrip", () => {
  it("saves every tile, the GPX files and the nearby trails, and records the trip", async () => {
    const { d, stored } = deps();
    const progress: SaveProgress[] = [];
    const rec = await saveTrip(run, 1, "Bear Rocks Trailhead", (p) => progress.push(p), new AbortController().signal, d);
    expect(rec.complete).toBe(true); expect(rec.problems).toEqual([]);
    expect(rec.tiles).toEqual({ cache: "trip-r1-1-20261014T120000Z", total: tiles.length, saved: tiles.length, missingByZoom: {}, basemaps: ["topo", "satellite"] });
    expect(stored.get(rec.tiles.cache)!.size).toBe(tiles.length);
    expect(rec.bytes).toBe(100 * tiles.length);
    expect(rec.gpx.whole).toContain("/api/runs/r1/candidates/1.gpx"); expect(rec.gpx.days).toHaveLength(2);
    expect(rec.trails.features.map((f) => f.properties.name)).toEqual(["Near Trail"]);
    expect(progress.at(-1)).toEqual({ done: tiles.length, total: tiles.length, failed: 0 });
    expect((await getTrip("r1-1"))!.startName).toBe("Bear Rocks Trailhead");
  });
  it("keeps a trip with missing tiles as incomplete, saying which zoom", async () => {
    const z16 = tiles.find((t) => t.z === 16)!.url;
    const { d } = deps({ failUrl: z16 });
    const rec = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d);
    expect(rec.complete).toBe(false);
    expect(rec.tiles.missingByZoom).toEqual({ z16: 1 });
    expect(rec.problems).toEqual(["Map tiles not saved: z16: 1 missing."]);
  });
  it("stops at the storage limit and says how much was saved", async () => {
    const { d } = deps({ quotaAfter: 5 });
    const rec = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d);
    expect(rec.complete).toBe(false); expect(rec.tiles.saved).toBe(5);
    expect(rec.problems[0]).toBe(`Storage full: saved 5 of ${tiles.length} tiles; the trip is incomplete.`);
  });
  it("reports no progress once cancelled, even from a tile that was being stored", async () => {
    const { d } = deps();
    const ctl = new AbortController();
    const open = d.caches!.open.bind(d.caches);
    let release = () => {}, stores = 0;
    const held = new Promise<void>((r) => { release = r; });
    d.caches!.open = async (name) => {
      const cache = await open(name), put = cache.put.bind(cache);
      cache.put = async (k, r) => { if (++stores === 2) await held; return put(k, r); };  // the second tile is slow to store
      return cache;
    };
    const progress: SaveProgress[] = [];
    await expect(saveTrip(run, 1, "x", (p) => { progress.push(p); if (p.done === 3) ctl.abort(); }, ctl.signal, d)).rejects.toMatchObject({ name: "AbortError" });
    const n = progress.length;
    release(); await new Promise((r) => setTimeout(r, 20));
    expect(progress.length).toBe(n);  // the app would show "Saving map tiles" again, with nothing left to end it
  });
  it("cancels cleanly: no record, no tile cache", async () => {
    const { d, stored } = deps();
    const ctl = new AbortController();
    const p = saveTrip(run, 1, "x", (pr) => { if (pr.done === 3) ctl.abort(); }, ctl.signal, d);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(stored.has("trip-r1-1")).toBe(false);
    expect(await getTrip("r1-1")).toBeUndefined();
  });
  it("keeps trail lines whose extent overlaps the box", () => {
    expect(trailsInBox(trails, [-79.5, 38.9, -79.3, 39.1]).features).toHaveLength(1);
  });
});

describe("saveTrip, re-saving", () => {
  it("bypasses saved copies when downloading and keeps the camps the user moved", async () => {
    const { d } = deps();
    const inits: (RequestInit | undefined)[] = [];
    const fetch0 = d.fetch;
    d.fetch = async (url, init) => { if (url.includes("/tile/")) inits.push(init); return fetch0(url, init); };
    const rec = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d, [400]);
    expect(inits.every((i) => i?.cache === "reload")).toBe(true);
    expect(rec.campsM).toEqual([400]);
  });
});

describe("saving again", () => {
  it("a cancelled re-save keeps the tiles already saved and leaves nothing half done", async () => {
    const { d, stored } = deps();
    const first = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d);
    const ctl = new AbortController();
    const later = { ...d, now: () => new Date("2026-10-15T12:00:00Z") };
    const p = saveTrip(run, 1, "x", (prog) => { if (prog.done >= 2) ctl.abort(); }, ctl.signal, later);
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(stored.get(first.tiles.cache)!.size).toBe(tiles.length);  // the first save's tiles are untouched
    expect([...stored.keys()]).toEqual([first.tiles.cache]);  // the half-done cache is gone
    expect((await getTrip("r1-1"))!.tiles.cache).toBe(first.tiles.cache);
  });
  it("a finished re-save replaces the old tiles", async () => {
    const { d, stored } = deps();
    const first = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d);
    const second = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, { ...d, now: () => new Date("2026-10-15T12:00:00Z") });
    expect(second.tiles.cache).not.toBe(first.tiles.cache);
    expect([...stored.keys()]).toEqual([second.tiles.cache]);
  });
  it("a re-save that loses the signal keeps the tiles, GPX files and trail lines it already had", async () => {
    const { d, stored } = deps();
    const first = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d);
    const down = { ...d, now: () => new Date("2026-10-15T12:00:00Z"), fetch: async () => { throw new TypeError("Failed to fetch"); }, trails: async () => { throw new Error("offline"); } };
    const second = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, down);
    expect(stored.get(second.tiles.cache)!.size).toBe(tiles.length);
    expect(second.gpx).toEqual(first.gpx); expect(second.trails).toEqual(first.trails);
    expect(second.complete).toBe(true);
  });
  it("a re-save still says which maps it couldn't get", async () => {
    const { d, stored } = deps();
    const first = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d);
    for (const t of tiles) if (t.basemap === "satellite") stored.get(first.tiles.cache)!.delete(t.url);  // saved before aerial was
    const later = { ...d, now: () => new Date("2026-10-15T12:00:00Z"), fetch: async () => { throw new TypeError("Failed to fetch"); } };
    const second = await saveTrip(run, 1, "x", () => {}, new AbortController().signal, later);
    expect(second.complete).toBe(false); expect(second.tiles.saved).toBe(tiles.filter((t) => t.basemap === "topo").length);
  });
  it("a re-save keeps a camp moved while it ran", async () => {
    const { d } = deps();
    await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d, [400]);
    let moved = false;
    const later = { ...d, now: () => new Date("2026-10-15T12:00:00Z"), trails: async () => { if (!moved) { moved = true; await putTrip({ ...(await getTrip("r1-1"))!, campsM: [555] }); } return trails; } };
    expect((await saveTrip(run, 1, "x", () => {}, new AbortController().signal, later, [400])).campsM).toEqual([555]);
  });
  it("a trip deleted while it was saved again stays deleted, and its new tiles go too", async () => {
    const { d, stored } = deps(); await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d);
    const later = { ...d, now: () => new Date("2026-10-15T12:00:00Z"), persist: async () => { await deleteTrip("r1-1", d.caches); return true; } };  // at the last moment
    await expect(saveTrip(run, 1, "x", () => {}, new AbortController().signal, later)).rejects.toMatchObject({ name: "AbortError" }); expect(await getTrip("r1-1")).toBeUndefined(); expect(stored.size).toBe(0);
  });
  it("a camp moved at the very end of a re-save stays", async () => {
    const { d } = deps(); await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d, [400]);
    const later = { ...d, now: () => new Date("2026-10-15T12:00:00Z"), persist: async () => { await changeTrip("r1-1", (t) => ({ ...t, campsM: [555] })); return true; } };
    expect((await saveTrip(run, 1, "x", () => {}, new AbortController().signal, later, [400])).campsM).toEqual([555]); expect((await getTrip("r1-1"))!.campsM).toEqual([555]);
  });
  it("a re-save keeps what web pages said", async () => {
    const { d } = deps(), web = { status: "ready", month: "2026-12", checked_at: "2026-12-25T00:00:00Z", items: [] } as unknown as SavedTrip["web"];
    await saveTrip(run, 1, "x", () => {}, new AbortController().signal, d); await putTrip({ ...(await getTrip("r1-1"))!, web });
    expect((await saveTrip(run, 1, "x", () => {}, new AbortController().signal, { ...d, now: () => new Date("2026-10-15T12:00:00Z") })).web).toEqual(web);
  });
});
