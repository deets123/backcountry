// "Where": search any US park, protected area, place or trail, or plan in the map area on screen. A new area is
// prepared quietly on the server behind one line ("Finding trails in …"); the user never sees the data work.
import { ApiError } from "../api";
import type { State } from "../store";
import type { AreaOpened, AreaStatus, Destination, RecentArea, Region, SearchResult } from "../types";
import { esc } from "./common";
import { setPart } from "./parts";

export const POLL_MS = 2000;
export const GIVE_UP_MS = 10 * 60 * 1000;
const SLOW = "This is taking longer than expected. Try again in a few minutes.";

export type Target = SearchResult | { box: [number, number, number, number] };

function meta(r: { type_label: string | null; state: string | null }): string {
  return [r.type_label, r.state].filter(Boolean).join(" · ");
}

/** This server's own areas, then the ones opened lately, each once. */
export function knownAreas(s: State): { id: string; name: string; meta: string }[] {
  const own = s.regions.map((r) => ({ id: r.id, name: r.name, meta: "" })), had = new Set(own.map((r) => r.id));
  return [...own, ...s.recentAreas.filter((r) => !had.has(r.id)).map((r) => ({ id: r.id, name: r.name, meta: meta(r) }))];
}

const row = (attr: string, name: string, sub: string, on = false) => `<li><button type="button" class="result" ${attr}${on ? ' aria-current="true"' : ""}><span class="r-name">${esc(name)}</span>${sub ? `<span class="r-meta">${esc(sub)}</span>` : ""}</button></li>`;

export function renderResults(s: State): string {
  if (!s.searchQuery.trim()) {
    const known = knownAreas(s);
    return known.length ? `<ul class="results">${known.map((r) => row(`data-known="${esc(r.id)}"`, r.name, r.meta, r.id === s.region)).join("")}</ul>` : "";
  }
  if (s.searchError) return `<p class="status error">${esc(s.searchError)}</p>`;
  const wait = s.searching ? `<p class="note" role="status">Searching for “${esc(s.searching)}”…</p>` : "";
  if (s.searchResults === null) return wait;
  if (!s.searchResults.length) return wait || `<p class="note">No places match “${esc(s.searchedFor)}”.</p>`;
  return `${wait}${s.searchClose ? `<p class="note">Nothing is called “${esc(s.searchedFor)}”. The closest names:</p>` : ""}<ul class="results">${s.searchResults.map((r, i) => row(`data-result="${i}"`, r.name, meta(r))).join("")}</ul>`;
}

/** The box and its list. */
export function renderSearch(s: State): string {
  return `<div id="search"><label class="hidden-title" for="area-search">Where</label><input id="area-search" type="search" placeholder="Park, place or trail" autocomplete="off" value="${esc(s.searchQuery)}">
<div id="search-results">${renderResults(s)}</div></div>`;
}

export interface SearchActions {
  /** Keep the typed text in state at once (no re-render), so a panel redraw before the search runs keeps it. */
  setQuery(q: string): void;
  searchAreas(q: string): Promise<void>;
  openTarget(t: Target): Promise<void>;
  /** An area this phone knows: one of the server's own, or opened lately. */
  openKnown(id: string): Promise<void>;
}

const SLOW_SEARCH_MS = 400;  // most answers are back sooner: a line that only flickers says nothing

export function bindSearch(root: ParentNode, get: () => State, actions: SearchActions, debounceMs = 250): void {
  const input = root.querySelector<HTMLInputElement>("#area-search");
  if (!input) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  root.querySelector("#search")!.addEventListener("click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-result], [data-known]"), r = b?.dataset.result === undefined ? null : get().searchResults?.[Number(b.dataset.result)];
    if (r) void actions.openTarget(r);
    else if (b?.dataset.known) void actions.openKnown(b.dataset.known);
  });
  input.addEventListener("input", () => {
    actions.setQuery(input.value);
    if (timer) clearTimeout(timer);
    const draw = () => { const list = root.querySelector<HTMLElement>("#search-results"); if (list) setPart(list, renderResults(get())); };  // in place: re-rendering the panel would drop the keyboard
    timer = setTimeout(async () => {
      const slow = setTimeout(draw, SLOW_SEARCH_MS);
      await actions.searchAreas(get().searchQuery);  // the latest text, even if typed in a redrawn box
      clearTimeout(slow);
      if (!get().searching) draw();  // overtaken by the next key: that search says so itself, once it's slow
    }, debounceMs);
  });
}

export interface WaitDeps {
  areaStatus(id: string): Promise<AreaStatus>; sleep(ms: number): Promise<void>; now?: () => number;
  /** Called once, the first time the trails are ready but elevation is still coming. */
  onTrails?(st: AreaStatus): Promise<void> | void;
}

/** Poll an area's status until it is ready, failed or unknown (the server restarted), or ten minutes pass. */
export async function waitForArea(id: string, deps: WaitDeps): Promise<AreaStatus> {
  const now = deps.now ?? (() => Date.now());
  const start = now();
  let trails = false;
  for (;;) {
    const st = await deps.areaStatus(id);
    if (st.status === "ready" || st.status === "failed" || st.status === "unknown") return st;
    if (st.status === "trails" && !trails) {
      trails = true;
      await deps.onTrails?.(st);
    }
    if (now() - start >= GIVE_UP_MS) return { ...st, status: "failed", message: SLOW };
    await deps.sleep(POLL_MS);
  }
}

export interface OpenDeps extends WaitDeps {
  openArea(body: { ref: string } | { refs: string[] } | { box: [number, number, number, number] }): Promise<AreaOpened>;
  pickRegion(id: string, bbox?: Region["bbox"]): Promise<void>;
  setStatus(message: string): void;
  setError(message: string): void;
  addRecent(a: RecentArea): void;
  /** Trails are on the map but elevation is still coming: planning waits for it. */
  setElevationPending(on: boolean): void;
  /** A searched place becomes where every trip goes; an area or region clears it. */
  setDestination(d: Destination | null): void;
  /** False once the user opened something else: a slow earlier open must then change nothing. */
  current?(): boolean;
}

/** Open a search result or map box: hand-made regions directly; anything else is prepared first. */
export async function openSearchResult(t: Target, deps: OpenDeps): Promise<void> {
  const stale = () => deps.current !== undefined && !deps.current();
  deps.setDestination("kind" in t && t.kind === "place" ? { ref: t.ref, name: t.name, center: t.center } : null);
  if ("kind" in t && t.kind === "region") return deps.pickRegion(t.id);
  try {
    const opened = await deps.openArea("box" in t ? { box: t.box } : t.kind === "group" ? { refs: t.refs } : { ref: t.ref });
    if (stale()) return;
    if (opened.status !== "ready") deps.setStatus(opened.message);
    let shown = false;  // the trails are on the map already (elevation was still coming)
    const showTrails = async (bbox: Region["bbox"]) => {
      shown = true;
      await deps.pickRegion(opened.area_id, bbox);
      deps.setElevationPending(true);
    };
    if (opened.status === "trails") await showTrails(opened.bbox);
    const st = opened.status === "ready" ? { status: "ready" as const, message: null }
      : await waitForArea(opened.area_id, { ...deps, onTrails: (s) => (shown || stale() ? undefined : showTrails(s.bbox ?? opened.bbox)) });
    if (stale()) return;
    if (st.status !== "ready") {
      return deps.setError(st.status === "unknown" ? "The server restarted while setting up that area. Try again." : (st.message ?? SLOW));
    }
    const bbox = st.bbox ?? opened.bbox;
    if (shown) deps.setElevationPending(false);
    deps.addRecent({ id: opened.area_id, name: st.name ?? opened.name, type_label: "kind" in t ? t.type_label : "Area",
      state: "kind" in t ? t.state : null, bbox });
    if (!shown) await deps.pickRegion(opened.area_id, bbox);
  } catch (e) {
    if (stale()) return;
    deps.setError(e instanceof ApiError ? e.message : (e as Error).message);
  }
}
