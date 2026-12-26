// Every hiked trip's elevation, end to end, oldest first, in the colors of its days. Each hike is its own small picture, so
// years of them aren't one huge one. It fills the page's width, and scrolls sideways once the hikes need more room.
import { dayColor } from "../basemaps";
import { M_PER_MI } from "../format";
import type { StatHike } from "../hikelog";
import { esc } from "./common";

export const PX_PER_MI = 8;
const H = 180, TOP = 4, FOOT = 12;       // the lowest point still has some ground under it
const MIN_SPAN_FT = 1000;                // a flat hike is drawn flat
const YEAR_PX = 40, GAP = 3;             // room a year needs under the picture; between two hikes (styles.css)

const feetOf = (h: StatHike) => h.days.flatMap((d) => d.profile.map(([, z]) => z));
const drawn = (hikes: StatHike[]) => hikes.filter((h) => h.counted && h.length_m > 0);

/** The lowest and highest feet of all of them, or null when none are known. */
function heights(hikes: StatHike[]): [number, number] | null {
  let lo = Infinity, hi = -Infinity;
  for (const h of drawn(hikes)) for (const z of feetOf(h)) if (z !== null) { if (z < lo) lo = z; if (z > hi) hi = z; }
  return lo <= hi ? [lo, hi] : null;
}

/** The pictures side by side, for a strip that scrolls; empty when there's nothing to draw. `hikes`: newest first. */
export function skyline(hikes: StatHike[]): string {
  const range = heights(hikes);
  if (!range) return "";
  const [lo, hi] = range, span = Math.max(hi - lo, MIN_SPAN_FT), wide = (m: number) => (m / M_PER_MI) * PX_PER_MI;
  const x = (m: number) => wide(m).toFixed(1), y = (z: number) => (H - FOOT - ((z - lo) / span) * (H - FOOT - TOP)).toFixed(1);
  const flex = (px: number, gaps = 0) => `flex:${+(px / PX_PER_MI).toFixed(3)} 0 ${+(px + gaps * GAP).toFixed(2)}px`;  // wider when there's room, never narrower
  const picture = (h: StatHike) => {
    const paths: string[] = [], w = wide(h.length_m);
    for (const d of h.days) {
      let part: [number, number][] = [];
      const draw = () => {  // up to where the feet aren't known: nothing is drawn across
        if (part.length > 1) paths.push(`<path fill="${dayColor(d.index)}" d="${part.map(([m, z], i) => `${i ? "L" : "M"}${x(m)},${y(z)}`).join("")}L${x(part[part.length - 1]![0])},${H}L${x(part[0]![0])},${H}Z"/>`);
        part = [];
      };
      for (const [m, z] of d.profile) { if (z === null) draw(); else part.push([m, z]); }
      draw();
    }
    return `<div class="sky-hike" data-to="${esc(h.hike_id)}" style="${flex(w)}"><svg viewBox="0 0 ${w.toFixed(2)} ${H}" preserveAspectRatio="none">${paths.join("")}</svg></div>`;
  };
  // by year, so that the year stays in sight while its hikes are
  const years = new Map<string, StatHike[]>();
  for (const h of drawn(hikes).reverse()) { const y = h.started_on.slice(0, 4); years.set(y, [...(years.get(y) ?? []), h]); }
  return [...years].map(([year, of], i) => {
    const px = of.reduce((n, h) => n + wide(h.length_m), 0), label = px >= YEAR_PX || i === years.size - 1 ? `<span class="sky-year">${esc(year)}</span>` : "";
    return `<div class="sky-group" style="${flex(px, of.length - 1)}"><div class="sky-hikes">${of.map(picture).join("")}</div>${label}</div>`;
  }).join("");
}

/** What's written under it: how high it goes, and which hikes it can't show. */
export function skylineNote(hikes: StatHike[]): string {
  const range = heights(hikes), all = drawn(hikes), say = (z: number) => Math.round(z).toLocaleString("en-US"), count = (n: number) => `${n} hike${n === 1 ? "" : "s"}`;
  const none = all.filter((h) => feetOf(h).every((z) => z === null)).length, some = all.filter((h) => feetOf(h).includes(null)).length - none;
  return [range ? `${say(range[0])} to ${say(range[1])} ft` : "", none ? `${count(none)} with unknown elevation` : "", some ? `${count(some)} with elevation unknown in places` : ""].filter(Boolean).join(". ");
}
