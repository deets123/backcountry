// What someone has hiked, as one list: the server's hike log, joined with what this phone hasn't sent yet. Every total on
// the Stats page is added up from this list, so the totals and the list can't disagree. A hike only this phone has is worked
// out from its saved trip by the server's own rules (src/backcountry/hikes.py); hikelog.test.ts holds the two together.
import { ApiError } from "./api";
import { LEVEL_ORDER, rateStretch, tripLevel } from "./difficulty";
import { cumulativeFeet, interp } from "./elevation";
import { FT_PER_M } from "./format";
import { sentNote, type HikeRecord } from "./hike";
import type { SavedTrip } from "./offline/db";
import { tidyName, tripName } from "./tripname";
import type { Candidate, LoggedDay, LoggedHike } from "./types";

export interface StatHike extends LoggedHike {
  /** The saved trip it belongs to (`<run_id>-<n>`), on this phone or not. */
  tripId: string;
  /** False when its numbers aren't known here: then it's in the list, and in no total. */
  counted: boolean;
  /** What to say about one the server doesn't have as it's shown. */
  note: string;
  /** How far they said they got, in a change that isn't sent and whose numbers aren't known here: the rest is the server's. */
  wants?: Pick<LoggedHike, "walked_m" | "day_ends_m">;
}

const TINY_DAY_M = 100, STRIP_POINTS = 120;  // hikes.py TINY_DAY_M, feed.py MAX_PROFILE_POINTS
const tenth = (x: number) => Math.round(x * 10) / 10;
const nightsOf = (b: HikeRecord["body"]) => Math.round((Date.parse(b.finished_on) - Date.parse(b.started_on)) / 86_400_000);

/** Each day's elevation for drawing: its two ends, and the rest of 120 points shared out by length. */
function strips(p: Candidate["profile"], spans: [number, number][]): LoggedDay["profile"][] {
  const total = spans.reduce((sum, [a, b]) => sum + b - a, 0) || 1, spare = Math.max(0, STRIP_POINTS - 2 * spans.length);
  const known = !!p && p.z_m.length > 0 && p.z_m.every((z) => z != null), nothing = !p || p.z_m.every((z) => z == null);
  const feet = (m: number): number | null => {
    if (!p || !p.d_m.length) return null;
    if (known) return Math.round(interp(m, p.d_m, p.z_m as number[]) * FT_PER_M);
    const near = p.z_m[p.d_m.reduce((best, d, i) => (Math.abs(d - m) < Math.abs(p.d_m[best]! - m) ? i : best), 0)];
    return near == null ? null : Math.round(near * FT_PER_M);
  };
  return spans.map(([a, b]) => {
    const n = nothing ? 2 : 2 + Math.trunc((spare * (b - a)) / total);
    return Array.from({ length: n }, (_, i): [number, number | null] => { const m = a + ((b - a) * i) / (n - 1); return [Math.round(m), feet(m)]; });
  });
}

/** A hike as the server will list it once it's sent. Without the very trip it was walked on, only its dates are known. */
export function fromPhone(r: HikeRecord, t: SavedTrip | undefined): StatHike {
  const b = r.body, c = t && t.run.run_id === b.run_id && t.index === b.candidate ? t.run.candidates[t.index - 1] : undefined;
  const base = { hike_id: r.hike_id, tripId: r.tripId, note: sentNote(r), region_name: "", started_on: b.started_on, finished_on: b.finished_on, nights: nightsOf(b) };
  const trip = { run_id: b.run_id, candidate: b.candidate, available: r.sent !== "refused", length_m: c?.length_m ?? 0 };
  if (!t || !c) return { ...base, name: "", region: null, kind: "loop", level: null, complete: b.walked_m === null, length_m: 0, gain_ft: null, days: [], walked_m: b.walked_m, day_ends_m: b.day_ends_m, trip, counted: false };
  const full = c.length_m, walked = b.walked_m === null || b.walked_m >= full - 0.5 ? null : b.walked_m, ends = b.day_ends_m, end = walked ?? full;
  const planned = c.plan?.days ?? [], asPlanned = walked === null && ends === null, cum = c.gain_ft == null ? null : cumulativeFeet(c.profile);
  const climb = (a: number, z: number) => (cum ? tenth(interp(z, cum.d, cum.G) - interp(a, cum.d, cum.G)) : null);
  type Span = { a: number; b: number; gain: number | null };
  let days: Span[];
  if (asPlanned && planned.length) days = planned.map((d) => ({ a: d.start_m, b: d.end_m, gain: d.gain_ft }));
  else if (ends) days = [...ends, end].map((z, i) => { const a = i ? ends[i - 1]! : 0; return { a, b: z, gain: climb(a, z) }; });
  else if (planned.length) {
    days = [];
    for (const { start_m: a, end_m } of planned) {
      if (a >= end) break;
      const last = days[days.length - 1];
      if (last && end - a < TINY_DAY_M) { days[days.length - 1] = { a: last.a, b: end, gain: climb(last.a, end) }; break; }  // those few steps belong to the day before
      const z = Math.min(end_m, end);
      days.push({ a, b: z, gain: climb(a, z) });
    }
  } else days = [{ a: 0, b: end, gain: walked === null ? c.gain_ft : climb(0, end) }];
  let level = c.level ?? null;
  if (!asPlanned) {
    const scale = days.length === 1 && (ends || !planned.length) ? "day_hike" : "backpacking", rules = t.run.difficulty_rules;
    level = cum && c.profile && rules ? tripLevel(days.map((d) => rateStretch(c.profile!, c.terrain ?? [], d.a, d.b, d.gain, scale, rules))) : null;
  }
  const drawn = strips(c.profile, days.map((d) => [d.a, d.b]));
  return { ...base, name: tripName(t.run, c), region: t.run.region, kind: c.kind, level, complete: walked === null, length_m: end, gain_ft: walked === null ? c.gain_ft : climb(0, end),
    days: days.map((d, i) => ({ index: i + 1, length_m: d.b - d.a, gain_ft: d.gain, profile: drawn[i]! })), walked_m: walked, day_ends_m: ends, trip, counted: true };
}

const sameWalk = (h: LoggedHike, b: HikeRecord["body"]) => h.walked_m === b.walked_m && JSON.stringify(h.day_ends_m) === JSON.stringify(b.day_ends_m);

/** A hike the server has, with what this phone knows better: a change it hasn't sent, and the trip's name here. */
function fromServer(h: LoggedHike, r: HikeRecord | undefined, saved: SavedTrip[]): StatHike {
  const was = r?.tripId ?? `${h.trip.run_id}-${h.trip.candidate}`, t = saved.find((x) => x.id === was || x.replaces?.includes(was)), tripId = t?.id ?? was, c = t?.run.candidates[t.index - 1];
  const out: StatHike = { ...h, name: t && c ? tripName(t.run, c) : tidyName(h.name), tripId, counted: true, note: "" };
  if (!r || r.sent === true) return out;
  if (r.sent === "refused") return { ...out, note: `The server didn't take your change: ${r.why ?? "it no longer has this trip."}` };
  const { started_on, finished_on } = r.body, note = "Your change isn't sent yet.", dated = { ...out, started_on, finished_on, nights: nightsOf(r.body), note };
  if (sameWalk(h, r.body)) return dated;
  const here = fromPhone(r, t);
  return here.counted ? { ...here, region_name: h.region_name, trip: h.trip, note } : { ...dated, note: `${note} The new miles show once it is.`, wants: { walked_m: r.body.walked_m, day_ends_m: r.body.day_ends_m } };
}

/** Every hike, newest first. `log` is null while the server's list isn't known; once it is, a hike it no longer has was
 * removed on another device, unless it was sent after that list was made (`at`). The phone's own record is never deleted for that. */
export function hikesOf(log: LoggedHike[] | null, records: HikeRecord[], saved: SavedTrip[], at = ""): StatHike[] {
  const there = new Set(log?.map((h) => h.hike_id)), mine = new Map(records.map((r) => [r.hike_id, r]));
  const here = records.filter((r) => !there.has(r.hike_id) && (log === null || r.sent !== true || (at !== "" && (r.sentAt ?? "") > at))).map((r) => fromPhone(r, saved.find((t) => t.id === r.tripId)));
  return [...here, ...(log ?? []).map((h) => fromServer(h, mine.get(h.hike_id), saved))]
    .sort((a, b) => (a.started_on === b.started_on ? 0 : a.started_on < b.started_on ? 1 : -1) || (a.finished_on === b.finished_on ? 0 : a.finished_on < b.finished_on ? 1 : -1));
}

export interface StatTotals { hikes: number; lengthM: number; gainFt: number; gainUnknown: number; nights: number; areas: number; longestDayM: number | null; hardest: StatHike | null; notCounted: number }

/** Added up as the server does it: unknown climbing is counted apart, and the hardest is the hardest level, then the most climbing. */
export function totalsOf(all: StatHike[]): StatTotals {
  const hikes = all.filter((h) => h.counted), sum = (f: (h: StatHike) => number) => hikes.reduce((n, h) => n + f(h), 0);
  const rank = (h: StatHike) => (h.level ? LEVEL_ORDER.indexOf(h.level) : -1);
  let hardest: StatHike | null = null;
  for (const h of hikes) if (h.level && (!hardest || rank(h) > rank(hardest) || (rank(h) === rank(hardest) && (h.gain_ft ?? -1) > (hardest.gain_ft ?? -1)))) hardest = h;
  const days = hikes.flatMap((h) => h.days.map((d) => d.length_m));
  return { hikes: hikes.length, lengthM: sum((h) => h.length_m), gainFt: sum((h) => h.gain_ft ?? 0), gainUnknown: hikes.filter((h) => h.gain_ft === null).length, nights: sum((h) => h.nights),
    areas: new Set(hikes.map((h) => h.region)).size, longestDayM: days.length ? days.reduce((a, b) => Math.max(a, b)) : null, hardest, notCounted: all.length - hikes.length };
}

/** Someone's hike log as the server last gave it, and when. */
export interface HikeLog { login: string | null; hikes: LoggedHike[]; at: string }
/** `loading`: asked for the first time, with nothing to show. `again`: asked with something on the page, which stays there. */
export type LogAsk = "loading" | "again" | "failed" | null;
interface LogState { log: HikeLog | null; logState: LogAsk; /** The server's own words when it answered but couldn't, until it can or there's no server. */ logProblem: string | null }

export interface LogDeps {
  get(): LogState; set(patch: Partial<LogState>): void;
  /** The server's list, and whose it is. */
  getHikes(): Promise<{ login: string | null; hikes: LoggedHike[] }>;
  /** Whose log to show: who is signed in, or with no server who was last. Undefined while it isn't known. */
  login(): string | null | undefined;
  /** Who was signed in last, for when there's no server to say who it is now. */
  last(): string | null | undefined;
  /** Hikes removed here that the server hasn't heard about yet. */
  pendingDeletes(login: string | null): string[];
  read(login: string | null): Promise<HikeLog | null>; keep(log: HikeLog): Promise<void>;
  now(): string;
}

/** Fetches the hike log and keeps the last copy. What's changed here always wins over an answer asked for before it. */
export function createLog(d: LogDeps) {
  let turn = 0, running: Promise<void> | null = null, keeping: Promise<void> = Promise.resolve();
  const keep = (log: HikeLog) => { keeping = keeping.then(() => d.keep(log)).catch(() => { /* it's shown all the same */ }); return keeping; };
  const without = (log: HikeLog): HikeLog => { const gone = d.pendingDeletes(log.login); return gone.length ? { ...log, hikes: log.hikes.filter((h) => !gone.includes(h.hike_id)) } : log; };

  /** Someone's last copy, until the answer is here. Another person's list goes at once. */
  async function showCopy(login: string | null) {
    const { log } = d.get();
    if (log?.login === login) return;
    if (log) d.set({ log: null });
    const copy = await d.read(login).catch(() => null), now = d.login();
    if (copy && !d.get().log && (now === undefined || now === login)) d.set({ log: without(copy) });
  }

  async function ask(): Promise<void> {
    for (;;) {
      const asked = turn, login = d.login();
      if (login !== undefined) await showCopy(login);
      d.set({ logState: d.get().log || ["again", "failed"].includes(d.get().logState ?? "") ? "again" : "loading" });
      try {
        const answer = await d.getHikes();
        if (turn !== asked || d.login() !== answer.login) continue;  // changed since, or someone else's: once more
        const log = without({ ...answer, at: d.now() });
        d.set({ log, logState: null, logProblem: null });
        return await keep(log);
      } catch (e) {
        // with no server to ask, the last person's; one that answers but doesn't say who it is may be talking to someone else
        const now = d.login(), nobody = e instanceof ApiError && e.status === 0, whose = now === undefined && nobody ? d.last() : now;
        if (whose !== undefined) await showCopy(whose);
        return d.set({ logState: "failed", logProblem: nobody ? null : (e as Error).message });
      }
    }
  }

  function change(login: string | null | undefined, fn: (hikes: LoggedHike[]) => LoggedHike[]) {
    turn++;
    const { log } = d.get();
    if (!log || (login !== undefined && log.login !== login)) return;
    const next = { ...log, hikes: fn(log.hikes) };
    d.set({ log: next });
    void keep(next);
  }

  return {
    /** Asks the server. One at a time: asked during one, that one's answer is for both. */
    load(): Promise<void> {
      const login = d.login();
      if (running && login !== undefined) void showCopy(login);  // it may only now be known who is signed in
      return running ??= ask().finally(() => { running = null; });
    },
    /** A hike changed: an answer on its way may not know about it. */
    changed(): void { turn++; },
    /** The server took a hike: this is how it has it. */
    took(h: LoggedHike, login: string | null): void { change(login, (hikes) => [h, ...hikes.filter((x) => x.hike_id !== h.hike_id)]); },
    /** A hike was removed on this phone. */
    dropped(id: string): void { change(undefined, (hikes) => hikes.filter((x) => x.hike_id !== id)); },
  };
}
export type HikeLogKeeper = ReturnType<typeof createLog>;
