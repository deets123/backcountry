import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { runOf, trip } from "./fixtures/trip";
import { createNav, hashOf, openRoute, parseRoute, routeOf, type Nav, type Route } from "./nav";
import type { Feed } from "./feed";
import { createStore, INITIAL, type Store } from "./store";
import type { FriendTripView } from "./types";

const routes: Route[] = [{ page: "explore", n: 1 }, { page: "explore", n: 12 }, { page: "search" }, { page: "plan" }, { page: "results" }, { page: "results", runId: "20261223T160201Z-a_B-9xQ_z0Lk" }, { page: "saved" }, { page: "stats" }, { page: "friends" }, { page: "hike" }, { page: "chat", runId: "20261202T023354Z-c1ef", n: 2 }, { page: "trip", runId: "20261202T023354Z-c1ef", n: 2 },
  { page: "before", runId: "20261202T023354Z-c1ef", n: 2 }, { page: "friend-trip", owner: "sam+a@x.com", tripId: "r1-2" },
  // the server's ids are URL-safe base64: they can hold _ and - anywhere
  { page: "trip", runId: "20261223T160201Z-a_B-9xQ_z0Lk", n: 1 }, { page: "before", runId: "20261223T160201Z-a_B-9xQ_z0Lk", n: 1 },
  { page: "friend-trip", owner: "sam@x.com", tripId: "20261223T160201Z-a_B-9xQ_z0Lk-1" }];

describe("addresses", () => {
  it.each(routes)("round-trips %o", (r) => { expect(parseRoute(hashOf(r))).toEqual(r); });
  it.each(["", "#", "#/nope", "#/trip/../../etc/1", "#/trip/r1/0", "#/trip/r1/x", "#/trip/r1/1.5", "#/trip/r1/100", "#/trip/r1", "#/trip/r%2F1/1", "#/trip/r1/1/nope", "#/friends/%E0%A4%A/1", "#/saved/x", "#/stats/x", "#/explore/0", "#/explore/x", "#/explore/1/2", "#/explore/100", "#/search/1"])(
    "rejects %s", (h) => { expect(parseRoute(h)).toBeNull(); });
  it("come from what's on screen", () => {
    const run = runOf(trip(6, null)), s = { ...INITIAL, run, selected: 1 };
    expect(hashOf(routeOf({ ...s, view: "trip" }))).toBe("#/trip/r1/1"); expect(hashOf(routeOf({ ...s, view: "before" }))).toBe("#/trip/r1/1/before");
    expect(routeOf({ ...s, view: "compare" })).toEqual({ page: "results", runId: "r1" }); expect(routeOf({ ...s, view: "compare", run: { ...run, run_id: "partial", partial: true } })).toEqual({ page: "results" }); expect(routeOf({ ...INITIAL, view: "compare" })).toEqual({ page: "results" }); expect(routeOf({ ...s, view: "plan" })).toEqual({ page: "plan" }); expect(routeOf({ ...s, view: "search" })).toEqual({ page: "search" }); expect(hashOf(routeOf({ ...s, view: "stats" }))).toBe("#/stats");
    expect(hashOf(routeOf({ ...s, view: "explore" }))).toBe("#/explore"); expect(hashOf(routeOf({ ...s, view: "explore", feed: { page: 3 } as Feed }))).toBe("#/explore/3");
    expect(routeOf({ ...INITIAL, view: "trip" })).toEqual({ page: "explore", n: 1 });
    const friendTrip = { owner: { login: "sam@x.com" }, trip_id: "r1-2" } as FriendTripView;
    expect(routeOf({ ...s, view: "friend-trip", friendTrip })).toEqual({ page: "friend-trip", owner: "sam@x.com", tripId: "r1-2" });
  });
});

describe("the back button", () => {
  let store: Store, nav: Nav, scroller: { scrollTop: number }, opened: Route[], stop: () => void;
  const run = runOf(trip(6, null));
  const settle = () => new Promise((r) => setTimeout(r, 30));
  beforeEach(async () => {
    history.replaceState(null, "", "#/saved");
    store = createStore({ run, selected: 1 }); scroller = { scrollTop: 0 }; opened = [];
    nav = createNav(window, store, async (r) => {
      opened.push(r); await Promise.resolve();
      store.set({ view: r.page === "saved" ? "saved" : r.page === "trip" ? "trip" : r.page === "before" ? "before" : r.page === "results" ? "compare" : "plan" });
    }, scroller);
    stop = nav.stop;
    store.subscribe((s, p) => { if (s.view !== p.view) scroller.scrollTop = 0; });  // what app.ts does on a new page
    await nav.start();
  });
  afterEach(() => stop());

  it("opens the address it starts with", () => { expect(opened).toEqual([{ page: "saved" }]); expect(store.get().view).toBe("saved"); });
  it("returns to the list where it was", async () => {
    scroller.scrollTop = 640;
    store.set({ view: "trip" });
    expect(location.hash).toBe("#/trip/r1/1"); expect(scroller.scrollTop).toBe(0);
    history.back(); await settle();
    expect(store.get().view).toBe("saved"); expect(scroller.scrollTop).toBe(640); expect(location.hash).toBe("#/saved");
  });
  it("leaves Before you go for the trip, then the trip for the list, without bouncing", async () => {
    store.set({ view: "trip" }); store.set({ view: "before" });
    const fallback = vi.fn();
    nav.back(fallback); await settle(); expect(store.get().view).toBe("trip");
    nav.back(fallback); await settle(); expect(store.get().view).toBe("saved");
    expect(fallback).not.toHaveBeenCalled();
  });
  it("partial results becoming final add no entry", () => {
    store.set({ view: "compare" });
    const n = history.length;
    store.set({ run: { ...run, run_id: "r2" } });
    expect(history.length).toBe(n); expect(location.hash).toBe("#/results/r2");
  });
  it("another page of the list is a page to come back from, where it was scrolled", async () => {
    const feed = (page: number) => ({ page }) as Feed;
    store.set({ view: "explore", feed: feed(1) }); expect(location.hash).toBe("#/explore"); scroller.scrollTop = 900; const n = history.length;
    store.set({ feed: feed(2) }); expect(location.hash).toBe("#/explore/2"); expect(history.length).toBe(n + 1);
    store.set({ feed: { ...feed(2), problem: "x" } }); expect(history.length).toBe(n + 1);
    history.back(); await settle(); expect(opened.at(-1)).toEqual({ page: "explore", n: 1 }); expect(scroller.scrollTop).toBe(900);
  });
  it("a trip replaced by its update keeps one entry, at the new address", () => {
    store.set({ view: "trip" });
    const n = history.length;
    store.set({ run: { ...run, run_id: "r2" } });
    expect(history.length).toBe(n); expect(location.hash).toBe("#/trip/r2/1");
  });
  it("uses the fallback when there's no earlier page of ours", () => {
    const fallback = vi.fn(), spy = vi.spyOn(history, "back");
    nav.back(fallback);
    expect(fallback).toHaveBeenCalled(); expect(spy).not.toHaveBeenCalled(); spy.mockRestore();
  });
  it("a replaced page takes the place of the one shown, so Back doesn't return to it", async () => {
    store.set({ view: "before" }); store.set({ view: "saved" });
    const n = history.length;
    nav.replace(() => store.set({ view: "trip" }));
    expect(history.length).toBe(n); expect(location.hash).toBe("#/trip/r1/1");
    history.back(); await settle(); expect(store.get().view).toBe("before");
  });
  it("up goes back to the page it came from, and replaces when it came from another", async () => {
    store.set({ view: "trip" }); store.set({ view: "hike" });
    nav.up(() => store.set({ view: "trip" })); expect(store.get().view).toBe("trip"); await settle();
    expect(location.hash).toBe("#/trip/r1/1"); nav.back(() => {}); await settle(); expect(store.get().view).toBe("saved");  // one trip page, not two
    store.set({ view: "hike" });  // from Saved this time
    nav.up(() => store.set({ view: "trip" })); await settle(); expect(location.hash).toBe("#/trip/r1/1");
    nav.back(() => {}); await settle(); expect(store.get().view).toBe("saved");
  });
  it("an address that can't be opened ends on what is shown instead", async () => {
    stop(); history.replaceState(null, "", "#/nope");
    nav = createNav(window, store, async () => {}, scroller); stop = nav.stop;
    await nav.start();
    expect(location.hash).toBe("#/saved");  // what's on screen, not the bad address
  });
});

it("a page they went to before the address could be opened stays, and Back leads to the address", async () => {
  history.replaceState(null, "", "#/trip/r1/1"); const opened: Route[] = [], store = createStore(), nav = createNav(window, store, async (r) => { opened.push(r); store.set({ view: "plan" }); }, { scrollTop: 0 });
  store.set({ view: "saved" }); expect(location.hash).toBe("#/trip/r1/1"); await nav.start(true); expect(opened).toEqual([]); expect(store.get().view).toBe("saved"); expect(location.hash).toBe("#/saved");
  nav.back(() => {}); await new Promise((r) => setTimeout(r, 30)); expect(opened).toEqual([{ page: "trip", runId: "r1", n: 1 }]); nav.stop();
});

describe("opening an address", () => {
  const run = runOf(trip(6, null));
  const setup = (over: Partial<ReturnType<Store["get"]>> = {}) => {
    const store = createStore(over);
    const deps = { store, results: () => null as typeof run | null, getRun: vi.fn(async () => run), openSaved: vi.fn(async () => { store.set({ view: "trip" }); }),
      openRun: vi.fn(() => { store.set({ view: "trip" }); }), openFriendTrip: vi.fn(async () => {}),
      showExplore: vi.fn(() => { store.set({ view: "plan" }); }), showSaved: vi.fn(async () => { store.set({ view: "saved" }); }), showStats: vi.fn(() => { store.set({ view: "stats" }); }), showFriends: vi.fn(async () => { store.set({ view: "friends" }); }),
      showSearch: vi.fn(() => { store.set({ view: "search" }); }), showPlanner: vi.fn(() => { store.set({ view: "plan" }); }), showResults: vi.fn(() => { store.set({ view: "compare" }); }), inBeta: async () => true, refreshNotices: vi.fn(), resumeHike: vi.fn(async () => false) };
    return { store, deps };
  };
  it("opens Search, the planner and a page of the list", async () => {
    const { store, deps } = setup(); await openRoute({ page: "search" }, deps); expect(store.get().view).toBe("search"); await openRoute({ page: "explore", n: 3 }, deps); expect(deps.showExplore).toHaveBeenCalledWith(3);
    await openRoute({ page: "plan" }, deps); expect(deps.showPlanner).toHaveBeenCalled();
  });
  const at = (page: "trip" | "before"): Route => ({ page, runId: "r1", n: 1 } as Route);
  it("opens the hike under way, or Explore when there is none", async () => {
    const none = setup(); await openRoute({ page: "hike" }, none.deps); expect(none.store.get().view).toBe("plan");
    const some = setup(); some.deps.resumeHike = vi.fn(async () => { some.store.set({ view: "hike" }); return true; });
    await openRoute({ page: "hike" }, some.deps); expect(some.store.get().view).toBe("hike"); expect(some.deps.showExplore).not.toHaveBeenCalled();
    expect(routeOf({ ...INITIAL, run, view: "hike" })).toEqual({ page: "hike" });
  });
  it("uses the copy saved on this phone, without asking the server", async () => {
    const { store, deps } = setup({ saved: [{ id: "r1-1" } as never] });
    await openRoute(at("trip"), deps);
    expect(deps.openSaved).toHaveBeenCalledWith("r1-1"); expect(deps.getRun).not.toHaveBeenCalled(); expect(store.get().view).toBe("trip");
  });
  it("only changes the page when the trip is already open, keeping the picked day", async () => {
    const { store, deps } = setup({ run, selected: 1, view: "before", day: 2, savedId: "r1-1", saved: [{ id: "r1-1" } as never] });
    await openRoute(at("trip"), deps);
    expect(store.get()).toMatchObject({ view: "trip", day: 2 }); expect(deps.openSaved).not.toHaveBeenCalled();
  });
  it("asks for the park notices again when coming back to a trip that was still waiting for them", async () => {
    const waiting = { ...run, search: { ...run.search, notices_pending: true } };
    const back = setup({ run: waiting, selected: 1, view: "plan", day: 2 });
    await openRoute(at("trip"), back.deps);
    expect(back.store.get()).toMatchObject({ view: "trip", day: 2 }); expect(back.deps.refreshNotices).toHaveBeenCalledTimes(1);
    const within = setup({ run: waiting, selected: 1, view: "before" });  // still asking
    await openRoute(at("trip"), within.deps); expect(within.deps.refreshNotices).not.toHaveBeenCalled();
    const known = setup({ run, selected: 1, view: "plan" });
    await openRoute(at("trip"), known.deps); expect(known.deps.refreshNotices).not.toHaveBeenCalled();
  });
  it("uses the last results before asking the server, then the server", async () => {
    const a = setup(); a.deps.results = () => run;
    await openRoute(at("trip"), a.deps);
    expect(a.deps.openRun).toHaveBeenCalledWith(run, 1); expect(a.deps.getRun).not.toHaveBeenCalled();
    const b = setup();
    await openRoute(at("before"), b.deps);
    expect(b.deps.getRun).toHaveBeenCalledWith("r1"); expect(b.store.get().view).toBe("before");
  });
  it("shows Explore with the reason when the trip can't be opened", async () => {
    const { store, deps } = setup(); deps.getRun = vi.fn(async () => { throw new Error("No run 'r1'"); });
    await openRoute(at("trip"), deps);
    expect(store.get().view).toBe("plan"); expect(store.get().error).toBe("No run 'r1'");
    const missing = setup();
    await openRoute({ page: "trip", runId: "r1", n: 9 }, missing.deps);
    expect(missing.store.get().view).toBe("plan"); expect(missing.store.get().error).toBe("That trip isn't in these results any more.");
  });
  it("doesn't pull someone back who moved on while it loaded", async () => {
    const { store, deps } = setup(); deps.getRun = vi.fn(async () => { store.set({ view: "saved" }); return run; });
    await openRoute(at("trip"), deps);
    expect(deps.openRun).not.toHaveBeenCalled(); expect(store.get().view).toBe("saved");
  });
  it("a reload on the results opens those results again, from the server", async () => {
    const { store, deps } = setup(); await openRoute({ page: "results", runId: "r1" }, deps);
    expect(deps.getRun).toHaveBeenCalledWith("r1"); expect(store.get()).toMatchObject({ view: "compare", results: run }); expect(deps.showExplore).not.toHaveBeenCalled();
  });
  it("results that are here already aren't asked for", async () => {
    const { store, deps } = setup(); deps.results = () => run; await openRoute({ page: "results", runId: "r1" }, deps); expect(deps.getRun).not.toHaveBeenCalled(); expect(store.get().view).toBe("compare");
  });
  it("results that aren't on the server any more, or are someone else's, are said so in plain words", async () => {
    const { store, deps } = setup(); deps.getRun = vi.fn(async () => { throw new ApiError("No run 'gone123'", 404); }); await openRoute({ page: "results", runId: "gone123" }, deps); expect(store.get().error).toBe("Those results aren't on the server any more.");
  });
  it("results opened by address are the ones shown, though another search is running", async () => {
    const { deps } = setup(); deps.results = () => run; await openRoute({ page: "results", runId: "r1" }, deps); expect(deps.showResults).toHaveBeenCalledWith(run);
  });
  it("results that are gone say so, on Explore, or over the last ones there are", async () => {
    const a = setup(); a.deps.getRun = vi.fn(async () => { throw new Error("No run 'r7'"); }); await openRoute({ page: "results", runId: "r7" }, a.deps); expect(a.store.get()).toMatchObject({ view: "plan", error: "No run 'r7'" });
    const b = setup(); b.deps.getRun = a.deps.getRun; b.deps.results = () => run; await openRoute({ page: "results", runId: "r7" }, b.deps); expect(b.store.get()).toMatchObject({ view: "compare", error: "No run 'r7'" });
    const c = setup(); c.deps.getRun = vi.fn(async () => { c.store.set({ view: "saved" }); throw new Error("x"); }); await openRoute({ page: "results", runId: "r7" }, c.deps); expect(c.store.get()).toMatchObject({ view: "saved", error: null });
  });
  it("results with nothing found yet, and friends outside the beta, show Explore", async () => {
    const { store, deps } = setup(); deps.inBeta = async () => false;
    await openRoute({ page: "results" }, deps); expect(store.get().view).toBe("plan"); expect(deps.showResults).not.toHaveBeenCalled();
    store.set({ view: "saved" }); await openRoute({ page: "friends" }, deps); expect(store.get().view).toBe("plan");
  });
  it("a friend's trip that can't be seen any more shows Friends with the reason", async () => {
    const { store, deps } = setup(); deps.openFriendTrip = vi.fn(async () => { store.set({ error: "No trip" }); });
    await openRoute({ page: "friend-trip", owner: "sam@x.com", tripId: "r1-1" }, deps);
    expect(store.get()).toMatchObject({ view: "friends", error: "No trip" });
  });
});
