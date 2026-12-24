// The conversation about a trip: which messages are its own, what the model is told of them, and how a trip that a
// search came back with is put into words. Comparisons are worked out here, never by the model.
import { M_PER_MI } from "./format";
import type { Candidate, ChatMessage, Run } from "./types";

const HISTORY = 6, ROAD_M = 160;

/** This trip's messages with their place in the whole list. */
export function forTrip(chat: ChatMessage[], tripKey: string): { m: ChatMessage; i: number }[] {
  return chat.map((m, i) => ({ m, i })).filter((x) => x.m.tripKey === tripKey);
}

export function historyFor(chat: ChatMessage[], tripKey: string): { role: "user" | "assistant"; text: string }[] {
  return forTrip(chat, tripKey).filter((x) => x.m.text.trim()).slice(-HISTORY).map(({ m }) => ({ role: m.role, text: m.text }));
}

function same(a: Candidate, b: Candidate): boolean {
  const camps = (c: Candidate) => (c.plan?.camps ?? []).map((cp) => Math.round(cp.dist_m / 10)).join();
  const ends = (c: Candidate) => c.segments.map((s) => s.label).join();
  return Math.abs(a.length_m - b.length_m) < 10 && camps(a) === camps(b) && ends(a) === ends(b);
}

/** The best trip of a search against the one being talked about; null when it found none. */
export function foundText(run: Run, mine: Candidate): string | null {
  const c = run.candidates[0];
  if (!c) return null;
  if (same(c, mine)) return "The best match is the trip you already have.";
  const miles = (m: number) => (m / M_PER_MI).toFixed(1), diff = miles(Math.abs(c.length_m - mine.length_m));
  const how = diff === "0.0" ? "the same length as yours" : `${diff} ${c.length_m < mine.length_m ? "shorter" : "longer"} than yours`;
  return `Here's one: ${miles(c.length_m)} miles, ${how}.`;
}

/** Things the chat can really do for this trip. Tried with the local model on real trips: it can't yet make one day
 * shorter when asked (the camps come back unchanged), so that isn't offered. */
export function suggestions(c: Candidate): string[] {
  const easier = c.level === "easy" ? [] : ["Make the whole trip easy"], roads = c.road_m > ROAD_M ? ["Avoid roads"] : [];
  return (c.plan?.days.length ?? 0) > 1 ? ["Which day is hardest?", "Add a night", ...easier, ...roads] : ["Is a permit needed?", ...easier, ...roads];
}
