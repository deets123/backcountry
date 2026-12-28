// The server gives a trip a new id each time a search finds it. A trip that is already saved is known by its route instead:
// same area, shape and start, the same length, climbing, days and camps as it was planned, over the same ground.
import type { SavedTrip } from "./offline/db";
import type { Candidate, FeedTrip } from "./types";

type At = [number, number];
/** `offM`: how far the walk itself may be from `line`, which on a card is thinned. */
interface Facts { kind: Candidate["kind"]; lengthM: number; gainFt: number | null; start: At | undefined; days: number[]; camps: At[]; line: At[]; offM: number }
const SAME_M = 5;  // the server rounds places; a card's points are on the route to within inches
const CARD_OFF_M = 120;  // a card's line is within 15 m of the route, looser on a long trip: 75 m was measured at 64 miles
const LAT_M = 111195.08;

const ofTrip = (c: Candidate): Facts => ({ kind: c.kind, lengthM: c.length_m, gainFt: c.gain_ft, start: c.geometry.coordinates[0], days: c.plan?.days.map((d) => d.length_m) ?? [c.length_m],
  camps: c.plan?.camps.map((p) => [p.lon, p.lat]) ?? [], line: c.geometry.coordinates, offM: SAME_M });
const ofCard = (t: FeedTrip): Facts => ({ kind: t.kind, lengthM: t.length_m, gainFt: t.gain_ft, start: [t.start.lon, t.start.lat], days: t.days.map((d) => d.length_m),
  camps: t.days.slice(0, -1).flatMap((d) => d.line.slice(-1)), line: t.days.flatMap((d) => d.line), offM: CARD_OFF_M });

/** Meters from a point to the stretch of line between two others. */
function offStretch(p: At, a: At, b: At): number {
  const k = LAT_M * Math.cos((p[1] * Math.PI) / 180), ax = (a[0] - p[0]) * k, ay = (a[1] - p[1]) * LAT_M, dx = (b[0] - a[0]) * k, dy = (b[1] - a[1]) * LAT_M;
  const len2 = dx * dx + dy * dy, t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}
/** Whether every point of a walk is on this line. Each point is looked for from where the last one was, so either direction is quick. */
function liesOn(points: At[], line: At[], byM: number): boolean {
  const n = line.length - 1;
  let last = 0;
  return points.every((p) => {
    for (let k = 0; k < n; k++) for (const i of [last + k, last - k]) if (i >= 0 && i < n && offStretch(p, line[i]!, line[i + 1]!) <= byM) { last = i; return true; }
    return false;
  });
}

function same(saved: Facts, found: Facts): boolean {
  const near = (x: number, y: number) => Math.abs(x - y) < 1, at = (p: At | undefined, q: At | undefined) => !!p && !!q && offStretch(p, q, q) <= SAME_M;
  const camps = (list: At[]) => list.length === saved.camps.length && list.every((p, i) => at(p, saved.camps[i]));
  return saved.kind === found.kind && near(saved.lengthM, found.lengthM) && (saved.gainFt === null || found.gainFt === null ? saved.gainFt === found.gainFt : near(saved.gainFt, found.gainFt))
    && at(saved.start, found.start) && saved.days.length === found.days.length && saved.days.every((d, i) => near(d, found.days[i]!))
    && (camps(found.camps) || camps([...found.camps].reverse()))  // the same walk the other way round is the same trip
    && liesOn(found.line, saved.line, SAME_M) && liesOn(saved.line, found.line, found.offM);  // last: the only slow part
}

/** The saved trip that is this one, found by another search. */
export function savedLike(saved: SavedTrip[], region: string, t: FeedTrip | Candidate): SavedTrip | undefined {
  const facts = "trip_id" in t ? ofCard(t) : ofTrip(t);
  return saved.find((rec) => { const c = rec.run?.region === region ? rec.run.candidates[rec.index - 1] : undefined; return !!c && same(ofTrip(c), facts); });
}
