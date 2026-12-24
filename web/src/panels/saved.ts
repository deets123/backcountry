import { M_PER_MI, miles, shortLocalDate } from "../format";
import { megabytes } from "../offline/tiles";
import type { SavedTrip } from "../offline/db";
import type { State } from "../store";
import { tripName } from "../tripname";
import { esc, kindName } from "./common";

export function renderSaved(s: State): string {
  const status = [s.status, s.error].filter(Boolean).join(" ");
  const head = `<h1>Saved trips</h1>`
    + (status ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(status)}</p>` : "");
  const beta = s.me?.beta === true;
  const here = new Set(s.saved.map((t) => t.id));
  const elsewhere = beta && !s.offline ? (s.myTrips ?? []).filter((m) => !here.has(m.trip_id)) : [];
  const others = elsewhere.length ? `<h2>From your other devices</h2>${elsewhere.map((m) => `<div class="card"><b>${esc(m.name)}</b>
<div class="note">${m.summary ? `${esc(kindName(m.summary.kind))}, ${miles(m.summary.length_m)}` : "Trip data no longer on the server"}</div>
<label class="note"><input type="checkbox" data-visible="${esc(m.trip_id)}"${m.visible ? " checked" : ""}> Visible to friends</label>
<div class="row">${m.summary ? `<button class="link" data-open-mine="${esc(m.trip_id)}">Open</button>` : ""}<button class="link" data-remove-mine="${esc(m.trip_id)}">Remove</button></div></div>`).join("")}` : "";
  if (!s.saved.length) return `${head}<p class="note">No saved trips yet. Open a trip and tap Save for offline.</p>${others}`;
  const visible = (id: string) => s.myTrips?.find((m) => m.trip_id === id)?.visible;
  const share = (t: SavedTrip) => {
    if (!beta) return "";
    if (t.server === "pending") return `<div class="note">Not in My trips yet</div>`;
    const v = visible(t.id);
    return v === undefined ? "" : `<label class="note"><input type="checkbox" data-visible="${esc(t.id)}"${v ? " checked" : ""}> Visible to friends</label>`;
  };
  const total = s.saved.reduce((sum, t) => sum + t.bytes, 0);
  const cards = s.saved.map((t) => {
    const c = t.run.candidates[t.index - 1];
    return `<div class="card saved-trip"><h2>${esc(c ? tripName(t.run, c) : "Trip")}</h2>
<div>${c ? `${(c.length_m / M_PER_MI).toFixed(1)} mi, from ` : ""}${esc(t.startName)}</div>
<div class="note">Saved ${shortLocalDate(t.savedAt)} · ${megabytes(t.bytes)} · ${t.complete ? "complete" : "<b>incomplete</b>"} · ${t.persisted ? "storage kept" : "may be cleared if the phone runs low on storage"}${t.campsM ? " · camps moved by you" : ""}</div>
${share(t)}
<div class="row"><button class="primary" data-open="${esc(t.id)}">Open</button>${s.hike?.tripId === t.id ? `<span class="note">Hiking now</span>` : `<button class="link" data-delete="${esc(t.id)}">Delete</button>`}</div></div>`;
  }).join("");
  return `${head}<p class="note">Map tiles for saved trips: ${megabytes(total)}.</p><div class="saved-list">${cards}</div>${others}`;
}

export interface SavedActions {
  openSaved(id: string): void; deleteSaved(id: string): void;
  setVisible(tripId: string, visible: boolean): void; openMine(tripId: string): void; removeMine(tripId: string): void;
}

export function bindSaved(root: HTMLElement, actions: SavedActions): void {
  root.querySelectorAll<HTMLElement>("[data-open]").forEach((b) => b.addEventListener("click", () => actions.openSaved(b.dataset.open!)));
  root.querySelectorAll<HTMLElement>("[data-delete]").forEach((b) => b.addEventListener("click", () => actions.deleteSaved(b.dataset.delete!)));
  root.querySelectorAll<HTMLInputElement>("[data-visible]").forEach((b) => b.addEventListener("change", () => actions.setVisible(b.dataset.visible!, b.checked)));
  root.querySelectorAll<HTMLElement>("[data-remove-mine]").forEach((b) => b.addEventListener("click", () => actions.removeMine(b.dataset.removeMine!)));
  root.querySelectorAll<HTMLElement>("[data-open-mine]").forEach((b) => b.addEventListener("click", () => actions.openMine(b.dataset.openMine!)));
}
