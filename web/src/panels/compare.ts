import { candidateColor } from "../basemaps";
import type { SavedTrip } from "../offline/db";
import { tripId } from "../offline/save";
import { savedLike } from "../sametrip";
import type { State, Store } from "../store";
import { startName, tripName } from "../tripname";
import type { Candidate, Run, Trailhead } from "../types";
import { esc, notesHtml } from "./common";
import { type CardState, feedCard, ofCandidate, patchFeedCard } from "./feedcard";
import { chipsHtml } from "./notices";
import { setPart } from "./parts";

export function segmentNames(c: Candidate): string[] {
  const out: string[] = [];
  for (const s of c.segments) if (out[out.length - 1] !== s.label) out.push(s.label);
  return out;
}

/** What changed since the last search, from the server's report: its lines about trips, with trips by name. */
export function changesHtml(run: Run): string {
  const report = run.diff ?? "", cut = report.indexOf("## Candidates");
  const lines = (cut < 0 ? report : report.slice(cut)).split("\n").filter((l) => l.startsWith("- ")).map((l) => l.slice(2).replaceAll("**", "")
    .replace(/^Candidate (\d+)/, (_, n: string) => { const c = run.candidates[Number(n) - 1]; return c ? tripName(run, c) : `Trip ${n}`; })
    .replace(/ \(was candidate \d+(?:, (\d+%) of edges shared)?\)/, (_, share?: string) => (share ? ` (${share} the same trails)` : ""))
    .replace(/^Previous candidate \d+/, "An earlier trip").replaceAll(" -> ", " → ").replaceAll(" > ", ", "));
  return lines.length ? `<details data-key="changes"><summary>What changed since last time</summary>${notesHtml(lines)}</details>` : "";
}

/** The start as the user knows it: a trailhead's name, "Map point lat,lon", or whatever they typed. */
export function startLabel(trailhead: string, trailheads: Trailhead[]): string {
  const th = trailheads.find((t) => t.id === trailhead);
  if (th?.name) return th.name;
  if (/^-?\d+(\.\d+)?,-?\d+(\.\d+)?$/.test(trailhead)) return `Map point ${trailhead}`;
  return th || /^\d+$/.test(trailhead) ? "an unnamed start point" : trailhead;  // never a node id
}

function start(s: State, run: Run): string {
  const id = run.request.trailhead, c = run.candidates[0];
  if (s.trailheads.some((t) => t.id === id && t.name) || id.includes(",")) return startLabel(id, s.trailheads);
  return (c && startName(c)) ?? startLabel(id, s.trailheads);  // its area may not be the open one
}

/** The phone's copy of one of the results: saved from here, or from an earlier search that found it too. */
export function savedAs(s: State, run: Run, c: Candidate): SavedTrip | undefined {
  return s.saved.find((t) => t.id === tripId(run, c.index)) ?? savedLike(s.saved, run.region, c);
}
function cardState(s: State, run: Run, c: Candidate): CardState {
  const id = tripId(run, c.index), now = s.saving?.id === id ? s.saving : null;
  return { canOpen: !run.partial, mark: candidateColor(c.index), chips: chipsHtml(c.notices),
    save: run.partial ? undefined : now ? { state: "saving", pct: now.total ? Math.round((100 * now.done) / now.total) : 0 } : { state: savedAs(s, run, c) ? "saved" : "no" } };
}

const say = (s: State) => (s.status || s.error ? `<div class="x-message${s.error ? " error" : ""}" id="status">${esc([s.status, s.error].filter(Boolean).join(" "))}</div>` : "");

/** The planner's results: the same cards as Explore. On a wide screen the map beside them shows every route. */
export function renderCompare(s: State): string {
  const run = s.run;
  if (!run) return `<h1>Your trips</h1><p class="note">No search yet.</p><button class="link" id="replan">Back to the planner</button>`;
  const r = run.request, total = Array.isArray(r.total) ? `${r.total[0]}–${r.total[1]}` : r.total, lines = [...run.search.notes, ...run.search.must_visit_notes];
  if (run.search.widened) lines.push("Nothing fit the requested range, so the search looked 25% wider.");
  return `<div id="results" data-run="${esc(run.run_id)}"><h1>From ${esc(start(s, run))}</h1>
<p class="note">${esc(total)} mi, found in ${run.search.seconds.toFixed(1)} s. Best first.</p>
${notesHtml(lines)}${run.partial ? `<p class="status">Still looking for better trips. You can open one when the search ends.</p>` : ""}
${run.candidates.length ? `<div class="x-cards">${run.candidates.map((c) => feedCard(ofCandidate(run, c), cardState(s, run, c))).join("")}</div>` : `<p class="note">No trips found. Change the settings and try again.</p>`}
${changesHtml(run)}
<button class="primary quiet" id="replan">Change the settings</button>${run.candidates.length ? `<p class="note">Trails © OpenStreetMap contributors. Aerial imagery: USGS The National Map.</p>` : ""}<div class="x-say" role="status">${say(s)}</div></div>`;
}

/** Save and its messages, in place; false for another search's results. */
export function patchCompare(root: ParentNode, s: State): boolean {
  const box = root.querySelector<HTMLElement>("#results"), run = s.run;
  if (!box || !run || box.dataset.run !== run.run_id || run.partial) return false;
  for (const c of run.candidates) { const el = box.querySelector<HTMLElement>(`[data-card="${c.index}"]`); if (el) patchFeedCard(el, ofCandidate(run, c), cardState(s, run, c)); }
  setPart(box.querySelector(".x-say")!, say(s));
  return true;
}

export interface CompareActions { openTrip(i: number): void; saveFound(i: number): void; replan(): void }

export function bindCompare(root: HTMLElement, _store: Store, actions: CompareActions): void {
  root.querySelector(".x-cards")?.addEventListener("click", (e) => {
    const at = (q: string) => (e.target as Element).closest<HTMLElement>(q), save = at("[data-save-trip]"), open = at("[data-trip]");
    if (save) actions.saveFound(Number(save.dataset.saveTrip)); else if (open) actions.openTrip(Number(open.dataset.trip));
  });
  root.querySelector("#replan")?.addEventListener("click", () => actions.replan());
}
