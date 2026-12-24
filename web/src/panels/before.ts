// "Before you go": permits, closures, rules and fees, each quoted from its source. The page groups them; the trip page
// keeps only closures and permits on the route itself, and a one-line summary. Missing is always said as unknown.
import { currentCandidate } from "../selectors";
import type { State } from "../store";
import { tripName } from "../tripname";
import type { Notice, NoticeKind } from "../types";
import { esc } from "./common";
import { noticesHtml } from "./notices";

const PERMITS: NoticeKind[] = ["permit", "ticket"];
const GROUPS: [string, NoticeKind[]][] = [["Permits", PERMITS], ["Closures", ["closure"]], ["Rules and fees", ["rule", "camp", "fee"]], ["Good to know", ["caution", "info"]]];
const NOT_CHECKED = "Permits and closures weren't checked when this trip was planned. Open it online to check.";
const NO_PERMIT_LISTED = "Unknown. The sources we check don't say whether this trip needs one.";

const matchedFirst = (list: Notice[]) => [...list.filter((n) => n.matched), ...list.filter((n) => !n.matched)];

/** Every notice under its heading, this route's first. Permits is always there, even to say it's unknown. */
export function groupsHtml(notices: Notice[] | undefined, newKeys: Set<string>, tag: "h2" | "h3" = "h2", pending = false): string {
  const head = (t: string) => `<${tag}>${t}</${tag}>`;
  const groups = GROUPS.map(([title, kinds]) => {
    const mine = matchedFirst((notices ?? []).filter((n) => kinds.includes(n.kind)));
    if (mine.length) return `${head(title)}${noticesHtml(mine, newKeys)}`;
    return title === "Permits" ? `${head(title)}<p>${pending ? "Checking…" : notices ? NO_PERMIT_LISTED : "Unknown. Not checked when this trip was planned."}</p>` : "";
  }).join("");
  const unknown = (notices ?? []).filter((n) => n.kind === "unknown");
  return `${groups}${head("Still unknown")}${notices ? noticesHtml(unknown) || `<p class="note">Water, trail conditions, and any permit or closure not listed here.</p>` : `<p>${NOT_CHECKED}</p>`}`;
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

export function renderBefore(s: State): string {
  const c = currentCandidate(s);
  const back = `<button class="link" id="close-before">Back to the trip</button><h1>Before you go</h1>`;
  if (!s.run || !c) return `${back}<p class="note">This trip isn't open any more.</p>`;
  return `${back}<p class="note">${esc(tripName(s.run, c))}</p>
${s.run.search.notices_pending ? `<p class="status" id="notices-status">Checking park notices…</p>` : ""}
${groupsHtml(c.notices, new Set(s.noticesNew), "h2", !!s.run.search.notices_pending)}`;
}

export function bindBefore(root: HTMLElement, actions: { closeBefore(): void }): void {
  root.querySelector("#close-before")?.addEventListener("click", () => actions.closeBefore());
}
