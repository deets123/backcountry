import { afterEach, describe, expect, it, vi } from "vitest";
import { acceptFriend, ApiError, cancelRequest, chat, copyFriendTrip, declineFriend, deleteMyTrip, friendGpxUrl, generate, getFriends,
  getFriendTrip, getFriendTrips, getMe, getMyTrips, getRegionNotices, getRegions, getRunNotices, gpxUrl, putMyTrip, requestFriend, setTripVisible,
  unfriend, getHikes } from "./api";

function respond(status: number, body: unknown, json = true) {
  return vi.fn(async () => new Response(json ? JSON.stringify(body) : String(body), {
    status, headers: { "content-type": json ? "application/json" : "text/plain" },
  }));
}

afterEach(() => vi.unstubAllGlobals());

describe("api client", () => {
  it("returns regions", async () => {
    vi.stubGlobal("fetch", respond(200, { regions: [{ id: "dolly_sods", name: "Dolly Sods" }] }));
    expect((await getRegions()).regions[0]?.id).toBe("dolly_sods");
  });

  it("turns {error, field} into ApiError with the field", async () => {
    vi.stubGlobal("fetch", respond(400, { error: "total must look like 18-26", field: "total" }));
    await expect(generate("dolly_sods", { trailhead: "x", total: "5-2" })).rejects.toMatchObject({
      message: "total must look like 18-26", status: 400, field: "total",
    });
  });

  it("explains an unreachable server", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    const err = (await getRegions().catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
    expect(err.message).toMatch(/server/i);
  });

  it("explains a non-JSON error body", async () => {
    vi.stubGlobal("fetch", respond(502, "Bad Gateway", false));
    const err = (await getRegions().catch((e: unknown) => e)) as ApiError;
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/502/);
  });

  it("builds download urls", () => {
    expect(gpxUrl("r1", 2)).toBe("/api/runs/r1/candidates/2.gpx");
    expect(gpxUrl("r1", 2, 3)).toBe("/api/runs/r1/candidates/2.gpx?day=3");
  });
});

describe("getRegions with a time limit", () => {
  it("gives up as unreachable when the server doesn't answer in time", async () => {
    vi.stubGlobal("fetch", vi.fn((_u: string, init?: RequestInit) => new Promise((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })));
    await expect(getRegions(20)).rejects.toMatchObject({ name: "Error", status: 0, message: expect.stringContaining("didn't answer within") });
  });
});

describe("chat", () => {
  it("posts the message with its run, candidate and history", async () => {
    const f = respond(200, { reply: "ok", kind: "explain", proposal: null, note: null, withheld: null, model: "fake" });
    vi.stubGlobal("fetch", f);
    const a = await chat({ run_id: "r1", candidate: 2, message: "hi", history: [{ role: "user", text: "a" }] });
    expect(a.reply).toBe("ok");
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/chat"); expect(JSON.parse(init.body as string)).toEqual({ run_id: "r1", candidate: 2, message: "hi", history: [{ role: "user", text: "a" }] });
  });
});

describe("a server that isn't ours", () => {
  it("a 2xx that isn't JSON (a captive portal) counts as unreachable", async () => {
    vi.stubGlobal("fetch", respond(200, "<html><body>Sign in to the lodge Wi-Fi</body></html>", false));
    const err = (await getRegions().catch((e: unknown) => e)) as ApiError;
    expect(err).toBeInstanceOf(ApiError);
    expect(err.status).toBe(0);
    expect(err.message).toMatch(/server/i);
  });
});

describe("park notices", () => {
  it("fetches a region's park notices and a run's re-matched notices from their endpoints", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ notices: [], pending: false, checked_at: null, configured: true, park: null, stale: false, error: null }),
        { status: 200, headers: { "content-type": "application/json" } });
    }));
    expect((await getRegionNotices("zion-abc")).configured).toBe(true);
    expect((await getRunNotices("r1", 2)).pending).toBe(false);
    expect(calls).toEqual(["/api/regions/zion-abc/notices", "/api/runs/r1/notices?candidate=2"]);
  });

  it("getMe returns who is signed in", async () => {
    vi.stubGlobal("fetch", respond(200, { beta: true, login: "a@x.com", name: "Ann" }));
    expect(await getMe()).toEqual({ beta: true, login: "a@x.com", name: "Ann" });
  });

  it("a refusal keeps the server's wording", async () => {
    vi.stubGlobal("fetch", respond(401, { error: "Open this app through Tailscale." }));
    const err = await getRegions().catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe("Open this app through Tailscale.");
    expect(err.status).toBe(401);
  });
});

describe("friends and my trips", () => {
  const calls = (f: ReturnType<typeof respond>) => f.mock.calls.map((c) => {
    const [url, init] = c as unknown as [string, RequestInit | undefined];
    return [url, init?.method ?? "GET", init?.body ? JSON.parse(init.body as string) : null];
  });

  it("sends friend requests and answers them as JSON", async () => {
    const f = respond(200, { ok: true });
    vi.stubGlobal("fetch", f);
    await requestFriend("a@x.com");
    await acceptFriend("a@x.com"); await declineFriend("a@x.com"); await cancelRequest("a@x.com"); await unfriend("a@x.com");
    expect(calls(f)).toEqual([
      ["/api/friends/requests", "POST", { login: "a@x.com" }],
      ["/api/friends/requests/a%40x.com/accept", "POST", {}],
      ["/api/friends/requests/a%40x.com/decline", "POST", {}],
      ["/api/friends/requests/a%40x.com", "DELETE", null],
      ["/api/friends/a%40x.com", "DELETE", null],
    ]);
  });

  it("records, hides and deletes my trips", async () => {
    const f = respond(200, { ok: true });
    vi.stubGlobal("fetch", f);
    await putMyTrip("r-1", { name: "Loop" }); await setTripVisible("r-1", false); await deleteMyTrip("r-1"); await getMyTrips();
    expect(calls(f)).toEqual([
      ["/api/trips/r-1", "PUT", { name: "Loop" }],
      ["/api/trips/r-1", "PATCH", { visible: false }],
      ["/api/trips/r-1", "DELETE", null],
      ["/api/trips", "GET", null],
    ]);
  });

  it("reads and copies a friend's trip", async () => {
    const f = respond(200, { run_id: "new" });
    vi.stubGlobal("fetch", f);
    await getFriends(); await getFriendTrips(); await getFriendTrip("a@x.com", "r-1");
    expect(await copyFriendTrip("a@x.com", "r-1")).toEqual({ run_id: "new" });
    expect(calls(f)).toEqual([
      ["/api/friends", "GET", null],
      ["/api/friends/trips", "GET", null],
      ["/api/friends/trips/a%40x.com/r-1", "GET", null],
      ["/api/friends/trips/a%40x.com/r-1/copy", "POST", {}],
    ]);
    expect(friendGpxUrl("a@x.com", "r-1", 2)).toBe("/api/friends/trips/a%40x.com/r-1.gpx?day=2");
    expect(friendGpxUrl("a@x.com", "r-1")).toBe("/api/friends/trips/a%40x.com/r-1.gpx");
  });
});

describe("the area feed", () => {
  it("starts one, asks for a page and opens a trip, at the contract's addresses", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { calls.push([url, init]); return new Response("{}"); }));
    const { getFeedPage, openFeedTrip, startFeed } = await import("./api"), { DEFAULT_FILTERS, toFeedRequest } = await import("./filters");
    const req = toFeedRequest(DEFAULT_FILTERS, null)!;
    await startFeed("dolly_sods", req); await getFeedPage("abc", 2); await openFeedTrip("abc", "t1");
    expect(calls.map(([u, i]) => `${i?.method ?? "GET"} ${u}`)).toEqual(["POST /api/regions/dolly_sods/feeds", "GET /api/feeds/abc?page=2", "POST /api/feeds/abc/trips/t1/open"]);
    expect(JSON.parse(String(calls[0]![1]!.body))).toEqual(req);
    vi.unstubAllGlobals();
  });
});

it("every request that changes something says it's JSON: the beta server refuses the rest as not from this app", async () => {
  const api = await import("./api"), sent: [string, RequestInit][] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => { sent.push([url, init]); return new Response("{}"); }));
  const b = {} as never;
  await Promise.all([api.openArea(b), api.updateTrip("r", 1), api.generate("a", b), api.startPlan("a", b), api.chat(b), api.difficulty(b), api.requestFriend("x"), api.acceptFriend("x"), api.declineFriend("x"), api.putMyTrip("t", b), api.setTripVisible("t", true),
    api.copyFriendTrip("x", "t"), api.startFeed("a", b), api.openFeedTrip("f", "t"), api.putHike("h", b)]);
  expect(sent).toHaveLength(15); for (const [url, i] of sent) { expect(i.method, url).toMatch(/POST|PUT|PATCH/); expect(new Headers(i.headers).get("content-type"), url).toBe("application/json"); }
});

describe("the hike log", () => {
  it("is asked for, and the server's words say why it can't be read", async () => {
    const fetch = respond(200, { hikes: [], totals: { hikes: 0 } }); vi.stubGlobal("fetch", fetch); const { signal } = new AbortController();
    expect((await getHikes(signal)).hikes).toEqual([]); expect(fetch).toHaveBeenCalledWith("/api/hikes", { signal });
    vi.stubGlobal("fetch", respond(503, { error: "Your hike log can't be read right now." })); await expect(getHikes()).rejects.toMatchObject({ status: 503, message: "Your hike log can't be read right now." });
  });
});
