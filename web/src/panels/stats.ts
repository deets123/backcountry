// What someone has hiked: the miles, the totals, and every hike. It counts hikes, never plans, and everything on it is
// added up from the one list in hikelog.ts. Answers arrive while it's being read, so it's updated in place.
import { M_PER_MI, shortLocalDate } from "../format";
import { hikeDates, localDate, type HikeEnd } from "../hike";
import { totalsOf, type StatHike } from "../hikelog";
import { hikesNow } from "../selectors";
import type { State } from "../store";
import { esc, followStart, levelName } from "./common";
import { patchParts, setPart, type Part } from "./parts";
import { skyline, skylineNote } from "./skyline";

const mi = (m: number) => (m / M_PER_MI).toFixed(1), ft = (x: number) => `${Math.round(x).toLocaleString("en-US")} ft`;
const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`;
const PLANNED = "Miles and climbing come from the planned routes, not a GPS recording.";

/** What the page can show. The hikes wait until it's known whose they are: with a signal the server says it, and on a
 * shared phone it may be someone else than last time. */
function kindOf(s: State): "asking" | "unknown" | "none" | "hikes" {
  const known = s.log !== null && s.log.login === s.who, failed = s.logState === "failed";
  if (!s.me && !s.offline && !failed) return "asking";
  if (!known) return failed ? "unknown" : "asking";
  return hikesNow(s).length ? "hikes" : "none";
}

function head(s: State): string {
  const kind = kindOf(s), again = `<button type="button" class="link" id="stats-again">Try again</button>`;
  if (kind === "asking") return `<h1>Stats</h1><p class="note">Getting your hikes.</p>`;
  if (kind === "unknown") return `<h1>Stats</h1><p>${esc(s.logProblem ?? "Stats need a connection the first time.")}</p>${again}`;
  const old = s.logState === "failed" ? `<p class="note">${esc(s.logProblem ?? "Can't reach the server.")} This is from ${shortLocalDate(s.log!.at)}. ${again}</p>` : "";
  if (kind === "none") return `<h1>No hikes yet</h1><p>Tap Start hike on a trip when you set off, or I hiked this on a saved trip you've already done.</p><button type="button" class="primary" id="to-saved">See saved trips</button>${old}`;
  const t = totalsOf(hikesNow(s));
  if (!t.hikes) return `<h1>Stats</h1>${old}`;
  return `<h1>${Number(mi(t.lengthM)).toLocaleString("en-US", { minimumFractionDigits: 1 })} miles hiked</h1><p class="note">${count(t.hikes, "hike")}${t.hikes > 1 ? ", end to end" : ""}</p>${old}`;
}

function totals(s: State): string {
  if (kindOf(s) !== "hikes") return "";
  const all = hikesNow(s), t = totalsOf(all), h = t.hardest;
  const waiting = t.notCounted ? `<p class="note">${count(t.notCounted, "hike")} waiting to be sent ${t.notCounted === 1 ? "isn't" : "aren't"} counted yet.</p>` : "";
  if (!t.hikes) return waiting;
  const unknown = t.gainUnknown === t.hikes ? "unknown" : `${ft(t.gainFt)}${t.gainUnknown ? `<small>, and ${count(t.gainUnknown, "hike")} with unknown climbing</small>` : ""}`;
  const row = (label: string, value: string) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  return `<dl>${row("Climbing", unknown)}${row("Nights out", t.nights.toLocaleString("en-US"))}${row("Areas visited", String(t.areas))}${row("Longest day", t.longestDayM === null ? "unknown" : `${mi(t.longestDayM)} mi`)}${
    row("Hardest trip", h ? `<button type="button" id="hardest" data-to="${esc(h.hike_id)}"><span>${esc(h.name)}</span> <small>${levelName(h.level!)}</small></button>` : "unknown")}</dl>${waiting}`;
}

/** The area's name: as the server has it, else as this phone knows it. An area the server has since removed is only an id to it. */
function areaOf(s: State, h: StatHike): string {
  const named = (x: { region: string | null; region_name: string }) => (x.region_name !== x.region ? x.region_name : "");
  return named(h) || [...s.regions, ...s.recentAreas].find((r) => r.id === h.region)?.name || (s.log?.login === s.who && s.log?.hikes.filter((x) => x.region === h.region).map(named).find(Boolean)) || "";
}

function facts(h: StatHike): string {
  return [`${mi(h.length_m)} mi`, h.gain_ft === null ? "climbing unknown" : `${ft(h.gain_ft)} up`, ...(h.nights ? [count(h.nights, "night")] : []), h.level ?? "difficulty unknown"].join(", ");
}

function about(s: State, h: StatHike): string {
  const here = s.saved.some((t) => t.id === h.tripId), open = here || h.trip.available, area = areaOf(s, h);
  const name = !h.counted ? "A trip that isn't on this phone any more" : esc(h.name);
  const gone = h.counted && !open && !h.note ? "Its trip is no longer on the server." : "";
  return `<h3>${h.counted && open ? `<button type="button" class="st-open" data-logged="${esc(h.hike_id)}">${name}</button>` : name}</h3><p>${esc(hikeDates(h.started_on, h.finished_on))}</p>${
    h.counted ? `<p>${esc(facts(h))}</p>${h.complete ? "" : `<p>Stopped early, ${mi(h.length_m)} of ${mi(h.trip.length_m)} mi</p>`}` : ""}${[area, h.note, gone].filter(Boolean).map((x) => `<p class="note">${esc(x)}</p>`).join("")}
<p class="st-buttons"><button type="button" class="link" data-edit="${esc(h.hike_id)}" aria-expanded="${s.editHike === h.hike_id}">Edit</button><button type="button" class="link" data-remove-hike="${esc(h.hike_id)}">Remove</button></p>`;
}

/** Fixing a hike. Once it's open nothing but closing it draws it again: someone is typing in it. */
function form(h: StatHike, today = localDate(new Date())): string {
  const date = (name: string, label: string, value: string) => `<label>${label}<input type="date" name="${name}" value="${value}" max="${today}"></label>`;
  // without its trip here or on the server's list nobody knows how long it is: only its dates can be fixed
  const far = h.counted ? `<fieldset><legend>How far you got</legend><label><input type="radio" name="far" value="all"${h.complete ? " checked" : ""}> All of it, ${mi(h.trip.length_m)} mi</label>
<label><input type="radio" name="far" value="early"${h.complete ? "" : " checked"}> Stopped early</label><label class="st-miles">Miles walked<input type="number" name="walked" inputmode="decimal" min="0" step="0.1" value="${h.complete ? "" : mi(h.length_m)}"></label></fieldset>` : "";
  return `<div class="edit-hike" data-nights="${h.nights}"${h.walked_m === null ? "" : ` data-walked="${h.walked_m}"`}><div class="row">${date("started", "Started", h.started_on)}${date("finished", "Finished", h.finished_on)}</div>${far}
<div class="row"><button type="button" class="primary" id="edit-save" data-hike="${esc(h.hike_id)}">Save changes</button><button type="button" class="link" id="edit-cancel">Cancel</button></div></div>`;
}

/** What the form says now. */
function typed(form: HTMLElement): HikeEnd {
  const value = (q: string) => form.querySelector<HTMLInputElement>(q)?.value ?? "", far = form.querySelector<HTMLInputElement>('[name="far"]:checked')?.value;
  const walkedM = far === "all" ? null : far === "early" ? parseFloat(value('[name="walked"]')) * M_PER_MI : form.dataset.walked ? Number(form.dataset.walked) : null;
  return { startedOn: value('[name="started"]'), finishedOn: value('[name="finished"]'), walkedM };
}

/** The hikes under the totals: none while they aren't known, but the ones on this phone when the server can't be asked. */
const listed = (s: State) => (kindOf(s) === "asking" ? [] : hikesNow(s));
const listTitle = (s: State) => (listed(s).length ? `<h2>${kindOf(s) === "unknown" ? "On this phone" : "Your hikes"}</h2>` : "");
const sky = (s: State) => (kindOf(s) === "hikes" ? skyline(hikesNow(s)) : ""), skyNote = (s: State) => (kindOf(s) === "hikes" ? esc(skylineNote(hikesNow(s))) : "");
const PARTS: Part[] = [["st-head", head], ["sky", sky], ["sky-note", skyNote], ["st-totals", totals], ["st-title", listTitle], ["x-say", say]];
const row = (s: State, h: StatHike) => `<section class="st-hike" data-hike="${esc(h.hike_id)}" tabindex="-1"><div class="st-about">${about(s, h)}</div><div class="st-form">${s.editHike === h.hike_id ? form(h) : ""}</div></section>`;

function say(s: State): string {
  return s.status || s.error ? `<div class="x-message${s.error ? " error" : ""}" id="status">${esc([s.status, s.error].filter(Boolean).join(" "))}</div>` : "";
}

export function renderStats(s: State): string {
  return `<div id="stats"><div class="st-head" role="status">${head(s)}</div><div class="sky" role="img" aria-label="Elevation of every hike, end to end">${sky(s)}</div><p class="note sky-note">${skyNote(s)}</p><div class="st-totals">${totals(s)}</div><div class="st-title">${listTitle(s)}</div><div class="st-list">${listed(s).map((h) => row(s, h)).join("")}</div>
<div class="x-say" role="status">${say(s)}</div><p class="note">${PLANNED}</p></div>`;
}

/** Brings the list up to date: a hike that's still there keeps its place in the page, its buttons and the focus. */
function patchList(list: HTMLElement, s: State) {
  const there = new Map([...list.children].map((el) => [(el as HTMLElement).dataset.hike!, el]));
  let at = list.firstElementChild;
  const hikes = listed(s), ids = new Set(hikes.map((h) => h.hike_id));
  for (const [id, el] of there) if (!ids.has(id)) { if (el === at) at = el.nextElementSibling; el.remove(); }
  for (const h of hikes) {
    const el = there.get(h.hike_id);
    if (!el) { const box = list.ownerDocument.createElement("div"); box.innerHTML = row(s, h); list.insertBefore(box.firstElementChild!, at); continue; }
    setPart(el.querySelector(".st-about")!, about(s, h));
    const box = el.querySelector(".st-form")!, open = s.editHike === h.hike_id;
    if (open !== box.childElementCount > 0) box.innerHTML = open ? form(h) : "";
    if (el === at) at = at.nextElementSibling; else list.insertBefore(el, at);
  }
}

/** Updates the page in place, with the hike being read staying where it is on the screen. False when another page is shown. */
export function patchStats(root: HTMLElement, s: State): boolean {
  const box = root.querySelector<HTMLElement>("#stats"), list = box?.querySelector<HTMLElement>(".st-list");
  if (!box || !list) return false;
  const top = root.getBoundingClientRect().top, first = list.firstElementChild;
  const reading = first && first.getBoundingClientRect().top < top ? [...list.children].find((el) => el.getBoundingClientRect().bottom > top) : null, was = reading?.getBoundingClientRect().top ?? 0;
  const strip = box.querySelector<HTMLElement>(".sky")!, place = strip.scrollLeft, newest = place + strip.clientWidth >= strip.scrollWidth - 2;
  patchParts(box, PARTS, s);
  strip.scrollLeft = newest ? strip.scrollWidth : place;
  patchList(list, s);
  if (reading?.isConnected) root.scrollTop += reading.getBoundingClientRect().top - was;
  return true;
}

export interface StatsActions { openLogged(id: string): void; showSaved(): void; askLog(): void; editHike(id: string | null): void; saveHike(id: string, end: HikeEnd): void; removeHike(id: string): void }

export function bindStats(root: HTMLElement, get: () => State, a: StatsActions): void {
  const box = root.querySelector<HTMLElement>("#stats"), strip = box?.querySelector<HTMLElement>(".sky");
  if (strip) strip.scrollLeft = strip.scrollWidth;  // it opens at the newest
  // one listener for the page: its parts come and go under it
  box?.addEventListener("click", (e) => {
    const at = (q: string) => (e.target as Element).closest<HTMLElement>(q), open = at("[data-logged]"), to = at("[data-to]"), edit = at("[data-edit]"), gone = at("[data-remove-hike]"), save = at("#edit-save");
    if (open) a.openLogged(open.dataset.logged!);
    else if (edit) a.editHike(get().editHike === edit.dataset.edit ? null : edit.dataset.edit!);
    else if (at("#edit-cancel")) a.editHike(null);
    else if (save) a.saveHike(save.dataset.hike!, typed(save.closest<HTMLElement>(".edit-hike")!));
    else if (gone) a.removeHike(gone.dataset.removeHike!);
    else if (at("#to-saved")) a.showSaved();
    else if (at("#stats-again")) a.askLog();
    else if (to) {
      const el = [...box.querySelectorAll<HTMLElement>(".st-hike")].find((x) => x.dataset.hike === to.dataset.to);
      el?.scrollIntoView({ block: "center" });
      el?.focus({ preventScroll: true });
    }
  });
  box?.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement, form = el.closest<HTMLElement>(".edit-hike");
    if (!form) return;
    followStart(form, el);
    if (el.name === "walked") form.querySelector<HTMLInputElement>('[name="far"][value="early"]')!.checked = true;
  });
}
