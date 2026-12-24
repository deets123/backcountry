// The one hike under way and the finished ones, kept on the phone so closing the app loses neither. Finished hikes are
// in the exact body the server's hike log takes (PUT /api/hikes/{hike_id}), to be sent once it's connected.
import { M_PER_MI, shortDate } from "./format";
import type { SavedTrip } from "./offline/db";
import { NO_PROGRESS, type Progress } from "./track";

export interface Hike { id: string; tripId: string; startedOn: string; progress: Progress; keepAwake: boolean }
export interface HikeRecord {
  hike_id: string; tripId: string; sent: false;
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

export function finishHike(h: Hike, rec: SavedTrip, end: { startedOn: string; finishedOn: string; walkedM: number | null }, today = localDate(new Date())): HikeRecord | { error: string } {
  if (!DATE.test(end.startedOn) || !DATE.test(end.finishedOn)) return { error: "Pick the day you started and the day you finished." };
  if (end.finishedOn < end.startedOn) return { error: "The finish can't be before the start." };
  if (end.startedOn > today) return { error: "The start can't be in the future." };  // the hike log refuses it too
  if (end.finishedOn > today) return { error: "The finish can't be in the future." };
  const length = rec.run.candidates[rec.index - 1]!.length_m, walked = end.walkedM;
  if (walked !== null && !(walked > 0 && walked <= length + 0.05 * M_PER_MI)) {
    return { error: `How far you got must be more than 0 and at most ${(length / M_PER_MI).toFixed(1)} miles.` };
  }
  const walked_m = walked === null ? null : Math.min(walked, length);  // the page shows tenths of a mile
  const ends = rec.campsM?.filter((m) => m < (walked_m ?? length)) ?? null;
  return { hike_id: h.id, tripId: h.tripId, sent: false,
    body: { run_id: rec.run.run_id, candidate: rec.index, started_on: end.startedOn, finished_on: end.finishedOn, walked_m, day_ends_m: ends } };
}

/** Which camp "tonight" is: by the calendar, because someone who stops past the planned camp is still on that night. A
 * trip taking more nights than planned goes by the day being walked. Null when no planned camp is ahead. */
export function tonightsCamp(h: Hike, now: Date, nights: number, day: number): number | null {
  const night = Math.round((Date.parse(localDate(now)) - Date.parse(h.startedOn)) / 86_400_000) + 1;
  if (night >= 1 && night <= nights) return night;
  return day <= nights ? day : null;
}

export function hikedText(r: HikeRecord): string {
  const a = shortDate(r.body.started_on), b = shortDate(r.body.finished_on), sameYear = r.body.started_on.slice(0, 4) === r.body.finished_on.slice(0, 4);
  const when = a === b ? a : `${sameYear ? a.replace(/, \d{4}$/, "") : a} to ${b}`;
  return `Hiked ${when}${r.body.walked_m === null ? "" : `, ${(r.body.walked_m / M_PER_MI).toFixed(1)} miles of it`}`;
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
    remove(id: string): void { write(FINISHED, records().filter((x) => x.hike_id !== id)); },
  };
}
