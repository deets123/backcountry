// Saved trips as cards: what's on this phone, what has been hiked, friends' trips, and trips saved on other devices.
import { shortLocalDate } from "../format";
import { finishOn, hikedText, localDate, sentNote } from "../hike";
import { megabytes } from "../offline/tiles";
import type { SavedTrip } from "../offline/db";
import { campsApplied } from "../selectors";
import type { State } from "../store";
import { startName, tripName } from "../tripname";
import type { Candidate, MyTrip } from "../types";
import { esc } from "./common";
import { friendCard, summaryFacts } from "./friends";
import { cardFacts, tripCard } from "./tripcard";

type Filter = State["savedFilter"];
const FILTERS: [Filter, string][] = [["all", "All"], ["to-hike", "To hike"], ["hiked", "Hiked"], ["friends", "Friends"]];
const shown = new WeakMap<SavedTrip, Candidate | null>();  // re-cutting a route for moved camps isn't free
/** The trip as its page shows it: with the camps where they were moved to. */
function candidate(t: SavedTrip): Candidate | null {
  if (!shown.has(t)) { const c = t.run.candidates[t.index - 1]; shown.set(t, c ? campsApplied(c, t.campsM, t.run) : null); }
  return shown.get(t)!;
}
const maps = (t: SavedTrip) => t.tiles.basemaps ?? ["topo"];
/** Its map needs saving again: incomplete, or from before aerial imagery was saved. */
const needsMap = (t: SavedTrip) => !t.complete || !maps(t).includes("satellite");

function share(s: State, t: SavedTrip): string {
  if (s.me?.beta !== true) return "";
  if (t.server === "pending") return `<p class="note">Not in My trips yet</p>`;
  const v = s.myTrips?.find((m) => m.trip_id === t.id)?.visible;
  return v === undefined ? "" : `<label><input type="checkbox" data-visible="${esc(t.id)}"${v ? " checked" : ""}> Visible to friends</label>`;
}

function options(s: State, t: SavedTrip): string {
  const again = needsMap(t) && !s.offline ? `<button type="button" class="link" data-resave="${esc(t.id)}">Save again</button>` : "";
  return `<div class="card-options">${share(s, t)}
<p class="note">Saved ${shortLocalDate(t.savedAt)}, ${megabytes(t.bytes)}, ${t.persisted ? "storage kept" : "may be cleared if the phone runs low on storage"}.${t.problems.length ? ` ${t.problems.map(esc).join(" ")}` : ""}${
    t.complete && needsMap(t) ? " It has the Topo map only." : ""}</p>
<div class="row">${again}${s.hike?.tripId === t.id ? "" : `<button type="button" class="link" data-delete="${esc(t.id)}">Delete</button>`}</div></div>`;
}

function hikedForm(t: SavedTrip, now: Date): string {
  const nights = candidate(t)?.plan?.camps.length ?? 0, today = localDate(now), start = finishOn(today, -nights);
  return `<div id="hiked-form" data-nights="${nights}"><div class="row"><label>Started<input type="date" name="started" value="${start}" max="${today}"></label><label>Finished<input type="date" name="finished" value="${today}" max="${today}"></label></div>
<div class="row"><button type="button" class="primary" id="hiked-save" data-trip="${esc(t.id)}">Add this hike</button><button type="button" class="link" data-hiked="">Cancel</button></div></div>`;
}

function savedCard(s: State, t: SavedTrip, now: Date): string {
  const c = candidate(t), id = esc(t.id), hikes = s.hikes.filter((h) => h.tripId === t.id), hiking = s.hike?.tripId === t.id;
  const notes = [`<p>From ${esc((c && startName(c)) ?? t.startName)}${t.campsM ? ", camps moved by you" : ""}</p>`,
    ...hikes.map((h) => `<p class="hiked">${esc(hikedText(h))}${sentNote(h) ? ` <span class="note">${sentNote(h)}</span>` : ""}</p>`), t.complete ? "" : `<p class="error">Offline map incomplete</p>`];
  const button = hiking ? `<span class="hiking-now">Hiking now</span>` : `<button type="button" class="chip-button" data-hiked="${id}">${hikes.length ? "Hiked it again" : "I hiked this"}</button>`;
  return tripCard({ name: c ? tripName(t.run, c) : "Trip", facts: c ? cardFacts(c) : "", c, basemap: maps(t).includes(s.basemap) ? s.basemap : "topo", cls: "saved-trip", open: `data-open="${id}"`,
    body: `${notes.join("")}<div class="card-buttons">${button}<button type="button" class="round small" data-more="${id}" aria-label="Options" aria-expanded="${s.cardOpen === t.id}">···</button></div>`,
    under: `${s.hikedForm === t.id && !hiking ? hikedForm(t, now) : ""}${s.cardOpen === t.id ? options(s, t) : ""}` });
}

function otherDevice(m: MyTrip): string {
  const id = esc(m.trip_id);
  return tripCard({ name: m.name, facts: m.summary ? summaryFacts(m.summary) : "Its data is no longer on the server", c: null, open: m.summary ? `data-open-mine="${id}"` : undefined,
    body: `<label><input type="checkbox" data-visible="${id}"${m.visible ? " checked" : ""}> Visible to friends</label><button type="button" class="link" data-remove-mine="${id}">Remove</button>` });
}

export function renderSaved(s: State, now = new Date()): string {
  const beta = s.me?.beta === true, filter: Filter = s.savedFilter === "friends" && !beta ? "all" : s.savedFilter;
  const status = [s.status, s.error].filter(Boolean).join(" "), hiked = (t: SavedTrip) => s.hikes.some((h) => h.tripId === t.id);
  const chips = FILTERS.filter(([k]) => beta || k !== "friends").map(([k, label]) => `<button type="button" class="chip-button" data-filter="${k}" aria-pressed="${k === filter}">${label}</button>`).join("");
  const head = `<h1>Saved trips</h1>${status ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(status)}</p>` : ""}<div class="ask" role="group" aria-label="Show">${chips}</div>`;
  if (filter === "friends") {
    const trips = (s.friendTrips ?? []).map(friendCard).join("");
    return `${head}<div class="saved-list">${trips || `<p class="note">${s.friendTrips ? "No trips from friends yet. Add friends on the Friends page." : "Loading…"}</p>`}</div>${trips ? `<p class="note">Maps: USGS The National Map.</p>` : ""}`;
  }
  const list = s.saved.filter((t) => filter === "all" || hiked(t) === (filter === "hiked"));
  const empty = !s.saved.length ? "No saved trips yet. Open a trip and tap Save for offline." : filter === "hiked" ? "No hiked trips yet. Tap I hiked this on a trip you've done." : "You've hiked every trip you saved.";
  const here = new Set(s.saved.map((t) => t.id)), elsewhere = beta && !s.offline && filter === "all" ? (s.myTrips ?? []).filter((m) => !here.has(m.trip_id)) : [];
  const total = s.saved.reduce((sum, t) => sum + t.bytes, 0);
  return `${head}<div class="saved-list">${list.length ? list.map((t) => savedCard(s, t, now)).join("") : `<p class="note">${empty}</p>`}</div>
${elsewhere.length ? `<h2>From your other devices</h2><div class="saved-list">${elsewhere.map(otherDevice).join("")}</div>` : ""}
${s.saved.length ? `<p class="note">Saved maps take ${megabytes(total)} on this phone. Maps: USGS The National Map.</p>` : ""}`;
}

export interface SavedActions {
  openSaved(id: string): void; deleteSaved(id: string): void; saveAgain(id: string): void;
  setVisible(tripId: string, visible: boolean): void; openMine(tripId: string): void; removeMine(tripId: string): void;
  filterSaved(f: Filter): void; openCard(id: string | null): void; askHiked(id: string | null): void; recordPast(id: string, startedOn: string, finishedOn: string): void;
  openFriendTrip(owner: string, tripId: string): void;
}

export function bindSaved(root: HTMLElement, get: () => State, actions: SavedActions): void {
  const each = (attr: string, fn: (value: string, el: HTMLElement) => void) =>
    root.querySelectorAll<HTMLElement>(`[data-${attr}]`).forEach((b) => b.addEventListener("click", () => fn(b.getAttribute(`data-${attr}`)!, b)));
  each("open", (id) => actions.openSaved(id));
  each("delete", (id) => actions.deleteSaved(id));
  each("resave", (id) => actions.saveAgain(id));
  each("remove-mine", (id) => actions.removeMine(id));
  each("open-mine", (id) => actions.openMine(id));
  each("filter", (f) => actions.filterSaved(f as Filter));
  each("more", (id) => actions.openCard(get().cardOpen === id ? null : id));
  each("hiked", (id) => actions.askHiked(id && get().hikedForm !== id ? id : null));
  each("friend-trip", (id, b) => actions.openFriendTrip(b.dataset.owner!, id));
  root.querySelectorAll<HTMLInputElement>("[data-visible]").forEach((b) => b.addEventListener("change", () => actions.setVisible(b.dataset.visible!, b.checked)));
  const form = root.querySelector<HTMLElement>("#hiked-form");
  if (!form) return;
  const [start, finish] = ["started", "finished"].map((n) => form.querySelector<HTMLInputElement>(`[name="${n}"]`)!) as [HTMLInputElement, HTMLInputElement];
  finish.addEventListener("input", () => { finish.dataset.byHand = "1"; });  // on the box, so it's kept when the page is drawn again
  start.addEventListener("input", () => { if (!finish.dataset.byHand) finish.value = finishOn(start.value, Number(form.dataset.nights)); });
  form.querySelector<HTMLElement>("#hiked-save")!.addEventListener("click", (e) => actions.recordPast((e.currentTarget as HTMLElement).dataset.trip!, start.value, finish.value));
}
