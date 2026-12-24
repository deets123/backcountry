// Where someone is on their hike: which pass of the route, which day, what's left and what's next. Pure math on the
// phone from one GPS fix and how far they had got; nothing here needs the network.
import { cumulativeFeet, interp } from "./elevation";
import { OFF_ROUTE_M, ROUGH_M, type Fix } from "./gps";
import { RouteLine } from "./routeline";
import { dayStops, stopText, tripDays } from "./stops";
import type { Candidate } from "./types";

/** How far along they are taken to be, for telling two passes of the same trail apart, and the furthest they got. */
export interface Progress {
  anchorM: number; furthestM: number;
  /** False when the last long jump landed where the route comes through twice: how far they got is then a guess, and
   * `furthestM` waits until it's settled. */
  sure?: boolean;
  /** A place far from the last one, seen once: it counts when the next position agrees. */
  jumpM?: number;
}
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

const HERE_M = 50;         // still on this stretch of trail, however well another one fits
const TURNED_BACK_M = 400;  // this far behind isn't GPS wobble or a turnaround: they went back
const BEHIND_COST = 3;      // going on is likelier than going back
const SAME_M = 100;
const AT_CAMP_M = 150;
const AHEAD_M = 30;         // a stop nearer than this is here, not next
const CAMPS = new Set(["camp_site", "camp_pitch"]);

/** Progress after a position at `alongM`; `twice` when the route also comes through there at another mile. */
function advance(p: Progress, alongM: number, twice: boolean): Progress {
  const jump = Math.abs(alongM - p.anchorM) > TURNED_BACK_M;
  if (jump && !(p.jumpM !== undefined && Math.abs(alongM - p.jumpM) <= TURNED_BACK_M)) return { ...p, jumpM: alongM };
  // A small step back keeps the anchor: otherwise the way back from a turnaround is followed as going backwards.
  if (alongM <= p.anchorM && p.anchorM - alongM <= TURNED_BACK_M && p.sure !== false) return p.jumpM === undefined ? p : without(p);
  const sure = twice ? !jump && p.sure !== false : true;
  return { anchorM: Math.abs(alongM - p.anchorM) <= TURNED_BACK_M ? Math.max(alongM, p.anchorM) : alongM,
    furthestM: sure ? Math.max(p.furthestM, alongM, jump ? p.jumpM ?? 0 : 0) : p.furthestM, ...(sure ? {} : { sure }) };
}
const without = ({ jumpM: _, ...p }: Progress): Progress => p;

export function track(c: Candidate, fix: Fix, p: Progress, line: RouteLine = RouteLine.of(c)): { track: Track; progress: Progress } {
  const rough = fix.accuracyM > ROUGH_M, near = Math.min(OFF_ROUTE_M, Math.max(HERE_M, 3 * fix.accuracyM));
  // The stretch they were on stays in the running while they're anywhere near it. By best fit alone, one noisy position
  // at the trailhead puts someone on a loop's last mile.
  const passes = line.passes(fix.lon, fix.lat), known = (s: { alongM: number }) => passes.some((x) => Math.abs(x.alongM - s.alongM) < SAME_M);
  passes.push(...line.passes(fix.lon, fix.lat, p.anchorM - TURNED_BACK_M, p.anchorM + TURNED_BACK_M).filter((s) => s.offM <= near && !known(s)));
  const cost = (m: number) => (m >= p.anchorM ? m - p.anchorM : BEHIND_COST * (p.anchorM - m));
  const pick = passes.reduce((a, b) => (cost(b.alongM) < cost(a.alongM) ? b : a));
  if (pick.offM > OFF_ROUTE_M) return { track: { on: false, offM: Math.min(...passes.map((s) => s.offM)), rough }, progress: p };
  const alongM = pick.alongM;
  const other = passes.filter((s) => Math.abs(s.alongM - alongM) > TURNED_BACK_M)
    .reduce<number | null>((best, s) => (best === null || cost(s.alongM) < cost(best) ? s.alongM : best), null);
  const progress = rough ? p : advance(p, alongM, other !== null);

  const days = tripDays(c);
  const camp = c.plan?.camps.find((cp) => Math.abs(cp.dist_m - alongM) <= AT_CAMP_M) ?? null;
  const day = (camp ? days[camp.index] : days.find((d) => alongM <= d.end_m)) ?? days[days.length - 1]!;
  const cum = cumulativeFeet(c.profile);
  const stops = dayStops(c, day), end = stops[stops.length - 1]!;
  const ahead = stops.find((s) => "features" in s && s.at_m - alongM > AHEAD_M);
  return { progress, track: {
    on: true, alongM, day: day.index, days: days.length, atCamp: camp?.index ?? null,
    toEndM: Math.max(0, day.end_m - alongM), endLabel: stopText(end),
    climbFt: cum ? Math.max(0, interp(day.end_m, cum.d, cum.G) - interp(alongM, cum.d, cum.G)) : null,
    next: ahead && "features" in ahead ? { text: stopText(ahead), inM: ahead.at_m - alongM,
      water: ahead.features.some((f) => !CAMPS.has(f.kind) && !f.kind.startsWith("usfs")) } : null,
    otherM: other, rough } };
}
