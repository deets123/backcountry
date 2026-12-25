import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { hikeStore, sentNote, type HikeRecord } from "./hike";
import { lastLogin, removeHike, syncHikes, type HikeSync } from "./hikesync";
import { storedDeletes } from "./friends";
import type { LoggedHike } from "./types";

const rec = (id: string): HikeRecord => ({ hike_id: id, tripId: "r1-1", sent: false, by: "me@x.com", body: { run_id: "r1", candidate: 1, started_on: "2026-10-09", finished_on: "2026-10-11", walked_m: null, day_ends_m: null } });
let who: string | null | undefined;
let d: HikeSync & { put: ReturnType<typeof vi.fn>; del: ReturnType<typeof vi.fn> };
beforeEach(() => { who = "me@x.com"; localStorage.clear(); d = { hikes: hikeStore(localStorage), login: () => who, deletes: (l) => storedDeletes(localStorage, `t:${l}`), put: vi.fn(async () => ({}) as LoggedHike), del: vi.fn(async () => ({})) }; });
const offline = () => { throw new ApiError("no", 0); };

describe("sending hikes", () => {
  it("sends each once, oldest first, and says how many", async () => {
    d.hikes.add(rec("a")); d.hikes.add(rec("b"));
    expect(await syncHikes(d)).toBe(2); expect(d.put.mock.calls).toEqual([["a", rec("a").body], ["b", rec("b").body]]);
    expect(await syncHikes(d)).toBe(0); expect(d.put).toHaveBeenCalledTimes(2); expect(d.hikes.records().map((r) => r.sent)).toEqual([true, true]); expect(Date.now() - Date.parse(d.hikes.records()[0]!.sentAt!)).toBeLessThan(5000);
  });
  it("tries again after no signal or a server error, with the same id", async () => {
    d.hikes.add(rec("a")); d.put.mockImplementationOnce(offline).mockImplementationOnce(() => { throw new ApiError("oops", 500); });
    await syncHikes(d); await syncHikes(d); expect(d.hikes.records()[0]!.sent).toBe(false);
    expect(await syncHikes(d)).toBe(1); expect(d.put.mock.calls.map((c) => c[0])).toEqual(["a", "a", "a"]);
  });
  it.each([400, 404])("stops when the server refuses it (%s), and keeps it here", async (status) => {
    d.hikes.add(rec("a")); d.hikes.add(rec("b")); d.put.mockImplementationOnce(() => { throw new ApiError("no run", status); });
    expect(await syncHikes(d)).toBe(1); await syncHikes(d); expect(d.put).toHaveBeenCalledTimes(2);
    expect(d.hikes.records().find((r) => r.hike_id === "a")!.sent).toBe("refused");
  });
  it("a hike removed while it was being sent doesn't stay on the server or come back", async () => {
    d.hikes.add(rec("a")); d.put.mockImplementationOnce(async () => { d.hikes.remove("a"); });
    await syncHikes(d); expect(d.hikes.records()).toEqual([]); expect(d.del).toHaveBeenCalledWith("a");
  });
  it("one removed while it was being sent is removed there after the upload ends, even when its answer is lost", async () => {
    const server = new Set<string>(); let lose!: () => void;
    d.del.mockImplementation(async (id: string) => { if (!server.delete(id)) throw new ApiError("no such hike", 404); });
    d.put.mockImplementationOnce((id: string) => new Promise((_, no) => { lose = () => { server.add(id); no(new ApiError("no", 0)); }; }));
    d.hikes.add(rec("a")); const sync = syncHikes(d);
    await removeHike("a", d); expect(d.del).not.toHaveBeenCalled(); expect(d.deletes("me@x.com").list()).toEqual(["a"]);
    lose(); await sync; expect([...server]).toEqual([]); expect(d.deletes("me@x.com").list()).toEqual([]);
  });
  it("one removed in another tab while its upload's answer was lost is removed there too", async () => {
    d.hikes.add(rec("a")); d.put.mockImplementationOnce(async () => { d.hikes.remove("a"); offline(); });
    await syncHikes(d); expect(d.del).toHaveBeenCalledWith("a");
  });
});

describe("what the server answers", () => {
  it("is passed on, once the record says it's sent, with whose it is", async () => {
    const got: unknown[] = []; d.put.mockImplementation(async (id: string) => ({ hike_id: id })); d.took = (h, login) => { got.push([h.hike_id, login, d.hikes.records().find((r) => r.hike_id === h.hike_id)!.sent]); };
    d.hikes.add(rec("a")); d.hikes.add(rec("b")); await syncHikes(d); expect(got).toEqual([["a", "me@x.com", true], ["b", "me@x.com", true]]);
  });
  it("isn't for a hike removed meanwhile", async () => {
    let got = 0; d.took = () => { got++; }; d.hikes.add(rec("a")); d.put.mockImplementationOnce(async () => { d.hikes.remove("a"); return { hike_id: "a" }; }); await syncHikes(d); expect(got).toBe(0);
  });
});

describe("a hike changed while it was being sent", () => {
  const later = (r: HikeRecord): HikeRecord => ({ ...r, body: { ...r.body, finished_on: "2026-10-12" } });
  it("is sent again: what the server took was the older one", async () => {
    d.hikes.add(rec("a")); d.put.mockImplementationOnce(async () => { d.hikes.add(later(rec("a"))); return {} as LoggedHike; });
    await syncHikes(d); expect(d.hikes.records()[0]!.sent).toBe(false); await syncHikes(d); expect(d.put.mock.calls[1]).toEqual(["a", later(rec("a")).body]); expect(d.hikes.records()[0]!.sent).toBe(true);
  });
  it("isn't refused for what the older one said", async () => {
    d.hikes.add(rec("a")); d.put.mockImplementationOnce(async () => { d.hikes.add(later(rec("a"))); throw new ApiError("bad date", 400); }); await syncHikes(d); expect(d.hikes.records()[0]!.sent).toBe(false);
  });
});

describe("removing one", () => {
  it("another device recorded, with no signal: it waits for the person whose it is", async () => {
    who = undefined; await removeHike("far", d, "me@x.com"); expect(d.deletes("me@x.com").list()).toEqual(["far"]); expect(d.deletes(null).list()).toEqual([]);
  });
  it("tells the server, now or when it can", async () => {
    d.hikes.add({ ...rec("a"), sent: true }); d.del.mockImplementationOnce(offline);
    await removeHike("a", d); expect(d.hikes.records()).toEqual([]); expect(d.deletes("me@x.com").list()).toEqual(["a"]);
    await syncHikes(d); expect(d.del).toHaveBeenCalledTimes(2); expect(d.deletes("me@x.com").list()).toEqual([]);
  });
  it("is remembered while the server is being told, so closing the app then can't lose it", async () => {
    let answer!: () => void; d.del.mockImplementationOnce(() => new Promise<void>((r) => { answer = r; }));
    d.hikes.add({ ...rec("a"), sent: true }); const removing = removeHike("a", d);
    expect(d.deletes("me@x.com").list()).toEqual(["a"]); answer(); await removing; expect(d.deletes("me@x.com").list()).toEqual([]);
  });
  it("a list the server read before it was removed is out of date the moment nothing else keeps the hike out of it", async () => {
    const order: string[] = []; d.changed = () => { order.push(`changed, still waiting: ${d.deletes("me@x.com").list()}`); };
    d.hikes.add({ ...rec("a"), sent: true }); await removeHike("a", d); expect(order).toEqual(["changed, still waiting: a"]); expect(d.deletes("me@x.com").list()).toEqual([]);
  });
  it("one the server never had counts as removed", async () => {
    d.hikes.add(rec("a")); d.del.mockImplementationOnce(() => { throw new ApiError("no such hike", 404); });
    await removeHike("a", d); expect(d.deletes("me@x.com").list()).toEqual([]);
  });
});

describe("whose hike it is", () => {
  it("nobody else signed in on this phone sends, loses or removes it", async () => {
    d.hikes.add(rec("a")); who = "kim@x.com";
    expect(await syncHikes(d)).toBe(0); expect(d.put).not.toHaveBeenCalled(); expect(d.hikes.records()[0]!.sent).toBe(false);
    await removeHike("a", d); expect(d.del).not.toHaveBeenCalled(); expect(d.deletes("me@x.com").list()).toEqual(["a"]);
    who = "me@x.com"; await syncHikes(d); expect(d.del).toHaveBeenCalledWith("a");
  });
  it("one recorded before anyone was known is the first person's to sign in, and stays theirs", async () => {
    const { by: _, ...unknown } = rec("a"); d.hikes.add(unknown); d.put.mockImplementationOnce(offline); await syncHikes(d);
    expect(d.hikes.records()[0]).toMatchObject({ by: "me@x.com", sent: false });
    who = "kim@x.com"; expect(await syncHikes(d)).toBe(0); who = "me@x.com"; expect(await syncHikes(d)).toBe(1);
  });
  it("tells nobody known yet from beta mode off", () => {
    const last = lastLogin(localStorage);
    expect(last.get()).toBeUndefined(); last.set("me@x.com"); expect(last.get()).toBe("me@x.com"); last.set(null); expect(last.get()).toBeNull();
  });
  it("knows a phone more than one person has signed in on", () => {
    const last = lastLogin(localStorage); last.set("me@x.com"); last.set("me@x.com"); expect(last.shared()).toBe(false); last.set("kim@x.com"); expect(last.shared()).toBe(true); expect(lastLogin(localStorage).shared()).toBe(true);
  });
  it("waits until it's known who is signed in", async () => { d.hikes.add(rec("a")); who = undefined; expect(await syncHikes(d)).toBe(0); expect(d.put).not.toHaveBeenCalled(); });
  it("keeps the server's own reason for refusing one", async () => {
    d.hikes.add(rec("a")); d.put.mockImplementationOnce(() => { throw new ApiError("At most 1,000 hikes.", 400); }); await syncHikes(d);
    expect(sentNote(d.hikes.records()[0]!)).toBe("Kept on this phone only: At most 1,000 hikes.");
    d.hikes.add(rec("b")); d.put.mockImplementationOnce(() => { throw new ApiError("No run", 404); }); await syncHikes(d);
    expect(sentNote(d.hikes.records()[0]!)).toBe("Kept on this phone only: the server no longer has this trip.");
  });
  it("follows its trip to an updated copy, keeping what the server is told", () => {
    d.hikes.add(rec("a")); d.hikes.move("r1-1", "r2-1"); expect(d.hikes.records()[0]).toMatchObject({ tripId: "r2-1", body: { run_id: "r1" } });
  });
});
