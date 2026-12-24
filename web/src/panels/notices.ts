import { ApiError } from "../api";
// "Before you go": permits, fees, closures and rules, each quoted from its source with its date. Nothing here concludes
// anything; source text is always escaped and links are shown only when they are http(s).
import type { SavedTrip } from "../offline/db";
import type { Notice, NoticeKind, ParkNotices, Run, RunNotices } from "../types";
import { esc } from "./common";

const LABELS: Record<NoticeKind, string> = {
  closure: "Closed", permit: "Permit", ticket: "Ticket", camp: "Camping", fee: "Fee", rule: "Rule", caution: "Caution", info: "Notice", unknown: "",
};
const CHIP_KINDS: NoticeKind[] = ["permit", "ticket", "closure"];

export function noticeKey(n: Notice): string {
  return `${n.kind}|${n.text}`;
}

export function kindLabel(k: NoticeKind): string {
  return LABELS[k] ?? "";
}

function hhmm(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 5);
}

function sourceLine(n: Notice): string {
  const s = n.source;
  if (!s?.name) return "";
  const when = hhmm(s.checked_at);
  return `${s.name}${s.as_of ? `, ${s.as_of}` : ""}${when ? `, checked ${when}` : ""}`;
}

function linksHtml(links: string[]): string {
  return links.filter((u) => /^https?:\/\//.test(u))
    .map((u) => ` <a href="${esc(u)}" target="_blank" rel="noopener">link</a>`).join("");
}

/** The block: one line per notice with what it applies to, its source and date; the unknown line stays plain. */
export function noticesHtml(notices: Notice[], newKeys?: Set<string>): string {
  if (!notices.length) return "";
  const items = notices.map((n) => {
    if (n.kind === "unknown") return `<li class="note">${esc(n.text)}</li>`;
    const attached = n.matched && n.applies_to ? `Attached to: ${esc(n.applies_to)}. ` : "";
    const fresh = newKeys?.has(noticeKey(n)) ? ` <span class="new">new since you saved</span>` : "";
    const label = kindLabel(n.kind);
    return `<li class="notice notice-${n.kind}${n.matched ? " matched" : ""}">${label ? `<b>${label}</b> ` : ""}${esc(n.text)}${linksHtml(n.links)}${fresh}`
      + `<span class="note">${attached}${esc(sourceLine(n))}</span></li>`;
  });
  return `<ul class="notices">${items.join("")}</ul>`;
}

/** One chip each for permit, ticket and closure when a notice of that kind is attached to this route. */
export function chipsHtml(notices: Notice[] | undefined): string {
  if (!notices) return "";
  return CHIP_KINDS.filter((k) => notices.some((n) => n.matched && n.kind === k))
    .map((k) => `<span class="chip chip-${k}">${k}</span>`).join("");
}

/** The plan screen's line under the area: how many closures and other notices the park lists, opening the list. */
export function parkLineHtml(p: ParkNotices | null, open: boolean): string {
  if (!p) return "";
  const nps = p.configured && p.park !== null;  // an NPS unit answered for this area
  const rec = !!p.rec?.configured && p.rec.count > 0;  // Recreation.gov lists permits or tickets here
  const checking = p.pending && (p.configured || !!p.rec?.configured);
  if (checking) return `<p class="status" id="park-notices-line">Checking park notices…</p>`;
  if (!nps && !rec) return "";
  const listed = p.notices.filter((n) => n.source !== null);  // a source's own "not set up" line isn't a notice
  const closures = listed.filter((n) => n.kind === "closure").length;
  const others = listed.length - closures;
  const when = hhmm(nps ? p.checked_at : p.rec?.checked_at ?? null);
  const failed = (nps && (!!p.error || p.stale)) || (rec && !!p.rec?.error);
  const checked = failed ? `could not refresh; last checked ${when || "earlier"}` : `checked ${when}`;
  const sources = nps && rec ? "National Park Service and Recreation.gov" : nps ? "National Park Service" : "Recreation.gov";
  const summary = `Park notices: ${closures} closure${closures === 1 ? "" : "s"}, ${others} more · ${sources}, ${checked}`;
  return `<details id="park-notices"${open ? " open" : ""}><summary>${esc(summary)}</summary>${noticesHtml(p.notices)}</details>`;
}

export interface RefreshDeps {
  getRunNotices(runId: string, n: number): Promise<RunNotices>;
  /** Stores the refreshed run with a saved trip (notices are a dated snapshot, not a change to the route). */
  put?(rec: SavedTrip): Promise<void>;
  /** The trip as stored now: a camp may have moved, or the trip gone, while the answer was on its way. */
  get?(id: string): Promise<SavedTrip | undefined>;
}

/** A trip's notices re-matched against the park's current data. Returns the run with the candidate's notices replaced
 * and `notices_pending` cleared, the keys of notices the saved copy lacked ("new since you saved"), and whether the
 * park's fetch is still pending. Snapshot runs ("partial") are never refreshed. */
export async function refreshNotices(run: Run, n: number, rec: SavedTrip | null, deps: RefreshDeps):
  Promise<{ run: Run; noticesNew: string[]; pending: boolean } | null> {
  if (run.run_id === "partial" || run.run_id === "shared" || !run.candidates[n - 1]) return null;
  const r = await deps.getRunNotices(run.run_id, n);
  const updated: Run = { ...run, search: { ...run.search, notices_pending: r.pending },
    candidates: run.candidates.map((c, i) => (i === n - 1 ? { ...c, notices: r.notices } : c)) };
  const savedKeys = new Set((rec?.run.candidates[n - 1]?.notices ?? []).map(noticeKey));
  const noticesNew = rec ? r.notices.filter((x) => x.kind !== "unknown" && !savedKeys.has(noticeKey(x))).map(noticeKey) : [];
  // the offline copy never says "Checking…": only a live view polls
  const now = rec && deps.get ? await deps.get(rec.id) : rec;
  if (now && deps.put) {
    await deps.put({ ...now, run: { ...now.run, search: { ...now.run.search, notices_pending: false },
      candidates: now.run.candidates.map((c, i) => (i === n - 1 ? { ...c, notices: r.notices } : c)) } });
  }
  return { run: updated, noticesNew, pending: r.pending };
}

/** Ask again while the server says this trip's area is being set up again (HTTP 503: it was removed to make room
 * and is queued), saying so, every `everyMs` up to `giveUpMs`. Any other error, or the last 503, is passed on. */
export async function whilePreparing<T>(ask: () => Promise<T>, deps: { wait(ms: number): Promise<void>; now(): number; onWait(message: string): void },
  everyMs = 5_000, giveUpMs = 120_000): Promise<{ value: T; waited: boolean }> {
  const started = deps.now();
  let waited = false;
  for (;;) {
    try { return { value: await ask(), waited }; } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 503 || deps.now() - started >= giveUpMs) throw e;
      waited = true;
      deps.onWait(e.message);
      await deps.wait(everyMs);
    }
  }
}
