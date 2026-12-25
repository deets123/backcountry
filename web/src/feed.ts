// The one open feed: started, asked for news while someone is looking at it, and picked up again after a reload.
// The server keeps one feed for each person, so a search on another phone ends this one. Only something the user does
// starts a search again: two phones that restarted by themselves would end each other's for ever.
import { ApiError } from "./api";
import { filtersKey } from "./filters";
import type { FeedPage, FeedRequest, Run } from "./types";

export interface Feed {
  id: string | null; key: string; region: string; regionName: string; page: number; pages: Record<number, FeedPage>;
  /** "lost": the server no longer has it. What was found can still be read. */
  phase: "starting" | "live" | "lost" | "failed"; problem: string | null;
  /** Trips opened or saved from it: trip id to the id of the plan the server made. */
  opened: Record<string, string>;
}

export interface FeedDeps {
  startFeed(region: string, req: FeedRequest, signal?: AbortSignal): Promise<FeedPage>; getPage(id: string, page: number): Promise<FeedPage>;
  openTrip(id: string, tripId: string): Promise<Run>; get(): Feed | null; set(f: Feed): void; storage: Storage; wait(ms: number): Promise<void>;
}

export const LOST = "This list has ended. It was open too long, the server restarted, or you searched on another device.";
export const UNREACHABLE = "Can't reach the server. Trying again.";
const STORED = "backcountry.feed", STARTING = "backcountry.feed.starting", ASK_MS = 2000, TROUBLE_MS = 5000, START_TRIES = 3;

const status = (e: unknown) => (e instanceof ApiError ? e.status : -1);
const words = (e: unknown) => (e as Error).message;

/** Trips are only ever added below; one already listed takes the server's newer words for it (its name can change). */
function merge(old: FeedPage | undefined, now: FeedPage): FeedPage {
  const kept = old?.trips ?? [], byId = new Map(now.trips.map((t) => [t.trip_id, t])), had = new Set(kept.map((t) => t.trip_id));
  return { ...now, trips: [...kept.map((t) => byId.get(t.trip_id) ?? t), ...now.trips.filter((t) => !had.has(t.trip_id))] };
}

export function createFeed(d: FeedDeps) {
  let turn = 0;  // the latest search: an older one's answers change nothing
  let request: FeedRequest | null = null, watching = false, asking = false, ending: AbortController | null = null;
  const opening = new Map<string, Promise<Run>>();
  // A start nobody waits for any more (the phone gave up on it, they searched for something else, or closed the app) is still
  // answered by the server, and its list then replaces the one asked for since. So after a start that overtook another, one
  // lost list is started again without a tap. Only one: see the top of this file.
  let doubled = false;

  const patch = (p: Partial<Feed>) => {
    const f = d.get();
    if (!f) return;
    const now = { ...f, ...p };
    d.set(now);
    if (now.id) try { d.storage.setItem(STORED, JSON.stringify({ id: now.id, key: now.key, page: now.page, opened: now.opened })); } catch { /* storage may be unavailable */ }
  };
  const stored = (): Pick<Feed, "id" | "key" | "page" | "opened"> | null => {
    try {
      const x = JSON.parse(d.storage.getItem(STORED) ?? "null");
      return x && typeof x.id === "string" && typeof x.key === "string" && Number.isInteger(x.page) && x.page > 0 && x.opened && typeof x.opened === "object" ? x : null;
    } catch { return null; }
  };
  /** Whether a start is still unanswered: kept on the phone, so closing the app doesn't forget it. */
  const mark = (on: boolean) => { try { if (on) d.storage.setItem(STARTING, "1"); else d.storage.removeItem(STARTING); } catch { /* storage may be unavailable */ } };
  const under = () => { try { return d.storage.getItem(STARTING) !== null; } catch { return false; } };
  const take = (page: number, p: FeedPage) => patch({ phase: p.status === "failed" ? "failed" : "live", problem: p.status === "failed" ? p.message ?? "The search stopped." : null, pages: { ...d.get()!.pages, [page]: merge(d.get()!.pages[page], p) } });

  async function start(region: string, regionName: string, req: FeedRequest, again = false): Promise<void> {
    const mine = ++turn, overtook = under();
    mark(true);
    ending?.abort(); ending = new AbortController(); request = req;
    d.set({ id: null, key: filtersKey(region, req), region, regionName, page: 1, pages: {}, phase: "starting", problem: null, opened: {} });
    for (let tries = 1; ; tries++) {
      try {
        const p = await d.startFeed(region, req, ending.signal);
        if (mine !== turn) return;
        mark(false);
        doubled = (tries > 1 || overtook) && !again;
        patch({ id: p.feed_id, regionName: p.region_name || regionName });
        take(1, p);
        void loop();
        return;
      } catch (e) {
        if (mine !== turn) return;
        // no answer at all: a big area can take longer to load than a phone will wait for one request
        if (status(e) !== 0 || tries >= START_TRIES) { if (status(e) !== 0) mark(false); return patch({ phase: "failed", problem: words(e) }); }
        await d.wait(ASK_MS);
        if (mine !== turn) return;
      }
    }
  }

  /** `tapped`: the user asked for this, so a list that has ended is searched for again. */
  async function ask(tapped: boolean): Promise<void> {
    const f = d.get(), mine = turn;
    if (!f?.id) return;
    const page = f.page;
    try {
      const p = await d.getPage(f.id, page);
      if (mine === turn) take(page, p);
    } catch (e) {
      if (mine !== turn) return;
      if (status(e) === 404) { if ((tapped || doubled) && request) await start(f.region, f.regionName, request, !tapped); else patch({ phase: "lost", problem: LOST }); }
      else patch({ problem: status(e) === 0 ? UNREACHABLE : words(e) });
    }
  }

  const wanted = () => { const f = d.get(), p = f?.pages[f.page]; return watching && f?.phase === "live" && (!p || p.status === "searching" || f.problem !== null); };
  async function loop(): Promise<void> {
    if (asking) return;
    asking = true;
    try {
      while (wanted()) {
        await d.wait(d.get()!.problem ? TROUBLE_MS : ASK_MS);
        if (wanted()) await ask(false);
      }
    } finally { asking = false; }
  }

  return {
    start,
    /** Picks up the list this phone had open, when it's for the same search; else starts one. */
    async resume(region: string, regionName: string, req: FeedRequest, page?: number): Promise<void> {
      const was = stored(), key = filtersKey(region, req);
      if (!was || was.key !== key) return start(region, regionName, req);
      turn++; request = req; doubled = false;
      d.set({ id: was.id, key, region, regionName, page: page ?? was.page, pages: {}, phase: "live", problem: null, opened: was.opened });
      await ask(true);
      void loop();
    },
    async show(page: number): Promise<void> {
      const f = d.get();
      if (!f) return;
      const read = f.pages[page] !== undefined;
      patch({ page });
      if (read) return void loop();  // it goes on filling if it was, and stays readable after its list has ended
      await ask(true);
      void loop();
    },
    /** On while the list is on screen. */
    watch(on: boolean): void { watching = on; if (on) void loop(); },
    /** The trip as a plan of the user's own. Asked twice, it's the same one. */
    open(tripId: string): Promise<Run> {
      const f = d.get(), under = opening.get(tripId), mine = turn;
      if (under) return under;
      if (!f?.id) return Promise.reject(new Error(LOST));
      const id = f.id, run = (async () => d.openTrip(id, tripId))().then((r) => { if (mine === turn) patch({ opened: { ...d.get()!.opened, [tripId]: r.run_id } }); return r; },
        (e) => { if (status(e) !== 404) throw e; if (mine === turn) patch({ phase: "lost", problem: LOST }); throw new Error(LOST); }).finally(() => opening.delete(tripId));
      opening.set(tripId, run);
      return run;
    },
  };
}
export type FeedControl = ReturnType<typeof createFeed>;
