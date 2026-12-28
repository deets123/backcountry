// Search: where, then day hike or backpacking, and the questions that follow from it. Nothing is searched for until the
// button at the bottom is tapped, and Explore's list stays as it is until then.
import { type Filters, GAINS, MAX_NIGHTS, milesPicked, moreCount, PER_DAY, TOTAL, TYPES } from "../filters";
import { LEVELS } from "../request";
import { areaName } from "../selectors";
import type { State } from "../store";
import type { Level } from "../types";
import { esc, levelName, planNoteRow } from "./common";
import { type Part, patchParts, setPart } from "./parts";
import { bindSearch, renderResults, renderSearch, type SearchActions } from "./search";
import { bindTrailPicker, setPicked, trailChoices, trailPicker } from "./trailpicker";

const chip = (set: string, value: string, label: string, on: boolean, cls = "chip-button") =>
  `<button type="button" class="${cls}" data-set="${set}" data-value="${esc(value)}" aria-pressed="${on}">${label}</button>`;
const group = (title: string, chips: string, extra = "") => `<div class="s-set"><h2>${title}</h2><div class="s-chips" role="group" aria-label="${title}">${chips}</div>${extra}</div>`;
const picking = (s: State) => s.pickingArea || !s.region;

function area(s: State): string {
  if (picking(s)) return renderSearch(s);
  return `<button type="button" class="search-bar" id="change-area"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="10" r="7"/><path d="M15.5 15.5L21 21"/></svg><span><b>${esc(s.destination?.name ?? areaName(s, s.region!))}</b><span class="note">${s.destination ? `In ${esc(areaName(s, s.region!))}. ` : ""}Change where</span></span></button>`;
}
const keep = (s: State) => (s.region && s.pickingArea ? `<button type="button" class="link" id="keep-area">Keep ${esc(areaName(s, s.region))}</button>` : "");
const place = (s: State) => (s.destination && s.region ? `<button type="button" class="link" id="clear-place">Search all of ${esc(areaName(s, s.region))} instead</button>` : "");
function said(s: State): string {
  const words = [s.status, s.elevationPending ? "Adding elevation…" : "", s.error].filter(Boolean).join(" ") || (s.offline ? "Search needs a connection." : "");
  return `${words ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(words)}</p>` : ""}${s.canRetryOpen ? `<button type="button" class="primary quiet" id="retry-open">Try again</button>` : ""}`;
}

function main(s: State): string {
  const f = s.filters, bp = f.kind === "backpacking", band = milesPicked(f).band, miles = bp ? PER_DAY : TOTAL;
  const kind = (k: Filters["kind"], name: string, sub: string) => chip("kind", k, `<b>${name}</b>${sub}`, f.kind === k, "kind-button");
  return `<div class="kinds">${kind("day_hike", "Day hike", "Back by night")}${kind("backpacking", "Backpacking", "Camp along the way")}</div>
${bp ? `<div class="s-set s-step"><h2>Nights</h2><div><button type="button" class="round" data-nights="-1" aria-label="Fewer nights"${f.nights <= 1 ? " disabled" : ""}>−</button><output id="nights">${f.nights}</output><button type="button" class="round" data-nights="1" aria-label="More nights"${f.nights >= MAX_NIGHTS ? " disabled" : ""}>+</button></div></div>` : ""}
${group(bp ? "Miles per day" : "Total miles", (["under", "mid", "over"] as const).map((b) => chip("miles", b, miles[b].label, band === b)).join(""))}
${group("Difficulty", LEVELS.map((l) => chip("level", l, levelName(l), f.levels.includes(l))).join(""))}
${group("Shape", TYPES.map(([t, label]) => chip("type", t, label, f.type === t)).join(""), f.type === "one_way" ? `<p class="note">One-way trips need a finish, so you plan them from a trailhead.</p>` : "")}`;
}
const count = (s: State) => { const n = moreCount(s.filters); return n ? `<span class="note">${n} on</span>` : ""; };
function more(s: State): string {
  const f = s.filters, box = (name: string, on: boolean, label: string) => `<label><input type="checkbox" name="${name}"${on ? " checked" : ""}> ${label}</label>`;
  return `${group("Most climbing in a day", chip("gain", "", "Any", f.maxGain === null) + GAINS.map((g) => chip("gain", String(g), `${g.toLocaleString("en-US")} ft`, f.maxGain === g)).join(""))}
${box("noRoads", f.noRoads, "No roads at all")}${box("avoidPermit", f.avoidPermit, "Avoid trails that need a permit")}${f.kind === "backpacking" ? box("campsAtSites", f.campsAtSites, "Camp only at mapped campsites") : ""}`;
}
function go(s: State): string {
  const f = s.filters, words = f.type === "one_way" ? "Plan a one-way trip" : f.kind === "day_hike" ? "Show day hikes" : "Show backpacking trips";
  return `${planNoteRow(s.planNote)}<button type="button" class="primary" id="show-trips"${!s.region || s.areaBusy || s.elevationPending || s.offline ? " disabled" : ""}>${words}</button>`;
}

const PARTS: Part[] = [["s-keep", keep], ["s-place", place], ["s-said", said], ["s-main", main], ["s-count", count], ["s-more", more], ["s-go", go]];
/** What the area part is drawn from. While someone picks one, nothing that arrives may replace the box they type in. */
const areaKey = (s: State) => (picking(s) ? "picking" : JSON.stringify([s.region, areaName(s, s.region!), s.destination?.name]));

export function renderSearchPage(s: State): string {
  return `<div id="search-page"><h1>Where to?</h1><div class="s-area" data-key="${esc(areaKey(s))}">${area(s)}</div><div class="s-keep">${keep(s)}</div><div class="s-place">${place(s)}</div><div class="s-said" role="status">${said(s)}</div>
<div class="s-main">${main(s)}</div><details class="s-set" data-key="more"><summary>More filters <span class="s-count">${count(s)}</span></summary><div class="s-more">${more(s)}</div>
${trailPicker({ id: "mustVisit", label: "Trails to include", chosen: s.filters.mustVisit })}${trailPicker({ id: "avoid", label: "Trails and roads to avoid", chosen: s.filters.avoid })}</details>
<button type="button" class="nav-row" id="to-planner"><span>Plan from a trailhead<span class="note">Pick the start, exact miles, each day and your camps</span></span><span aria-hidden="true">›</span></button>
<div class="page-bar s-go">${go(s)}</div></div>`;
}

/** Updates the page in place: a box being typed in is never replaced. */
export function patchSearchPage(root: ParentNode, s: State, get: () => State, a: SearchPageActions): boolean {
  const box = root.querySelector("#search-page"), where = box?.querySelector<HTMLElement>(".s-area");
  if (!box || !where) return false;
  if (where.dataset.key !== areaKey(s)) {
    where.dataset.key = areaKey(s);
    where.innerHTML = area(s);
    bindSearch(where, get, a);
  } else if (picking(s) && !s.searching) setPart(where.querySelector("#search-results")!, renderResults(s));  // areas or an answer arrived; a search that just started says so itself, once it's slow
  patchParts(box, PARTS, s);
  setPicked(box, "mustVisit", s.filters.mustVisit); setPicked(box, "avoid", s.filters.avoid);
  return true;
}

export interface SearchPageActions extends SearchActions {
  setFilters(f: Filters): void; pickArea(on: boolean): void; clearPlace(): void; retryOpen(): void; showTrips(): void; toPlanner(): void; openPlanNote(): void;
}

export function bindSearchPage(root: ParentNode, get: () => State, a: SearchPageActions): void {
  const box = root.querySelector("#search-page");
  if (!box) return;
  const change = (over: Partial<Filters>) => a.setFilters({ ...get().filters, ...over });
  const set: Record<string, (v: string) => void> = {
    kind: (v) => change({ kind: v as Filters["kind"] }), type: (v) => change({ type: v as Filters["type"] }), gain: (v) => change({ maxGain: v ? Number(v) : null }),
    miles: (v) => change(get().filters.kind === "backpacking" ? { perDay: v as Filters["perDay"] } : { total: v as Filters["total"] }),
    level: (v) => { const on = get().filters.levels; change({ levels: LEVELS.filter((l) => (l === v ? !on.includes(l) : on.includes(l))) as Level[] }); },
  };
  box.addEventListener("click", (e) => {
    const at = (q: string) => (e.target as Element).closest<HTMLElement>(q), c = at("[data-set]"), n = at("[data-nights]");
    if (c) set[c.dataset.set!]!(c.dataset.value!);
    else if (n) change({ nights: Math.min(MAX_NIGHTS, Math.max(1, get().filters.nights + Number(n.dataset.nights))) });
    else if (at("#change-area")) { a.pickArea(true); box.querySelector<HTMLElement>("#area-search")?.focus(); }
    else if (at("#keep-area")) a.pickArea(false);
    else if (at("#clear-place")) a.clearPlace();
    else if (at("#retry-open")) a.retryOpen();
    else if (at("#to-planner")) a.toPlanner();
    else if (at("#plan-note")) a.openPlanNote();
    else if (at("#show-trips")) a.showTrips();
  });
  box.addEventListener("change", (e) => { const i = e.target as HTMLInputElement; if (i.type === "checkbox" && i.name) change({ [i.name]: i.checked }); });
  bindSearch(box.querySelector(".s-area")!, get, a);
  bindTrailPicker(box, "mustVisit", () => trailChoices(get().trailNames.filter((t) => !t.road).map((t) => t.name)), (mustVisit) => change({ mustVisit }));
  bindTrailPicker(box, "avoid", () => trailChoices(get().trailNames.map((t) => t.name)), (avoid) => change({ avoid }));
}
