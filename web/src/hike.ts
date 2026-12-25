// The one hike under way and the finished ones, kept on the phone so closing the app loses neither. Finished hikes are
// in the exact body the server's hike log takes (PUT /api/hikes/{hike_id}), to be sent once it's connected.
import { M_PER_MI, shortDate } from "./format";
import type { StatHike } from "./hikelog";
import type { SavedTrip } from "./offline/db";
import { campsOf, moveCamp } from "./resplit";
import { NO_PROGRESS, type Progress } from "./track";
import type { Candidate } from "./types";

export interface Hike { id: string; tripId: string; startedOn: string; progress: Progress; keepAwake: boolean }
export interface HikeRecord {
  hike_id: string; tripId: string;
  /** Whether the server's hike log has it; "refused": it won't take it, so it stays on this phone. */
  sent: boolean | "refused";
  /** When the server took it. */
  sentAt?: string;
  /** The server's words when it refused it, unless the trip is simply gone there. */
  why?: string;
  /** Who was signed in (null: beta mode off; missing: nobody known yet). Only they send or remove it on the server. */
  by?: string | null | undefined;
  body: { run_id: string; candidate: number; started_on: string; finished_on: string; walked_m: number | null; day_ends_m: number[] | null };
}

const CURRENT = "backcountry.hike", FINISHED = "backcountry.hikes";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The date on the phone's own calendar: an evening's hike must not land on tomorrow, as UTC would have it. */
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function startHike(tripId: string, now: Date, uuid: string): Hike {
  return { id: uuid, tripId, startedOn: localDate(now), progress: { ...NO_PROGRESS }, keepAwake: false };
}

export interface HikeEnd { startedOn: string; finishedOn: string; /** Meters along the route; null: all of it. */ walkedM: number | null }

function checkDates(end: HikeEnd, today: string): string | null {
  if (!DATE.test(end.startedOn) || !DATE.test(end.finishedOn)) return "Pick the day you started and the day you finished.";
  if (end.finishedOn < end.startedOn) return "The finish can't be before the start.";
  if (end.startedOn > today) return "The start can't be in the future.";  // the hike log refuses it too
  return end.finishedOn > today ? "The finish can't be in the future." : null;
}

function checkWalked(walked: number | null, length: number): string | null {
  return walked === null || (walked > 0 && walked <= length + 0.05 * M_PER_MI) ? null : `How far you got must be more than 0 and at most ${(length / M_PER_MI).toFixed(1)} miles.`;
}

export function finishHike(h: Hike, rec: SavedTrip, end: HikeEnd, today = localDate(new Date())): HikeRecord | { error: string } {
  const length = rec.run.candidates[rec.index - 1]!.length_m, error = checkDates(end, today) ?? checkWalked(end.walkedM, length);
  if (error) return { error };
  const walked_m = end.walkedM === null ? null : Math.min(end.walkedM, length);  // the page shows tenths of a mile
  const ends = rec.campsM?.filter((m) => m < (walked_m ?? length)) ?? null;
  return { hike_id: h.id, tripId: h.tripId, sent: false,
    body: { run_id: rec.run.run_id, candidate: rec.index, started_on: end.startedOn, finished_on: end.finishedOn, walked_m, day_ends_m: ends } };
}

/** A hike as it was fixed on Stats, to be sent again. The server replaces a hike whole, so everything that wasn't touched
 * goes back exactly as it was. `had`: this phone's record of it, if there is one; `campsM`: its trip's moved camps, if it's here. */
export function editRecord(h: StatHike, had: HikeRecord | undefined, end: HikeEnd, today = localDate(new Date()), campsM: number[] | null = null): HikeRecord | { error: string } {
  const was = h.wants ?? h, length = h.trip.length_m, tenths = (m: number) => (m / M_PER_MI).toFixed(1);
  const kept = end.walkedM === was.walked_m || (end.walkedM !== null && was.walked_m !== null && tenths(end.walkedM) === tenths(was.walked_m));
  const error = checkDates(end, today) ?? (kept ? null : checkWalked(end.walkedM, length));
  if (error) return { error };
  const walked_m = kept ? was.walked_m : end.walkedM === null ? null : Math.min(end.walkedM, length);
  let ends = was.day_ends_m;
  if (ends && !kept) {
    // walked further than it said: the camps after that one were left out, and the trip still has them
    if (campsM && ends.every((m, i) => m === campsM[i])) ends = campsM;
    ends = ends.filter((m) => m < (walked_m ?? length));
  }
  return { hike_id: h.hike_id, tripId: h.tripId, sent: false, ...(had?.by === undefined ? {} : { by: had.by }),
    body: { run_id: h.trip.run_id, candidate: h.trip.candidate, started_on: end.startedOn, finished_on: end.finishedOn, walked_m, day_ends_m: ends } };
}

const SET_OFF_M = 400, LATE_NIGHT_MS = 4 * 3_600_000;  // before 4 am it's still the night before

/** The hike after a new position. Started the evening before, to have the trip saved: it begins the day they set off. */
export function walked(h: Hike, progress: Progress, day: number | null, now: Date): Hike {
  const setsOff = h.progress.furthestM < SET_OFF_M && progress.furthestM >= SET_OFF_M && day === 1;
  return { ...h, progress, startedOn: setsOff ? localDate(now) : h.startedOn };
}

/** The camps that could be tonight's here, likeliest first. By the calendar, because someone who stops past the planned
 * camp is still on that night; then by the day being walked, for a trip that runs ahead or behind. Only camps that can
 * go here: they stay in order along the route. */
export function campChoices(h: Hike, now: Date, c: Candidate, alongM: number, day: number): number[] {
  const camps = campsOf(c), night = Math.round((Date.parse(localDate(new Date(now.getTime() - LATE_NIGHT_MS))) - Date.parse(h.startedOn)) / 86_400_000) + 1;
  return [...new Set([night, day])].filter((n) => n >= 1 && n <= camps.length && "campsM" in moveCamp(camps, n, alongM, c.length_m));
}

/** "Oct 9 to Oct 11, 2026": plain dates, the same in every time zone. */
export function hikeDates(started: string, finished: string): string {
  const a = shortDate(started), b = shortDate(finished), sameYear = started.slice(0, 4) === finished.slice(0, 4);
  return a === b ? a : `${sameYear ? a.replace(/, \d{4}$/, "") : a} to ${b}`;
}

export function hikedText(h: { started_on: string; finished_on: string; walked_m: number | null }): string {
  return `Hiked ${hikeDates(h.started_on, h.finished_on)}${h.walked_m === null ? "" : `, ${(h.walked_m / M_PER_MI).toFixed(1)} miles of it`}`;
}

/** What to say about a hike the server doesn't have. */
export function sentNote(r: HikeRecord): string {
  return r.sent === true ? "" : r.sent === "refused" ? `Kept on this phone only: ${r.why ?? "the server no longer has this trip."}` : "Not sent yet.";
}

/** The day a trip started on `startedOn` ends, by its nights. */
export function finishOn(startedOn: string, nights: number): string {
  return DATE.test(startedOn) ? new Date(Date.parse(startedOn) + nights * 86_400_000).toISOString().slice(0, 10) : "";
}

const isHike = (h: unknown): h is Hike => {
  const x = h as Hike | null;
  return !!x && typeof x === "object" && typeof x.id === "string" && typeof x.tripId === "string" && DATE.test(x.startedOn)
    && Number.isFinite(x.progress?.anchorM) && Number.isFinite(x.progress?.furthestM);
};

export function hikeStore(storage: Storage) {
  const read = (key: string): unknown => { try { return JSON.parse(storage.getItem(key) ?? "null"); } catch { return null; } };
  const write = (key: string, value: unknown): boolean => { try { storage.setItem(key, JSON.stringify(value)); return true; } catch { return false; } };
  const records = (): HikeRecord[] => {
    const v = read(FINISHED);
    return Array.isArray(v) ? v.filter((r) => typeof r?.hike_id === "string" && DATE.test(r.body?.started_on) && DATE.test(r.body?.finished_on)) : [];
  };
  return {
    current(): Hike | null { const h = read(CURRENT); return isHike(h) ? { ...h, keepAwake: h.keepAwake === true } : null; },
    /** False when the phone couldn't store it. */
    setCurrent(h: Hike | null): boolean {
      if (h) return write(CURRENT, h);
      try { storage.removeItem(CURRENT); return true; } catch { return false; }
    },
    records,
    add(r: HikeRecord): boolean { return write(FINISHED, [r, ...records().filter((x) => x.hike_id !== r.hike_id)]); },
    /** A trip updated to newer data has a new id: its hikes stay with it. What the server is told stays as it was. */
    move(from: string, to: string): void { if (records().some((x) => x.tripId === from)) write(FINISHED, records().map((x) => (x.tripId === from ? { ...x, tripId: to } : x))); },
    /** Changes a record that's still there. */
    update(r: HikeRecord): void { if (records().some((x) => x.hike_id === r.hike_id)) write(FINISHED, records().map((x) => (x.hike_id === r.hike_id ? r : x))); },
    remove(id: string): void { write(FINISHED, records().filter((x) => x.hike_id !== id)); },
  };
}
export type HikeStore = ReturnType<typeof hikeStore>;
