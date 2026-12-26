// The tab bar, and which kind of page each view is: over the map, or a full page.
import { onTrip } from "../selectors";
import type { State, View } from "../store";

export type Tab = "explore" | "saved" | "stats" | "friends";
const ICONS: Record<Tab, [string, string]> = {
  explore: ["Explore", '<circle cx="12" cy="12" r="9"/><path d="M15.5 8.5l-2 5-5 2 2-5z"/>'],
  saved: ["Saved", '<path d="M6 3h12v18l-6-5-6 5z"/>'],
  stats: ["Stats", '<path d="M2 19l6-10 4 6 3-4 7 8z"/>'],
  friends: ["Friends", '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-4 3-6 6.5-6s6.5 2 6.5 6M16 5a3.5 3.5 0 010 6.5M18 14.5c2.200.8 3.5 2.600 3.5 5.5"/>'],
};

export function layoutOf(view: View): "map" | "page" | "hike" {
  if (view === "hike") return "hike";
  return view === "explore" || view === "compare" || view === "search" || view === "saved" || view === "stats" || view === "friends" || view === "before" || view === "chat" ? "page" : "map";
}

export function tabOf(s: State): Tab {
  if (s.view === "friends" || s.view === "friend-trip") return "friends";
  if (s.view === "stats") return "stats";
  return s.view === "saved" || (onTrip(s.view) && s.savedId !== null) ? "saved" : "explore";
}

/** A trip's pages have their own bar at the bottom, and Back. */
export function showTabs(view: View): boolean {
  return !onTrip(view) && view !== "friend-trip";
}

export function renderTabs(s: State): string {
  const tabs: Tab[] = s.me?.beta ? ["explore", "saved", "stats", "friends"] : ["explore", "saved", "stats"];
  const current = tabOf(s);
  return tabs.map((t) => `<button type="button" data-tab="${t}"${t === current ? ' aria-current="page"' : ""}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[t][1]}</svg>${ICONS[t][0]}</button>`).join("");
}
