// A trip as a card: a small map, its name and its facts. The map is plain tile images with the route drawn over them,
// from the lowest zoom saved with a trip, so a saved trip's card needs no signal and no card ever makes a live map.
import { BASEMAPS, dayColor } from "../basemaps";
import { M_PER_MI } from "../format";
import { tripBox } from "../offline/tiles";
import type { Basemap } from "../store";
import type { Candidate } from "../types";
import { esc, levelName } from "./common";

const Z = 12, MAX_TILES = 12, MARGIN_M = M_PER_MI / 10, MIN_SIDE = 0.12;  // sides are in tiles

/** A place in tiles at zoom 12, with its fraction. */
function xy(lon: number, lat: number): [number, number] {
  const n = 2 ** Z;
  return [((lon + 180) / 360) * n, ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * n];
}

export function cardMap(c: Candidate, basemap: Basemap): string {
  const box = tripBox(c, MARGIN_M);
  if (!box) return "";
  const [l, b] = xy(box[0], box[1]), [r, t] = xy(box[2], box[3]);
  const side = Math.max(r - l, b - t, MIN_SIDE), x0 = (l + r - side) / 2, y0 = (t + b - side) / 2;
  // Drawn from the picture's corner: tile numbers are in the thousands, too big for fine lines.
  const at = ([lon, lat]: [number, number]): [number, number] => { const [x, y] = xy(lon, lat); return [x - x0, y - y0]; };
  // Only tiles the route's own box touches: those are the ones saved with it. The square's spare edge stays plain.
  const tiles: string[] = [];
  for (let x = Math.floor(l); x <= Math.floor(r); x++) for (let y = Math.floor(t); y <= Math.floor(b); y++) {
    const url = BASEMAPS[basemap].url.replace("{z}", String(Z)).replace("{y}", String(y)).replace("{x}", String(x));
    tiles.push(`<image x="${(x - x0).toFixed(4)}" y="${(y - y0).toFixed(4)}" width="1.012" height="1.012" href="${esc(url)}"/>`);
  }
  const parts = c.pieces.length ? c.pieces.map((p, i) => ({ day: p.day ?? i + 1, co: p.points.map(([lon, lat]): [number, number] => [lon, lat]) }))
    : [{ day: 1, co: c.geometry.coordinates }];
  const step = side / 400;  // finer than the card can show
  const path = (co: [number, number][]) => {
    const pts = co.map(at), kept = pts.filter((p, i) => i === 0 || i === pts.length - 1 || i % Math.max(1, Math.floor(pts.length / 300)) === 0);
    const out: [number, number][] = [];
    for (const p of kept) { const q = out[out.length - 1]; if (!q || p === kept[kept.length - 1] || Math.hypot(p[0] - q[0], p[1] - q[1]) > step) out.push(p); }
    return out.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(4)},${y.toFixed(4)}`).join("");
  };
  const lines = parts.map((p) => ({ day: p.day, d: path(p.co) }));
  const stroke = (px: number) => ((side * px) / 96).toFixed(5);
  return `<svg class="card-map" viewBox="0 0 ${side.toFixed(5)} ${side.toFixed(5)}" preserveAspectRatio="xMidYMid slice" aria-hidden="true" fill="none" stroke-linejoin="round" stroke-linecap="round">${
    tiles.length <= MAX_TILES ? tiles.join("") : ""}<g stroke="#10201A" stroke-width="${stroke(5)}">${lines.map((x) => `<path d="${x.d}"/>`).join("")}</g>${
    lines.map((x) => `<path data-day="${x.day}" d="${x.d}" stroke="${dayColor(x.day)}" stroke-width="${stroke(3)}"/>`).join("")}</svg>`;
}

/** Miles, nights and difficulty. A trip without nights says nothing about days: a day hike and a trip whose days weren't
 * planned are stored the same way. */
export function cardFacts(c: Candidate): string {
  const facts = [`${(c.length_m / M_PER_MI).toFixed(1)} mi`], nights = c.plan?.camps.length ?? 0;
  if (nights) facts.push(`${nights} night${nights === 1 ? "" : "s"}`);
  if (c.level) facts.push(levelName(c.level).toLowerCase());
  return facts.join(", ");
}

export interface CardParts { name: string; facts: string; c: Candidate | null; basemap?: Basemap; body?: string; attrs?: string; under?: string;
  /** Attributes of the button the name becomes: tapping the card is tapping it. */
  open?: string; cls?: string; /** In place of the trip's map. */ map?: string }

/** `attrs` are the card's own; `body` sits beside the map (buttons), `under` below both. `facts` is plain text. */
export function tripCard(p: CardParts): string {
  const map = p.map ?? (p.c ? cardMap(p.c, p.basemap ?? "satellite") : "");
  const name = p.open ? `<button type="button" class="card-open" ${p.open}>${esc(p.name)}</button>` : esc(p.name);
  return `<article class="trip-card${map ? "" : " no-map"}${p.cls ? ` ${p.cls}` : ""}"${p.attrs ? ` ${p.attrs}` : ""}>${map}<div class="trip-card-text"><h3>${name}</h3><p>${esc(p.facts)}</p>${p.body ?? ""}</div>${p.under ?? ""}</article>`;
}
