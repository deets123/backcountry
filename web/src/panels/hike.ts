// Start hike: the map follows you, and this says which day it is, what's left to camp and what comes next. A fix arrives
// every second or so, so each part is redrawn only when its words change, and buttons never are.
import { FT_PER_M, M_PER_MI } from "../format";
import { campChoices, localDate } from "../hike";
import { dayProfileSvg } from "../profile";
import { currentCandidate } from "../selectors";
import type { State } from "../store";
import { tripDays } from "../stops";
import type { Candidate } from "../types";
import { dayColor } from "../basemaps";
import { esc } from "./common";

const OLD_MS = 120_000;
const mi = (m: number) => (m / M_PER_MI).toFixed(1);
const grouped = (n: number) => Math.round(n).toLocaleString("en-US");
const here = (s: State) => (s.gps.mode === "on" && s.gps.track.on ? s.gps.track : null);

/** Too long since the last position to act on it: the phone may have been in a pocket for hours. */
export const isOld = (s: State, now: number): boolean => s.gps.mode === "on" && now - s.gps.at >= OLD_MS;

function dayPill(s: State, c: Candidate): string {
  const t = here(s), days = tripDays(c).length;
  if (days === 1) return "Whole trip";  // a day hike, or a longer trip whose days weren't planned
  return t && !t.reverse ? `<i style="background:${dayColor(t.day)}"></i>Day ${t.day} of ${t.days}` : `${days} days`;
}

function nowHtml(s: State, c: Candidate, now: number): string {
  const g = s.gps;
  if (g.mode === "error") return `<p class="go small error">${esc(g.message)}</p>`;
  if (g.mode !== "on") return `<p class="go small">Finding your location…</p>`;
  const t = g.track, minutes = Math.floor((now - g.at) / 60_000), notes: string[] = [];
  if (isOld(s, now)) notes.push(`Last position ${minutes} minutes ago.`);
  if (t.rough) notes.push(`Your position is rough: within ${grouped(g.fix.accuracyM * FT_PER_M)} ft.`);
  const extra = notes.length ? `<p class="note" id="hike-fix">${notes.join(" ")}</p>` : "";
  if (!t.on) return `<p class="go small">Off the route: the nearest point on it is ${mi(t.offM)} mi away.</p>${extra}`;
  if (t.reverse) return `<p class="go small">You're walking this route the other way, so its days and miles left don't apply.</p><p>Mile ${mi(t.alongM)} of ${mi(c.length_m)}.</p>${extra}`;
  const end = t.day < t.days ? `to ${esc(t.endLabel)}` : c.kind === "one_way" ? "to the finish" : "back to the start";
  const today = t.days > 1 ? " today" : "";
  const climb = t.climbFt === null ? `Climbing left${today} unknown.` : `${grouped(t.climbFt)} ft of climbing left${today}.`;
  const day = tripDays(c)[t.day - 1]!;
  return `${t.atCamp ? `<p class="note">At Camp ${t.atCamp}</p>` : ""}<p class="go">${mi(t.toEndM)} mi ${end}</p>
<p>${climb} Mile ${mi(t.alongM)} of ${mi(c.length_m)}.</p>${extra}
<div class="day-profile">${dayProfileSvg(c, day, t.alongM)}</div>
${t.next ? `<p class="next">Next, in ${mi(t.next.inM)} mi: <b>${esc(t.next.text)}</b>.${t.next.water ? " Whether water is there is unknown." : ""}</p>` : ""}`;
}

function passHtml(s: State, c: Candidate): string {
  const m = here(s)?.otherM;
  if (m == null) return "";
  const days = tripDays(c), day = days.find((d) => m <= d.end_m) ?? days[days.length - 1]!;
  return `<p>The route comes through here twice.</p><button type="button" class="primary quiet" data-pass="${(+mi(m) * M_PER_MI).toFixed(1)}">I'm at mile ${mi(m)}${days.length > 1 ? ` (Day ${day.index})` : ""}</button>`;
}

/** Tonight's camp and, when the date and the day walked disagree, the other it could be. */
function camp(s: State, c: Candidate, now: number): { ns: number[]; disabled: boolean } {
  const t = here(s), nights = c.plan?.camps.length ?? 0;
  if (!t) return { ns: nights ? [0] : [], disabled: true };  // no place to set it yet
  return { ns: s.hike ? campChoices(s.hike, new Date(now), c, t.alongM, t.day) : [], disabled: t.atCamp !== null || t.rough || t.reverse || isOld(s, now) };
}
const campText = (n: number | undefined) => (n ? `Camp here tonight (Camp ${n})` : "Camp here tonight");
const otherText = (n: number | undefined) => (n ? `Make it Camp ${n} instead` : "");

const awakeNote = (s: State) => (s.awake === "unsupported" ? "This browser can't keep the screen on. "
  : s.awake === "refused" ? "Your phone didn't allow keeping the screen on. " : "") + "Location stops when the phone locks.";

function endHtml(s: State, now: number): string {
  const h = s.hike!, p = h.progress, unsure = p.sure === false || p.guess === true || p.jumpM !== undefined || p.furthestM === 0;
  return `<section id="hike-end"><h2>Did you finish the trip?</h2>
<div class="row"><label>Started<input type="date" name="started" value="${h.startedOn}"></label><label>Finished<input type="date" name="finished" value="${localDate(new Date(now))}"></label></div>
<button type="button" class="primary" id="end-finished">Finished</button>
<label>How far you got, in miles<input type="number" name="walked" inputmode="decimal" min="0" step="0.1" value="${unsure ? "" : mi(p.furthestM)}"></label>${
    unsure ? `<p class="note">The app isn't sure how far you got.</p>` : ""}
<button type="button" class="primary quiet" id="end-early">Stopped early</button>
<div class="row"><button type="button" class="link" id="end-cancel">Keep hiking</button><button type="button" class="link" id="end-discard">Don't record it</button></div></section>`;
}

export function renderHike(s: State, now = Date.now()): string {
  const c = currentCandidate(s);
  if (!c || !s.hike) return `<h1>No hike under way</h1><p>Open a trip and tap Start hike.</p><button class="primary" id="hike-back">Back</button>`;
  const b = camp(s, c, now), message = [s.status, s.error].filter(Boolean).join(" ");
  const rec = s.saved.find((t) => t.id === s.savedId);
  return `<div class="hike-top"><button type="button" class="pill" id="hike-back" aria-label="Back to the trip">‹</button><span class="pill" id="hike-day">${dayPill(s, c)}</span><button type="button" class="pill" id="end-hike">End hike</button></div>
<button type="button" class="pill hike-recenter" id="recenter"${s.following ? " hidden" : ""}>Recenter</button>
<div id="hike-status" role="status">${message ? `<p class="status${s.error ? " error" : ""}" id="status">${esc(message)}</p>` : ""}</div>
${s.ending ? endHtml(s, now) : ""}
<div id="hike-now">${nowHtml(s, c, now)}</div>
<div id="hike-pass">${passHtml(s, c)}</div>
${rec && !rec.complete ? `<div class="warn"><b>The offline map is incomplete:</b> ${rec.problems.map(esc).join(" ")}</div>` : ""}
${s.mapNote ? `<p class="note" id="map-note">${esc(s.mapNote)}</p>` : ""}
<button type="button" class="primary" id="camp-tonight" data-camp="${b.ns[0] ?? ""}"${b.ns.length ? "" : " hidden"}${b.disabled ? " disabled" : ""}>${campText(b.ns[0])}</button>
<button type="button" class="link" id="camp-other" data-camp="${b.ns[1] ?? ""}"${b.ns.length > 1 && !b.disabled ? "" : " hidden"}>${otherText(b.ns[1])}</button>
<label class="check"><input type="checkbox" id="keep-awake"${s.hike.keepAwake ? " checked" : ""}> Keep the screen on</label>
<p class="note" id="awake-note">${awakeNote(s)}</p>`;
}

/** Puts a new fix, the map being moved or time passing on the page. False when it needs a full draw. */
export function patchHike(root: HTMLElement, s: State, now = Date.now()): boolean {
  const c = currentCandidate(s), button = root.querySelector<HTMLButtonElement>("#camp-tonight");
  if (!c || !s.hike || !button) return false;
  const put = (sel: string, html: string) => {
    const el = root.querySelector<HTMLElement>(sel);
    if (el && el.dataset.html !== html) { el.innerHTML = html; el.dataset.html = html; }
  };
  put("#hike-day", dayPill(s, c)); put("#hike-now", nowHtml(s, c, now)); put("#hike-pass", passHtml(s, c)); put("#awake-note", awakeNote(s));
  const b = camp(s, c, now);
  const other = root.querySelector<HTMLButtonElement>("#camp-other")!;
  for (const [el, n, words] of [[button, b.ns[0], campText(b.ns[0])], [other, b.ns[1], otherText(b.ns[1])]] as const) {
    if (el.textContent !== words) el.textContent = words;
    el.dataset.camp = n ? String(n) : "";
  }
  button.hidden = !b.ns.length; button.disabled = b.disabled; other.hidden = b.ns.length < 2 || b.disabled;
  root.querySelector<HTMLElement>("#recenter")!.hidden = s.following;
  return true;
}

export interface HikeEnd { startedOn: string; finishedOn: string; walkedM: number | null }
export interface HikeActions {
  campTonight(n: number): void; thisPass(m: number): void; recenter(): void; keepAwake(on: boolean): void;
  askEnd(): void; cancelEnd(): void; end(e: HikeEnd): void; discardHike(): void; leaveHike(): void;
}

export function bindHike(root: HTMLElement, actions: HikeActions): void {
  const on = (sel: string, fn: () => void) => root.querySelector(sel)?.addEventListener("click", fn);
  const value = (name: string) => root.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value ?? "";
  const end = (walkedM: number | null) => actions.end({ startedOn: value("started"), finishedOn: value("finished"), walkedM });
  on("#hike-back", () => actions.leaveHike());
  for (const sel of ["#camp-tonight", "#camp-other"]) on(sel, () => actions.campTonight(Number(root.querySelector<HTMLElement>(sel)!.dataset.camp)));
  on("#recenter", () => actions.recenter());
  on("#end-hike", () => actions.askEnd());
  on("#end-cancel", () => actions.cancelEnd());
  on("#end-discard", () => actions.discardHike());
  on("#end-finished", () => end(null));
  on("#end-early", () => end(value("walked").trim() ? Number(value("walked")) * M_PER_MI : NaN));
  // on the box around it: the button itself is redrawn as its mile changes
  root.querySelector("#hike-pass")?.addEventListener("click", (e) => {
    const m = (e.target as HTMLElement).closest<HTMLElement>("[data-pass]")?.dataset.pass;
    if (m) actions.thisPass(Number(m));
  });
  root.querySelector<HTMLInputElement>("#keep-awake")?.addEventListener("change", (e) => actions.keepAwake((e.target as HTMLInputElement).checked));
}
