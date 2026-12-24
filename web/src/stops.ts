// A trip's days and what you pass on each, in walking order. Pure: the same for planned, saved and friends' trips.
import { kindLabel } from "./evidence";
import { M_PER_MI } from "./format";
import { RouteLine } from "./routeline";
import { finishName, startName } from "./tripname";
import type { Camp, Candidate, Rating, RouteFeature } from "./types";

const GROUP_M = M_PER_MI / 2;  // campsites closer than this to the last one share a line

export interface TripDay {
  index: number; start_m: number; end_m: number; length_m: number; gain_ft: number | null; loss_ft: number | null;
  rating: Rating | null; planned: boolean;
}
export type Stop =
  | { kind: "campsites"; at_m: number; end_m: number; features: RouteFeature[] }
  | { kind: "feature"; at_m: number; features: [RouteFeature] }
  | { kind: "camp"; at_m: number; camp: Camp }
  | { kind: "end"; at_m: number; label: string };

/** The plan's days; a trip without a plan (a day hike) is one day covering all of it. */
export function tripDays(c: Candidate): TripDay[] {
  if (!c.plan) {
    return [{ index: 1, start_m: 0, end_m: c.length_m, length_m: c.length_m, gain_ft: c.gain_ft, loss_ft: c.loss_ft, rating: c.rating ?? null, planned: false }];
  }
  return c.plan.days.map((d) => ({ index: d.index, start_m: d.start_m, end_m: d.end_m, length_m: d.length_m, gain_ft: d.gain_ft, loss_ft: d.loss_ft,
    rating: d.rating ?? null, planned: true }));
}

export const NEAR_ROUTE_M = 150;  // the server lists what's within this of the route (features.py)
const END_M = 1;
const ON_LINE_M = 2;  // a crossing is a point of the route itself: only rounding may separate them
const isCrossing = (f: RouteFeature) => f.kind.endsWith("crossing");

/** Where a day's own line passes a feature: the miles and how far off, or null when it's further than the data looks.
 * `atEnd`: nearest to where the day starts or stops, so it belongs to the day next to it. `crossed`: false for a crossing
 * this day's line only comes near: the day doesn't cross there. */
function passing(c: Candidate, day: TripDay): (f: RouteFeature) => { dist_m: number; off_m: number; atEnd: boolean; crossed: boolean } | null {
  if (c.geometry.coordinates.length < 2) return () => null;
  const line = new RouteLine(RouteLine.of(c).slice(day.start_m, day.end_m).map(([lon, lat]) => [lon, lat]), day.length_m);
  return (f) => {
    const { snap } = line.nearest(f.lon, f.lat, null);
    if (snap.offM > NEAR_ROUTE_M) return null;
    return { dist_m: day.start_m + snap.alongM, off_m: snap.offM, atEnd: snap.alongM < END_M || snap.alongM > day.length_m - END_M,
      crossed: !isCrossing(f) || snap.offM <= ON_LINE_M };
  };
}

/** For a day with nothing listed, what the data has within 492 ft of its line all the same: things where it starts or
 * ends (listed with the next day), only crossings it doesn't make, or nothing (null). */
export function nearDay(c: Candidate, day: TripDay): "ends" | "crossing" | null {
  const pass = passing(c, day), near = c.features.map(pass).filter((p) => p !== null);
  return near.some((p) => p.crossed) ? "ends" : near.length ? "crossing" : null;
}

const unnamedCampsite = (f: RouteFeature) => (f.kind === "camp_site" || f.kind === "camp_pitch") && !f.name;

export function dayStops(c: Candidate, day: TripDay): Stop[] {
  const count = tripDays(c).length, last = day.index === count;
  // By distance, not the stored day: camps can move, and then the stored day is wrong.
  // The data gives each feature one mile, even where the route comes back past it: a day that passes one listed on
  // another day has it too, at its own mile.
  const pass = passing(c, day);
  const mine = c.features.flatMap((f): RouteFeature[] => {
    if (f.dist_m >= day.start_m && (f.dist_m < day.end_m || last)) return [f];
    const p = pass(f);
    return p && p.crossed && !p.atEnd ? [{ ...f, dist_m: p.dist_m, off_m: p.off_m }] : [];
  }).sort((a, b) => a.dist_m - b.dist_m);
  const out: Stop[] = [];
  let group: Extract<Stop, { kind: "campsites" }> | null = null;
  for (const f of mine) {
    if (!unnamedCampsite(f)) out.push({ kind: "feature", at_m: f.dist_m, features: [f] });
    else if (group && f.dist_m - group.end_m <= GROUP_M) { group.features.push(f); group.end_m = f.dist_m; }
    else { group = { kind: "campsites", at_m: f.dist_m, end_m: f.dist_m, features: [f] }; out.push(group); }
  }
  const camp = last ? undefined : c.plan?.camps[day.index - 1];
  if (camp) out.push({ kind: "camp", at_m: camp.dist_m, camp });
  if (last) out.push({ kind: "end", at_m: day.end_m, label: endLabel(c) });
  return out;
}

function endLabel(c: Candidate): string {
  if (c.kind !== "one_way") return `Back at ${startName(c) ?? "the start"}`;
  const finish = finishName(c);
  return finish ? `Finish at ${finish}` : "The finish";
}

export function stopText(s: Stop): string {
  if (s.kind === "camp") return `Camp ${s.camp.index}`;
  if (s.kind === "end") return s.label;
  if (s.kind === "campsites") {
    const n = s.features.length, spread = (s.end_m - s.at_m) / M_PER_MI;
    return `${n} mapped campsite${n === 1 ? "" : "s"}${spread >= 0.15 ? ` over the next ${spread.toFixed(1)} mi` : ""}`;
  }
  const f = s.features[0], label = kindLabel(f.kind);
  if (!f.name) return label;
  return f.kind.endsWith("crossing") ? `${f.name} crossing` : f.name;
}
