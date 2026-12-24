// A trip day by day: a button for each day, its elevation in its own color, what's behind its difficulty, and (for one
// day at a time) the stops along it. Used for your trips and, read-only, for friends' trips.
import { dayColor } from "../basemaps";
import { evidenceHtml, featureTitle } from "../evidence";
import { feet, FT_PER_M, M_PER_MI } from "../format";
import { dayProfileSvg } from "../profile";
import { dayStops, nearDay, stopText, tripDays, type Stop, type TripDay } from "../stops";
import type { Camp, Candidate, Rating } from "../types";
import { esc, levelName, notesHtml } from "./common";

const NEAR = feet(500 * FT_PER_M);
const mile = (m: number) => (m / M_PER_MI).toFixed(1);
const grouped = (ft: number) => Math.round(ft).toLocaleString("en-US");

/** What's behind a level, for the tap-to-open details: effort, the steep stretch, tagged terrain, what's unknown. */
function ratingDetails(r: Rating, startM: number, endM: number): string {
  if (r.level === null) return `<li>There is no elevation data for this day.</li>`;
  const out = [`<li>Effort score ${Math.round(r.effort ?? 0)} (Shenandoah National Park's formula: the square root of 2 × feet climbed × miles).</li>`];
  if (r.steep) out.push(`<li>Steepest climb: ${Math.round(r.steep.grade_pct)}% for ${mile(r.steep.end_m - r.steep.start_m)} mi at mile ${mile(r.steep.start_m)}.</li>`);
  for (const t of r.tagged) out.push(`<li>Tagged in OpenStreetMap: ${esc((t.reason ?? "").replace(" (tagged)", ""))} from mile ${mile(Math.max(t.start_m, startM))} to ${mile(Math.min(t.end_m, endM))}.</li>`);
  if (r.untagged_share > 0) out.push(`<li>Terrain unknown for ${Math.round(r.untagged_share * 100)}% of this day (no OpenStreetMap terrain tags there).</li>`);
  return out.join("");
}

function difficultyHtml(d: TripDay): string {
  const r = d.rating;
  if (!r) return "";  // a trip saved before levels existed
  const head = r.level === null ? "Difficulty unknown" : `${levelName(r.level)}${r.reasons.length ? `: ${esc(r.reasons.join(", "))}` : ""}`;
  return `<details class="why" data-key="why-${d.index}"><summary>${head}</summary><ul class="note">${ratingDetails(r, d.start_m, d.end_m)}</ul></details>`;
}

function dayFacts(d: TripDay): string {
  const climb = d.gain_ft == null || d.loss_ft == null ? "climbing unknown" : `${grouped(d.gain_ft)} ft up, ${grouped(d.loss_ft)} ft down`;
  return `${mile(d.length_m)} mi, ${climb}`;
}

function campHow(cp: Camp): string {
  return cp.moved ? "moved by you" : cp.pinned ? "pinned by you" : cp.site ? "at a known campsite" : "chosen for mileage";
}

function campDetails(cp: Camp): string {
  const water = cp.nearest_water
    ? `Nearest water: ${featureTitle(cp.nearest_water).toLowerCase()}, ${feet(cp.nearest_water.distance_m * FT_PER_M)} away (presence unknown).`
    : "Nearest water: none listed.";
  const where = cp.moved ? "listed along the route " : "";
  const near = cp.nearby.length ? `${cp.nearby.length} known campsite${cp.nearby.length === 1 ? "" : "s"} ${where}within ${NEAR}` : `No known campsite ${where}within ${NEAR}`;
  return `<p>At ${cp.lat.toFixed(5)}, ${cp.lon.toFixed(5)}, on ${esc(cp.on_name ?? "an unnamed trail")}. Location unverified. ${near}. ${esc(water)}</p>`;
}

function stopHtml(s: Stop, key: string): string {
  const head = (sub = "") => `<span class="mi">${mile(s.at_m)} mi</span><span>${esc(stopText(s))}${sub ? `<span class="note">${esc(sub)}</span>` : ""}</span>`;
  if (s.kind === "end") return `<li class="stop-end"><div class="stop">${head()}</div></li>`;
  const body = s.kind === "camp" ? campDetails(s.camp) : s.features.map((f) => `<p>${evidenceHtml(f)}</p>`).join("");
  return `<li class="stop-${s.kind}"><details data-key="${key}"><summary class="stop">${head(s.kind === "camp" ? campHow(s.camp) : "")}</summary><div class="stop-more">${body}</div></details></li>`;
}

function stopsHtml(c: Candidate, d: TripDay): string {
  const stops = dayStops(c, d);
  const near = nearDay(c, d);
  const none = stops.some((s) => "features" in s) ? "" : `<p class="note">${
    near === "ends" ? "The campsites or water where this day starts or ends are listed with the day before or after."
      : near === "crossing" ? "The data has a stream crossing within 492 ft of this day's route, but not on it."
        : "No campsites or water in the data within 492 ft of this day's route."}</p>`;
  return `${none}<ol class="stops">${stops.map((s, i) => stopHtml(s, `stop-${d.index}-${i}`)).join("")}</ol>
<p class="note">Campsites and water come from the map data. Whether water is there, flowing or drinkable is unknown.${c.plan?.camps.length
    ? " Camps are points on the route chosen for mileage, not known campsites, unless they say so. Legality and water: unknown." : ""}</p>`;
}

function dayHtml(c: Candidate, d: TripDay, alone: boolean, stops: boolean, markerM: number | null): string {
  return `<section class="day" data-index="${d.index}">
<div class="day-head">${alone ? "" : `<h2>Day ${d.index}</h2>`}<span class="note">${dayFacts(d)}</span></div>
<div class="day-profile">${dayProfileSvg(c, d, markerM)}</div>${difficultyHtml(d)}${stops ? stopsHtml(c, d) : ""}</section>`;
}

export function daysHtml(c: Candidate, day: number | null, opts: { editable: boolean; markerM: number | null }): string {
  const days = tripDays(c), p = c.plan;
  const picked = days.length === 1 ? days[0]! : days.find((d) => d.index === day) ?? null;
  const button = (key: string, label: string, on: boolean, color: string) =>
    `<button type="button" data-day="${key}" aria-pressed="${on}">${label}<span class="bar" style="background:${color}"></span></button>`;
  const nav = days.length === 1 ? "" : `<div class="day-nav" role="group" aria-label="Days">${button("all", "All", !picked, "var(--ink)")}${
    days.map((d) => button(String(d.index), `Day ${d.index}`, picked === d, dayColor(d.index))).join("")}</div>`;
  const notes = p ? `${notesHtml(p.notes)}${notesHtml(p.violations.map((v) => `Constraint not met: ${v}`), "note error")}${
    c.suggestion ? `<p class="note" id="suggestion">${esc(c.suggestion.text)}</p>` : ""}`
    : `<p class="note">Days weren't planned (no nights given). Change the settings to split this trip into days.</p>`;
  const edit = opts.editable && p?.camps.length
    ? `<p class="note">Drag a camp marker along the route to move it, or tap Camp here at your location.</p>${
      p.camps.some((cp) => cp.moved) ? `<button class="link" id="reset-camps">Reset camps to the planned ones</button>` : ""}` : "";
  return `${nav}<div class="days">${(picked ? [picked] : days).map((d) => dayHtml(c, d, days.length === 1, picked !== null, opts.markerM)).join("")}</div>${notes}${edit}`;
}

/** Moves the "where you are" line without redrawing the page under the user's finger. */
export function patchDayMarkers(root: HTMLElement, c: Candidate, markerM: number | null): void {
  for (const d of tripDays(c)) {
    const box = root.querySelector<HTMLElement>(`section.day[data-index="${d.index}"] .day-profile`);
    if (box) box.innerHTML = dayProfileSvg(c, d, markerM);
  }
}

export interface DayActions { pickDay(day: number | null): void }

export function bindDays(root: HTMLElement, actions: DayActions): void {
  root.querySelectorAll<HTMLElement>(".day-nav [data-day]").forEach((b) =>
    b.addEventListener("click", () => actions.pickDay(b.dataset.day === "all" ? null : Number(b.dataset.day))));
}
