import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { createFeed, LOST, UNREACHABLE, type Feed, type FeedDeps } from "./feed";
import { DEFAULT_FILTERS, toFeedRequest } from "./filters";
import { feedPage, feedTrip, trips } from "./fixtures/feed";
import type { Run } from "./types";

const req = toFeedRequest(DEFAULT_FILTERS, null)!, day = toFeedRequest({ ...DEFAULT_FILTERS, kind: "day_hike" }, null)!;
const gone = () => { throw new ApiError("No such feed (it may have expired).", 404); }, dead = () => { throw new ApiError("Can't reach it", 0); };
const later = <T,>() => { let done!: (v: T) => void, fail!: (e: unknown) => void; const p = new Promise<T>((a, b) => { done = a; fail = b; }); return { p, done, fail }; };
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

/** `tick()` lets the wait under way end; without it nothing asks again. */
function setup() {
  let feed: Feed | null = null; const waits: { ms: number; go: () => void }[] = [];
  const d = { startFeed: vi.fn(async () => feedPage()), getPage: vi.fn(async (_: string, page: number) => feedPage({ page })), openTrip: vi.fn(async () => ({ run_id: "r1" }) as Run),
    get: () => feed, set: (f: Feed | null) => { feed = f; }, storage: localStorage, wait: (ms: number) => new Promise<void>((go) => { waits.push({ ms, go }); }) };
  const tick = async () => { await settle(); const w = waits.splice(0); w.forEach((x) => x.go()); await settle(); return w.map((x) => x.ms); };
  return { d, tick, waits, f: () => feed!, feed: createFeed(d as unknown as FeedDeps) };
}
let t: ReturnType<typeof setup>;
beforeEach(() => { localStorage.clear(); t = setup(); });
const ids = (n = 1) => t.f().pages[n]!.trips.map((x) => x.trip_id);

describe("starting", () => {
  it("is starting until the server answers, then live with page 1", async () => {
    const first = later<ReturnType<typeof feedPage>>(); t.d.startFeed.mockReturnValueOnce(first.p); const done = t.feed.start("dolly_sods", "Dolly Sods", req);
    expect(t.f()).toMatchObject({ phase: "starting", id: null, regionName: "Dolly Sods", page: 1, pages: {} });
    first.done(feedPage({ trips: trips(2) })); await done; expect(t.f().phase).toBe("live"); expect(ids()).toEqual(["t1", "t2"]);
  });
  it("the newest search wins, however late the older one answers", async () => {
    const slow = later<ReturnType<typeof feedPage>>(); t.d.startFeed.mockReturnValueOnce(slow.p).mockResolvedValueOnce(feedPage({ feed_id: "new", trips: trips(1) }));
    const one = t.feed.start("dolly_sods", "D", req); await t.feed.start("zion", "Zion", day); slow.done(feedPage({ feed_id: "old", trips: trips(5) })); await one;
    expect(t.f()).toMatchObject({ id: "new", region: "zion" }); expect(ids()).toEqual(["t1"]);
  });
  it("no answer is tried twice more; then it says why", async () => {
    t.d.startFeed.mockImplementation(dead); const done = t.feed.start("d", "D", req); await t.tick(); expect(t.f().phase).toBe("starting"); await t.tick(); await done;
    expect(t.d.startFeed).toHaveBeenCalledTimes(3); expect(t.f()).toMatchObject({ phase: "failed", problem: "Can't reach it" });
  });
  it("a refusal is said at once, in the server's words", async () => {
    t.d.startFeed.mockImplementation(() => { throw new ApiError("No trail matches", 400, "avoid"); }); await t.feed.start("d", "D", req);
    expect(t.d.startFeed).toHaveBeenCalledTimes(1); expect(t.f()).toMatchObject({ phase: "failed", problem: "No trail matches" });
  });
});

describe("asking for news", () => {
  it("every 2 s while watched and searching, adding trips below and taking newer names", async () => {
    t.d.startFeed.mockResolvedValueOnce(feedPage({ trips: trips(2) })); await t.feed.start("d", "D", req); await t.tick(); expect(t.d.getPage).not.toHaveBeenCalled();  // not on screen
    t.d.getPage.mockResolvedValueOnce(feedPage({ trips: [feedTrip("t2", { name: "Trail t2 loop, 19 mi" }), feedTrip("t1"), feedTrip("t3")] }));
    t.feed.watch(true); expect(await t.tick()).toEqual([2000]); expect(ids()).toEqual(["t1", "t2", "t3"]); expect(t.f().pages[1]!.trips[1]!.name).toBe("Trail t2 loop, 19 mi");
  });
  it("stops when the page is ready, and when nobody is looking", async () => {
    t.d.getPage.mockResolvedValueOnce(feedPage({ status: "paused", trips: trips(10), pages_ready: 2, more: "yes" })); await t.feed.start("d", "D", req); t.feed.watch(true);
    await t.tick(); await t.tick(); await t.tick(); expect(t.d.getPage).toHaveBeenCalledTimes(1);
    const u = setup(); await u.feed.start("d", "D", req); u.feed.watch(true); await settle(); u.feed.watch(false); await u.tick(); await u.tick(); expect(u.d.getPage).not.toHaveBeenCalled();
    u.feed.watch(true); u.feed.watch(true); await u.tick(); expect(u.d.getPage).toHaveBeenCalledTimes(1);  // one asker, however often it's turned on
  });
  it("without a signal the trips stay, it says so, and carries on when it can", async () => {
    t.d.startFeed.mockResolvedValueOnce(feedPage({ trips: trips(3) })); await t.feed.start("d", "D", req); t.d.getPage.mockImplementationOnce(dead as never); t.feed.watch(true); await t.tick();
    expect(t.f()).toMatchObject({ phase: "live", problem: UNREACHABLE }); expect(ids()).toHaveLength(3);
    t.d.getPage.mockResolvedValueOnce(feedPage({ trips: trips(4) })); expect(await t.tick()).toEqual([5000]); expect(t.f().problem).toBeNull(); expect(ids()).toHaveLength(4);
  });
  it("two phones that end each other's list ask once more each, and stop there", async () => {
    await t.feed.start("d", "D", req); t.d.getPage.mockImplementation(gone as never); t.feed.watch(true); for (let i = 0; i < 5; i++) await t.tick();
    expect(t.d.getPage).toHaveBeenCalledTimes(1); expect(t.d.startFeed).toHaveBeenCalledTimes(1); expect(t.f()).toMatchObject({ phase: "lost", problem: LOST });
  });
  it("a search that failed on the server stops, says why, keeps its trips, and can be started again", async () => {
    t.d.startFeed.mockResolvedValueOnce(feedPage({ trips: trips(2) })); await t.feed.start("d", "D", req); t.d.getPage.mockResolvedValueOnce(feedPage({ status: "failed", more: "no", message: "Couldn't search this area. Try again.", trips: trips(2) })); t.feed.watch(true); await t.tick(); await t.tick();
    expect(t.f()).toMatchObject({ phase: "failed", problem: "Couldn't search this area. Try again." }); expect(ids()).toHaveLength(2); expect(t.d.getPage).toHaveBeenCalledTimes(1);
  });
  it("an answer for a search they have since changed is dropped", async () => {
    await t.feed.start("d", "D", req); const slow = later<ReturnType<typeof feedPage>>(); t.d.getPage.mockReturnValueOnce(slow.p); t.feed.watch(true); await t.tick();
    t.d.startFeed.mockResolvedValueOnce(feedPage({ feed_id: "n2" })); await t.feed.start("z", "Z", day); slow.fail(new ApiError("gone", 404)); await settle(); expect(t.f()).toMatchObject({ id: "n2", phase: "live" });
  });
});

describe("a start that had to be asked for again", () => {
  it("may lose its list to its own first request, once: then it starts again by itself, and never a second time", async () => {
    t.d.startFeed.mockImplementationOnce(dead); const done = t.feed.start("d", "D", req); await t.tick(); await done; expect(t.d.startFeed).toHaveBeenCalledTimes(2); t.d.getPage.mockImplementation(gone as never);
    t.feed.watch(true); await t.tick(); expect(t.d.startFeed).toHaveBeenCalledTimes(3); expect(t.f().phase).toBe("live"); await t.tick(); await t.tick(); await t.tick(); expect(t.d.startFeed).toHaveBeenCalledTimes(3); expect(t.f().phase).toBe("lost");
  });
});

describe("a start that overtakes another", () => {
  it("may lose its list to the one it overtook, once, even when the app was closed in between", async () => {
    const slow = later<ReturnType<typeof feedPage>>(); t.d.startFeed.mockReturnValueOnce(slow.p); void t.feed.start("big", "Big", req); await settle(); await t.feed.start("d", "D", day); t.d.getPage.mockImplementationOnce(gone as never);
    t.feed.watch(true); await t.tick(); expect(t.d.startFeed).toHaveBeenCalledTimes(3); expect(t.f()).toMatchObject({ phase: "live", region: "d" }); t.d.getPage.mockImplementation(gone as never); await t.tick(); await t.tick(); expect(t.d.startFeed).toHaveBeenCalledTimes(3); expect(t.f().phase).toBe("lost");
    localStorage.clear(); t = setup(); t.d.startFeed.mockReturnValueOnce(slow.p); void t.feed.start("big", "Big", req); await settle(); t = setup();  // closed before the answer, and opened again
    await t.feed.resume("big", "Big", req); t.d.getPage.mockImplementationOnce(gone as never); t.feed.watch(true); await t.tick(); expect(t.d.startFeed).toHaveBeenCalledTimes(2); expect(t.f().phase).toBe("live");
  });
});

describe("pages", () => {
  it("a page already read is shown without asking again", async () => {
    t.d.startFeed.mockResolvedValueOnce(feedPage({ status: "paused", trips: trips(10), more: "yes" })); await t.feed.start("d", "D", req); await t.feed.show(2); expect(t.d.getPage).toHaveBeenCalledTimes(1); await t.feed.show(1); expect(t.d.getPage).toHaveBeenCalledTimes(1); expect(t.f().page).toBe(1);
  });
  it("another page is asked for at once, and the ones read stay", async () => {
    t.d.startFeed.mockResolvedValueOnce(feedPage({ status: "paused", trips: trips(10), more: "yes" })); await t.feed.start("d", "D", req); t.feed.watch(true);
    t.d.getPage.mockResolvedValueOnce(feedPage({ page: 2, trips: trips(1, 11) })); await t.feed.show(2); expect(t.d.getPage).toHaveBeenCalledWith(expect.any(String), 2); expect(t.f().page).toBe(2); expect(ids(1)).toHaveLength(10); expect(ids(2)).toEqual(["t11"]);
    await t.tick(); expect(t.d.getPage).toHaveBeenCalledTimes(2);  // still searching: page 2 fills up
  });
  it("a page asked of a list that has ended starts the search again, from page 1", async () => {
    await t.feed.start("d", "D", req); t.d.getPage.mockImplementationOnce(gone as never); t.d.startFeed.mockResolvedValueOnce(feedPage({ feed_id: "n2", trips: trips(1) })); await t.feed.show(2);
    expect(t.d.startFeed).toHaveBeenLastCalledWith("d", req, expect.anything()); expect(t.f()).toMatchObject({ id: "n2", page: 1, phase: "live" });
  });
  it("a page already read can still be read after the list has ended", async () => {
    t.d.startFeed.mockResolvedValueOnce(feedPage({ trips: trips(2) })); await t.feed.start("d", "D", req); await t.feed.show(2); t.d.getPage.mockImplementationOnce(gone as never); t.feed.watch(true); await t.tick(); expect(t.f().phase).toBe("lost");
    await t.feed.show(1); expect(ids()).toHaveLength(2); expect(t.f().phase).toBe("lost"); expect(t.d.startFeed).toHaveBeenCalledTimes(1);
  });
});

describe("after a reload", () => {
  const stored = async () => { t.d.startFeed.mockResolvedValueOnce(feedPage({ trips: trips(1) })); await t.feed.start("d", "D", req); await t.feed.show(2); await t.feed.open("t1"); t = setup(); };
  it("picks up the same list at the same page with one request, knowing what was opened", async () => {
    await stored(); t.d.getPage.mockResolvedValueOnce(feedPage({ page: 2, trips: trips(1, 11) })); await t.feed.resume("d", "D", req);
    expect(t.d.startFeed).not.toHaveBeenCalled(); expect(t.d.getPage).toHaveBeenCalledTimes(1); expect(t.f()).toMatchObject({ page: 2, phase: "live", opened: { t1: "r1" } });
  });
  it.each([["the search has changed", () => {}, day, "d"], ["the area has", () => {}, req, "zion"], ["the list has ended", () => t.d.getPage.mockImplementationOnce(gone as never), req, "d"],
    ["what's stored is damaged", () => localStorage.setItem("backcountry.feed", '{"id":7,"key":'), req, "d"]])("starts again when %s", async (_, arrange, r, region) => {
    await stored(); arrange(); await t.feed.resume(region, "D", r); expect(t.d.startFeed).toHaveBeenCalledTimes(1); expect(t.f()).toMatchObject({ page: 1, phase: "live", opened: {} });
  });
  it("opens at the page the address asks for, still with one request", async () => {
    await stored(); await t.feed.resume("d", "D", req, 1); expect(t.d.getPage.mock.calls).toEqual([[expect.any(String), 1]]); expect(t.f().page).toBe(1);
  });
  it("with no signal it keeps trying, rather than starting another", async () => {
    await stored(); t.d.getPage.mockImplementationOnce(dead as never); t.feed.watch(true); await t.feed.resume("d", "D", req); expect(t.f()).toMatchObject({ phase: "live", problem: UNREACHABLE }); await t.tick(); expect(t.f().problem).toBeNull(); expect(t.d.startFeed).not.toHaveBeenCalled();
  });
});

describe("opening a trip", () => {
  it("two taps open one plan", async () => {
    await t.feed.start("d", "D", req); const run = later<Run>(); t.d.openTrip.mockReturnValueOnce(run.p); const a = t.feed.open("t1"), b = t.feed.open("t1"); run.done({ run_id: "r9" } as Run);
    expect((await a).run_id).toBe("r9"); expect(await b).toBe(await a); expect(t.d.openTrip).toHaveBeenCalledTimes(1); expect(t.f().opened).toEqual({ t1: "r9" });
  });
  it("from a list that has ended says so, and leaves the list to be read", async () => {
    t.d.startFeed.mockResolvedValueOnce(feedPage({ trips: trips(2) })); await t.feed.start("d", "D", req); t.d.openTrip.mockImplementationOnce(gone as never); await expect(t.feed.open("t1")).rejects.toThrow(LOST); expect(t.f().phase).toBe("lost"); expect(ids()).toHaveLength(2);
  });
});
