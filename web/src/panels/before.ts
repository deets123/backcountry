// "Before you go": permits, closures, rules and fees, each quoted from its source. The page groups them; the trip page
// keeps only closures and permits on the route itself, and a one-line summary. Missing is always said as unknown.
import { currentCandidate, openTripId } from "../selectors";
import type { State } from "../store";
import { tripName } from "../tripname";
import type { Notice, NoticeKind } from "../types";
import { esc } from "./common";
import { noticesHtml } from "./notices";
import { saysPermit, webAgain, webPages, webSaid, webWhen } from "./onweb";
import { type Part, patchParts } from "./parts";

const PERMITS: NoticeKind[] = ["permit", "ticket"];
const GROUPS: [string, NoticeKind[]][] = [["Permits", PERMITS], ["Closures", ["closure"]], ["Rules and fees", ["rule", "camp", "fee"]], ["Good to know", ["caution", "info"]]];
const NOT_CHECKED = "Permits and closures weren't checked when this trip was planned. Open it online to check.";
const NO_PERMIT_LISTED = "Unknown. The sources we check don't say whether this trip needs one.";

const matchedFirst = (list: Notice[]) => [...list.filter((n) => n.matched), ...list.filter((n) => !n.matched)];

/** Every notice under its heading, this route's first. Permits is always there, even to say it's unknown. */
function listedHtml(notices: Notice[] | undefined, newKeys: Set<string>, tag: "h2" | "h3", pending: boolean, more = ""): string {
  return GROUPS.map(([title, kinds]) => {
    const mine = matchedFirst((notices ?? []).filter((n) => kinds.includes(n.kind)));
    if (mine.length) return `<${tag}>${title}</${tag}>${noticesHtml(mine, newKeys)}`;
    return title === "Permits" ? `<${tag}>${title}</${tag}><p>${pending ? "Checking…" : notices ? `${NO_PERMIT_LISTED}${more}` : "Unknown. Not checked when this trip was planned."}</p>` : "";
  }).join("");
}
function unknownHtml(notices: Notice[] | undefined, tag: "h2" | "h3"): string {
  const unknown = (notices ?? []).filter((n) => n.kind === "unknown");
  return `<${tag}>Still unknown</${tag}>${notices ? noticesHtml(unknown) || `<p class="note">Water, trail conditions, and any permit or closure not listed here.</p>` : `<p>${NOT_CHECKED}</p>`}`;
}
export function groupsHtml(notices: Notice[] | undefined, newKeys: Set<string>, tag: "h2" | "h3" = "h2", pending = false): string {
  return listedHtml(notices, newKeys, tag, pending) + unknownHtml(notices, tag);
}

/** Closures and permits attached to this route: never only behind a tap. */
export function routeNoticesHtml(notices: Notice[] | undefined, newKeys?: Set<string>): string {
  const mine = (notices ?? []).filter((n) => n.matched && (n.kind === "closure" || PERMITS.includes(n.kind)));
  if (!mine.length) return "";
  return `<div class="warn" id="route-notices">${noticesHtml([...mine.filter((n) => n.kind === "closure"), ...mine.filter((n) => n.kind !== "closure")], newKeys)}</div>`;
}

/** The trip page's one line. Counts what sources list; what they don't list is unknown, never "none". */
export function beforeSummary(notices: Notice[] | undefined, pending: boolean): string {
  if (pending) return "Checking park notices…";
  if (!notices) return "Not checked";
  const listed = notices.filter((n) => n.kind !== "unknown" && n.source !== null);  // a source's own "not set up" line isn't a notice
  const closures = listed.filter((n) => n.kind === "closure").length, permits = listed.filter((n) => PERMITS.includes(n.kind)).length;
  const others = listed.length - closures - permits;
  const count = (n: number, word: string) => (n ? [`${n} ${word}${n === 1 ? "" : "s"}`] : []);
  if (!closures && !permits) return `${count(others, "notice")[0] ?? "Nothing listed"}; permits and closures unknown`;
  const parts = [...count(closures, "closure"), ...count(permits, "permit"), ...(others ? [`${others} more`] : [])].join(", ");
  return `${parts}${!permits ? "; permits unknown" : !closures ? "; closures unknown" : ""}`;
}

const mine = (s: State) => currentCandidate(s)?.notices, pending = (s: State) => !!s.run?.search.notices_pending;
const PARTS: Part[] = [
  ["b-status", (s) => (pending(s) ? `<p class="status" id="notices-status">Checking park notices…</p>` : "")],
  ["b-listed", (s) => listedHtml(mine(s), new Set(s.noticesNew), "h2", pending(s), saysPermit(s) ? " A web page below has a line about permits." : "")],
  ["b-when", webWhen], ["b-again", webAgain], ["b-said", (s) => esc(webSaid(s))], ["b-web", webPages],
  ["b-unknown", (s) => unknownHtml(mine(s), "h2")]];
const AROUND: Record<string, [before: string, after: string]> = { "b-when": [`<h2>Found on the web</h2><div class="b-ask">`, ""], "b-again": ["", "</div>"] };

/** The page is made of parts, so an answer that arrives redraws its own lines and nothing under a finger. */
export function renderBefore(s: State): string {
  const c = currentCandidate(s);
  const back = `<button class="link" id="close-before">Back to the trip</button><h1>Before you go</h1>`;
  if (!s.run || !c) return `${back}<p class="note">This trip isn't open any more.</p>`;
  return `<div id="before-page" data-trip="${esc(openTripId(s) ?? "")}">${back}<p class="note">${esc(tripName(s.run, c))}</p>
${PARTS.map(([cls, html]) => `${AROUND[cls]?.[0] ?? ""}<div class="${cls}"${cls === "b-said" ? ' role="status"' : ""}>${html(s)}</div>${AROUND[cls]?.[1] ?? ""}`).join("")}</div>`;
}

/** False for another trip, which is drawn afresh. */
export function patchBefore(root: ParentNode, s: State): boolean {
  const box = root.querySelector<HTMLElement>("#before-page");
  if (!box || !currentCandidate(s) || box.dataset.trip !== openTripId(s)) return false;
  patchParts(box, PARTS, s);
  return true;
}

export interface BeforeActions { closeBefore(): void; webMonth(month: string): void; webAgain(): void }

export function bindBefore(root: HTMLElement, a: BeforeActions): void {
  root.querySelector("#close-before")?.addEventListener("click", () => a.closeBefore());
  const box = root.querySelector("#before-page");
  box?.addEventListener("click", (e) => { if ((e.target as Element).closest("#web-again")) a.webAgain(); });
  box?.addEventListener("change", (e) => { const t = e.target as HTMLSelectElement; if (t.id === "web-month") a.webMonth(t.value); });
}
