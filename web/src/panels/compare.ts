import { candidateColor } from "../basemaps";
import { miles, signedFeet } from "../format";
import type { State, Store } from "../store";
import { tripName } from "../tripname";
import type { Candidate, Run, Trailhead } from "../types";
import { renderChat } from "./chat";
import { esc, levelName, notesHtml } from "./common";
import { chipsHtml } from "./notices";

export function segmentNames(c: Candidate): string[] {
  const out: string[] = [];
  for (const s of c.segments) if (out[out.length - 1] !== s.label) out.push(s.label);
  return out;
}

export function cardHtml(run: Run, c: Candidate, selected: boolean): string {
  const nights = c.plan ? `, ${c.plan.nights} night${c.plan.nights === 1 ? "" : "s"}` : "";
  const level = "level" in c ? `<div>${c.level ? levelName(c.level) : "Difficulty unknown"}</div>` : "";
  return `<div class="card${selected ? " selected" : ""}" data-index="${c.index}" role="button" tabindex="0" aria-pressed="${selected}">
  <div><span class="swatch" style="background:${candidateColor(c.index)}"></span><b>${esc(tripName(run, c))}</b>${chipsHtml(c.notices)}</div>
  <div>${miles(c.length_m)}${nights}</div><div>${signedFeet(c.gain_ft, c.loss_ft)}</div>${level}
  ${c.plan && !c.plan.ok ? `<div class="note error">Misses a setting</div>` : ""}
  <div class="note">On roads ${miles(c.road_m)}${c.repeated_m ? `, walked twice ${miles(c.repeated_m)}` : ""}</div>
</div>`;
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

export function renderCompare(s: State): string {
  const run = s.run;
  if (!run) return `<h1>Results</h1><p class="note">Nothing generated yet.</p><button class="link" id="replan">Back to the plan</button>`;
  const r = run.request;
  const total = Array.isArray(r.total) ? `${r.total[0]}–${r.total[1]}` : r.total;
  const start = startLabel(r.trailhead, s.trailheads);
  const lines = [...run.search.notes, ...run.search.must_visit_notes];
  if (run.search.widened) lines.push("Nothing fit the requested range, so the search looked 25% wider.");
  return `
<h1>${esc(start)}, ${esc(total)} mi</h1>
<p class="note">Found in ${run.search.seconds.toFixed(1)} s. Tap a trip here or its line on the map.</p>
${notesHtml(lines)}
${run.candidates.length ? `<div class="cards">${run.candidates.map((c) => cardHtml(run, c, c.index === s.selected)).join("")}</div>` : `<p class="note">No trips found. Change the settings and try again.</p>`}
${run.partial ? `<p class="status">Still looking for better trips…</p>` : ""}
${run.candidates.length ? `<button class="primary" id="open-trip"${run.partial ? " disabled" : ""}>Open this trip</button>` : ""}
${changesHtml(run)}
${renderChat(s)}
<button class="link" id="replan">Change the settings</button>`;
}

export interface CompareActions { select(i: number): void; openTrip(i: number): void; replan(): void }

export function bindCompare(root: HTMLElement, store: Store, actions: CompareActions): void {
  root.querySelectorAll<HTMLElement>(".cards .card").forEach((el) => {
    el.addEventListener("click", () => actions.select(Number(el.dataset.index)));
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); actions.select(Number(el.dataset.index)); } });
  });
  root.querySelector("#open-trip")?.addEventListener("click", () => actions.openTrip(store.get().selected));
  root.querySelector("#replan")?.addEventListener("click", () => actions.replan());
}
