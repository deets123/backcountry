// "Found on the web", on Before you go: sentences copied from official pages and local news, each under the page it is
// on. The app adds the subject and the source, never a conclusion. What wasn't found is said as not found, not as none.
import { shortDate, shortLocalDate } from "../format";
import { openTripId } from "../selectors";
import type { State } from "../store";
import type { WebItem, WebKind, WebNotices } from "../types";
import { monthName, monthsAhead, type WebAsk } from "../webnotices";
import { esc } from "./common";

// the subject of the line, not what it says: "Closed" would be our claim
const SUBJECT: Record<WebKind, string> = { closure: "Closure", permit: "Permit", rule: "Rule", fee: "Fee" };
const ORDER: WebKind[] = ["closure", "permit", "rule", "fee"];
const MISSING: [WebKind, string][] = [["permit", "permits"], ["closure", "closures"], ["rule", "rules"], ["fee", "fees"]];

/** What this page knows for the open trip: what was asked for it, else the answer saved with it. */
function known(s: State): { ask: WebAsk | null; answer: WebNotices | null } {
  const id = openTripId(s), ask = s.web && s.web.tripId === id ? s.web : null, copy = s.saved.find((t) => t.id === id)?.web ?? null;
  return { ask, answer: ask?.answer ?? (ask && !s.offline && !ask.problem ? null : copy) };
}

export function saysPermit(s: State): boolean { return known(s).answer?.items.some((i) => i.kind === "permit") ?? false; }

function pageHtml(items: WebItem[]): string {
  const p = items[0]!, title = esc(p.title || p.site), lines = [...items].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  return `<div class="web-page"><p>${/^https:\/\//.test(p.url) ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${title}</a>` : title}<span class="note">${esc(p.site)}, page ${p.page_date ? `dated ${shortDate(p.page_date)}` : "date unknown"}</span></p>
<ul class="notices">${lines.map((i) => `<li class="notice"><b>${SUBJECT[i.kind] ?? "Notice"}</b> “${esc(i.quote)}”</li>`).join("")}</ul></div>`;
}
function pagesHtml(items: WebItem[]): string {
  const by = new Map<string, WebItem[]>();
  for (const i of items) by.set(i.url, [...(by.get(i.url) ?? []), i]);
  return [...by.values()].map(pageHtml).join("");
}

const off = (a: WebNotices | null) => a?.status === "off";

/** When they're going, and Check again: apart from the answer, so one arriving never closes a picker that is open. */
export function webWhen(s: State): string {
  const { ask } = known(s);
  if (s.offline || !ask || off(ask.answer)) return "";
  const months = monthsAhead(), all = months.includes(ask.month) ? months : [ask.month, ...months];
  const wait = ask.state === "looking" || (!ask.answer && !ask.problem);
  return `<label for="web-month">Going in</label> <select id="web-month">${all.map((m) => `<option value="${m}"${m === ask.month ? " selected" : ""}>${monthName(m)}</option>`).join("")}</select>${
    wait && !ask.answer?.checked_at ? "" : `<button type="button" class="link" id="web-again"${wait ? " disabled" : ""}>Check again</button>`}`;
}

/** What the check is doing, or why there's no newer answer. */
export function webSaid(s: State): string {
  const { ask, answer } = known(s), read = !!answer?.checked_at;
  if (off(answer)) return "Web pages aren't checked on this server.";
  if (ask?.state === "looking") return read ? "Checking again…" : `Looking at web pages for ${monthName(ask.month)}. It takes about a minute.`;
  if (ask?.state === "slow") return "Still looking. It carries on without you, so come back in a few minutes.";
  if (!answer && !ask?.problem) return s.offline || !ask ? "Not checked for this trip. Open it online to look." : "";
  const why = answer?.message && !read ? answer.message.replace(/ The last answer is kept\.$/, "") : answer?.message;
  return [ask?.problem, why].filter(Boolean).join(" ");
}

export function webPages(s: State): string {
  const { answer } = known(s);
  if (!answer?.checked_at) return "";
  const official = answer.items.filter((i) => i.source === "official"), news = answer.items.filter((i) => i.source !== "official");
  const none = MISSING.filter(([k]) => !answer.found[k] && !answer.items.some((i) => i.kind === k)).map(([, w]) => w);
  const list = none.length > 1 ? `${none.slice(0, -1).join(", ")} or ${none.at(-1)}` : none[0];
  return `<p class="note">For ${monthName(answer.month)}, checked ${shortLocalDate(answer.checked_at)}.${answer.items.length ? " These lines are copied from the pages, so open a page for the rest." : ""}</p>${pagesHtml(official)}${
    news.length ? `<h3>Local news, not official</h3>${pagesHtml(news)}` : ""}${list ? `<p class="note">Nothing found about ${list}. There may still be some.</p>` : ""}`;
}

/** The trip page's row: only what is already known, because asking uses the month's searches. */
export function onWebSummary(s: State): string {
  const items = known(s).answer?.items ?? [], n = (k: WebKind) => items.filter((i) => i.kind === k).length;
  if (!items.length) return "";
  const named = ([["closure", "closure"], ["permit", "permit"]] as const).flatMap(([k, w]) => (n(k) ? [`${n(k)} ${w}${n(k) === 1 ? "" : "s"}`] : [])), rest = items.length - n("closure") - n("permit");
  return `On the web: ${named.length ? [...named, ...(rest ? [`${rest} more`] : [])].join(", ") : `${rest} line${rest === 1 ? "" : "s"}`}`;
}
