// The trip as shown: the selected candidate, with the user's moved camps applied (memoized, since
// withCamps re-cuts the whole route and the trip view re-renders on every GPS fix).
import { hikesOf, type StatHike } from "./hikelog";
import { withCamps } from "./resplit";
import type { State, View } from "./store";
import { M_PER_MI } from "./format";
import type { SavedTrip } from "./offline/db";
import { type Box, tripBox } from "./offline/tiles";
import type { Candidate, Region, Run, TrailFeatureCollection } from "./types";

let memo: { run: State["run"]; selected: number; campsM: number[]; out: Candidate } | null = null;

/** A trip is open: its own page, its Before you go or chat page, or the hike along it. */
export function onTrip(view: View): boolean {
  return view === "trip" || view === "before" || view === "chat" || view === "hike";
}

/** The planner's own pages, the form and the results: the only ones a planner search may change. */
export function onPlanner(view: View): boolean { return view === "plan" || view === "compare"; }

/** The names of an area's trails and roads, longest first. */
export function trailNamesOf(fc: TrailFeatureCollection): State["trailNames"] {
  const by = new Map<string, { m: number; road: boolean }>();
  for (const { properties: p } of fc.features) if (p.name) { const x = by.get(p.name); by.set(p.name, { m: (x?.m ?? 0) + p.length_m, road: (x?.road ?? true) && p.is_road }); }
  return [...by].sort((a, b) => b[1].m - a[1].m).map(([name, { road }]) => ({ name, road }));
}

/** An area's name, from whatever this phone knows of it. */
export function areaName(s: State, id: string): string {
  return s.regions.find((r) => r.id === id)?.name ?? s.recentAreas.find((r) => r.id === id)?.name ?? (s.asked?.region === id ? s.asked.regionName : null) ?? "this area";
}

let hikesMemo: { of: Pick<State, "log" | "hikes" | "saved" | "who">; out: StatHike[] } | null = null;

/** Every hike of whoever uses this phone, newest first: the server's list when it's known, and what it doesn't have yet. */
export function hikesNow(s: State): StatHike[] {
  const m = hikesMemo?.of;
  if (m && m.log === s.log && m.hikes === s.hikes && m.saved === s.saved && m.who === s.who) return hikesMemo!.out;
  const log = s.log && s.log.login === s.who ? s.log.hikes : null, mine = s.hikes.filter((r) => r.by === undefined || r.by === s.who);
  const out = hikesOf(log, mine, s.saved, s.log?.at);
  hikesMemo = { of: { log: s.log, hikes: s.hikes, saved: s.saved, who: s.who }, out };
  return out;
}

/** One trip's hikes, the same ones Stats has. */
export function hikesOfTrip(s: State, tripId: string): StatHike[] { return hikesNow(s).filter((h) => h.tripId === tripId); }

/** Whether Saved and a trip's page would say the same about hikes: an answer that changes nothing there redraws nothing. */
export function sameHikes(a: State, b: State): boolean {
  if (a.log === b.log && a.hikes === b.hikes && a.who === b.who) return true;
  const said = (s: State) => JSON.stringify(hikesNow(s).map((h) => [h.hike_id, h.tripId, h.started_on, h.finished_on, h.walked_m, h.note]));
  return said(a) === said(b);
}

/** Whether two lists of saved trips differ in nothing but what web pages said: only a trip's row about that changes. */
export function onlyWeb(a: SavedTrip[], b: SavedTrip[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i] || [...new Set([...Object.keys(t), ...Object.keys(b[i]!)])].every((k) => k === "web" || t[k as keyof SavedTrip] === b[i]![k as keyof SavedTrip]));
}

/** The id of the trip open on the trip or Before you go page (`<run_id>-<n>`), or null. */
export function openTripId(s: State): string | null {
  return onTrip(s.view) && s.run && s.run.candidates[s.selected - 1] ? `${s.run.run_id}-${s.selected}` : null;
}

/** A trip with its camps where the user moved them; camps that don't fit it leave it as the engine made it. */
export function campsApplied(c: Candidate, campsM: number[] | null, run: Run): Candidate {
  if (!campsM || !c.plan) return c;
  try { return withCamps(c, campsM, undefined, run.difficulty_rules); } catch { return c; }
}

export function currentCandidate(s: State): Candidate | null {
  const c = s.run?.candidates[s.selected - 1];
  if (!c) return null;
  if (!s.campsM || !c.plan) return c;
  if (memo && memo.run === s.run && memo.selected === s.selected && memo.campsM === s.campsM) return memo.out;
  const out = campsApplied(c, s.campsM, s.run!);
  memo = { run: s.run, selected: s.selected, campsM: s.campsM, out };
  return out;
}

/** The bounds of a run's candidate `n`, as a region box: opening the area of a trip that came from elsewhere (a
 * friend's copy) when it isn't in this phone's region or recent lists. */
export function runBox(run: Run, n: number): Region["bbox"] | null {
  const c = run.candidates[n - 1];
  const b = c ? tripBox(c) : null;
  return b ? { west: b[0], south: b[1], east: b[2], north: b[3] } : null;
}

/** Around every one of a search's trips, with a tenth of a mile to spare. */
export function resultsBox(run: Run): Box | null {
  const all = run.candidates.map((c) => tripBox(c, M_PER_MI / 10)).filter((b): b is Box => b !== null);
  return all.length ? [Math.min(...all.map((b) => b[0])), Math.min(...all.map((b) => b[1])), Math.max(...all.map((b) => b[2])), Math.max(...all.map((b) => b[3]))] : null;
}

/** What the map shows for the picked day (null: the whole trip), with a tenth of a mile around it. */
export function dayBox(c: Candidate, day: number | null): Box | null {
  const margin = M_PER_MI / 10;
  if (day === null) return tripBox(c, margin);
  const piece = c.pieces.find((p) => p.day === day);
  return piece ? tripBox({ ...c, geometry: { type: "LineString", coordinates: piece.points.map(([lon, lat]) => [lon, lat]) } }, margin) : null;
}

/** The area a change to the open trip is planned in: the trip's own, else the one picked. */
export function planRegion(s: State): string | null {
  return s.run?.region ?? s.region;
}
