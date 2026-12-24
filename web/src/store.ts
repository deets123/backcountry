import type { Feed } from "./feed";
import { DEFAULT_FILTERS, type Filters, loadFilters } from "./filters";
import { DEFAULT_FORM, type FormState } from "./request";
import type { ChatMessage, Destination, Finish, FriendsList, FriendTripItem, FriendTripView, Me, MyTrip, ParkNotices, RecentArea, Region, Run, SearchResult, Trailhead } from "./types";
import type { Fix } from "./gps";
import type { Hike, HikeRecord } from "./hike";
import type { Track } from "./track";
import type { Awake } from "./wakelock";
import type { SavedTrip } from "./offline/db";
import type { SaveProgress } from "./offline/save";
import type { TripUpdate } from "./panels/update";

export type View = "plan" | "compare" | "trip" | "before" | "chat" | "hike" | "saved" | "friends" | "friend-trip";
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
  searchQuery: string; searchResults: SearchResult[] | null; recentAreas: RecentArea[];
  /** A search that failed: shown inside the results box, so the keyboard stays. */
  searchError: string | null;
  /** The open area's trails are shown but its elevation is still coming (planning waits). */
  elevationPending: boolean;
  /** The last area open failed: the plan panel offers to try it again. */
  canRetryOpen: boolean;
  /** A searched place every trip goes to and through (null: plan anywhere in the area). */
  destination: Destination | null;
  /** One way: finishing trailheads suggested for the current start and miles (null: not asked yet). */
  finishes: Finish[] | null;
  tripUpdate: TripUpdate | null;  // newer trail data offered for the open saved trip
  /** The open area's park notices (closures, permits, fees), park-wide; null until fetched or when there is no feed. */
  parkNotices: ParkNotices | null;
  /** Keys ("kind|text") of the open trip's notices that weren't in its saved copy. */
  noticesNew: string[];
  /** The plan screen's park-notices sheet is open (kept across re-renders). */
  parkNoticesOpen: boolean;
  /** Who is signed in (private beta), from /api/me; null until known. */
  me: Me | null;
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
  awake: Awake; following: boolean; ending: boolean;
  /** Search and Explore: what was picked, whether there has been a search yet, and the list it opened. */
  filters: Filters; searched: boolean; feed: Feed | null;
}

export const INITIAL: State = {
  regions: [], region: null, trailheads: [], form: DEFAULT_FORM, run: null, selected: 1, view: "plan", status: "",
  error: null, busy: false, basemap: "satellite", sheet: "half",
  saved: [], savedId: null, campsM: null, gps: { mode: "off" }, saving: null, tilesMissing: false, junctions: false, offline: false, updateReady: false, mapNote: null,
  chat: [], chatBusy: null, chatError: null,
  searchQuery: "", searchResults: null, searchError: null, recentAreas: [], tripUpdate: null, elevationPending: false, canRetryOpen: false,
  destination: null, finishes: null, parkNotices: null, noticesNew: [], parkNoticesOpen: false, me: null,
  myTrips: null, friends: null, friendTrips: null, friendTrip: null, day: null, hike: null, hikes: [], savedFilter: "all", cardOpen: null, hikedForm: null, awake: "off", following: true, ending: false,
  filters: DEFAULT_FILTERS, searched: false, feed: null,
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
    try { storage.setItem(KEY, JSON.stringify({ region: s.region, form: s.form, basemap: s.basemap, look: LOOK, filters: s.filters, searched: s.searched, destination: s.destination })); } catch { /* storage may be unavailable */ }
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
    if (saved.searched === true) out.searched = true;
    const to = saved.destination;
    if (to && typeof to.ref === "string" && typeof to.name === "string" && Array.isArray(to.center) && to.center.length === 2) out.destination = to;
    return out;
  } catch { return {}; }
}
