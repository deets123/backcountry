import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "./api";
import fixture from "./fixtures/hikelog.json";
import { createLog, fromPhone, hikesOf, totalsOf, type HikeLog } from "./hikelog";
import type { HikeRecord } from "./hike";
import type { SavedTrip } from "./offline/db";
import type { HikeLogAnswer, LoggedHike, Run } from "./types";

const { run, cases, list } = fixture as unknown as { run: Run; cases: { name: string; body: HikeRecord["body"]; answer: LoggedHike }[]; list: HikeLogAnswer };
const saved = (n: number): SavedTrip => ({ id: `${run.run_id}-${n}`, run, index: n, campsM: null } as unknown as SavedTrip);
const all = [1, 2, 3].map(saved);
const record = (c: (typeof cases)[number], over: Partial<HikeRecord> = {}): HikeRecord => ({ hike_id: c.answer.hike_id, tripId: `${run.run_id}-${c.body.candidate}`, sent: false, by: null, body: c.body, ...over });
const named = (name: string) => cases.find((c) => c.name === name)!;

describe("the totals", () => {
  it("are the server's own, for its own list", () => {
    const { length_m, gain_ft, ...rest } = list.totals, t = totalsOf(hikesOf(list.hikes, [], []));
    expect(t.lengthM).toBeCloseTo(length_m, 3); expect(t.gainFt).toBeCloseTo(gain_ft, 3);
    expect({ hikes: t.hikes, gain_unknown: t.gainUnknown, nights: t.nights, areas: t.areas, longest_day_m: t.longestDayM, hardest: { hike_id: t.hardest!.hike_id, level: t.hardest!.level } }).toEqual(rest);
    expect(t.notCounted).toBe(0);
  });
  it("of no hikes know no longest day and no hardest trip", () => {
    expect(totalsOf([])).toEqual({ hikes: 0, lengthM: 0, gainFt: 0, gainUnknown: 0, nights: 0, areas: 0, longestDayM: null, hardest: null, notCounted: 0 });
  });
  it("count different areas, and between equal levels the one with more climbing is the hardest", () => {
    const [a, b] = [named("as planned").answer, named("camps moved").answer];
    const t = totalsOf(hikesOf([{ ...a, region: "zion" }, { ...b, gain_ft: a.gain_ft! + 1 }], [], []));
    expect(t.areas).toBe(2); expect(t.hardest!.hike_id).toBe(b.hike_id);
  });
  it("say how many hikes have unknown climbing instead of counting it as 0", () => {
    const t = totalsOf(hikesOf([named("no elevation").answer], [], [])); expect(t).toMatchObject({ hikes: 1, gainFt: 0, gainUnknown: 1, hardest: null });
  });
});

describe("a hike the server doesn't have yet", () => {
  it.each(cases.map((c) => [c.name, c] as const))("has the numbers the server will give it: %s", (_, c) => {
    const h = fromPhone(record(c), saved(c.body.candidate)), a = c.answer;
    expect(Math.abs(h.length_m - a.length_m)).toBeLessThan(1); expect(h.level).toBe(a.level); expect(h.days.length).toBe(a.days.length);
    h.days.forEach((d, i) => { expect(Math.abs(d.length_m - a.days[i]!.length_m)).toBeLessThan(1); });
    for (const [x, y] of [[h.gain_ft, a.gain_ft], ...h.days.map((d, i) => [d.gain_ft, a.days[i]!.gain_ft])]) { if (y == null) expect(x).toBeNull(); else expect(Math.abs(x! - y)).toBeLessThan(1); }
    expect([h.name, h.region, h.kind, h.nights, h.complete, h.started_on, h.finished_on, h.walked_m, h.day_ends_m]).toEqual([a.name, a.region, a.kind, a.nights, a.complete, a.started_on, a.finished_on, a.walked_m, a.day_ends_m]);
    expect(h).toMatchObject({ counted: true, note: "Not sent yet.", tripId: `${run.run_id}-${c.body.candidate}` }); expect(h.trip.length_m).toBeCloseTo(a.trip.length_m, 3);
  });
  it.each(cases.map((c) => [c.name, c] as const))("is drawn like the server's: %s", (_, c) => {
    const mine = fromPhone(record(c), saved(c.body.candidate)).days.map((d) => d.profile), theirs = c.answer.days.map((d) => d.profile);
    expect(mine.map((d) => d.length)).toEqual(theirs.map((d) => d.length));
    mine.forEach((day, i) => day.forEach(([m, ft], j) => { const [m2, ft2] = theirs[i]![j]!; expect(Math.abs(m - m2)).toBeLessThanOrEqual(1); if (ft2 === null) expect(ft).toBeNull(); else expect(Math.abs(ft! - ft2)).toBeLessThanOrEqual(1); }));
  });
  it("walked to within half a meter of the end is all of it, as on the server", () => {
    const c = named("as planned"), h = fromPhone({ ...record(c), body: { ...c.body, walked_m: run.candidates[0]!.length_m - 0.3 } }, saved(1)); expect(h).toMatchObject({ complete: true, walked_m: null });
  });
  it("whose trip is gone from this phone keeps its dates and isn't counted", () => {
    const c = named("as planned"), h = fromPhone(record(c), undefined);
    expect(h).toMatchObject({ counted: false, started_on: c.body.started_on, nights: 2, days: [], gain_ft: null, level: null });
    expect(totalsOf([h])).toMatchObject({ hikes: 0, lengthM: 0, nights: 0, areas: 0, gainUnknown: 0, notCounted: 1 });
  });
  it("isn't worked out from newer trail data than it was walked on", () => {
    const newer = { ...saved(1), id: "newer-1", run: { ...run, run_id: "newer" } }; expect(fromPhone({ ...record(named("as planned")), tripId: "newer-1" }, newer).counted).toBe(false);
  });
  it("saved before difficulty existed says it's unknown", () => {
    const { difficulty_rules: _, ...old } = run, t = { ...saved(1), run: old as Run }; expect(fromPhone(record(named("camps moved")), t).level).toBeNull();
  });
  it("the server refused stays, with the reason", () => {
    const h = fromPhone(record(named("day hike"), { sent: "refused", why: "At most 1,000 hikes." }), saved(3)); expect(h).toMatchObject({ counted: true, note: "Kept on this phone only: At most 1,000 hikes." });
  });
});

describe("one list", () => {
  it("joins two devices' hikes, newest first, with none twice", () => {
    const here = record(named("day hike")), sent = record(named("as planned"), { sent: true }), log = list.hikes.filter((h) => h.hike_id !== here.hike_id);
    const hikes = hikesOf(log, [here, sent], all);
    expect(hikes.map((h) => h.hike_id)).toEqual(list.hikes.map((h) => h.hike_id)); expect(hikes.map((h) => h.note)).toEqual(["Not sent yet.", "", "", "", "", ""]);
  });
  it("an edit on its way shows its new dates at once, and keeps the server's numbers", () => {
    const c = named("camps moved"), r = record(c, { body: { ...c.body, started_on: "2026-05-02", finished_on: "2026-05-05" } });
    const h = hikesOf(list.hikes, [r], [])[4]!; expect(h).toMatchObject({ hike_id: c.answer.hike_id, started_on: "2026-05-02", finished_on: "2026-05-05", nights: 3, gain_ft: c.answer.gain_ft, note: "Your change isn't sent yet.", counted: true });
  });
  it("an edit of how far they got is worked out here when the trip is on this phone, and says so when it isn't", () => {
    const c = named("as planned"), early = named("stopped early"), r = record(c, { body: { ...c.body, walked_m: early.body.walked_m } }), at = (trips: SavedTrip[]) => hikesOf(list.hikes, [r], trips).find((h) => h.hike_id === c.answer.hike_id)!;
    expect(at(all)).toMatchObject({ complete: false, level: "easy", region_name: c.answer.region_name, note: "Your change isn't sent yet." }); expect(Math.abs(at(all).gain_ft! - early.answer.gain_ft!)).toBeLessThan(1);
    expect(at([])).toMatchObject({ length_m: c.answer.length_m, note: "Your change isn't sent yet. The new miles show once it is.", wants: { walked_m: early.body.walked_m, day_ends_m: null } }); expect(at(all).wants).toBeUndefined();
  });
  it("an edit the server refused leaves its version, with the reason", () => {
    const c = named("as planned"), r = record(c, { sent: "refused", why: "No.", body: { ...c.body, started_on: "2020-01-01" } }), h = hikesOf(list.hikes, [r], all).find((x) => x.hike_id === c.answer.hike_id)!;
    expect(h).toMatchObject({ started_on: c.answer.started_on, note: "The server didn't take your change: No." });
  });
  it("one removed on another device isn't listed, unless the server's list isn't known", () => {
    const r = record(named("day hike"), { sent: true }); expect(hikesOf([], [r], all)).toEqual([]); expect(hikesOf(null, [r], all)).toMatchObject([{ hike_id: r.hike_id, note: "" }]);
  });
  it("one sent after that list was made is still listed: the app may have closed before the copy was kept", () => {
    const r = record(named("day hike"), { sent: true, sentAt: "2026-12-24T10:00:00Z" }); expect(hikesOf([], [r], all, "2026-12-24T09:59:00Z")).toMatchObject([{ hike_id: r.hike_id, note: "" }]); expect(hikesOf([], [r], all, "2026-12-24T10:01:00Z")).toEqual([]);
  });
  it("a trip saved here goes by the name it has here; others lose what the old names said about ids", () => {
    const old = { ...named("as planned").answer, name: "trailhead bear_rocks (Bear Rocks Trailhead) to trailhead bear_rocks (Bear Rocks Trailhead) (loop)" };
    expect(hikesOf([old], [], [])[0]!.name).toBe("Loop from Bear Rocks Trailhead"); expect(hikesOf([old], [], all)[0]!.name).toBe("Col 0 and Row 2 loop");
  });
  it("another device's hike goes with its trip when that's updated here", () => {
    const newer = { ...saved(1), id: "newer-1", run: { ...run, run_id: "newer" }, replaces: ["older-1", `${run.run_id}-1`] }, h = hikesOf([named("as planned").answer], [], [newer])[0]!; expect(h).toMatchObject({ tripId: "newer-1", length_m: named("as planned").answer.length_m, counted: true });
  });
  it("a hike goes with its trip to an updated copy on this phone", () => {
    const c = named("as planned"), h = hikesOf(list.hikes, [record(c, { sent: true, tripId: "newer-1" })], []).find((x) => x.hike_id === c.answer.hike_id)!; expect(h.tripId).toBe("newer-1");
  });
});

describe("asking the server for them", () => {
  const [one, two] = [list.hikes[0]!, list.hikes[1]!], ids = (s: { log: HikeLog | null }) => s.log?.hikes.map((h) => h.hike_id) ?? null;
  let state: { log: HikeLog | null; logState: "loading" | "again" | "failed" | null; logProblem: string | null };
  let who: string | null | undefined, copies: Map<string | null, HikeLog>, deletes: string[], asks: { answer(hikes: LoggedHike[], login?: string | null): void; fail(e: Error): void }[], shown: (string[] | null)[], log: ReturnType<typeof createLog>;
  const settle = () => new Promise((r) => setTimeout(r, 0));
  beforeEach(() => {
    state = { log: null, logState: null, logProblem: null }; who = "me@x.com"; copies = new Map(); deletes = []; asks = []; shown = [];
    log = createLog({ get: () => state, set: (p) => { state = { ...state, ...p }; if ("log" in p) shown.push(ids(state)); }, login: () => who, last: () => "me@x.com", now: () => "2026-12-24T10:00:00Z", pendingDeletes: () => deletes,
      getHikes: () => new Promise((yes, no) => { asks.push({ answer: (hikes, login = who ?? null) => yes({ login, hikes }), fail: no }); }), read: async (l) => copies.get(l) ?? null, keep: async (l) => { copies.set(l.login, l); } });
  });
  const kept = (hikes: LoggedHike[], login: string | null = "me@x.com"): HikeLog => ({ login, hikes, at: "2026-12-20T10:00:00Z" });

  it("shows the last copy first, then the answer, and keeps that", async () => {
    copies.set("me@x.com", kept([one])); const done = log.load(); await settle(); expect(ids(state)).toEqual([one.hike_id]); expect(state.logState).toBe("again");
    asks[0]!.answer([one, two]); await done; expect(ids(state)).toEqual([one.hike_id, two.hike_id]); expect(state).toMatchObject({ logState: null, log: { at: "2026-12-24T10:00:00Z" } }); expect(copies.get("me@x.com")!.hikes).toHaveLength(2);
  });
  it("asks once when asked twice", async () => { const a = log.load(), b = log.load(); await settle(); expect(asks).toHaveLength(1); asks[0]!.answer([]); await Promise.all([a, b]); expect(asks).toHaveLength(1); expect(ids(state)).toEqual([]); });
  it("a hike removed while the list is on its way never comes back, whichever is first", async () => {
    copies.set("me@x.com", kept([one, two])); const done = log.load(); await settle();
    deletes = [one.hike_id]; log.dropped(one.hike_id); expect(ids(state)).toEqual([two.hike_id]);
    asks[0]!.answer([one, two]); await settle(); expect(asks).toHaveLength(2);  // asked before the removal: asked again
    deletes = []; asks[1]!.answer([two]); await done; expect(ids(state)).toEqual([two.hike_id]);
    expect(shown.slice(shown.findIndex((x) => x?.length === 1)).flat()).not.toContain(one.hike_id); expect(copies.get("me@x.com")!.hikes).toHaveLength(1);
  });
  it("one the server hasn't been told about is left out of its answer, and of the copy", async () => {
    deletes = [one.hike_id]; copies.set("me@x.com", kept([one, two])); const done = log.load(); await settle(); expect(ids(state)).toEqual([two.hike_id]);
    asks[0]!.answer([one, two]); await done; expect(ids(state)).toEqual([two.hike_id]); expect(copies.get("me@x.com")!.hikes).toHaveLength(1);
  });
  it("a change the server took while the list was on its way isn't shown undone", async () => {
    const newer = { ...one, started_on: "2026-09-04" }, done = log.load(); await settle(); asks[0]!.answer([one, two]); await done;
    const again = log.load(); await settle(); log.took(newer, "me@x.com"); expect(state.log!.hikes[0]!.started_on).toBe("2026-09-04");
    asks[1]!.answer([one, two]); await settle(); expect(state.log!.hikes[0]!.started_on).toBe("2026-09-04"); asks[2]!.answer([newer, two]); await again; expect(state.log!.hikes[0]!.started_on).toBe("2026-09-04");
  });
  it("one it took that wasn't in the list is added, but a list that isn't known isn't made up from it", async () => {
    log.took(one, "me@x.com"); expect(state.log).toBeNull();
    const done = log.load(); await settle(); asks[0]!.answer([two]); await done; log.took(one, "me@x.com"); expect(ids(state)!.sort()).toEqual([one.hike_id, two.hike_id].sort());
    log.took({ ...one, hike_id: "kims" }, "kim@x.com"); expect(ids(state)).toHaveLength(2);
  });
  it("someone else signing in while it's on its way sees only their own", async () => {
    copies.set("me@x.com", kept([one])); copies.set("kim@x.com", kept([two], "kim@x.com")); const done = log.load(); await settle(); expect(ids(state)).toEqual([one.hike_id]); shown = [];
    who = "kim@x.com"; asks[0]!.answer([one], "me@x.com"); await settle(); expect(ids(state)).toEqual([two.hike_id]); asks[1]!.answer([]); await done;
    expect(ids(state)).toEqual([]); expect(shown.flat()).not.toContain(one.hike_id); expect(copies.get("me@x.com")!.hikes).toHaveLength(1);
  });
  it("the answer says whose it is: another person's is never kept as mine", async () => {
    const done = log.load(); await settle(); who = "kim@x.com"; asks[0]!.answer([two], "kim@x.com"); await done; expect(state.log).toMatchObject({ login: "kim@x.com" }); expect(copies.has("me@x.com")).toBe(false);
  });
  it("online, nobody's copy shows until the server says who is signed in; with no server, the last person's does", async () => {
    who = undefined; copies.set("me@x.com", kept([one])); const done = log.load(); await settle(); expect(state.log).toBeNull();
    asks[0]!.fail(new ApiError("Can't reach it", 0)); await done; expect(ids(state)).toEqual([one.hike_id]); expect(state).toMatchObject({ logState: "failed", logProblem: null });
  });
  it("the copy shows as soon as it's known who is signed in, while the list is still on its way", async () => {
    who = undefined; copies.set("me@x.com", kept([one])); const done = log.load(); await settle(); expect(state.log).toBeNull();
    who = "me@x.com"; void log.load(); await settle(); expect(ids(state)).toEqual([one.hike_id]); expect(asks).toHaveLength(1); asks[0]!.answer([two]); await done; expect(ids(state)).toEqual([two.hike_id]);
  });
  it.each([403, 500, 503])("a server that answers, but not who is signed in (%s), isn't no server: nobody's copy shows", async (status) => {
    who = undefined; copies.set("me@x.com", kept([one])); const done = log.load(); await settle(); asks[0]!.fail(new ApiError("Its words.", status)); await done; expect(state).toEqual({ log: null, logState: "failed", logProblem: "Its words." }); expect(shown.flat()).not.toContain(one.hike_id);
  });
  it("a failed ask keeps the list, with its date; without one it says so and is never an empty log", async () => {
    let done = log.load(); await settle(); asks[0]!.fail(new ApiError("no", 0)); await done; expect(state).toEqual({ log: null, logState: "failed", logProblem: null });
    copies.set("me@x.com", kept([one])); done = log.load(); await settle(); asks[1]!.fail(new ApiError("no", 0)); await done; expect(state).toMatchObject({ log: { at: "2026-12-20T10:00:00Z" }, logState: "failed" });
  });
  it("asking for the first time and asking again are told apart: what's on the page stays while it asks again", async () => {
    let done = log.load(); await settle(); expect(state.logState).toBe("loading"); asks[0]!.fail(new ApiError("no", 0)); await done;
    done = log.load(); await settle(); expect(state.logState).toBe("again"); asks[1]!.answer([one]); await done; void log.load(); await settle(); expect(state.logState).toBe("again");
  });
  it("a log the server can't read is said in its own words", async () => {
    const done = log.load(); await settle(); asks[0]!.fail(new ApiError("Your hike log can't be read right now.", 503)); await done; expect(state).toEqual({ log: null, logState: "failed", logProblem: "Your hike log can't be read right now." });
  });
  it("a phone that can't keep a copy still shows the list", async () => {
    log = createLog({ get: () => state, set: (p) => { state = { ...state, ...p }; }, login: () => who, last: () => who, now: () => "x", pendingDeletes: () => [], getHikes: async () => ({ login: "me@x.com", hikes: [one] }), read: async () => { throw new Error("no database"); }, keep: async () => { throw new Error("full"); } });
    await log.load(); expect(ids(state)).toEqual([one.hike_id]); expect(state.logState).toBeNull();
  });
});
