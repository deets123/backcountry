// The large card on Explore and in the planner's results: the route on aerial tiles, its elevation in the days' colors, its
// facts, and Save. The tiles are ordinary lazy images under a drawn line, so a page of cards never makes a live map.
import { BASEMAPS, dayColor } from "../basemaps";
import { interp } from "../elevation";
import { type Filters, shownMisses } from "../filters";
import { FT_PER_M, M_PER_MI } from "../format";
import { startName, tidyName, tripName } from "../tripname";
import type { Candidate, FeedTrip, Level, Run } from "../types";
import { esc, levelName } from "./common";

export interface CardDay { index: number; line: [number, number][]; /** [meters from the start, feet or unknown] */ profile: [number, number | null][] }
export interface CardTrip { id: string; name: string; lengthM: number; gainFt: number | null; nights: number; level: Level | null; start: string | null; days: CardDay[]; /** What it misses. */ notes: string[]; /** Worth knowing, but nothing missed. */ asides?: string[] }
export interface CardState { canOpen: boolean; /** Left out: no Save on this card. */ save?: { state: "no" | "saving" | "saved"; pct?: number }; /** Trusted HTML: notice chips. */ chips?: string; /** The color of its line on the map beside the list. */ mark?: string }

export function ofFeed(t: FeedTrip, f: Filters): CardTrip {
  return { id: t.trip_id, name: tidyName(t.name), lengthM: t.length_m, gainFt: t.gain_ft, nights: t.nights, level: t.level, start: t.start.name && t.start.name.split(" | ")[0]!.replaceAll(" @ ", " at "),
    days: t.days, notes: shownMisses(t.misses, f) };
}

const LINE_POINTS = 300, PROFILE_POINTS = 120;

export function ofCandidate(run: Run, c: Candidate): CardTrip {
  const spans = c.plan?.days.length ? c.plan.days : [{ index: 1, start_m: 0, end_m: c.length_m }], mi = (m: number) => (m / M_PER_MI).toFixed(1);
  const p = c.profile, known = p && p.d_m.length > 1 && p.z_m.every((z) => z != null), step = c.length_m / PROFILE_POINTS;
  const profile = (a: number, b: number): [number, number | null][] => {
    const n = Math.max(1, Math.floor((b - a) / (step || 1)));
    return Array.from({ length: n + 1 }, (_, i) => { const m = a + ((b - a) * i) / n; return [m, known ? Math.round(interp(m, p.d_m, p.z_m as number[]) * FT_PER_M) : null]; });
  };
  const thin = (co: [number, number][]) => { const every = Math.max(1, Math.floor(co.length / LINE_POINTS)); return co.filter((_, i) => i % every === 0 || i === co.length - 1); };
  return { id: String(c.index), name: tripName(run, c), lengthM: c.length_m, gainFt: c.gain_ft, nights: c.plan?.camps.length ?? 0, level: c.level ?? null, start: startName(c),
    days: spans.map((s, i) => ({ index: s.index, line: thin((c.pieces[i]?.points ?? c.geometry.coordinates).map(([lon, lat]) => [lon, lat] as [number, number])), profile: profile(s.start_m, s.end_m) })),
    notes: c.plan?.violations ?? [],
    asides: [...(c.road_m >= 0.05 * M_PER_MI ? [`${mi(c.road_m)} mi on roads`] : []), ...(c.repeated_m >= 0.05 * M_PER_MI ? [`${mi(c.repeated_m)} mi walked twice`] : [])] };
}

// The picture is 3 to 2. A tile shows at no more than 200 px on a 350 px card, so it stays sharp on a phone.
const W = 300, H = 200, MARGIN = 0.09, TILES_ACROSS = 350 / 200, MAX_ZOOM = 15, MIN_WORLD = 0.12 / 4096;

/** A place on the whole map, 0 to 1 both ways. */
const world = (lon: number, lat: number): [number, number] => [(lon + 180) / 360, (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2];

export function feedMap(t: CardTrip): string {
  const pts = t.days.flatMap((d) => d.line).map(([lon, lat]) => world(lon, lat));
  if (!pts.length) return "";
  let l = 1, r = 0, top = 1, b = 0;
  for (const [x, y] of pts) { l = Math.min(l, x); r = Math.max(r, x); top = Math.min(top, y); b = Math.max(b, y); }
  const frame = (right: number) => {
    const w = Math.max((r - l) / (1 - MARGIN - right), ((b - top) / (1 - 2 * MARGIN)) * (W / H), MIN_WORLD), h = (w * H) / W, spare = 1 - (r - l) / w;
    return { w, h, x0: l - (w * spare * MARGIN) / (MARGIN + right), y0: (top + b - h) / 2 };
  };
  // Save sits in the top right corner: a route that would run under it is moved left
  const under = ({ w, h, x0, y0 }: ReturnType<typeof frame>) => pts.some(([x, y], i) => {
    const [px, py] = pts[i + 1] ?? [x, y];
    return [0, 0.25, 0.5, 0.75].some((k) => (x + (px - x) * k - x0) / w > 0.82 && (y + (py - y) * k - y0) / h < 0.27);
  });
  let at0 = frame(MARGIN);
  if (under(at0)) at0 = frame(0.2);
  const { w, h, x0, y0 } = at0;
  let z = 1;
  while (z < MAX_ZOOM && w * 2 ** z < TILES_ACROSS) z++;
  const n = 2 ** z, imgs: string[] = [], pc = (v: number) => (v * 100).toFixed(3);
  for (let y = Math.floor(y0 * n); y <= Math.floor((y0 + h) * n); y++) for (let x = Math.floor(x0 * n); x <= Math.floor((x0 + w) * n); x++) {
    const url = BASEMAPS.satellite.url.replace("{z}", String(z)).replace("{y}", String(y)).replace("{x}", String(x));
    // a hair larger than its place, or thin lines show between tiles
    imgs.push(`<img loading="lazy" decoding="async" alt="" src="${esc(url)}" style="left:${pc((x / n - x0) / w)}%;top:${pc((y / n - y0) / h)}%;width:${pc(1.004 / n / w)}%;height:${pc(1.004 / n / h)}%">`);
  }
  const at = ([lon, lat]: [number, number]) => { const [x, y] = world(lon, lat); return `${(((x - x0) / w) * W).toFixed(2)},${(((y - y0) / h) * H).toFixed(2)}`; };
  const lines = t.days.filter((d) => d.line.length).map((d) => ({ day: d.index, d: d.line.map((p, i) => (i ? "L" : "M") + at(p)).join("") }));
  const [sx, sy] = at(t.days.find((d) => d.line.length)!.line[0]!).split(",");
  return `<div class="feed-map" aria-hidden="true">${imgs.join("")}<svg viewBox="0 0 ${W} ${H}" fill="none" stroke-linejoin="round" stroke-linecap="round"><g stroke="#10201A" stroke-width="6">${
    lines.map((x) => `<path d="${x.d}"/>`).join("")}</g>${lines.map((x) => `<path data-day="${x.day}" d="${x.d}" stroke="${dayColor(x.day)}" stroke-width="3.5"/>`).join("")}<circle cx="${sx}" cy="${sy}" r="4" fill="#fff" stroke="#10201A" stroke-width="1.5"/></svg></div>`;
}

const PW = 340, PH = 44, PAD = 3, MIN_SPAN_FT = 328;  // a nearly flat trip is drawn nearly flat

export function feedProfile(t: CardTrip): string {
  const all = t.days.flatMap((d) => d.profile), ft = all.map(([, z]) => z).filter((z): z is number => z !== null);
  if (ft.length < 2) return `<p class="note feed-profile">Elevation unknown</p>`;
  const lo = Math.min(...ft), hi = Math.max(...ft), from = all[0]![0], length = all.at(-1)![0] - from || 1, span = Math.max(hi - lo, MIN_SPAN_FT);
  const x = (m: number) => (((m - from) / length) * PW).toFixed(1), y = (z: number) => (PH - PAD - ((z - lo) / span) * (PH - 2 * PAD)).toFixed(1);
  const paths: string[] = [];
  for (const d of t.days) {
    let part: [number, number][] = [];
    const draw = () => {
      if (part.length > 1) paths.push(`<path fill="${dayColor(d.index)}" d="${part.map(([m, z], i) => `${i ? "L" : "M"}${x(m)},${y(z)}`).join(" ")} L${x(part.at(-1)![0])},${PH} L${x(part[0]![0])},${PH} Z"/>`);
      part = [];
    };
    for (const [m, z] of d.profile) { if (z === null) draw(); else part.push([m, z]); }
    draw();
  }
  const say = (z: number) => Math.round(z).toLocaleString("en-US");
  return `<svg class="feed-profile" viewBox="0 0 ${PW} ${PH}" preserveAspectRatio="none" role="img" aria-label="Elevation, ${say(lo)} to ${say(hi)} ft${ft.length < all.length ? ", unknown in places" : ""}">${paths.join("")}</svg>`;
}

function facts(t: CardTrip): string {
  return [`${(t.lengthM / M_PER_MI).toFixed(1)} mi`, t.gainFt === null ? "Climbing unknown" : `${Math.round(t.gainFt).toLocaleString("en-US")} ft of climbing`,
    ...(t.nights ? [`${t.nights} night${t.nights === 1 ? "" : "s"}`] : []), t.level ? levelName(t.level) : "Difficulty unknown"].map((x) => `<span>${esc(x)}</span>`).join(" ");
}

const notes = (t: CardTrip) => t.notes.map((n) => `<li>${esc(n)}</li>`).join("");
const MARK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h12v18l-6-5-6 5z"/></svg>';
const saveLabel = (t: CardTrip, s: NonNullable<CardState["save"]>) => (s.state === "saved" ? `${t.name} is saved. Delete it` : s.state === "saving" ? `Saving ${t.name}` : `Save ${t.name}`);
const savePct = (s: NonNullable<CardState["save"]>) => (s.state === "saving" ? `${s.pct ?? 0}%` : "");

export function feedCard(t: CardTrip, o: CardState): string {
  const s = o.save, name = o.canOpen ? `<button type="button" class="card-open" data-trip="${esc(t.id)}">${esc(t.name)}</button>` : `<span class="card-name">${esc(t.name)}</span>`;
  return `<article class="feed-card" data-card="${esc(t.id)}">${feedMap(t)}${feedProfile(t)}<h2>${o.mark ? `<span class="swatch" style="background:${esc(o.mark)}"></span>` : ""}${name}</h2>${o.chips ?? ""}<p class="feed-facts">${facts(t)}</p>
<p class="note">${t.start ? `Starts at ${esc(t.start)}` : "Start not named in the map data"}</p>${t.asides?.length ? `<p class="note">${esc(t.asides.join(", "))}</p>` : ""}<ul class="feed-notes">${notes(t)}</ul>${
    s ? `<button type="button" class="card-save${s.state === "saved" ? " on" : ""}" data-save-trip="${esc(t.id)}" aria-label="${esc(saveLabel(t, s))}"${s.state === "saving" ? " disabled" : ""}>${MARK}<span>${savePct(s)}</span></button>` : ""}</article>`;
}

/** Newer words on a card that's already there. Its map, and the buttons someone may be about to tap, stay. */
export function patchFeedCard(el: HTMLElement, t: CardTrip, o: CardState): void {
  const name = el.querySelector(".card-open, .card-name"), list = el.querySelector(".feed-notes"), save = el.querySelector<HTMLButtonElement>(".card-save"), html = notes(t);
  if (name && name.textContent !== t.name) name.textContent = t.name;
  if (list && list.innerHTML !== html) list.innerHTML = html;
  if (!save || !o.save) return;
  save.classList.toggle("on", o.save.state === "saved");
  save.disabled = o.save.state === "saving";
  save.setAttribute("aria-label", saveLabel(t, o.save));
  save.querySelector("span")!.textContent = savePct(o.save);
}
