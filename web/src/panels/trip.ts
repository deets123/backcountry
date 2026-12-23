import { geojsonUrl, gpxUrl } from "../api";
import { M_PER_MI, miles, shortDate } from "../format";
import { whereText } from "../gps";
import type { SavedTrip } from "../offline/db";
import { estimate, megabytes, tileList, tripBox } from "../offline/tiles";
import { currentCandidate } from "../selectors";
import type { State, Store } from "../store";
import { startName, tripName } from "../tripname";
import type { Candidate, Run } from "../types";
import { renderChat } from "./chat";
import { esc, kindName, knownGapsHtml, levelName, notesHtml } from "./common";
import { segmentNames, startLabel } from "./compare";
import { bindDays, daysHtml, patchDayMarkers, type DayActions } from "./days";
import { noticesHtml } from "./notices";
import { bindUpdate, renderUpdate, type UpdateActions } from "./update";

function downloadsHtml(run: Run, c: Candidate): string {
  const days = c.plan ? c.plan.days.map((d) => `<a class="link" href="${gpxUrl(run.run_id, c.index, d.index)}" download>day ${d.index}</a>`).join(" · ") : "";
  return `<p><a class="link" href="${gpxUrl(run.run_id, c.index)}" download>Download GPX (whole trip)</a>${days ? ` · GPX for ${days}` : ""} · <a class="link" href="${geojsonUrl(run.run_id, c.index)}" download>GeoJSON</a></p>`;
}

function savedDownloadsHtml(t: SavedTrip, moved: boolean): string {
  const link = (which: string, text: string, ok: boolean) => ok ? `<a class="link" href="#" data-gpx="${which}">${text}</a>` : `${text} (not saved)`;
  const days = t.gpx.days.map((g, i) => link(String(i + 1), `day ${i + 1}`, g !== null)).join(" · ");
  return `<p>${link("whole", "Download GPX (whole trip)", t.gpx.whole !== null)}${days ? ` · GPX for ${days}` : ""}</p>`
    + (moved ? `<p class="note">These GPX files were saved with the trip: they show the original camps, not the ones you moved.</p>` : "");
}

function savedLineHtml(t: SavedTrip, run: Run): string {
  const osm = run.data_sources.find((d) => d.name.startsWith("OpenStreetMap"))?.retrieved_at ?? null;
  return `<p class="note" id="saved-line">Saved for offline ${shortDate(t.savedAt)} · trail data retrieved ${shortDate(osm)} · map tiles from USGS The National Map, ${shortDate(t.savedAt)} · ${megabytes(t.bytes)}${t.persisted ? "" : " · the browser may clear it if the phone runs low on storage"}</p>`
    + (t.complete ? "" : `<div class="warn" id="incomplete"><b>Incomplete:</b> ${t.problems.map(esc).join(" ")}</div>`);
}

function gpsLine(s: State, c: Candidate): string {
  const g = s.gps;
  return g.mode === "waiting" ? "Finding your location…" : g.mode === "error" ? `Location unavailable: ${g.message}`
    : g.mode === "on" && g.where ? whereText(g.where, c.length_m) : "";
}

function progressText(p: NonNullable<State["saving"]>): string {
  return `Saving map tiles: ${p.done} / ${p.total}${p.failed ? ` · ${p.failed} failed` : ""}`;
}

function gpsHtml(s: State, c: Candidate, saved: SavedTrip | null): string {
  const g = s.gps;
  const line = gpsLine(s, c);
  const canCamp = g.mode === "on" && g.where?.onRoute === true;
  const campBtn = saved && c.plan?.camps.length ? `<button class="primary" id="camp-here"${canCamp ? "" : " disabled"}>Camp here</button>` : "";
  return `<div class="row"><button class="primary" id="locate">${g.mode === "off" ? "Show my location" : "Stop showing my location"}</button>${campBtn}</div>
<p class="status${g.mode === "error" ? " error" : ""}" id="gps-line">${esc(line)}</p>`;
}

function saveHtml(s: State, c: Candidate, saved: SavedTrip | null): string {
  if (s.saving) {
    if (s.run && s.saving.id === `${s.run.run_id}-${c.index}`) {
      return `<p class="status"><span id="save-progress">${progressText(s.saving)}</span> <button class="link" id="save-cancel">Cancel</button></p>`;
    }
    return `<p class="note">Another trip is being saved (${s.saving.done} / ${s.saving.total}); save this one when it's done.</p>`;
  }
  const again = saved !== null && (!saved.complete || s.tilesMissing);
  const box = tripBox(c);
  if ((saved && !again) || s.offline || !box) return "";
  const est = estimate(tileList(box));
  return `<button class="primary" id="save-offline">${again ? "Save again" : "Save for offline"}<small>about ${est.count} map tiles, ${megabytes(est.bytes)}</small></button>`;
}

/** One way: open the drive between the two trailheads in the phone's map app. We send only the two trailhead
 * locations; the drive time and road conditions are the map app's, never ours. */
export function shuttleHtml(c: Candidate): string {
  if (c.kind !== "one_way") return "";
  const start = c.waypoints.find((w) => w.kind === "start");
  const end = c.waypoints.find((w) => w.kind === "end");
  if (!start || !end) return "";
  const at = (w: { lat: number; lon: number }) => `${w.lat.toFixed(5)},${w.lon.toFixed(5)}`;
  const google = `https://www.google.com/maps/dir/?api=1&origin=${at(start)}&destination=${at(end)}&travelmode=driving`;
  const apple = `https://maps.apple.com/?saddr=${at(start)}&daddr=${at(end)}&dirflg=d`;
  return `<h2>Shuttle</h2>
<p class="row"><a class="button" href="${esc(google)}" target="_blank" rel="noopener">Shuttle drive in Google Maps</a>
<a class="button" href="${esc(apple)}" target="_blank" rel="noopener">Apple Maps</a></p>
<p class="note">Check road conditions; backcountry roads may be closed or need high clearance. Drive time here: unknown.</p>`;
}

/** Permits, fees, closures and rules quoted from their sources, ending with the unknown line; "Checking…" while the
 * park's notices are still being fetched; a plain note for trips saved before notices existed. */
function beforeYouGoHtml(c: Candidate, run: Run, s: State): string {
  const pending = run.search.notices_pending ? `<p class="status" id="notices-status">Checking park notices…</p>` : "";
  if (!c.notices) return `${pending}<p class="note">Permits and closures weren't checked when this trip was planned. Open it online to check.</p>`;
  return `${pending}${noticesHtml(c.notices, new Set(s.noticesNew))}`;
}

/** Where you are along the route, for the elevation; null when off it or not looking. */
function markerOf(s: State): number | null {
  const where = s.gps.mode === "on" ? s.gps.where : null;
  return where?.onRoute ? where.alongM : null;
}

function factsHtml(c: Candidate): string {
  const days = c.plan?.days.length ?? 1;
  const facts = [[`${(c.length_m / M_PER_MI).toFixed(1)} mi`, `${days} day${days === 1 ? "" : "s"}`],
    [c.gain_ft == null ? "Unknown" : `${Math.round(c.gain_ft).toLocaleString("en-US")} ft`, "climbing"]];
  if ("level" in c) facts.push([c.level ? levelName(c.level) : "Unknown", days === 1 ? "difficulty" : "hardest day"]);
  return `<dl class="facts">${facts.map(([v, k]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join("")}</dl>`;
}

function whereFrom(c: Candidate, run: Run, s: State): string {
  const start = startName(c) ?? startLabel(run.request.trailhead, s.trailheads);
  const shape = kindName(c.kind);
  return `${shape[0]!.toUpperCase()}${shape.slice(1)} from ${start}`;
}

/** What the route is made of: every trail in order, road miles, and miles walked twice. */
function routeDetailsHtml(c: Candidate): string {
  return `<details data-key="route"><summary>Route details</summary><p class="note">${esc(segmentNames(c).join(", then "))}</p>
<p class="note">${miles(c.length_m)} in all. On roads: ${miles(c.road_m)}.${c.repeated_m ? ` Walked twice: ${miles(c.repeated_m)}.` : ""}</p></details>`;
}

export function renderTrip(s: State): string {
  const run = s.run;
  const c = currentCandidate(s);
  if (!run || !c) return `<button class="link" id="back-compare">Back</button><h1>Trip</h1><p class="note">This trip isn't open any more. Go back and pick one.</p>`;
  const saved = s.savedId ? s.saved.find((t) => t.id === s.savedId) ?? null : null;
  const sources = run.data_sources.map((d) => `${esc(d.name)} (retrieved ${esc(d.retrieved_at ?? "unknown")})`).join("; ");
  const hasJunctions = c.waypoints.some((w) => w.kind === "junction");
  const status = [s.status, s.error].filter(Boolean).join(" ");
  const chat = renderChat(s);
  return `
<button class="link" id="back-compare">Back</button>
<h1>${esc(tripName(run, c))}</h1>
<p class="note">${esc(whereFrom(c, run, s))}</p>
${factsHtml(c)}
${run.copied_from ? `<p class="note" id="copied-from">Copied from ${esc(run.copied_from.name)}</p>` : ""}
${saved ? savedLineHtml(saved, run) : ""}
${saved && s.tripUpdate?.id === saved.id ? renderUpdate(s.tripUpdate) : ""}
${s.mapNote ? `<p class="note" id="map-note">${esc(s.mapNote)}</p>` : ""}
${notesHtml(c.notes)}
${daysHtml(c, s.day, { editable: saved !== null, markerM: markerOf(s) })}
<h2>Before you go</h2>${beforeYouGoHtml(c, run, s)}
${shuttleHtml(c)}
<h2>On the trail</h2>${gpsHtml(s, c, saved)}
${hasJunctions ? `<label><input type="checkbox" id="junctions"${s.junctions ? " checked" : ""}> Show trail junctions on the map</label>` : ""}
<h2>About this route</h2>${routeDetailsHtml(c)}
<details id="files" data-key="files"><summary>GPX files</summary>${saved ? savedDownloadsHtml(saved, s.campsM !== null) : downloadsHtml(run, c)}</details>
<button class="link" id="replan"${s.offline ? " disabled" : ""}>Change the settings</button>
${chat}
<p class="note">Data: ${sources}.</p>
${knownGapsHtml(run.known_gaps)}
<div class="page-bar">${status ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(status)}</p>` : ""}
<div class="page-bar-row">${saveHtml(s, c, saved)}${chat ? `<button class="primary quiet" id="to-chat">Chat</button>` : ""}<button class="primary quiet" id="to-files">GPX</button></div></div>`;
}

/** Updates the GPS line, Camp here, the profile marker and save progress in place, so a GPS fix or a saved
 * tile doesn't rebuild the panel under the user's finger. Returns false when a full render is needed. */
export function patchTrip(root: HTMLElement, prev: State, s: State): boolean {
  const c = currentCandidate(s);
  if (!c || s.gps.mode !== prev.gps.mode || (s.saving === null) !== (prev.saving === null) || s.saving?.id !== prev.saving?.id) return false;
  if (s.saving) {
    const el = root.querySelector("#save-progress");
    if (!el) return false;
    el.textContent = progressText(s.saving);
  }
  if (s.gps !== prev.gps) {
    const line = root.querySelector("#gps-line");
    if (!line) return false;
    line.textContent = gpsLine(s, c);
    const camp = root.querySelector<HTMLButtonElement>("#camp-here");
    if (camp) camp.disabled = !(s.gps.mode === "on" && s.gps.where?.onRoute === true);
    patchDayMarkers(root, c, markerOf(s));
  }
  return true;
}

export interface TripActions extends UpdateActions, DayActions {
  backToCompare(): void; replan(): void; showJunctions(show: boolean): void; save(): void; cancelSave(): void;
  toggleGps(): void; campHere(): void; resetCamps(): void; downloadSaved(which: string): void;
}

export function bindTrip(root: HTMLElement, _store: Store, actions: TripActions): void {
  const on = (sel: string, fn: () => void) => root.querySelector(sel)?.addEventListener("click", fn);
  on("#back-compare", () => actions.backToCompare());
  bindUpdate(root, actions);
  bindDays(root, actions);
  on("#to-chat", () => { root.querySelector("#chat")?.scrollIntoView(); root.querySelector<HTMLElement>("#chat-input")?.focus({ preventScroll: true }); });
  on("#to-files", () => { const f = root.querySelector<HTMLDetailsElement>("#files"); if (f) { f.open = true; f.scrollIntoView(); } });
  on("#replan", () => actions.replan());
  on("#save-offline", () => actions.save());
  on("#save-cancel", () => actions.cancelSave());
  on("#locate", () => actions.toggleGps());
  on("#camp-here", () => actions.campHere());
  on("#reset-camps", () => actions.resetCamps());
  root.querySelector<HTMLInputElement>("#junctions")?.addEventListener("change", (e) => actions.showJunctions((e.target as HTMLInputElement).checked));
  root.querySelectorAll<HTMLAnchorElement>("[data-gpx]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); actions.downloadSaved(a.dataset.gpx!); }));
}
