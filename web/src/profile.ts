import { dayColor } from "./basemaps";
import { interp } from "./elevation";
import { FT_PER_M } from "./format";
import type { TripDay } from "./stops";
import type { Candidate } from "./types";

const W = 340, H = 84, PAD = 4;
const MIN_SPAN_M = 100;  // a nearly flat trip is drawn nearly flat, not stretched into mountains

/** One day's elevation, filled in the day's color, on the height scale of the whole trip so days can be compared. */
export function dayProfileSvg(c: Candidate, day: TripDay, markerM: number | null = null): string {
  const p = c.profile;
  if (!p || p.d_m.length < 2 || p.z_m.some((z) => z == null)) return `<p class="note">Elevation unknown for this route.</p>`;
  const z_m = p.z_m as number[];
  const at = (m: number): [number, number] => [m, interp(m, p.d_m, z_m)];
  const inside = p.d_m.map((d, i): [number, number] => [d, z_m[i]!]).filter(([d]) => d > day.start_m && d < day.end_m);
  const pts = [at(day.start_m), ...inside, at(day.end_m)];
  const lo = z_m.reduce((a, b) => Math.min(a, b)), hi = z_m.reduce((a, b) => Math.max(a, b)), span = Math.max(hi - lo, MIN_SPAN_M);
  const x = (d: number) => (((d - day.start_m) / (day.end_m - day.start_m || 1)) * W).toFixed(1);
  const y = (z: number) => (H - PAD - ((z - lo) / span) * (H - 2 * PAD)).toFixed(1);
  const line = pts.map(([d, z], i) => `${i ? "L" : "M"}${x(d)},${y(z)}`).join(" ");
  const heights = pts.map(([, z]) => z), feet = (z: number) => Math.round(z * FT_PER_M).toLocaleString("en-US");
  const range = `${feet(heights.reduce((a, b) => Math.min(a, b)))} to ${feet(heights.reduce((a, b) => Math.max(a, b)))} ft`;
  const here = markerM !== null && markerM >= day.start_m && markerM <= day.end_m
    ? `<line class="you" x1="${x(markerM)}" x2="${x(markerM)}" y1="0" y2="${H}"/>` : "";
  return `<svg class="profile" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Elevation, ${range}">`
    + `<path d="${line} L${W},${H} L0,${H} Z" fill="${dayColor(day.index)}"/>${here}</svg><p class="note height">${range}${here ? ". The line is where you are." : ""}</p>`;
}
