import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api";
import { runOf, trip } from "../fixtures/trip";
import type { SavedTrip } from "../offline/db";
import { createStore, INITIAL, type State, type Store } from "../store";
import type { Notice, WebItem, WebNotices } from "../types";
import { createOnWeb, type WebAsk } from "../webnotices";
import { bindBefore, patchBefore, renderBefore } from "./before";
import { onWebSummary } from "./onweb";
import { renderTrip } from "./trip";

const FS = "https://www.fs.usda.gov/dolly";
const item = (kind: WebItem["kind"], quote: string, over: Partial<WebItem> = {}): WebItem => ({ kind, quote, title: "Dolly Sods Wilderness", site: "fs.usda.gov", url: FS, source: "official", page_date: null, ...over });
const answer = (items: WebItem[], over: Partial<WebNotices> = {}): WebNotices => ({ status: "ready", month: "2026-12", checked_at: "2026-12-25T16:47:22Z", message: null, checking: false, items,
  found: Object.fromEntries((["permit", "closure", "rule", "fee"] as const).map((k) => [k, items.some((i) => i.kind === k)])) as WebNotices["found"], ...over });
const unknown: Notice = { kind: "unknown", text: "Everything else: unknown.", matched: false, applies_to: null, source: null, links: [] };
const run = runOf(trip(6, null, { notices: [unknown] }));
const ask = (over: Partial<WebAsk> = {}): WebAsk => ({ tripId: "r1-1", region: run.region, month: "2026-12", answer: null, state: null, problem: null, ...over });
const state = (web: WebAsk | null, over: Partial<State> = {}): State => ({ ...INITIAL, run, selected: 1, view: "before", web, ...over });
const saved = (web?: WebNotices) => ({ savedId: "r1-1", saved: [{ id: "r1-1", index: 1, run, campsM: null, web } as unknown as SavedTrip] });
function dom(html: string): HTMLElement { const el = document.createElement("div"); el.innerHTML = html; return el; }
const words = (s: State) => dom(renderBefore(s)).textContent!.replace(/\s+/g, " ");
const RULE = item("rule", "Dogs must be leashed."), CLOSED = item("closure", "Forest Road 75 is closed until spring."), NEWS = item("closure", "The road closes Friday.", { source: "news", site: "wvpublic.org", url: "https://www.wvpublic.org/a", title: "Road closing", page_date: "2026-12-01" });
beforeEach(() => { vi.useFakeTimers({ now: new Date(2026, 11, 26, 12), toFake: ["Date"] }); return () => vi.useRealTimers(); });

describe("a line from the web", () => {
  it("is the page's own words, in quotation marks, with its site, a link and its date", () => {
    const t = words(state(ask({ answer: answer([RULE, NEWS]) })));
    expect(t).toContain("Found on the web"); expect(t).toContain("Rule “Dogs must be leashed.”"); expect(t).toContain("fs.usda.gov, page date unknown"); expect(t).toContain("wvpublic.org, page dated Dec 1, 2026");
    expect(t).toContain("For December 2026, checked Dec 25, 2026.");
    const a = dom(renderBefore(state(ask({ answer: answer([RULE]) })))).querySelector<HTMLAnchorElement>(".web-page a")!; expect(a.href).toBe(FS); expect(a.rel).toBe("noopener"); expect(a.textContent).toBe("Dolly Sods Wilderness");
  });
  it("names its subject and claims nothing itself", () => {
    const t = words(state(ask({ answer: answer([CLOSED, item("permit", "Permits are required."), item("fee", "The fee is $6.")]) })));
    expect(t).toContain("Closure “Forest Road 75 is closed until spring.”"); expect(t).toContain("Permit “"); expect(t).toContain("Fee “"); expect(t).not.toMatch(/Closed “/);
  });
  it("is text, whatever it holds, and only https pages are linked", () => {
    const html = renderBefore(state(ask({ answer: answer([item("rule", "<img src=x onerror=alert(1)> must stay out.", { title: "<b>T</b>", site: "<i>s</i>", url: "javascript:alert(1)" }), item("rule", "Plain must.", { url: "http://x.gov/a" })]) })));
    expect(html).not.toContain("<img src=x"); expect(html).not.toContain("<b>T</b>"); expect(html).not.toContain("<i>s</i>"); expect(dom(html).querySelectorAll(".web-page a")).toHaveLength(0); expect(dom(html).textContent).toContain("<b>T</b>");
  });
  it("one page is named once over its lines, closures and permits first; news comes after, under its own heading", () => {
    const el = dom(renderBefore(state(ask({ answer: answer([RULE, NEWS, CLOSED, item("permit", "Permits are required.")]) })))), pages = [...el.querySelectorAll(".web-page")];
    expect(pages).toHaveLength(2); expect([...pages[0]!.querySelectorAll("li b")].map((b) => b.textContent)).toEqual(["Closure", "Permit", "Rule"]);
    expect(el.querySelector(".b-web h3")!.textContent).toBe("Local news, not official"); expect(el.textContent!.indexOf("Local news")).toBeGreaterThan(el.textContent!.indexOf("Dogs must"));
  });
});

describe("what it doesn't know", () => {
  it("says nothing was found about a subject, never that there is none", () => {
    const t = words(state(ask({ answer: answer([RULE]) }))); expect(t).toContain("Nothing found about permits, closures or fees. There may still be some.");
    expect(words(state(ask({ answer: answer([]) })))).toContain("Nothing found about permits, closures, rules or fees. There may still be some.");
    expect(words(state(ask({ answer: answer([RULE, CLOSED, item("permit", "P."), item("fee", "F.")]) })))).not.toContain("Nothing found");
  });
  it("still ends with what is unknown, after the web", () => {
    const h = [...dom(renderBefore(state(ask({ answer: answer([RULE]) })))).querySelectorAll("h2")].map((x) => x.textContent); expect(h.slice(-2)).toEqual(["Found on the web", "Still unknown"]);
  });
  it("points down from Permits when a page has a line about them", () => {
    expect(words(state(ask({ answer: answer([item("permit", "Permits are required.")]) })))).toContain("don't say whether this trip needs one. A web page below has a line about permits.");
    expect(words(state(ask({ answer: answer([RULE]) })))).not.toContain("A web page below");
  });
  it("never says safe, or that no permit is needed", () => {
    for (const a of [answer([]), answer([RULE]), answer([], { status: "off", checked_at: null })]) expect(words(state(ask({ answer: a })))).not.toMatch(/\bsafe\b|no permit (is )?(needed|required)/i);
  });
});

describe("while it looks, and when it can't", () => {
  const again = (s: State) => dom(renderBefore(s)).querySelector<HTMLButtonElement>("#web-again");
  it("says it's looking, without a button that does nothing", () => {
    const s = state(ask({ state: "looking" })); expect(words(s)).toContain("Looking at web pages for December 2026. It takes about a minute."); expect(words(s)).not.toContain("Nothing found"); expect(again(s)).toBeNull();
  });
  it("keeps the earlier answer in sight while it checks again", () => {
    const s = state(ask({ state: "looking", answer: answer([RULE], { checking: true }) })); expect(words(s)).toContain("Checking again…"); expect(words(s)).toContain("Dogs must be leashed."); expect(again(s)!.getAttribute("aria-disabled")).toBe("true");
  });
  it("says it's slow, and that it goes on by itself", () => { expect(words(state(ask({ state: "slow" })))).toContain("Still looking. It carries on without you, so come back in a few minutes."); });
  it("a failed check says why, over the last good answer; with none, it doesn't speak of one", () => {
    const msg = "The local model isn't running, so the web couldn't be checked. The last answer is kept.";
    const had = words(state(ask({ answer: answer([RULE], { status: "failed", message: msg }) }))); expect(had).toContain(msg); expect(had).toContain("Dogs must be leashed."); expect(had).toContain("checked Dec 25, 2026");
    const none = words(state(ask({ answer: answer([], { status: "failed", message: msg, checked_at: null }) }))); expect(none).toContain("so the web couldn't be checked."); expect(none).not.toContain("last answer"); expect(none).not.toContain("Nothing found"); expect(none).toContain("Check again");
  });
  it("a partly read answer says so", () => { expect(words(state(ask({ answer: answer([RULE], { message: "Some pages couldn't be read." }) })))).toContain("Some pages couldn't be read."); });
  it("without a search key there is nothing to pick or tap", () => {
    const s = state(ask({ answer: answer([], { status: "off", checked_at: null, message: "Web notices aren't set up (no search key)." }) })); expect(words(s)).toContain("Web pages aren't checked on this server."); expect(again(s)).toBeNull(); expect(renderBefore(s)).not.toContain("web-month");
  });
  it("offline it shows the trip's copy, for the month it was made for", () => {
    const s = state(null, { offline: true, ...saved(answer([RULE], { month: "2026-10" })) }); expect(words(s)).toContain("Dogs must be leashed."); expect(words(s)).toContain("For October 2026, checked Dec 25, 2026."); expect(again(s)).toBeNull(); expect(renderBefore(s)).not.toContain("web-month");
    expect(words(state(null, { offline: true, ...saved() }))).toContain("Not checked for this trip. Open it online to look.");
    expect(words(state(ask({ problem: "Couldn't reach the server, so the web wasn't checked." }), saved(answer([RULE]))))).toContain("Dogs must be leashed.");
    const off = words(state(ask({ answer: answer([RULE], { status: "off" }) }))); expect(off).toContain("Web pages aren't checked on this server."); expect(off).toContain("Dogs must be leashed.");  // read before: still these pages' words, with their date
  });
  it("another trip's answer isn't this one's", () => { expect(words(state(ask({ tripId: "r9-1", answer: answer([RULE]) })))).not.toContain("Dogs must be leashed."); });
});

describe("the month and Check again", () => {
  let store: Store, root: HTMLElement; const a = { closeBefore: vi.fn(), webMonth: vi.fn(), webAgain: vi.fn() };
  beforeEach(() => {
    store = createStore(state(ask({ answer: answer([RULE]) }))); root = document.createElement("div"); document.body.replaceChildren(root); root.innerHTML = renderBefore(store.get()); bindBefore(root, a); store.subscribe((s) => { patchBefore(root, s); });
  });
  const pick = () => root.querySelector<HTMLSelectElement>("#web-month")!;
  it("offers this month and the next eleven", () => { expect(pick().options).toHaveLength(12); expect(pick().value).toBe("2026-12"); expect(pick().options[11]!.text).toBe("November 2027"); expect(root.querySelector("label[for=web-month]")!.textContent).toBe("Going in"); });
  it("asks for the month picked, and to look again", () => {
    pick().value = "2027-04"; pick().dispatchEvent(new Event("change", { bubbles: true })); expect(a.webMonth).toHaveBeenCalledWith("2027-04"); root.querySelector<HTMLElement>("#web-again")!.click(); expect(a.webAgain).toHaveBeenCalled(); root.querySelector<HTMLElement>("#close-before")!.click(); expect(a.closeBefore).toHaveBeenCalled();
  });
  it("answers and park notices arriving never replace the picker someone has open", () => {
    const p = pick(); p.focus(); store.set({ web: ask({ answer: answer([RULE, CLOSED]) }) }); store.set({ run: { ...run, search: { ...run.search, notices_pending: true } } });
    expect(pick()).toBe(p); expect(document.activeElement).toBe(p); expect(root.textContent).toContain("Forest Road 75"); expect(root.textContent).toContain("Checking park notices");
  });
  it("nor does the first answer, or a check starting and ending; what they pick meanwhile is heard", () => {
    store.set({ web: ask({ state: "looking" }) }); const p = pick(); p.focus(); a.webMonth.mockClear(); store.set({ web: ask({ answer: answer([RULE]) }) }); expect(pick()).toBe(p);
    store.set({ web: ask({ state: "looking", answer: answer([RULE]) }) }); store.set({ web: ask({ answer: answer([RULE]) }) }); expect(pick()).toBe(p); p.value = "2027-04"; p.dispatchEvent(new Event("change", { bubbles: true })); expect(a.webMonth).toHaveBeenCalledWith("2027-04");
  });
  it("Check again keeps the keyboard while it checks", () => {
    root.querySelector<HTMLElement>("#web-again")!.focus(); store.set({ web: ask({ state: "looking", answer: answer([RULE]) }) }); expect(document.activeElement?.id).toBe("web-again"); expect(document.activeElement?.getAttribute("aria-disabled")).toBe("true");
    store.set({ web: ask({ answer: answer([RULE, CLOSED]) }) }); expect(document.activeElement?.id).toBe("web-again"); expect(root.querySelector(".b-said")!.textContent).toBe("2 lines found.");  // said aloud when it lands
  });
  it.each<[string, () => WebNotices]>([["the server couldn't be reached", () => { throw new ApiError("x", 0); }], ["the check failed", () => answer([], { status: "failed", checked_at: null })], ["it was taking long", () => answer([], { status: "pending", checked_at: null, checking: true })]])("and keeps it when no check has worked yet: %s", async (_, first) => {
    let say = first, t = 0; const focus: (string | undefined)[] = [], load = async () => say(), on = () => root.querySelector<HTMLElement>("#web-again");
    const web = createOnWeb({ get: () => store.get().web, set: (w) => store.set({ web: w }), ask: load, refresh: load, keep: async () => {}, thisMonth: () => "2026-12", waiting: { now: () => t, wait: async (ms) => { t += ms * 10; focus.push(document.activeElement?.id); } } });
    store.set({ web: null }); await web.open("r1-1", run.region, null); expect(on()).not.toBeNull(); on()!.focus(); focus.length = 0; let n = 0;
    say = () => (n++ ? answer([RULE]) : answer([], { status: "pending", checked_at: null, checking: true })); await web.again();
    expect(focus).toEqual(["web-again"]); expect(document.activeElement?.id).toBe("web-again"); expect(root.textContent).toContain("Dogs must be leashed.");
    void web.pick("2027-01"); expect(on()).toBeNull();  // a first look again: nothing to check again yet
  });
  it("another trip draws the page afresh", () => { expect(patchBefore(root, { ...store.get(), selected: 2 })).toBe(false); });
});

describe("the trip page's row", () => {
  it("counts what the web had, when that is already known", () => {
    expect(onWebSummary(state(ask({ answer: answer([RULE, CLOSED, NEWS]) })))).toBe("On the web: 2 lines about closures, 1 more"); expect(onWebSummary(state(null, saved(answer([item("permit", "P."), RULE, RULE]))))).toBe("On the web: 1 line about permits, 2 more"); expect(onWebSummary(state(null, saved(answer([RULE]))))).toBe("On the web: 1 line"); expect(onWebSummary(state(null, saved(answer([RULE, CLOSED, item("permit", "P.")]))))).toBe("On the web: 1 line about closures, 1 about permits, 1 more");
    expect(onWebSummary(state(null))).toBe(""); expect(onWebSummary(state(ask({ answer: answer([]) })))).toBe("");
    expect(dom(renderTrip(state(ask({ answer: answer([CLOSED]) }), { view: "trip" }))).querySelector("#open-before")!.textContent).toContain("permits and closures unknown. On the web: 1 line about closures");
  });
});
