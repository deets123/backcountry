// Where someone is on their hike: which pass of the route, which day, what's left and what's next. Pure math on the
// phone from one GPS fix and how far they had got; nothing here needs the network.
import { cumulativeFeet, interp } from "./elevation";
import { OFF_ROUTE_M, ROUGH_M, type Fix } from "./gps";
import { RouteLine } from "./routeline";
import { dayStops, stopText, tripDays } from "./stops";
import type { Candidate } from "./types";

/** How far along they are taken to be, for telling two passes of the same trail apart, and the furthest they got. */
export interface Progress { anchorM: number; furthestM: number }
export const NO_PROGRESS: Progress = { anchorM: 0, furthestM: 0 };

export type Track =
  | { on: false; offM: number; rough: boolean }
  | { on: true; alongM: number; day: number; days: number;
      /** At this camp: the day, miles and climbing are the next day's. */
      atCamp: number | null;
      toEndM: number; endLabel: string; climbFt: number | null;
      next: { text: string; inM: number; water: boolean } | null;
      /** Where else on the route this same place is, when it comes through twice. */
      otherM: number | null; rough: boolean };

const TURNED_BACK_M = 400;  // this far behind isn't GPS wobble or a turnaround: they went back
const BEHIND_COST = 3;      // going on is likelier than going back
const AT_CAMP_M = 150;
const AHEAD_M = 30;         // a stop nearer than this is here, not next
const CAMPS = new Set(["camp_site", "camp_pitch"]);

export function track(c: Candidate, fix: Fix, p: Progress, line: RouteLine = RouteLine.of(c)): { track: Track; progress: Progress } {
  const passes = line.passes(fix.lon, fix.lat), rough = fix.accuracyM > ROUGH_M;
  const cost = (m: number) => (m >= p.anchorM ? m - p.anchorM : BEHIND_COST * (p.anchorM - m));
  const pick = passes.reduce((a, b) => (cost(b.alongM) < cost(a.alongM) ? b : a));
  if (pick.offM > OFF_ROUTE_M) return { track: { on: false, offM: pick.offM, rough }, progress: p };
  const alongM = pick.alongM;
  // A small step back keeps the anchor: otherwise the way back from a turnaround is followed as going backwards.
  const moved = !rough && (alongM > p.anchorM || p.anchorM - alongM > TURNED_BACK_M);
  const progress = moved ? { anchorM: alongM, furthestM: Math.max(p.furthestM, alongM) } : p;

  const days = tripDays(c);
  const camp = c.plan?.camps.find((cp) => Math.abs(cp.dist_m - alongM) <= AT_CAMP_M) ?? null;
  const day = (camp ? days[camp.index] : days.find((d) => alongM <= d.end_m)) ?? days[days.length - 1]!;
  const cum = cumulativeFeet(c.profile);
  const stops = dayStops(c, day), end = stops[stops.length - 1]!;
  const ahead = stops.find((s) => "features" in s && s.at_m - alongM > AHEAD_M);
  const other = passes.filter((s) => Math.abs(s.alongM - alongM) > TURNED_BACK_M)
    .reduce<number | null>((best, s) => (best === null || cost(s.alongM) < cost(best) ? s.alongM : best), null);
  return { progress, track: {
    on: true, alongM, day: day.index, days: days.length, atCamp: camp?.index ?? null,
    toEndM: Math.max(0, day.end_m - alongM), endLabel: stopText(end),
    climbFt: cum ? Math.max(0, interp(day.end_m, cum.d, cum.G) - interp(alongM, cum.d, cum.G)) : null,
    next: ahead && "features" in ahead ? { text: stopText(ahead), inM: ahead.at_m - alongM,
      water: ahead.features.some((f) => !CAMPS.has(f.kind) && !f.kind.startsWith("usfs")) } : null,
    otherM: other, rough } };
}
