// Every page has an address (after the #, which browsers never send to a server), so reload and the phone's back
// button work. The store stays in charge: a change of page writes the address; going back opens what it says.
import { ApiError } from "./api";
import { onTrip } from "./selectors";
import type { State, Store } from "./store";
import type { Run } from "./types";

type TripRef = { runId: string; n: number };
export type Route = { page: "explore"; n: number } | { page: "search" } | { page: "plan" } | { page: "results"; runId?: string } | { page: "saved" } | { page: "stats" } | { page: "friends" } | { page: "hike" }
  | ({ page: "trip" } & TripRef) | ({ page: "before" } & TripRef) | ({ page: "chat" } & TripRef)
  | { page: "friend-trip"; owner: string; tripId: string };

// The server's ids are URL-safe base64, so _ and - both occur (store.py).
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/, TRIP_ID = /^[A-Za-z0-9_-]{1,70}$/, N = /^[1-9]\d?$/;

/** The page an address names, or null when it isn't one of ours. */
export function parseRoute(hash: string): Route | null {
  let parts: string[];
  try { parts = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent); } catch { return null; }
  const [page, a, b, c] = parts;
  if (page === "explore" && parts.length === 1) return { page, n: 1 };
  if (page === "explore" && parts.length === 2 && N.test(a!)) return { page, n: Number(a) };
  if (parts.length === 1 && (page === "search" || page === "plan" || page === "results" || page === "saved" || page === "stats" || page === "friends" || page === "hike")) return { page };
  if (page === "results" && parts.length === 2 && RUN_ID.test(a!)) return { page, runId: a! };
  if (page === "trip" && a && b && RUN_ID.test(a) && N.test(b)) {
    if (parts.length === 3) return { page: "trip", runId: a, n: Number(b) };
    if (parts.length === 4 && (c === "before" || c === "chat")) return { page: c, runId: a, n: Number(b) };
  }
  if (page === "friends" && parts.length === 3 && a && b && TRIP_ID.test(b)) return { page: "friend-trip", owner: a, tripId: b };
  return null;
}

export function hashOf(r: Route): string {
  if (r.page === "trip" || r.page === "before" || r.page === "chat") return `#/trip/${encodeURIComponent(r.runId)}/${r.n}${r.page === "trip" ? "" : `/${r.page}`}`;
  if (r.page === "friend-trip") return `#/friends/${encodeURIComponent(r.owner)}/${encodeURIComponent(r.tripId)}`;
  if (r.page === "explore") return r.n > 1 ? `#/explore/${r.n}` : "#/explore";
  if (r.page === "results" && r.runId) return `#/results/${encodeURIComponent(r.runId)}`;
  return `#/${r.page}`;
}

export function routeOf(s: State): Route {
  if (s.view === "hike") return { page: "hike" };
  if (onTrip(s.view) && s.run) return { page: s.view as "trip" | "before" | "chat", runId: s.run.run_id, n: s.selected };
  if (s.view === "friend-trip" && s.friendTrip) return { page: "friend-trip", owner: s.friendTrip.owner.login, tripId: s.friendTrip.trip_id };
  if (s.view === "saved" || s.view === "stats" || s.view === "friends") return { page: s.view };
  if (s.view === "friend-trip") return { page: "friends" };
  if (s.view === "search" || s.view === "plan") return { page: s.view };
  if (s.view === "compare") return s.run && !s.run.partial ? { page: "results", runId: s.run.run_id } : { page: "results" };  // a search under way has no id yet
  return { page: "explore", n: s.feed?.page ?? 1 };
}

export interface Nav {
  /** Opens the address the app was started with. Until then nothing is written. `moved`: they've gone to another page
   * already, so that one stays, and the address is the page before it. */
  start(moved?: boolean): Promise<void>;
  /** The page's own Back: the phone's history when the last page was ours, else `fallback`. */
  back(fallback: () => void): void;
  /** Runs a change of page that takes the place of the page shown, instead of adding one to go back to. */
  replace(change: () => void): void;
  /** Runs a change to the page this one belongs to: back to it when it's the page before, else in this one's place. */
  up(change: () => void): void;
  stop(): void;
}

interface Entry { depth: number; scroll: number; from?: string }  // from: the address of the page before

export function createNav(win: Window, store: Store, open: (r: Route) => Promise<void>, scroller: { scrollTop: number }): Nav {
  const history = win.history;
  let started = false, opening = false, replacing = false, next: { route: Route | null; scroll: number } | null = null;
  let silent = false, depth = 0, from: string | undefined, shown: Route = routeOf(store.get());
  const entryOf = (state: unknown): Entry | null =>
    state && typeof state === "object" && typeof (state as Entry).depth === "number" ? (state as Entry) : null;
  const write = (how: "pushState" | "replaceState", hash: string, scroll = 0) => history[how]({ depth, scroll, from } satisfies Entry, "", hash);

  /** Opens an address without writing new entries; if another arrives meanwhile, the latest one wins. */
  async function go(route: Route | null, scroll: number) {
    next = { route, scroll };
    if (opening) return;
    opening = true;
    try {
      while (next) {
        const { route: r, scroll: at }: { route: Route | null; scroll: number } = next;
        next = null;
        if (r) await open(r);
        if (!next && at) scroller.scrollTop = at;
      }
    } finally { opening = false; }
    shown = routeOf(store.get());
    if (win.location.hash !== hashOf(shown)) write("replaceState", hashOf(shown));  // it couldn't be opened, or the user moved on
  }

  function follow(s: State) {
    if (!started || opening || silent) return;
    const route = routeOf(s), hash = hashOf(route);
    if (hash === hashOf(shown)) return;
    if (replacing || (route.page === shown.page && route.page !== "explore")) write("replaceState", hash);  // replaced, or the same page showing a newer run
    else {
      write("replaceState", hashOf(shown), scroller.scrollTop);  // where this page was, for coming back
      depth += 1;
      from = hashOf(shown);
      write("pushState", hash);
    }
    shown = route;
  }
  const unsubscribe = store.subscribe(follow);
  const onPop = (e: PopStateEvent) => {
    const entry = entryOf(e.state);
    from = entry?.from;
    if (entry) depth = entry.depth;
    else { depth += 1; write("replaceState", win.location.hash); }  // an address typed by hand
    void go(parseRoute(win.location.hash), entry?.scroll ?? 0);
  };
  win.addEventListener("popstate", onPop);

  return {
    async start(moved = false) {
      const entry = entryOf(history.state);
      depth = entry?.depth ?? 0; from = entry?.from;
      if (moved) {
        shown = parseRoute(win.location.hash) ?? shown;
        started = true;
        return follow(store.get());
      }
      await go(parseRoute(win.location.hash), entry?.scroll ?? 0);
      if (!entry) write("replaceState", win.location.hash || hashOf(shown));
      started = true;
    },
    back(fallback) { if (depth > 0) history.back(); else fallback(); },
    replace(change) { replacing = true; try { change(); } finally { replacing = false; } },
    up(change) {
      silent = true;
      try { change(); } finally { silent = false; }
      shown = routeOf(store.get());
      if (depth > 0 && from === hashOf(shown)) history.back();
      else write("replaceState", hashOf(shown));
    },
    stop() { unsubscribe(); win.removeEventListener("popstate", onPop); },
  };
}

export interface OpenDeps {
  store: Store;
  /** The last search's results, kept while other trips are open. */
  results(): Run | null;
  getRun(id: string): Promise<Run>;
  openSaved(id: string): Promise<void>;
  openRun(run: Run, n: number): void;
  openFriendTrip(owner: string, tripId: string): Promise<void>;
  showExplore(page?: number): void | Promise<void>; showSearch(): void; showPlanner(): void; /** Those of `run`, else the last ones there are. */ showResults(run?: Run): void; showSaved(): Promise<void>; showStats(): void; showFriends(): Promise<void>;
  inBeta(): Promise<boolean>;
  /** Opens the hike under way from the phone's copy of its trip; false when there is none. */
  resumeHike(): Promise<boolean>;
  /** Asks for the open trip's park notices again: the asking stops when the trip is left. */
  refreshNotices(): void;
}

/** Shows the page an address names. A trip comes from this phone's saved copy first (it works offline), then from
 * what is already loaded, then from the server. */
export async function openRoute(r: Route, d: OpenDeps): Promise<void> {
  const { store } = d;
  if (r.page === "explore") return d.showExplore(r.n);
  if (r.page === "search") return d.showSearch();
  if (r.page === "plan") return d.showPlanner();
  if (r.page === "results") {
    const have = d.results(), { view } = store.get();
    if (!r.runId || have?.run_id === r.runId) return have ? d.showResults(r.runId ? have : undefined) : d.showExplore();
    let run: Run | null = null, error: string | null = null;
    try { run = await d.getRun(r.runId); } catch (e) { error = e instanceof ApiError && e.status === 404 ? "Those results aren't on the server any more." : (e as Error).message; }
    if (store.get().view !== view) return;  // they went somewhere else while it loaded
    if (run) store.set({ results: run });
    if (run || have) d.showResults(run ?? have ?? undefined); else void d.showExplore();
    if (error) store.set({ error });
    return;
  }
  if (r.page === "saved") return d.showSaved();
  if (r.page === "stats") return d.showStats();
  if (r.page === "hike") { 
    if (await d.resumeHike()) return;
    const { error } = store.get();
    d.showExplore();
    if (error) store.set({ error });  // why it didn't open
    return;
  }
  if (r.page === "friends" || r.page === "friend-trip") {
    if (!(await d.inBeta())) return d.showExplore();
    if (r.page === "friends") return d.showFriends();
    await d.openFriendTrip(r.owner, r.tripId);
    if (store.get().view !== "friend-trip") {
      const { error } = store.get();
      await d.showFriends();
      store.set({ error });
    }
    return;
  }
  const s = store.get(), id = `${r.runId}-${r.n}`, saved = s.saved.some((t) => t.id === id);
  if (s.run?.run_id === r.runId && s.selected === r.n && s.run.candidates[r.n - 1] && (s.savedId === id) === saved) {
    store.set({ view: r.page });
    if (!onTrip(s.view) && s.run.search.notices_pending) d.refreshNotices();
    return;
  }
  if (saved) await d.openSaved(id);
  else {
    let run = s.run?.run_id === r.runId ? s.run : d.results();
    if (run?.run_id !== r.runId) {
      try { run = await d.getRun(r.runId); } catch (e) {
        if (store.get().view === s.view) { d.showExplore(); store.set({ error: (e as Error).message }); }
        return;
      }
      if (store.get().view !== s.view) return;  // they went somewhere else while it loaded
    }
    if (!run!.candidates[r.n - 1]) { d.showExplore(); store.set({ error: "That trip isn't in these results any more." }); return; }
    d.openRun(run!, r.n);
  }
  if (r.page !== "trip" && store.get().view === "trip") store.set({ view: r.page });
}
