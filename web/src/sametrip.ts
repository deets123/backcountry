// The server gives a trip a new id each time a search finds it. A trip that is already saved is known by its route's own
// numbers instead: same area, shape and start, the same length, climbing and days as it was planned, over the same ground.
import type { SavedTrip } from "./offline/db";
import type { Candidate, FeedTrip } from "./types";

interface Facts { kind: Candidate["kind"]; lengthM: number; gainFt: number | null; start: [number, number] | undefined; days: number[]; box: number[] }
const CLOSE_DEG = 1e-4;  // about ten yards: the server rounds places
const CLOSE_BOX_DEG = 2e-3;  // about an eighth of a mile: a card's line is thinned
const boxOf = (co: [number, number][]) => [0, 1].flatMap((k) => { let lo = Infinity, hi = -Infinity; for (const p of co) { lo = Math.min(lo, p[k as 0 | 1]); hi = Math.max(hi, p[k as 0 | 1]); } return [lo, hi]; });

const ofTrip = (c: Candidate): Facts => ({ kind: c.kind, lengthM: c.length_m, gainFt: c.gain_ft, start: c.geometry.coordinates[0], days: c.plan?.days.map((d) => d.length_m) ?? [c.length_m], box: boxOf(c.geometry.coordinates) });
const ofCard = (t: FeedTrip): Facts => ({ kind: t.kind, lengthM: t.length_m, gainFt: t.gain_ft, start: [t.start.lon, t.start.lat], days: t.days.map((d) => d.length_m), box: boxOf(t.days.flatMap((d) => d.line)) });

function same(a: Facts, b: Facts): boolean {
  const near = (x: number, y: number, by = 1) => Math.abs(x - y) < by;
  return a.kind === b.kind && near(a.lengthM, b.lengthM) && (a.gainFt === null || b.gainFt === null ? a.gainFt === b.gainFt : near(a.gainFt, b.gainFt))
    && !!a.start && !!b.start && near(a.start[0], b.start[0], CLOSE_DEG) && near(a.start[1], b.start[1], CLOSE_DEG)
    && a.days.length === b.days.length && a.days.every((d, i) => near(d, b.days[i]!)) && a.box.every((v, i) => near(v, b.box[i]!, CLOSE_BOX_DEG));  // two walks from one start can be as long
}

/** The saved trip that is this one, found by another search. */
export function savedLike(saved: SavedTrip[], region: string, t: FeedTrip | Candidate): SavedTrip | undefined {
  const facts = "trip_id" in t ? ofCard(t) : ofTrip(t);
  return saved.find((rec) => { const c = rec.run?.region === region ? rec.run.candidates[rec.index - 1] : undefined; return !!c && same(ofTrip(c), facts); });
}
