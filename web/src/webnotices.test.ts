import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, getWebNotices, refreshWebNotices } from "./api";
import type { WebNotices } from "./types";
import { createOnWeb, followCheck, monthName, monthsAhead, type OnWebDeps, type WebAsk, worthKeeping } from "./webnotices";

const answer = (over: Partial<WebNotices> = {}): WebNotices => ({ status: "ready", month: "2026-12", checked_at: "2026-12-25T06:47:22Z", message: null, checking: false,
  found: { permit: false, closure: false, rule: true, fee: false }, items: [{ kind: "rule", quote: "Dogs must be leashed.", title: "T", site: "fs.usda.gov", url: "https://www.fs.usda.gov/x", source: "official", page_date: null }], ...over });
afterEach(() => vi.unstubAllGlobals());

describe("months to pick from", () => {
  it("are this one and the next eleven, by the phone's own calendar", () => {
    const m = monthsAhead(new Date(2026, 11, 31, 23, 30));
    expect(m).toHaveLength(12); expect(m[0]).toBe("2026-12"); expect(m[1]).toBe("2027-01"); expect(m[11]).toBe("2027-11");
  });
  it("read as words", () => { expect(monthName("2026-12")).toBe("December 2026"); expect(monthName("2027-01")).toBe("January 2027"); });
});

describe("the requests", () => {
  it("name the area and month only", async () => {
    const calls: [string, RequestInit | undefined][] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: string, i?: RequestInit) => { calls.push([u, i]); return new Response(JSON.stringify(answer()), { headers: { "content-type": "application/json" } }); }));
    await getWebNotices("a/b", "2026-12"); await refreshWebNotices("a/b", "2026-12");
    expect(calls[0]![0]).toBe("/api/regions/a%2Fb/web-notices?month=2026-12");
    expect(calls[1]![0]).toBe("/api/regions/a%2Fb/web-notices/refresh"); expect(calls[1]![1]!.method).toBe("POST"); expect(calls[1]![1]!.body).toBe('{"month":"2026-12"}');
  });
});

describe("waiting for a check", () => {
  const clock = () => { let t = 0; return { now: () => t, wait: vi.fn(async (ms: number) => { t += ms; }) }; };
  it("passes on each answer and stops when the check is done", async () => {
    const all = [answer({ status: "pending", checked_at: null, items: [], checking: true }), answer({ checking: true }), answer()], got: WebNotices[] = [], c = clock();
    const ask = vi.fn(async () => all.shift()!);
    expect(await followCheck(ask, (a) => { got.push(a); return true; }, c)).toBe("done");
    expect(got.map((a) => a.checking)).toEqual([true, true, false]); expect(ask).toHaveBeenCalledTimes(3); expect(c.wait).toHaveBeenCalledWith(5000);
  });
  it("gives up after three minutes: the check may still end on the server", async () => {
    const ask = vi.fn(async () => answer({ checking: true })), c = clock();
    expect(await followCheck(ask, () => true, c)).toBe("slow"); expect(c.now()).toBe(180_000);
  });
  it("stops asking when nobody wants the answer any more", async () => {
    const ask = vi.fn(async () => answer({ checking: true }));
    expect(await followCheck(ask, () => false, clock())).toBe("left"); expect(ask).toHaveBeenCalledTimes(1);
  });
  it("a lost connection while waiting is asked again; the first ask's failure is passed on", async () => {
    let n = 0;
    const flaky = async () => { n++; if (n === 2) throw new Error("lost"); return answer({ checking: n < 3 }); };
    expect(await followCheck(flaky, () => true, clock())).toBe("done"); expect(n).toBe(3);
    await expect(followCheck(async () => { throw new Error("lost"); }, () => true, clock())).rejects.toThrow("lost");
  });
});

it("only an answer from pages that were read is kept on the phone", () => {
  expect(worthKeeping(answer())).toBe(true); expect(worthKeeping(answer({ status: "failed", message: "x" }))).toBe(true);  // the last good one, with its own date
  expect(worthKeeping(answer({ status: "failed", checked_at: null, items: [] }))).toBe(false); expect(worthKeeping(answer({ status: "off", checked_at: null, items: [] }))).toBe(false);
  expect(worthKeeping(answer({ status: "pending", checked_at: null, items: [] }))).toBe(false);
});

describe("asking for the open trip", () => {
  const looking = answer({ status: "pending", checked_at: null, items: [], checking: true });
  function setup(first: WebAsk | null = null) {
    let w = first, t = 0;
    const kept: [string, WebNotices][] = [], shown: WebAsk[] = [];
    const d: OnWebDeps = { get: () => w, set: (x) => { w = x; shown.push(x); }, ask: vi.fn(async (_r, month) => answer({ month })), refresh: vi.fn(async (_r, month) => answer({ month })),
      keep: vi.fn(async (id, a) => { kept.push([id, a]); }), thisMonth: () => "2026-12", waiting: { now: () => t, wait: async (ms) => { t += ms; } } };
    return { d, web: createOnWeb(d), now: () => w!, kept, shown };
  }
  it("shows the saved copy at once, for the month it was made for, then what the server has", async () => {
    const x = setup(), copy = answer({ month: "2027-03", checked_at: "2026-12-01T00:00:00Z" }), p = x.web.open("r1-1", "zion", copy);
    expect(x.now()).toMatchObject({ month: "2027-03", answer: copy, state: null }); await p;
    expect(x.d.ask).toHaveBeenCalledWith("zion", "2027-03"); expect(x.now().answer!.checked_at).toBe("2026-12-25T06:47:22Z"); expect(x.kept).toEqual([["r1-1", x.now().answer]]);
  });
  it("a copy for a month that has passed isn't this month's answer", async () => {
    const x = setup(); void x.web.open("r1-1", "zion", answer({ month: "2026-10" }));
    expect(x.now()).toMatchObject({ month: "2026-12", answer: null, state: "looking" });
  });
  it("another trip in the same area starts from the month just picked, and one in another area from this month", async () => {
    const x = setup(); await x.web.open("r1-1", "zion", null); await x.web.pick("2027-04");
    await x.web.open("r1-2", "zion", null); expect(x.now()).toMatchObject({ tripId: "r1-2", month: "2027-04" });
    await x.web.open("r2-1", "pemi", null); expect(x.now()).toMatchObject({ month: "2026-12" });
  });
  it("an answer for the month before the last pick changes nothing", async () => {
    const x = setup(); await x.web.open("r1-1", "zion", null);
    let land!: (a: WebNotices) => void; vi.mocked(x.d.ask).mockImplementationOnce(() => new Promise((r) => { land = r; }));
    const slow = x.web.pick("2027-01"); await new Promise((r) => setTimeout(r, 0)); expect(x.d.ask).toHaveBeenLastCalledWith("zion", "2027-01"); await x.web.pick("2027-02"); land(answer({ month: "2027-01" })); await slow;
    expect(x.now()).toMatchObject({ month: "2027-02", state: null }); expect(x.now().answer!.month).toBe("2027-02"); expect(x.kept.map(([, a]) => a.month)).not.toContain("2027-01");
  });
  it("waits while the server reads, and draws nothing again when nothing changed", async () => {
    const x = setup(), all = [looking, looking, looking]; vi.mocked(x.d.ask).mockImplementation(async () => all.shift() ?? answer());
    await x.web.open("r1-1", "zion", null);
    expect(x.shown.map((w) => [w.state, w.answer?.status])).toEqual([["looking", undefined], ["looking", "pending"], [null, "ready"]]);
  });
  it("opening the page again while it waits doesn't ask twice; coming back later asks again, quietly", async () => {
    const x = setup(); let land!: (a: WebNotices) => void; vi.mocked(x.d.ask).mockImplementationOnce(() => new Promise((r) => { land = r; }));
    const p = x.web.open("r1-1", "zion", null); await x.web.open("r1-1", "zion", null); expect(x.d.ask).toHaveBeenCalledTimes(1); land(answer()); await p;
    const before = x.shown.length; await x.web.open("r1-1", "zion", null); expect(x.d.ask).toHaveBeenCalledTimes(2); expect(x.shown).toHaveLength(before);
  });
  it("Check again asks for a new check once, and says why when it's too soon", async () => {
    const x = setup(); await x.web.open("r1-1", "zion", null);
    vi.mocked(x.d.refresh).mockResolvedValueOnce(answer({ checking: true })); vi.mocked(x.d.ask).mockResolvedValueOnce(answer({ checked_at: "2026-12-26T00:00:00Z" }));
    await x.web.again(); expect(x.d.refresh).toHaveBeenCalledTimes(1); expect(x.now()).toMatchObject({ state: null, answer: { checked_at: "2026-12-26T00:00:00Z" } });
    vi.mocked(x.d.refresh).mockRejectedValueOnce(new ApiError("This area was checked less than an hour ago. Try again later.", 429));
    await x.web.again(); expect(x.now()).toMatchObject({ state: null, problem: "This area was checked less than an hour ago. Try again later." }); expect(x.now().answer!.checked_at).toBe("2026-12-26T00:00:00Z");
  });
  it("without a server it keeps what it had and says so", async () => {
    const x = setup(); vi.mocked(x.d.ask).mockRejectedValue(new ApiError("long words", 0));
    await x.web.open("r1-1", "zion", answer()); expect(x.now()).toMatchObject({ state: null, problem: "Couldn't reach the server, so the web wasn't checked.", answer: answer() }); expect(x.kept).toEqual([]);
  });
  it("a check that never ends stops being waited for", async () => {
    const x = setup(); vi.mocked(x.d.ask).mockResolvedValue(looking); await x.web.open("r1-1", "zion", null);
    expect(x.now().state).toBe("slow"); expect(x.kept).toEqual([]);
  });
  it("the copy ends with the month they picked, though the save's own check lands last", async () => {
    const x = setup(), lands: (() => void)[] = []; vi.mocked(x.d.ask).mockImplementation((_r, m) => (m === "2026-12" ? new Promise((r) => { lands.push(() => r(answer({ month: m }))); }) : Promise.resolve(answer({ month: m }))));
    const save = x.web.fetchFor("r1-1", "zion", null); void x.web.open("r1-1", "zion", null); await x.web.pick("2027-04"); void x.web.open("r2-1", "zion", null); lands.forEach((l) => l()); await save;
    expect(x.kept.filter(([id]) => id === "r1-1").map(([, a]) => a.month)).toEqual(["2027-04"]);  // even with another trip open by then
  });
  it("Check again, after the server couldn't be reached, first asks for what it already has", async () => {
    const x = setup(); vi.mocked(x.d.ask).mockRejectedValueOnce(new ApiError("x", 0)); await x.web.open("r1-1", "zion", null); await x.web.again(); expect(x.d.refresh).not.toHaveBeenCalled(); expect(x.now()).toMatchObject({ problem: null, answer: { status: "ready" } });
    await x.web.again(); expect(x.d.refresh).toHaveBeenCalledTimes(1);
  });
  it("stepping through the months asks only for the one they stop at", async () => {
    const x = setup(); await x.web.open("r1-1", "zion", null); vi.mocked(x.d.ask).mockClear();
    await Promise.all([x.web.pick("2027-01"), x.web.pick("2027-02"), x.web.pick("2027-03")]); expect(vi.mocked(x.d.ask).mock.calls.map(([, m]) => m)).toEqual(["2027-03"]); expect(x.now()).toMatchObject({ month: "2027-03", state: null });
  });
  it("an empty answer never takes away lines that were read before", async () => {
    for (const status of ["off", "failed", "pending"] as const) {
      const x = setup(), empty = answer({ status, checked_at: null, items: [], message: "why", checking: false }); vi.mocked(x.d.ask).mockResolvedValue(empty); await x.web.open("r1-1", "zion", answer());
      expect(x.now().answer).toMatchObject({ status, message: "why", checked_at: answer().checked_at, items: answer().items }); expect(x.kept).toEqual([]);
    }
  });
  it("a server that goes away while it checks isn't said to carry on", async () => {
    const x = setup(); vi.mocked(x.d.ask).mockResolvedValueOnce(looking).mockRejectedValue(new ApiError("x", 0)); await x.web.open("r1-1", "zion", null);
    expect(x.now()).toMatchObject({ state: null, problem: "Couldn't reach the server, so the web wasn't checked." });
  });
  it("a trip just saved gets the answer without changing the page", async () => {
    const x = setup(); vi.mocked(x.d.ask).mockResolvedValueOnce(looking); await x.web.fetchFor("r1-1", "zion", null);
    expect(x.shown).toEqual([]); expect(x.kept).toEqual([["r1-1", answer()]]);
    vi.mocked(x.d.ask).mockRejectedValueOnce(new Error("x")); await x.web.fetchFor("r1-2", "zion", null); expect(x.kept).toHaveLength(1);
    vi.mocked(x.d.ask).mockResolvedValueOnce(answer({ status: "off", checked_at: null, items: [] })); await x.web.fetchFor("r1-2", "zion", null); expect(x.kept).toHaveLength(1);
  });
});
