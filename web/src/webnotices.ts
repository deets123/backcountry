// "Found on the web": asks the server what web pages say about an area for the month someone is going, waits while it
// reads them, and keeps the last answer with a saved trip. Nothing here reads or changes a quote.
import { ApiError } from "./api";
import type { WebNotices } from "./types";

export const POLL_MS = 5_000, GIVE_UP_MS = 180_000;

/** This month and the ones after it, as the server names them ("2026-12"), by the phone's calendar. */
export function monthsAhead(now = new Date(), n = 12): string[] {
  return Array.from({ length: n }, (_, i) => { const d = new Date(now.getFullYear(), now.getMonth() + i, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; });
}
export function monthName(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", month: "long", year: "numeric" });
}

/** An answer whose pages were read, now or the last time it worked. */
export const worthKeeping = (a: WebNotices): boolean => a.checked_at !== null;

export interface Waiting { now(): number; wait(ms: number): Promise<void> }
const REAL: Waiting = { now: () => Date.now(), wait: (ms) => new Promise((r) => setTimeout(r, ms)) };

/** Passes on each answer until its check is done ("done"), three minutes have gone ("slow"), or `on` says nobody wants
 * it any more ("left"). A connection lost on the way is tried again; the first ask's failure is the caller's. */
export async function followCheck(ask: () => Promise<WebNotices>, on: (a: WebNotices) => boolean, { now, wait }: Waiting = REAL): Promise<"done" | "slow" | "left"> {
  const until = now() + GIVE_UP_MS;
  let answered = false;
  for (;;) {
    let a: WebNotices | null = null;
    try { a = await ask(); answered = true; } catch (e) { if (!answered) throw e; }
    if (a && !on(a)) return "left";
    if (a && !a.checking) return "done";
    if (now() >= until) return "slow";
    await wait(POLL_MS);
  }
}

/** What the open trip's page knows. `looking`: a check is going; `slow`: it was still going when we stopped asking. */
export interface WebAsk { tripId: string; region: string; month: string; answer: WebNotices | null; state: "looking" | "slow" | null; problem: string | null }

export interface OnWebDeps {
  get(): WebAsk | null; set(w: WebAsk): void;
  ask(region: string, month: string): Promise<WebNotices>; refresh(region: string, month: string): Promise<WebNotices>;
  /** Keeps an answer with its trip, if the trip is saved on this phone. */
  keep(tripId: string, a: WebNotices): Promise<void>;
  thisMonth(): string; waiting?: Waiting;
}
export interface OnWeb {
  /** Before you go is open for this trip. `kept`: the answer saved with it. */
  open(tripId: string, region: string, kept: WebNotices | null): Promise<void>;
  pick(month: string): Promise<void>;
  again(): Promise<void>;
  /** For a trip just saved: asks quietly, so its copy has the answer where there is no signal. */
  fetchFor(tripId: string, region: string, kept: WebNotices | null): Promise<void>;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function createOnWeb(d: OnWebDeps): OnWeb {
  let turn = 0;  // the latest ask: an earlier one's answer is for a month or a trip nobody is looking at
  const change = (over: Partial<WebAsk>) => { const w = d.get(); if (w && !same({ ...w, ...over }, w)) d.set({ ...w, ...over }); };

  async function follow(first: (region: string, month: string) => Promise<WebNotices>): Promise<void> {
    const mine = ++turn, w = d.get();
    if (!w) return;
    let ask = first;
    try {
      const how = await followCheck(() => { const f = ask; ask = d.ask; return f(w.region, w.month); }, (a) => {
        if (mine !== turn) return false;
        change({ answer: a, state: a.checking ? "looking" : null, problem: null });
        return true;
      }, d.waiting);
      if (mine !== turn || how === "left") return;
      if (how === "slow") change({ state: "slow" });
      const { answer } = d.get()!;
      if (answer && worthKeeping(answer)) await d.keep(w.tripId, answer);
    } catch (e) {
      if (mine === turn) change({ state: null, problem: e instanceof ApiError && e.status === 0 ? "Couldn't reach the server, so the web wasn't checked." : (e as Error).message });
    }
  }
  /** The month this trip is looked at for: the one picked here, else the one its copy is for, unless that has passed. */
  const monthFor = (tripId: string, region: string, kept: WebNotices | null) => {
    const w = d.get(), now = d.thisMonth();
    const picked = w?.tripId === tripId ? w.month : kept?.month ?? (w?.region === region ? w.month : now);
    return picked < now ? now : picked;
  };

  return {
    async open(tripId, region, kept) {
      const w = d.get(), month = monthFor(tripId, region, kept);
      const had = w?.region === region && w.month === month ? w.answer : kept?.month === month ? kept : null;
      if (w?.tripId === tripId && w.month === month && w.state === "looking") return;  // still waiting for it
      const next: WebAsk = { tripId, region, month, answer: had, state: had ? null : "looking", problem: null };
      if (!same(next, w)) d.set(next);
      await follow(d.ask);
    },
    async pick(month) {
      const w = d.get();
      if (!w || w.month === month) return;
      d.set({ ...w, month, answer: null, state: "looking", problem: null });
      await follow(d.ask);
    },
    async again() {
      const w = d.get();
      if (!w || w.state === "looking") return;
      change({ state: "looking", problem: null });
      await follow(d.refresh);
    },
    async fetchFor(tripId, region, kept) {
      const w = d.get(), month = monthFor(tripId, region, kept);
      if (w && w.tripId === tripId && w.month === month && w.answer && !w.answer.checking && worthKeeping(w.answer)) return d.keep(tripId, w.answer);
      let last: WebNotices | null = null;
      try { await followCheck(() => d.ask(region, month), (a) => { last = a; return true; }, d.waiting); } catch { return; }  // the copy goes without: the page says so
      const a = last as WebNotices | null;
      if (a && worthKeeping(a)) await d.keep(tripId, a);
    },
  };
}
