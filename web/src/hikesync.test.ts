import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { hikeStore, type HikeRecord } from "./hike";
import { removeHike, syncHikes, type HikeSync } from "./hikesync";
import { storedDeletes } from "./friends";

const rec = (id: string): HikeRecord => ({ hike_id: id, tripId: "r1-1", sent: false, body: { run_id: "r1", candidate: 1, started_on: "2026-10-09", finished_on: "2026-10-11", walked_m: null, day_ends_m: null } });
let d: HikeSync & { put: ReturnType<typeof vi.fn>; del: ReturnType<typeof vi.fn> };
beforeEach(() => { localStorage.clear(); d = { hikes: hikeStore(localStorage), deletes: storedDeletes(localStorage, "t"), put: vi.fn(async () => ({})), del: vi.fn(async () => ({})) }; });
const offline = () => { throw new ApiError("no", 0); };

describe("sending hikes", () => {
  it("sends each once, oldest first, and says how many", async () => {
    d.hikes.add(rec("a")); d.hikes.add(rec("b"));
    expect(await syncHikes(d)).toBe(2); expect(d.put.mock.calls).toEqual([["a", rec("a").body], ["b", rec("b").body]]);
    expect(await syncHikes(d)).toBe(0); expect(d.put).toHaveBeenCalledTimes(2); expect(d.hikes.records().map((r) => r.sent)).toEqual([true, true]);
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
});

describe("removing one", () => {
  it("tells the server, now or when it can", async () => {
    d.hikes.add({ ...rec("a"), sent: true }); d.del.mockImplementationOnce(offline);
    await removeHike("a", d); expect(d.hikes.records()).toEqual([]); expect(d.deletes.list()).toEqual(["a"]);
    await syncHikes(d); expect(d.del).toHaveBeenCalledTimes(2); expect(d.deletes.list()).toEqual([]);
  });
  it("one the server never had counts as removed", async () => {
    d.hikes.add(rec("a")); d.del.mockImplementationOnce(() => { throw new ApiError("no such hike", 404); });
    await removeHike("a", d); expect(d.deletes.list()).toEqual([]);
  });
});
