// Private beta: the Friends view (requests, friends, their trips) and a friend's trip, read-only.
// Everything shown here was typed by other people (names, trip names, logins): all of it goes through esc.
import { friendGpxUrl } from "../api";
import { M_PER_MI } from "../format";
import type { State } from "../store";
import { currentCandidate, onTrip } from "../selectors";
import type { Candidate, FriendTripItem, FriendTripView, Person, Run, TripSummary } from "../types";
import { tripName } from "../tripname";
import { esc, knownGapsHtml } from "./common";
import { groupsHtml } from "./before";
import { tripCard } from "./tripcard";
import { factsHtml } from "./trip";
import { bindDays, daysHtml, type DayActions } from "./days";

const who = (p: Person) => p.name ?? p.login;

/** What a trip's summary says; unlike a card with the trip itself it knows days, not whether they were planned. */
export function summaryFacts(t: TripSummary): string {
  return `${(t.length_m / M_PER_MI).toFixed(1)} mi${t.days > 1 ? `, ${t.days - 1} night${t.days === 2 ? "" : "s"}` : ""}${t.gain_ft == null ? "" : `, ${Math.round(t.gain_ft).toLocaleString("en-US")} ft climbing`}`;
}

/** Friends' trips whose route has been fetched for the small map (null: it couldn't be). The list itself has none. */
export const friendRoutes = new Map<string, Candidate | null>();
export const routeKey = (owner: string, tripId: string) => `${owner}/${tripId}`;

/** By the trip-name rule: trips shared before it carry only the name of their start. */
function nameOf(c: Candidate, given: string): string {
  const name = tripName({ search: {} } as Run, c);
  return name.startsWith("Unnamed") ? given : name;
}

/** The card's heading; `c` once its route is here. */
export const friendTitle = (t: FriendTripItem, c?: Candidate | null) => `${who(t.owner)}'s ${c ? nameOf(c, t.name) : t.name}`;

export function friendCard(t: FriendTripItem): string {
  const c = friendRoutes.get(routeKey(t.owner.login, t.trip_id)), id = `data-friend-trip="${esc(t.trip_id)}" data-owner="${esc(t.owner.login)}"`;
  // an empty square until its route is here (app.ts fetches it when the card is scrolled to)
  return tripCard({ name: friendTitle(t, c), facts: summaryFacts(t.summary), c: c ?? null, open: id,
    map: c === undefined ? `<div class="card-map" data-route="${esc(t.trip_id)}" data-of="${esc(t.owner.login)}"></div>` : undefined });
}

// The email being typed: the view redraws when its lists arrive, and this keeps the text through that.
let draft = "";

function statusHtml(s: State): string {
  const status = [s.status, s.error].filter(Boolean).join(" ");
  return status ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(status)}</p>` : "";
}

export function renderFriends(s: State): string {
  const f = s.friends;
  const add = `<form id="friend-form"><input type="email" id="friend-email" placeholder="Their Tailscale email" autocomplete="off" required value="${esc(draft)}">
<button type="submit" class="primary">Add a friend</button></form>
<p class="note">They'll see your saved trips unless you mark them private.</p>`;
  if (!f) return `<h1>Friends</h1>${statusHtml(s)}${add}<p class="note">Loading…</p>`;
  const incoming = f.incoming.map((p) => `<div class="card"><b>${esc(who(p))}</b> wants to be friends${p.name ? `<div class="note">${esc(p.login)}</div>` : ""}
<div class="row"><button class="primary" data-accept="${esc(p.login)}">Accept</button><button class="primary quiet" data-decline="${esc(p.login)}">Decline</button></div></div>`).join("");
  const person = (p: Person, button: string) => `<li class="person"><span>${esc(who(p))}${p.name ? `<span class="note">${esc(p.login)}</span>` : ""}</span>${button}</li>`;
  const outgoing = f.outgoing.map((p) => person(p, `<button class="link" data-cancel="${esc(p.login)}">Cancel</button>`)).join("");
  const friends = f.friends.map((p) => person(p, `<button class="link" data-unfriend="${esc(p.login)}">Unfriend</button>`)).join("");
  const trips = (s.friendTrips ?? []).map(friendCard).join("");
  return `<h1>Friends</h1>${statusHtml(s)}
${incoming ? `<h2>Requests</h2>${incoming}` : ""}
<h2>Friends' trips</h2><div class="saved-list">${trips || `<p class="note">No trips from friends yet.</p>`}</div>${trips ? `<p class="note">Maps: USGS The National Map.</p>` : ""}
<h2>Your friends</h2>${friends ? `<ul class="people">${friends}</ul>` : `<p class="note">No friends yet. Add someone by the email they use for Tailscale.</p>`}
${add}
${outgoing ? `<h2>Waiting for an answer</h2><ul class="people">${outgoing}</ul>` : ""}`;
}

export interface FriendsActions {
  request(login: string): void; accept(login: string): void; decline(login: string): void; cancel(login: string): void;
  unfriend(login: string): void; openFriendTrip(owner: string, tripId: string): void;
}

export function bindFriends(root: HTMLElement, actions: FriendsActions, confirm: (q: string) => boolean): void {
  root.querySelector<HTMLFormElement>("#friend-form")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = root.querySelector<HTMLInputElement>("#friend-email")!.value.trim();
    draft = "";
    if (v) actions.request(v);
  });
  root.querySelector<HTMLInputElement>("#friend-email")?.addEventListener("input", (e) => { draft = (e.target as HTMLInputElement).value; });
  const each = (attr: string, fn: (el: HTMLElement) => void) =>
    root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((b) => b.addEventListener("click", () => fn(b)));
  each("data-accept", (b) => actions.accept(b.dataset.accept!));
  each("data-decline", (b) => actions.decline(b.dataset.decline!));
  each("data-cancel", (b) => actions.cancel(b.dataset.cancel!));
  each("data-unfriend", (b) => { if (confirm("Unfriend? You'll stop seeing each other's trips.")) actions.unfriend(b.dataset.unfriend!); });
  each("data-friend-trip", (b) => actions.openFriendTrip(b.dataset.owner!, b.dataset.friendTrip!));
}

/** Opening a friend's trip: only the view and the trip change. Your own run, selection and form stay as they were,
 * so "Back to the last results" and "Change the settings" still mean yours. */
export function openFriendTripPatch(v: FriendTripView): Partial<State> {
  return { friendTrip: v, view: "friend-trip", sheet: "half", day: null, status: "", error: null };
}

/** The one route the map draws as a trip: the friend's in their trip's view, the open candidate in the trip view. */
export function tripOnMap(s: State): Candidate | null {
  if (s.view === "friend-trip") return s.friendTrip ? friendRun(s.friendTrip).candidates[0]! : null;
  return onTrip(s.view) ? currentCandidate(s) : null;
}

/** The shared option as a run the map can draw. "shared" runs are never refreshed, updated or saved. */
export function friendRun(v: FriendTripView): Run {
  return { run_id: "shared", region: v.region, request: { trailhead: "", total: [0, 0], daily: null } as unknown as Run["request"],
    generated_at: "", start: { node: 0, how: "", snap_m: 0 },
    search: { loops_found: 0, lollipops_found: 0, stems_tried: 0, via_pairs_tried: 0, scored: 0, seconds: 0, widened: false, truncated: false,
      avoided_edges: 0, notes: [], must_visit_notes: [] },
    candidates: [{ ...v.candidate, index: 1 }], data_sources: v.data_sources, data_cut: v.data_cut, known_gaps: v.known_gaps, diff: null };
}

function downloads(v: FriendTripView): string {
  const owner = v.owner.login, c = v.candidate;
  const days = c.plan ? c.plan.days.map((d) => `<a class="link" href="${friendGpxUrl(owner, v.trip_id, d.index)}" download>day ${d.index}</a>`).join(" · ") : "";
  return `<p><a class="link" href="${friendGpxUrl(owner, v.trip_id)}" download>Download GPX (whole trip)</a>${days ? ` · GPX for ${days}` : ""}</p>`;
}

export function renderFriendTrip(s: State): string {
  const v = s.friendTrip;
  if (!v) return `<button class="link" id="back-friends">Back</button><h1>Friend's trip</h1>${statusHtml(s)}`;
  const c = v.candidate, status = [s.status, s.error].filter(Boolean).join(" ");
  const sources = v.data_sources.map((d) => `${esc(d.name)} (retrieved ${esc(d.retrieved_at ?? "unknown")})`).join("; ");
  return `<button class="link" id="back-friends">Back</button>
<h1>${esc(nameOf(c, v.name))}</h1>
<p class="note">${esc(who(v.owner))}'s trip</p>
${factsHtml(c)}
${daysHtml(c, s.day, { editable: false, markerM: null })}<p class="note">Day split as planned.</p>
<h2>Before you go</h2>${groupsHtml(c.notices, new Set(), "h3")}
<h2>About this route</h2>
<details id="files" data-key="files"><summary>GPX files</summary>${downloads(v)}</details>
<p class="note">Data: ${sources}.</p>
${knownGapsHtml(v.known_gaps)}
<div class="page-bar">${status ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(status)}</p>` : ""}
<div class="page-bar-row"><button class="primary" id="copy-trip">Save a copy</button><button class="primary quiet" id="to-files">GPX</button></div></div>`;
}

export interface FriendTripActions extends DayActions { copyTrip(): void; leaveFriendTrip(): void }

export function bindFriendTrip(root: HTMLElement, actions: FriendTripActions): void {
  bindDays(root, actions);
  root.querySelector("#copy-trip")?.addEventListener("click", () => actions.copyTrip());
  root.querySelector("#back-friends")?.addEventListener("click", () => actions.leaveFriendTrip());
  root.querySelector("#to-files")?.addEventListener("click", () => { const f = root.querySelector<HTMLDetailsElement>("#files"); if (f) { f.open = true; f.scrollIntoView(); } });
}
