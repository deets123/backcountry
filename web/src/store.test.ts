import { describe, expect, it } from "vitest";
import { createStore, loadPersisted, persist } from "./store";

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() { return this.m.size; }
  clear() { this.m.clear(); } key(i: number) { return [...this.m.keys()][i] ?? null; }
  getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); }
}

describe("store", () => {
  it("notifies subscribers with previous and next state", () => {
    const s = createStore();
    const seen: string[] = [];
    s.subscribe((next, prev) => seen.push(`${prev.view}->${next.view}`));
    s.set({ view: "compare" });
    s.set((st) => ({ status: `was ${st.view}` }));
    expect(seen).toEqual(["explore->compare", "compare->compare"]);
    expect(s.get().status).toBe("was compare");
  });
  it("persists region, form and basemap only, and survives bad JSON", () => {
    const storage = new MemoryStorage();
    const s = createStore();
    persist(s, storage);
    s.set({ region: "pemi", basemap: "satellite", status: "ignored", run: {} as never });
    const saved = JSON.parse(storage.getItem("backcountry.v1")!);
    expect(saved.region).toBe("pemi"); expect(saved.basemap).toBe("satellite");
    expect(saved.status).toBeUndefined(); expect(saved.run).toBeUndefined();
    expect(loadPersisted(storage)).toMatchObject({ region: "pemi", basemap: "satellite" });
    storage.setItem("backcountry.v1", "{not json");
    expect(loadPersisted(storage)).toEqual({});
  });
  it("unsubscribe stops notifications", () => {
    const s = createStore();
    let n = 0;
    const off = s.subscribe(() => n++);
    s.set({ status: "a" }); off(); s.set({ status: "b" });
    expect(n).toBe(1);
  });
  // Before the redesign every phone stored "topo" without anyone choosing it, so that value is ignored once.
  it("starts on aerial, ignores a base map stored before the redesign, and keeps one chosen after it", () => {
    const storage = new MemoryStorage();
    storage.setItem("backcountry.v1", JSON.stringify({ region: "dolly_sods", basemap: "topo" }));
    const s = createStore(loadPersisted(storage));
    expect(s.get().basemap).toBe("satellite");
    expect(s.get().region).toBe("dolly_sods");
    persist(s, storage);
    s.set({ basemap: "topo" });
    expect(loadPersisted(storage).basemap).toBe("topo");
    storage.setItem("backcountry.v1", JSON.stringify({ look: 2, basemap: "hybrid" }));  // USGS retired that layer in November 2026
    expect(loadPersisted(storage).basemap).toBeUndefined();
  });
});

it("keeps the search on the phone: what is picked, what was searched for, and the place it goes to", () => {
  const store = createStore(), stop = persist(store), destination = { ref: "node/1", name: "Angels Landing", center: [-113, 37] as [number, number] };
  expect(loadPersisted().asked).toBeUndefined(); const filters = { ...store.get().filters, kind: "day_hike" as const, levels: ["easy" as const] }, asked = { region: "zion", regionName: "Zion", filters, destination };
  store.set({ filters, asked, destination, region: "zion" }); stop();
  expect(loadPersisted()).toMatchObject({ filters, asked, destination, region: "zion" });
  localStorage.setItem("backcountry.v1", JSON.stringify({ region: "zion", form: {}, destination: { ref: 3 } }));  // from before Search, or damaged
  const old = loadPersisted(); expect(old.asked).toBeUndefined(); expect(old.destination).toBeUndefined(); expect(old.filters).toBeUndefined();
});

it("remembers that something was picked on Search until the planner has it", () => {
  const store = createStore(), stop = persist(store); expect(store.get().picked).toBe(false);
  store.set({ picked: true }); expect(loadPersisted().picked).toBe(true); store.set({ picked: false }); expect(createStore(loadPersisted()).get().picked).toBe(false); stop();
  localStorage.setItem("backcountry.v1", JSON.stringify({ region: "zion", picked: "yes" })); expect(createStore(loadPersisted()).get().picked).toBe(false);
});
