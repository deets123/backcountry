// What someone picked on Search: the request it makes to the area feed, how it reads in words, and which filter to
// drop when it finds nothing.
import { levelName } from "./panels/common";
import { type FormState, LEVELS } from "./request";
import type { FeedRequest, Level } from "./types";

type Band = "under" | "mid" | "over";
export interface Filters {
  kind: "day_hike" | "backpacking"; nights: number; perDay: Band; total: Band; levels: Level[]; type: "any" | "loop" | "out_and_back" | "one_way";
  maxGain: number | null; noRoads: boolean; avoidPermit: boolean; campsAtSites: boolean; mustVisit: string[]; avoid: string[];
}

export const DEFAULT_FILTERS: Filters = { kind: "backpacking", nights: 2, perDay: "mid", total: "mid", levels: [], type: "any", maxGain: null, noRoads: false,
  avoidPermit: false, campsAtSites: false, mustVisit: [], avoid: [] };

export const MAX_NIGHTS = 14;
export const GAINS = [1500, 2500, 4000];
export const TYPES: [Filters["type"], string][] = [["any", "Any"], ["loop", "Loop"], ["out_and_back", "Out and back"], ["one_way", "One way"]];
/** Miles in words, and the range sent. The far end of Under and Over is ours, not theirs (see shownMisses). */
export const PER_DAY: Record<Band, { label: string; range: [number, number] }> = {
  under: { label: "Under 6", range: [2, 6] }, mid: { label: "6 to 11", range: [6, 11] }, over: { label: "Over 11", range: [11, 18] } };
export const TOTAL: Record<Band, { label: string; range: [number, number] }> = {
  under: { label: "Under 5", range: [1, 5] }, mid: { label: "5 to 10", range: [5, 10] }, over: { label: "Over 10", range: [10, 20] } };

const camping = (f: Filters) => f.kind === "backpacking";
export const milesPicked = (f: Filters) => (camping(f) ? { band: f.perDay, ...PER_DAY[f.perDay] } : { band: f.total, ...TOTAL[f.total] });

/** Null for one way, which needs a finish: that's planned from a trailhead. */
export function toFeedRequest(f: Filters, destination: string | null): FeedRequest | null {
  if (f.type === "one_way") return null;
  const range = [...milesPicked(f).range] as [number, number], bp = camping(f);
  return { kind: f.kind, nights: bp ? f.nights : null, daily: bp ? range : null, total: bp ? null : range, levels: LEVELS.filter((l) => f.levels.includes(l)), type: f.type,
    max_gain_day: f.maxGain, no_roads: f.noRoads, avoid_permit: f.avoidPermit, camps_at_sites: bp && f.campsAtSites, must_visit: f.mustVisit, avoid: f.avoid, destination };
}

/** The planner's form with these choices. Its start, camps, direction and day targets are its own and stay. */
export function toForm(f: Filters, form: FormState): FormState {
  const [lo, hi] = milesPicked(f).range, days = f.nights + 1, bp = camping(f);
  return { ...form, dayHike: !bp, total: bp ? `${lo * days}-${hi * days}` : `${lo}-${hi}`, ...(bp ? { nights: String(f.nights), daily: `${lo}-${hi}` } : {}), type: f.type,
    tripLevel: f.levels.length === 1 ? f.levels[0]! : "", maxGainDay: f.maxGain === null ? "" : String(f.maxGain), noRoads: f.noRoads, avoidPermit: f.avoidPermit, campsAtSites: bp && f.campsAtSites,
    mustVisit: f.mustVisit, avoid: f.avoid };
}

/** The same area and choices give the same text. */
export function filtersKey(region: string, r: FeedRequest): string { return JSON.stringify([region, r]); }

export function summary(f: Filters): string {
  return camping(f) ? `Backpacking, ${f.nights} night${f.nights === 1 ? "" : "s"}` : "Day hike";
}

const gainText = (ft: number) => `Up to ${ft.toLocaleString("en-US")} ft of climbing a day`;
const typeName = (t: Filters["type"]) => TYPES.find(([k]) => k === t)![1];
const levelNames = (f: Filters) => LEVELS.filter((l) => f.levels.includes(l)).map(levelName);

export function chips(f: Filters): string[] {
  return [`${milesPicked(f).label} mi${camping(f) ? " a day" : ""}`, ...levelNames(f), ...(f.type === "any" ? [] : [typeName(f.type)]), ...(f.maxGain === null ? [] : [gainText(f.maxGain)]),
    ...(f.noRoads ? ["No roads"] : []), ...(f.avoidPermit ? ["Avoid permit trails"] : []), ...(camping(f) && f.campsAtSites ? ["Mapped campsites only"] : []),
    ...f.mustVisit.map((t) => `On ${t}`), ...f.avoid.map((t) => `Avoid ${t}`)];
}

/** How many choices are on under More filters. */
export function moreCount(f: Filters): number {
  return [f.maxGain !== null, f.noRoads, f.avoidPermit, camping(f) && f.campsAtSites].filter(Boolean).length + f.mustVisit.length + f.avoid.length;
}

/** A trip's misses, without those against the far end of Under or Over: someone who asked for under 6 miles never said "2". */
export function shownMisses(misses: string[], f: Filters): string[] {
  const { band, range } = milesPicked(f);
  if (band === "mid") return misses;
  const ours = band === "under" ? `, under your ${range[0]} mi` : `, over your ${range[1]} mi`;
  return misses.filter((m) => !(/^(Day \d+ is|It's) /.test(m) && m.endsWith(ours)));
}

/** The one filter to try without when little or nothing fits: those that rule out the most trips come first, as counted
 * one at a time on real searches of Dolly Sods and Zion (PROGRESS.md, milestone 4). */
export function filterToDrop(f: Filters): { label: string; next: Filters } | null {
  if (f.mustVisit.length) return { label: f.mustVisit.join(", "), next: { ...f, mustVisit: [] } };
  if (f.levels.length) return { label: levelNames(f).join(", "), next: { ...f, levels: [] } };
  if (f.type !== "any") return { label: typeName(f.type), next: { ...f, type: "any" } };
  if (f.noRoads) return { label: "No roads", next: { ...f, noRoads: false } };
  if (camping(f) && f.campsAtSites) return { label: "Mapped campsites only", next: { ...f, campsAtSites: false } };
  if (f.maxGain !== null) return { label: gainText(f.maxGain), next: { ...f, maxGain: null } };
  if (f.avoid.length) return { label: `Avoid ${f.avoid.join(", ")}`, next: { ...f, avoid: [] } };
  if (f.avoidPermit) return { label: "Avoid permit trails", next: { ...f, avoidPermit: false } };
  return null;
}

/** Choices read back from the phone; anything that isn't one of ours becomes the usual. */
export function loadFilters(raw: unknown): Filters {
  const x = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>, d = DEFAULT_FILTERS;
  const one = <T,>(v: unknown, all: readonly T[], or: T): T => (all.includes(v as T) ? (v as T) : or);
  const names = (v: unknown) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === "string") : []), flag = (v: unknown) => v === true;
  const bands: Band[] = ["under", "mid", "over"], n = x.nights;
  return { kind: one(x.kind, ["day_hike", "backpacking"] as const, d.kind), nights: typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= MAX_NIGHTS ? n : d.nights,
    perDay: one(x.perDay, bands, d.perDay), total: one(x.total, bands, d.total), levels: LEVELS.filter((l) => names(x.levels).includes(l)), type: one(x.type, TYPES.map(([t]) => t), d.type),
    maxGain: one(x.maxGain, GAINS as (number | null)[], null), noRoads: flag(x.noRoads), avoidPermit: flag(x.avoidPermit), campsAtSites: flag(x.campsAtSites), mustVisit: names(x.mustVisit), avoid: names(x.avoid) };
}
