import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import type { AreaStatus, SearchResult } from "../types";
import { createStore, INITIAL as START } from "../store";
import { bindSearch, openSearchResult, renderSearch, waitForArea, type OpenDeps, renderResults } from "./search";

const INITIAL = START;
const park: SearchResult = { kind: "area", ref: "relation/3003", name: "Testpark National Park", type_label: "National Park",
  state: "Statea", bbox: [-149.95, 10.1, -149.6, 10.5], center: [-149.8, 10.3] };
const region: SearchResult = { kind: "region", id: "dolly_sods", name: "Dolly Sods Wilderness, WV", type_label: "Region", state: null };
const BANNED = /download|\bMB\b|\bGB\b|geofabrik|mirror/i;

describe("renderSearch", () => {
  it("shows each result with its type and state on a second line", () => {
    const html = renderSearch({ ...INITIAL, searchQuery: "test", searchResults: [park, { ...park, ref: "node/9", name: "<b>x</b>", kind: "place", type_label: "Peak" }] });
    expect(html).toContain("Testpark National Park");
    expect(html).toMatch(/National Park · Statea/);
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(html).not.toMatch(/name="/);  // the plan form binds every [name]; search must not be one of them
  });
  it("lists this server's areas and the recent ones when the box is empty", () => {
    const html = renderSearch({ ...INITIAL, searchQuery: "", recentAreas: [{ id: "zion-r1", name: "Zion National Park", type_label: "National Park", state: "Utah", bbox: { south: 1, west: 1, north: 2, east: 2 } }] });
    expect(html).toContain("Zion National Park");
  });
  it("never mentions downloads, sizes or mirrors", () => {
    for (const s of [{ ...INITIAL, searchQuery: "z", searchResults: [park, region] }, { ...INITIAL, searchQuery: "", status: "Finding trails in Zion National Park…" },
      { ...INITIAL, searchQuery: "nothing", searchResults: [] }]) {
      expect(renderSearch(s)).not.toMatch(BANNED);
    }
  });
  it("says so when nothing matches", () => {
    expect(renderSearch({ ...INITIAL, searchQuery: "qqq", searchResults: [] })).toContain("No places match");
  });
});

const status = (s: AreaStatus["status"], extra: Partial<AreaStatus> = {}): AreaStatus =>
  ({ status: s, message: s === "failed" ? "No trails were found there." : null, name: "Testpark National Park",
     bbox: { south: 10.1, west: -149.95, north: 10.5, east: -149.6 }, ...extra });

describe("waitForArea", () => {
  it("polls every 2 s until the area is ready", async () => {
    const answers = [status("queued"), status("preparing"), status("ready")];
    const sleep = vi.fn(async () => {});
    const got = await waitForArea("a", { areaStatus: async () => answers.shift()!, sleep });
    expect(got.status).toBe("ready");
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(2000);
  });
  it("gives up after ten minutes with a plain message", async () => {
    let t = 0;
    const got = await waitForArea("a", { areaStatus: async () => status("preparing"), sleep: async (ms) => { t += ms; }, now: () => t });
    expect(got.status).toBe("failed");
    expect(got.message).toMatch(/taking longer than expected/);
  });
  it("an area the server forgot (restarted) counts as not ready", async () => {
    const got = await waitForArea("a", { areaStatus: async () => ({ status: "unknown", message: null }), sleep: async () => {} });
    expect(got.status).toBe("unknown");
  });
});

function deps(over: Partial<OpenDeps> = {}): OpenDeps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    openArea: async (body) => { calls.push(`open ${JSON.stringify(body)}`); return { area_id: "testpark-national-park-r3003", name: "Testpark National Park", status: "queued", message: "Finding trails in Testpark National Park…", bbox: status("ready").bbox! }; },
    areaStatus: async () => status("ready"),
    sleep: async () => {},
    pickRegion: async (id) => { calls.push(`pick ${id}`); },
    setStatus: (m) => calls.push(`status ${m}`),
    setError: (m) => calls.push(`error ${m}`),
    addRecent: (a) => calls.push(`recent ${a.id}`),
    setElevationPending: (on) => calls.push(`elevation ${on ? "pending" : "ready"}`),
    setDestination: (d) => calls.push(`destination ${d ? d.name : "none"}`),
    ...over,
  };
}

describe("openSearchResult", () => {
  it("a hand-made region opens directly, with no area request", async () => {
    const d = deps();
    await openSearchResult(region, d);
    expect(d.calls).toEqual(["destination none", "pick dolly_sods"]);
  });
  it("an area is prepared quietly, then opened and remembered", async () => {
    const d = deps();
    await openSearchResult(park, d);
    expect(d.calls).toEqual(["destination none", 'open {"ref":"relation/3003"}', "status Finding trails in Testpark National Park…",
      "recent testpark-national-park-r3003", "pick testpark-national-park-r3003"]);
  });
  it("a failed preparation shows its message", async () => {
    const d = deps({ areaStatus: async () => status("failed") });
    await openSearchResult(park, d);
    expect(d.calls.at(-1)).toBe("error No trails were found there.");
    expect(d.calls.some((c) => c.startsWith("pick"))).toBe(false);
  });
  it("a busy server's message is shown as it is", async () => {
    const d = deps({ openArea: async () => { throw new ApiError("The server is busy setting up other areas. Try again in a few minutes.", 429); } });
    await openSearchResult(park, d);
    expect(d.calls).toEqual(["destination none", "error The server is busy setting up other areas. Try again in a few minutes."]);
  });
  it("a box opens the same way", async () => {
    const d = deps();
    await openSearchResult({ box: [-149.75, 10.75, -149.65, 10.85] }, d);
    expect(d.calls.slice(0, 2)).toEqual(["destination none", 'open {"box":[-149.75,10.75,-149.65,10.85]}']);
  });
});

describe("bindSearch", () => {
  it("typing survives a panel redraw that lands before the search runs (e.g. trailheads finished loading)", async () => {
    vi.useFakeTimers();
    try {
      const store = createStore({ ...INITIAL });
      const root = document.createElement("div");
      const actions = {
        setQuery: (q: string) => store.set({ searchQuery: q }),
        async searchAreas(q: string) { store.set({ searchQuery: q, searchResults: [park] }); },
        async openTarget() {}, async openKnown() {},
      };
      const draw = () => { root.innerHTML = renderSearch(store.get()); bindSearch(root, store.get, actions, 250); };
      draw();
      const input = root.querySelector<HTMLInputElement>("#area-search")!;
      input.value = "Testp";
      input.dispatchEvent(new Event("input"));
      draw();  // the app re-renders the panel 100 ms later, before the debounce fires
      expect(root.querySelector<HTMLInputElement>("#area-search")!.value).toBe("Testp");
      await vi.advanceTimersByTimeAsync(300);
      expect(root.querySelector("#search-results")!.textContent).toContain("Testpark National Park");
    } finally { vi.useRealTimers(); }
  });
});

describe("opening in two steps", () => {
  it("trails status opens the region and keeps polling until ready", async () => {
    const answers = [status("preparing"), status("trails", { message: "Adding elevation…" }), status("trails", { message: "Adding elevation…" }), status("ready")];
    const d = deps({ areaStatus: async () => answers.shift()! });
    await openSearchResult(park, d);
    expect(d.calls).toEqual(["destination none", 'open {"ref":"relation/3003"}', "status Finding trails in Testpark National Park…",
      "pick testpark-national-park-r3003", "elevation pending", "elevation ready", "recent testpark-national-park-r3003"]);
    expect(answers).toEqual([]);
  });
  it("an area answering trails at once opens its trails at once", async () => {
    const d = deps({
      openArea: async () => ({ area_id: "a1", name: "A", status: "trails", message: "Adding elevation…", bbox: status("ready").bbox! }),
      areaStatus: async () => status("ready"),
    });
    await openSearchResult(park, d);
    expect(d.calls.slice(0, 4)).toEqual(["destination none", "status Adding elevation…", "pick a1", "elevation pending"]);
  });
  it("elevation failing after the trails showed keeps the trails and says what happened", async () => {
    const answers = [status("trails"), status("failed")];
    const d = deps({ areaStatus: async () => answers.shift()! });
    await openSearchResult(park, d);
    expect(d.calls).toContain("pick testpark-national-park-r3003");
    expect(d.calls.at(-1)).toBe("error No trails were found there.");
    expect(d.calls.filter((c) => c.startsWith("pick")).length).toBe(1);
  });
});

describe("destinations", () => {
  it("opening a place sets the destination; opening an area clears it", async () => {
    const place: SearchResult = { kind: "place", ref: "node/1060", name: "Spur Top", type_label: "Peak", state: "Statea",
      bbox: [-149.7, 10.2, -149.69, 10.22], center: [-149.6995, 10.2195] };
    const d = deps();
    await openSearchResult(place, d);
    expect(d.calls).toContain("destination Spur Top");
    const a = deps();
    await openSearchResult(park, a);
    expect(a.calls).toContain("destination none");
    const r = deps();
    await openSearchResult(region, r);
    expect(r.calls).toContain("destination none");
  });
});

describe("short-name groups", () => {
  it("a group opens by its refs as one area and has no destination", async () => {
    const group: SearchResult = { kind: "group", refs: ["relation/3003", "relation/3004"], name: "Testpark (park and nearby wilderness)",
      type_label: "Areas", state: "Statea", bbox: [-149.95, 10.1, -149.6, 10.5], center: [-149.8, 10.3] };
    const d = deps();
    await openSearchResult(group, d);
    expect(d.calls.slice(0, 2)).toEqual(["destination none", 'open {"refs":["relation/3003","relation/3004"]}']);
    expect(renderSearch({ ...INITIAL, searchQuery: "Testpark", searchResults: [group] })).toContain("Areas · Statea");
  });
});

describe("opens that are no longer wanted", () => {
  it("a slower earlier open never replaces the park chosen later", async () => {
    const d = deps({ current: () => false });  // by the time this one is ready, the user opened something else
    await openSearchResult(park, d);
    expect(d.calls.filter((c) => c.startsWith("pick") || c.startsWith("recent") || c.startsWith("error"))).toEqual([]);
  });
  it("a failed search says so inside the results, not as the page's error", () => {
    const html = renderSearch({ ...INITIAL, searchQuery: "zi", searchResults: [], searchError: "The server is unreachable." });
    expect(html).toContain("The server is unreachable.");
    expect(html).not.toContain("No places match");
  });
});

it("a tapped result opens, and so does an area from the list", async () => {
  const root = document.createElement("div"), store = createStore({ searchQuery: "te", searchResults: [region, park], regions: [{ id: "dolly_sods", name: "Dolly" }] as never }), openTarget = vi.fn(async () => {}), openKnown = vi.fn(async () => {});
  const draw = () => { root.innerHTML = renderSearch(store.get()); bindSearch(root, store.get, { setQuery() {}, async searchAreas() {}, openTarget, openKnown }); };
  draw(); root.querySelector<HTMLElement>("[data-result='1'] .r-name")!.click(); expect(openTarget).toHaveBeenCalledWith(park); store.set({ searchQuery: "" }); draw(); root.querySelector<HTMLElement>("[data-known]")!.click(); expect(openKnown).toHaveBeenCalledWith("dolly_sods");
});

describe("names that only come close", () => {
  const cave = { kind: "place", ref: "node/1", name: "Alum Cave", type_label: "Cliff", state: "Tennessee", bbox: [0, 0, 0, 0], center: [0, 0] } as unknown as SearchResult;
  it("are said to be that, so nobody takes one for what they typed", () => {
    const s = { ...INITIAL, searchQuery: "alum cave <bluffs>", searchedFor: "alum cave <bluffs>", searchResults: [cave], searchClose: true }; expect(renderResults(s)).toContain("Nothing is called “alum cave &lt;bluffs&gt;”. The closest names:"); expect(renderResults(s)).toContain("Alum Cave");
    expect(renderResults({ ...s, searchClose: false })).not.toContain("closest"); expect(renderResults({ ...s, searchResults: [] })).toContain("No places match");
  });
  it("typing on never says it about the new text, which nobody has looked for yet", () => {
    const s = { ...INITIAL, searchQuery: "alum cave trail", searchedFor: "alum cav", searchResults: [cave], searchClose: true };
    expect(renderResults(s)).toContain("Nothing is called “alum cav”."); expect(renderResults({ ...s, searchResults: [] })).toContain("No places match “alum cav”.");
  });
});

describe("a slow search", () => {
  it("says what it is looking for, over the earlier results, and never that nothing matches meanwhile", () => {
    const s = { ...INITIAL, searchQuery: "test <b>", searching: "test <b>" }; expect(renderResults(s)).toContain("Searching for “test &lt;b&gt;”…");
    const had = renderResults({ ...s, searchResults: [park], searchedFor: "test" }); expect(had).toContain("Searching for"); expect(had).toContain("Testpark National Park");
    expect(renderResults({ ...s, searchResults: [], searchedFor: "tes" })).not.toContain("No places match"); expect(renderResults({ ...s, searching: null, searchResults: [park] })).not.toContain("Searching"); expect(renderResults({ ...s, searchQuery: "" })).not.toContain("Searching");
  });
  it("says so after a moment, not for a quick answer", async () => {
    vi.useFakeTimers();
    try {
      const store = createStore({ ...INITIAL }), root = document.createElement("div"); let answer = () => {};
      const searchAreas = (q: string) => { store.set({ searchQuery: q, searching: q }); return new Promise<void>((done) => { answer = () => { store.set({ searching: null, searchResults: [park], searchedFor: q }); done(); }; }); };
      root.innerHTML = renderSearch(store.get()); bindSearch(root, store.get, { setQuery: (q) => store.set({ searchQuery: q }), searchAreas, async openTarget() {}, async openKnown() {} }, 250);
      const input = root.querySelector<HTMLInputElement>("#area-search")!, list = () => root.querySelector("#search-results")!.textContent!, type = (q: string) => { input.value = q; input.dispatchEvent(new Event("input")); };
      type("tes"); await vi.advanceTimersByTimeAsync(400); expect(list()).not.toContain("Searching"); answer(); await vi.advanceTimersByTimeAsync(2000); expect(list()).toContain("Testpark"); expect(list()).not.toContain("Searching");
      type("testp"); await vi.advanceTimersByTimeAsync(1000); expect(list()).toContain("Searching for “testp”…"); expect(list()).toContain("Testpark"); answer(); await vi.advanceTimersByTimeAsync(0); expect(list()).not.toContain("Searching");
    } finally { vi.useRealTimers(); }
  });
  it("ordinary typing with quick answers never says it, though each search is overtaken by the next key", async () => {
    vi.useFakeTimers();
    try {
      const store = createStore({ ...INITIAL, searchResults: [park], searchedFor: "t" }), root = document.createElement("div"), said: string[] = [];
      const searchAreas = async (q: string) => { store.set({ searchQuery: q, searching: q }); await new Promise((r) => setTimeout(r, 100)); if (store.get().searchQuery === q) store.set({ searching: null, searchResults: [park], searchedFor: q }); };
      root.innerHTML = renderSearch(store.get()); bindSearch(root, store.get, { setQuery: (q) => store.set({ searchQuery: q }), searchAreas, async openTarget() {}, async openKnown() {} }, 250);
      const input = root.querySelector<HTMLInputElement>("#area-search")!, look = () => { const t = root.querySelector("#search-results")!.textContent!; if (t.includes("Searching")) said.push(t); };
      for (const q of ["te", "tes", "test", "testp"]) { input.value = q; input.dispatchEvent(new Event("input")); for (let i = 0; i < 30; i++) { await vi.advanceTimersByTimeAsync(10); look(); } }
      await vi.advanceTimersByTimeAsync(1000); look(); expect(said).toEqual([]); expect(root.textContent).toContain("Testpark");
    } finally { vi.useRealTimers(); }
  });
});
