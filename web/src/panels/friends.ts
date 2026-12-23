// Private beta: the Friends view (requests, friends, their trips) and a friend's trip, read-only.
// Everything shown here was typed by other people (names, trip names, logins): all of it goes through esc.
import { friendGpxUrl } from "../api";
import { feet, miles } from "../format";
import type { State } from "../store";
import { currentCandidate } from "../selectors";
import type { Candidate, FriendTripView, Person, Run } from "../types";
import { esc, kindName, knownGapsHtml } from "./common";
import { noticesHtml } from "./notices";
import { bindDays, daysHtml, type DayActions } from "./days";

const who = (p: Person) => p.name ?? p.login;

// The email being typed: the view redraws when its lists arrive, and this keeps the text through that.
let draft = "";

function statusHtml(s: State): string {
  const status = [s.status, s.error].filter(Boolean).join(" ");
  return status ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(status)}</p>` : "";
}

export function renderFriends(s: State): string {
  const f = s.friends;
  const add = `<form id="friend-form" class="row"><input type="email" id="friend-email" placeholder="Their Tailscale email" autocomplete="off" required value="${esc(draft)}">
<button type="submit" class="primary">Add a friend</button></form>
<p class="note">They'll see your saved trips unless you mark them private.</p>`;
  if (!f) return `<h1>Friends</h1>${statusHtml(s)}${add}<p class="note">Loading…</p><button class="link" id="back-saved">Saved trips</button>`;
  const incoming = f.incoming.map((p) => `<div class="card"><b>${esc(who(p))}</b> wants to be friends
<div class="row"><button class="primary" data-accept="${esc(p.login)}">Accept</button><button class="link" data-decline="${esc(p.login)}">Decline</button></div></div>`).join("");
  const outgoing = f.outgoing.map((p) => `<li>${esc(p.login)} · waiting <button class="link" data-cancel="${esc(p.login)}">Cancel</button></li>`).join("");
  const friends = f.friends.map((p) => `<li>${esc(who(p))}${p.name ? ` <span class="note">${esc(p.login)}</span>` : ""} <button class="link" data-unfriend="${esc(p.login)}">Unfriend</button></li>`).join("");
  const trips = (s.friendTrips ?? []).map((t) => `<div class="card"><b>${esc(who(t.owner))}: ${esc(t.name)}</b>
<div class="note">${esc(kindName(t.summary.kind))}, ${miles(t.summary.length_m)}${t.summary.gain_ft == null ? "" : `, +${feet(t.summary.gain_ft)}`} · ${t.summary.days} day${t.summary.days === 1 ? "" : "s"}</div>
<button class="link" data-friend-trip="${esc(t.trip_id)}" data-owner="${esc(t.owner.login)}">Open</button></div>`).join("");
  return `<h1>Friends</h1>${statusHtml(s)}${add}
${incoming ? `<h2>Requests</h2>${incoming}` : ""}
${outgoing ? `<h2>Waiting for an answer</h2><ul>${outgoing}</ul>` : ""}
<h2>Your friends</h2>${friends ? `<ul>${friends}</ul>` : `<p class="note">No friends yet. Add someone by the email they use for Tailscale.</p>`}
<h2>Friends' trips</h2>${trips || `<p class="note">No trips from friends yet.</p>`}
<button class="link" id="back-saved">Saved trips</button>`;
}

export interface FriendsActions {
  request(login: string): void; accept(login: string): void; decline(login: string): void; cancel(login: string): void;
  unfriend(login: string): void; openFriendTrip(owner: string, tripId: string): void; showSaved(): void;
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
  root.querySelector("#back-saved")?.addEventListener("click", () => actions.showSaved());
}

/** Opening a friend's trip: only the view and the trip change. Your own run, selection and form stay as they were,
 * so "Back to the last results" and "Change the settings" still mean yours. */
export function openFriendTripPatch(v: FriendTripView): Partial<State> {
  return { friendTrip: v, view: "friend-trip", sheet: "half", day: null, status: "", error: null };
}

/** The one route the map draws as a trip: the friend's in their trip's view, the open candidate in the trip view. */
export function tripOnMap(s: State): Candidate | null {
  if (s.view === "friend-trip") return s.friendTrip ? friendRun(s.friendTrip).candidates[0]! : null;
  return s.view === "trip" ? currentCandidate(s) : null;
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
  if (!v) return `<h1>Friend's trip</h1>${statusHtml(s)}<button class="link" id="back-friends">Friends</button>`;
  const c = v.candidate;
  const sources = v.data_sources.map((d) => `${esc(d.name)} (retrieved ${esc(d.retrieved_at ?? "unknown")})`).join("; ");
  return `<h1>${esc(who(v.owner))}'s trip</h1>
<p><b>${esc(v.name)}</b>: ${esc(kindName(c.kind))}, ${miles(c.length_m)}${c.gain_ft == null ? "" : `, +${feet(c.gain_ft)}`}</p>
${statusHtml(s)}
<div class="row"><button class="primary" id="copy-trip">Save a copy</button><button class="link" id="back-friends">Friends</button></div>
<h2>Before you go</h2>${c.notices ? noticesHtml(c.notices) : `<p class="note">Permits and closures weren't checked when this trip was planned.</p>`}
<h2>Days</h2><p class="note">Day split as planned.</p>${daysHtml(c, s.day, { editable: false, markerM: null })}
<h2>Files</h2>${downloads(v)}
${knownGapsHtml(v.known_gaps)}
<p class="note">Data: ${sources}.</p>`;
}

export interface FriendTripActions extends DayActions { copyTrip(): void; showFriends(): void }

export function bindFriendTrip(root: HTMLElement, actions: FriendTripActions): void {
  bindDays(root, actions);
  root.querySelector("#copy-trip")?.addEventListener("click", () => actions.copyTrip());
  root.querySelector("#back-friends")?.addEventListener("click", () => actions.showFriends());
}
