import type { Feed } from "./feed";
import { DEFAULT_FILTERS, type Filters, loadFilters } from "./filters";
import { DEFAULT_FORM, type FormState } from "./request";
import type { ChatMessage, Destination, Finish, FriendsList, FriendTripItem, FriendTripView, Me, MyTrip, ParkNotices, RecentArea, Region, Run, SearchResult, Trailhead } from "./types";
import type { Fix } from "./gps";
import type { Hike, HikeRecord } from "./hike";
import type { HikeLog, LogAsk } from "./hikelog";
import type { Track } from "./track";
import type { Awake } from "./wakelock";
import type { SavedTrip } from "./offline/db";
import type { SaveProgress } from "./offline/save";
import type { TripUpdate } from "./panels/update";
import type { WebAsk } from "./webnotices";

/** What Explore's list was searched for. The choices on Search can be changed without touching it. */
export interface Asked { region: string; regionName: string; filters: Filters; destination: Destination | null }

export type View = "explore" | "search" | "plan" | "compare" | "trip" | "before" | "chat" | "hike" | "saved" | "stats" | "friends" | "friend-trip";
export type Basemap = "topo" | "satellite";
export type Gps = { mode: "off" } | { mode: "waiting" } | { mode: "on"; fix: Fix; track: Track; at: number } | { mode: "error"; message: string };

export interface State {
  regions: Region[]; region: string | null; trailheads: Trailhead[]; form: FormState; run: Run | null; selected: number;
  view: View; status: string; error: string | null; busy: boolean; basemap: Basemap; sheet: "collapsed" | "half" | "full";
  saved: SavedTrip[]; savedId: string | null; campsM: number[] | null; gps: Gps; saving: (SaveProgress & { id: string }) | null;
  tilesMissing: boolean; junctions: boolean;
  offline: boolean; updateReady: boolean; mapNote: string | null;
  /** Every trip's messages. `chatBusy`: the trip whose question is being answered. */
  chat: ChatMessage[]; chatBusy: string | null; chatError: { tripKey: string; text: string } | null;
  searchQuery: string; searchResults: SearchResult[] | null; /** The text those results answer: they may have typed on since. */ searchedFor: string; /** The text being looked for now. */ searching: string | null; /** The results only come close to what was typed. */ searchClose: boolean; recentAreas: RecentArea[];
  /** A search that failed: shown inside the results box, so the keyboard stays. */
  searchError: string | null;
  /** The open area's trails are shown but its elevation is still coming (planning waits). */
  elevationPending: boolean;
  /** The last area open failed: the plan panel offers to try it again. */
  canRetryOpen: boolean;
  /** A searched place every trip goes to and through (null: plan anywhere in the area). */
  destination: Destination | null;
  /** One way: finishing trailheads suggested for the current start and miles (null: not asked yet; "failed": the asking didn't work). */
  finishes: Finish[] | "failed" | null;
  tripUpdate: TripUpdate | null;  // newer trail data offered for the open saved trip
  /** The open area's park notices (closures, permits, fees), park-wide; null until fetched or when there is no feed. */
  parkNotices: ParkNotices | null;
  /** Keys ("kind|text") of the open trip's notices that weren't in its saved copy. */
  noticesNew: string[];
  /** What web pages say, for the trip whose Before you go was opened last. */
  web: WebAsk | null;
  /** The plan screen's park-notices sheet is open (kept across re-renders). */
  parkNoticesOpen: boolean;
  /** Who is signed in (private beta), from /api/me; null until known. */
  me: Me | null;
  /** Whose hikes these are: who is signed in, or until the server says, who was last. null: beta mode off; undefined: not known yet,
   * or on a phone more than one person uses, not said yet. */
  who: string | null | undefined;
  /** The server's hike log, or the last copy of it (null: not known), how the last asking went, and the server's words if it couldn't. */
  log: HikeLog | null; logState: LogAsk; logProblem: string | null;
  /** Private beta: my trips as the server has them (null until fetched), friends, and friends' trips. */
  myTrips: MyTrip[] | null;
  friends: FriendsList | null;
  friendTrips: FriendTripItem[] | null;
  /** The friend's trip open in the "friend-trip" view. */
  friendTrip: FriendTripView | null;
  /** The day picked on the trip page; null shows them all. */
  day: number | null;
  /** The hike under way (hike.ts), finished ones not sent yet, and the hike page's own state. */
  hike: Hike | null; hikes: HikeRecord[];
  /** Saved: which trips are listed, the one whose options are open, and the one being marked as hiked. */
  savedFilter: "all" | "to-hike" | "hiked" | "friends"; cardOpen: string | null; hikedForm: string | null;
  /** Stats: the hike being fixed. */
  editHike: string | null;
  awake: Awake; following: boolean; ending: boolean;
  /** Search: what's picked. Explore: what was last searched for, its list, and the trip whose Save was just tapped. */
  filters: Filters; asked: Asked | null; feed: Feed | null; savingCard: string | null;
  /** Something was picked on Search since the planner last had its choices. */
  picked: boolean;
  /** Search: the area is being changed, or prepared on the server; and the open area's trail and road names, longest first. */
  pickingArea: boolean; areaBusy: boolean; trailNames: { name: string; road: boolean }[];
  /** The planner's last results, kept while other trips are open, and what became of a search that ended while they were elsewhere. */
  results: Run | null; planNote: { text: string; results: boolean } | null;
}

export const INITIAL: State = {
  regions: [], region: null, trailheads: [], form: DEFAULT_FORM, run: null, selected: 1, view: "explore", status: "",
  error: null, busy: false, basemap: "satellite", sheet: "half",
  saved: [], savedId: null, campsM: null, gps: { mode: "off" }, saving: null, tilesMissing: false, junctions: false, offline: false, updateReady: false, mapNote: null,
  chat: [], chatBusy: null, chatError: null,
  searchQuery: "", searchResults: null, searchedFor: "", searching: null, searchClose: false, searchError: null, recentAreas: [], tripUpdate: null, elevationPending: false, canRetryOpen: false,
  destination: null, finishes: null, parkNotices: null, noticesNew: [], web: null, parkNoticesOpen: false, me: null, who: undefined, log: null, logState: null, logProblem: null,
  myTrips: null, friends: null, friendTrips: null, friendTrip: null, day: null, hike: null, hikes: [], savedFilter: "all", cardOpen: null, hikedForm: null, editHike: null, awake: "off", following: true, ending: false,
  filters: DEFAULT_FILTERS, picked: false, asked: null, feed: null, savingCard: null, results: null, planNote: null, pickingArea: false, areaBusy: false, trailNames: [],
};

type Listener = (next: State, prev: State) => void;

export function createStore(initial: Partial<State> = {}) {
  let state: State = { ...INITIAL, ...initial };
  const listeners = new Set<Listener>();
  return {
    get: () => state,
    set(patch: Partial<State> | ((s: State) => Partial<State>)) {
      const prev = state;
      state = { ...state, ...(typeof patch === "function" ? patch(state) : patch) };
      listeners.forEach((fn) => fn(state, prev));
    },
    subscribe(fn: Listener) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
}
export type Store = ReturnType<typeof createStore>;

const KEY = "backcountry.v1";
const LOOK = 2;  // stored with the settings since the redesign; a base map stored before it was never a choice

export function persist(store: Store, storage: Storage = localStorage): () => void {
  return store.subscribe((s) => {
    try { storage.setItem(KEY, JSON.stringify({ region: s.region, form: s.form, basemap: s.basemap, look: LOOK, filters: s.filters, picked: s.picked, asked: s.asked, destination: s.destination })); } catch { /* storage may be unavailable */ }
  });
}

export function loadPersisted(storage: Storage = localStorage): Partial<State> {
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return {};
    const saved = JSON.parse(raw) as Partial<State> & { look?: number };
    const out: Partial<State> = {};
    if (typeof saved.region === "string") out.region = saved.region;
    if (saved.form && typeof saved.form === "object") out.form = { ...DEFAULT_FORM, ...saved.form };
    if (saved.look === LOOK && (saved.basemap === "topo" || saved.basemap === "satellite")) out.basemap = saved.basemap;
    if (saved.filters) out.filters = loadFilters(saved.filters);
    if (saved.picked === true) out.picked = true;
    const place = (to: Destination | null | undefined) => (to && typeof to.ref === "string" && typeof to.name === "string" && Array.isArray(to.center) && to.center.length === 2 ? to : null);
    if (place(saved.destination)) out.destination = saved.destination;
    const a = saved.asked;
    if (a && typeof a.region === "string" && typeof a.regionName === "string" && a.filters) out.asked = { region: a.region, regionName: a.regionName, filters: loadFilters(a.filters), destination: place(a.destination) };
    return out;
  } catch { return {}; }
}
