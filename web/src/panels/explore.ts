// Explore: the feed, ten trips to a page. It's updated in place while the search runs, so nothing moves or is replaced
// under someone reading or about to tap: new trips go below, and only words that changed are changed.
import { chips, filterToDrop, summary } from "../filters";
import type { Feed } from "../feed";
import type { SavedTrip } from "../offline/db";
import { savedLike } from "../sametrip";
import type { State } from "../store";
import type { FeedTrip } from "../types";
import { esc, notesHtml, planNoteRow } from "./common";
import { type CardState, feedCard, ofFeed, patchFeedCard } from "./feedcard";
import { type Part, patchParts } from "./parts";

const LENS = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15.5 15.5L21 21"/></svg>';
const PAGE = 10;
const page = (f: Feed | null) => f?.pages[f.page];

function head(s: State): string {
  const a = s.asked;
  const words = a ? chips(a.filters) : [], place = a?.destination;
  return `<h1 class="hidden-title">Explore</h1><button type="button" class="search-bar" id="to-search">${LENS}<span><b>${esc(place?.name ?? a?.regionName ?? "Where to?")}</b>${a ? `<span class="note">${place ? `In ${esc(a.regionName)}. ` : ""}${esc(summary(a.filters))}</span>` : ""}</span></button>${
    words.length ? `<div class="ask x-chips">${words.map((w) => `<button type="button" class="chip-button" data-search>${esc(w)}</button>`).join("")}</div>` : ""}`;
}

const starts = (n: number) => `${n.toLocaleString("en-US")} start${n === 1 ? "" : "s"}`;
const again = `<button type="button" class="primary" id="search-again">Search again</button>`;
const change = `<button type="button" class="primary quiet" data-search>Change the search</button>`;

/** What the list is doing, or how it ended, and what to do about it. */
function state(s: State): string {
  const f = s.feed, p = page(f), a = s.asked;
  const says = (words: string, buttons = "") => `<p class="status">${esc(words)}</p>${buttons}`;
  if (!f || !a) {
    const retry = s.canRetryOpen ? `<button type="button" id="retry-open" class="primary">Try again</button>` : "";
    if (!s.offline) return retry;
    return says(s.saved.length ? "Explore needs a connection. Your saved trips work offline." : "Explore needs a connection.", `${retry}${s.saved.length ? `<button type="button" class="primary quiet" id="to-saved">See saved trips</button>` : ""}`);
  }
  if (f.phase === "failed") return `<p class="status error">${esc(f.problem)}</p>${again}${change}`;
  if (f.phase === "starting") return says(`Getting the trails ready in ${f.regionName}. A big area can take a minute or two.`);
  if (f.phase === "lost") return says(f.problem ?? "", again);
  if (f.problem) return says(f.problem);
  if (!p) return says("Looking for trips.");
  if (p.status === "searching") return says(`Looking for trips. Searched ${p.starts.searched.toLocaleString("en-US")} of ${starts(p.starts.total)}.`);
  if (p.more !== "no") return "";
  const drop = filterToDrop(a.filters), nothing = !p.trips.length && f.page === 1;
  return says(nothing ? `${a.destination ? `No trips to or near ${a.destination.name} fit these settings` : `No trips fit these settings in ${f.regionName}`}. We searched from ${starts(p.starts.searched)}.` : `That's every trip we found, from ${starts(p.starts.searched)}.`,
    drop ? `<button type="button" class="primary quiet" id="drop-filter">Search without "${esc(drop.label)}"</button>` : change);
}

function pager(f: Feed | null): string {
  const p = page(f);
  if (!f || !p) return "";
  const read = Object.keys(f.pages).map(Number), last = f.phase !== "live" ? Math.max(...read) : Math.max(f.page, ...read, ...Object.values(f.pages).map((x) => x.pages_ready));
  const next = f.phase === "live" && (p.more === "yes" || (p.more === "maybe" && p.trips.length >= PAGE));
  if (last < 2 && !next) return "";
  return `<nav class="pager" aria-label="Pages">${Array.from({ length: last }, (_, i) => i + 1).map((n) =>
    `<button type="button" data-page="${n}"${n === f.page ? ' aria-current="page"' : ""} aria-label="Page ${n}">${n}</button>`).join("")}${next ? `<button type="button" data-page="${f.page + 1}">Next page</button>` : ""}</nav>`;
}

function end(f: Feed | null): string {
  const p = page(f);
  return `${notesHtml(p?.notes ?? [])}${p?.trips.length ? `<p class="note">Trails © OpenStreetMap contributors. Aerial imagery: USGS The National Map. Starts come from the map data; access and parking aren't checked.</p>` : ""}`;
}

/** Over the bottom of the list, so nothing in it moves. */
function message(s: State): string {
  return `${planNoteRow(s.planNote)}${say(s)}`;
}
function say(s: State): string {
  return s.status || s.error ? `<div class="x-message${s.error ? " error" : ""}" id="status">${esc([s.status, s.error].filter(Boolean).join(" "))}</div>` : "";
}

/** The phone's copy of a trip on the list: saved from here, or from an earlier search that found it too. */
export function savedFor(s: State, t: FeedTrip): SavedTrip | undefined {
  const run = s.feed?.opened[t.trip_id];
  return (run && s.saved.find((r) => r.id === `${run}-1`)) || (s.asked ? savedLike(s.saved, s.asked.region, t) : undefined);
}
function saveState(s: State, t: FeedTrip): NonNullable<CardState["save"]> {
  const run = s.feed?.opened[t.trip_id], id = run ? `${run}-1` : null, now = id && s.saving?.id === id ? s.saving : null;
  if (now || s.savingCard === t.trip_id) return { state: "saving", pct: now?.total ? Math.round((100 * now.done) / now.total) : 0 };
  return { state: savedFor(s, t) ? "saved" : "no" };
}

/** In a list for a place, what goes before the first of its nearby trips. The server has put every trip to the place before them. */
function nearHeading(s: State): string {
  const place = s.asked?.destination, trips = page(s.feed)?.trips ?? [];
  if (!place) return "";
  const none = s.feed!.page === 1 && trips[0]?.nearby;
  return `<div class="x-near">${none ? `<p>We found no trip to ${esc(place.name)} itself that fits these settings.</p>` : ""}<h2>Trails near ${esc(place.name)}</h2></div>`;
}
const listOf = (s: State) => `${s.feed?.key ?? ""}|${s.feed?.id ?? ""}|${s.feed?.page ?? 1}`;
const PARTS: Part[] = [["x-head", head], ["x-state", state], ["x-pager", (s) => pager(s.feed)], ["x-end", (s) => end(s.feed)], ["x-say", message]];

export function renderExplore(s: State): string {
  const trips = page(s.feed)?.trips ?? [], near = trips.findIndex((t) => t.nearby);
  const cards = trips.map((t, i) => (i === near ? nearHeading(s) : "") + feedCard(ofFeed(t, s.asked!.filters), { canOpen: true, save: saveState(s, t) })).join("");
  const part = (cls: string) => `<div class="${cls}"${cls === "x-state" || cls === "x-say" ? ' role="status"' : ""}>${PARTS.find(([c]) => c === cls)![1](s)}</div>`;
  return `<div id="explore" data-list="${esc(listOf(s))}">${part("x-head")}<div class="x-cards">${cards}</div>${part("x-state")}${part("x-pager")}${part("x-end")}${part("x-say")}</div>`;
}

/** False when it's another list or page, which is drawn afresh. */
export function patchExplore(root: ParentNode, s: State): boolean {
  const box = root.querySelector<HTMLElement>("#explore"), list = box?.querySelector(".x-cards");
  if (!box || !list || box.dataset.list !== listOf(s)) return false;
  for (const t of page(s.feed)?.trips ?? []) {
    const card = ofFeed(t, s.asked!.filters), o: CardState = { canOpen: true, save: saveState(s, t) }, there = [...list.children].find((c) => (c as HTMLElement).dataset.card === t.trip_id);
    if (there) patchFeedCard(there as HTMLElement, card, o);
    else list.insertAdjacentHTML("beforeend", (t.nearby && !list.querySelector(".x-near") ? nearHeading(s) : "") + feedCard(card, o));
  }
  patchParts(box, PARTS, s);
  return true;
}

export interface ExploreActions {
  toSearch(): void; openFeedTrip(id: string): void; saveFeedTrip(id: string): void; showFeedPage(n: number): void; searchAgain(): void; dropFilter(): void; openPlanNote(): void;
  showSaved(): void; retryOpen(): void;
}

export function bindExplore(root: ParentNode, a: ExploreActions): void {
  // one listener for the page: cards and buttons come and go under it
  root.querySelector("#explore")?.addEventListener("click", (e) => {
    const at = (q: string) => (e.target as Element).closest<HTMLElement>(q);
    const save = at("[data-save-trip]"), open = at("[data-trip]"), n = at("[data-page]");
    if (save) a.saveFeedTrip(save.dataset.saveTrip!);
    else if (open) a.openFeedTrip(open.dataset.trip!);
    else if (n) a.showFeedPage(Number(n.dataset.page));
    else if (at("#to-search, [data-search]")) a.toSearch();
    else if (at("#search-again")) a.searchAgain();
    else if (at("#drop-filter")) a.dropFilter();
    else if (at("#plan-note")) a.openPlanNote();
    else if (at("#to-saved")) a.showSaved();
    else if (at("#retry-open")) a.retryOpen();
  });
}
