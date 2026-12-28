import { acceptFriend, ApiError, areaStatus, cancelPlan, cancelRequest, chat, copyFriendTrip, declineFriend, deleteMyTrip, difficulty, getFinishes,
  deleteHike, putHike, getFriends, getFriendTrip, getFriendTrips, getMe, getMyTrips, getRun, putMyTrip, requestFriend, setTripVisible, unfriend, getHikes, getPlan, getRegionNotices, getRegions, getRunNotices, getWebNotices, refreshWebNotices, getTrailheads, getTrails,
  getFeedPage, openArea, openFeedTrip, search, startFeed, startPlan, updateCheck, updateTrip } from "./api";
import { BASEMAPS } from "./basemaps";
import { evidenceHtml } from "./evidence";
import { createFeed } from "./feed";
import { type Filters, filterToDrop, filtersKey, toFeedRequest, toForm } from "./filters";
import { initBeta, recordDelete, recordReplace, recordSave, storedDeletes, visibleAfterUpdate, type SyncDeps } from "./friends";
import type { Fix } from "./gps";
import { editRecord, finishHike, hikedText, hikeStore, startHike, walked, type Hike, type HikeEnd } from "./hike";
import { createLog } from "./hikelog";
import { aroundPlace, createMap, type TripMap } from "./map";
import { cleanOrphans, deleteTrip, getTrip, listTrips, putTrip, type SavedTrip, tilesPresent, changeTrip } from "./offline/db";
import { refreshLevels } from "./offline/levels";
import { keepLog, readLog } from "./offline/logcopy";
import { saveTrip, tripId } from "./offline/save";
import { createNav, openRoute, parseRoute } from "./nav";
import { afterFailedPlan, runPlanJob, startInPlace } from "./planjob";
import { coverageNote } from "./offline/tiles";
import { bindBefore, patchBefore, renderBefore } from "./panels/before";
import { foundText, historyFor } from "./chatlog";
import { bindChat, patchChat, renderChatPage } from "./panels/chat";
import { bindCompare, patchCompare, renderCompare, savedAs, startLabel } from "./panels/compare";
import { bindExplore, patchExplore, renderExplore, savedFor } from "./panels/explore";
import { refreshNotices, whilePreparing } from "./panels/notices";
import { esc } from "./panels/common";
import { bindPlan, patchPlan, plainRefusal, renderPlan, tapMessage } from "./panels/plan";
import { bindSaved, renderSaved } from "./panels/saved";
import { bindStats, patchStats, renderStats } from "./panels/stats";
import { bindFriends, bindFriendTrip, friendRoutes, friendTitle, openFriendTripPatch, renderFriends, renderFriendTrip, routeKey, tripOnMap } from "./panels/friends";
import { knownAreas, openSearchResult, type Target } from "./panels/search";
import { sameControl, setPart } from "./panels/parts";
import { bindSearchPage, patchSearchPage, renderSearchPage } from "./panels/searchpage";
import { acceptUpdate, checkForUpdate, declineUpdate, reviewUpdate } from "./panels/update";
import { lastLogin, removeHike, syncHikes, type HikeSync } from "./hikesync";
import { cardMap } from "./panels/tripcard";
import { layoutOf, renderTabs, showTabs } from "./panels/tabs";
import { bindTrip, patchBeforeRow, patchTrip, renderTrip } from "./panels/trip";
import { bindHike, isOld, patchHike, renderHike } from "./panels/hike";
import { fromRun, toRequest, type FormState } from "./request";
import { campsOf, moveCamp } from "./resplit";
import { RouteLine } from "./routeline";
import { areaName, currentCandidate, dayBox, hikesNow, onlyWeb, onPlanner, sameHikes, onTrip, openTripId, planRegion, resultsBox, runBox, trailNamesOf } from "./selectors";
import { nextSheet } from "./sheet";
import { createStore, loadPersisted, persist, type Asked, type Basemap, type State, type Store, type View } from "./store";
import type { Box } from "./offline/tiles";
import { track } from "./track";
import { startName, tripName } from "./tripname";
import { createWakeLock } from "./wakelock";
import { createOnWeb, monthsAhead } from "./webnotices";
import { M_PER_MI } from "./format";
import type { ChatMessage, Destination, GenerateRequest, Me, RecentArea, Region, Run, TrailFeatureCollection, Trailhead } from "./types";

const DRAG_SNAP_M = 150; // a dropped camp must land this close to the route line

// Changes to these re-render the panel. (Form edits typed in the panel don't; see editForm.)
const RENDER_KEYS: (keyof State)[] = ["view", "status", "error", "busy", "run", "selected", "trailheads", "regions", "recentAreas",
  "saved", "savedId", "campsM", "gps", "saving", "offline", "updateReady", "mapNote", "tilesMissing", "junctions",
  "chat", "chatBusy", "chatError", "tripUpdate", "elevationPending", "canRetryOpen", "destination",
  "me", "myTrips", "friends", "friendTrips", "friendTrip", "day", "web",
  "savedFilter", "cardOpen", "hikedForm", "hikes", "log", "logState", "logProblem", "who", "editHike", "ending", "awake", "following",
  "feed", "filters", "asked", "savingCard", "planNote", "pickingArea", "areaBusy", "trailNames", "parkNotices", "finishes", "searching", "searchResults", "searchError"];
// These draw only the pages that show them: an answer or a sent hike arriving must not touch a form elsewhere.
const PAGE_KEYS: Partial<Record<keyof State, View[]>> = { web: ["before"], chat: ["chat"], chatBusy: ["chat"], chatError: ["chat"], hikes: ["saved", "trip", "stats"], log: ["saved", "trip", "stats"], who: ["saved", "trip", "stats"], logState: ["stats"], logProblem: ["stats"], editHike: ["stats"],
  feed: ["explore"], asked: ["explore"], savingCard: ["explore"], planNote: ["explore", "search", "plan"], filters: ["search"], pickingArea: ["search"], trailNames: ["search"], areaBusy: ["search", "plan"], parkNotices: ["plan"], finishes: ["plan"], searching: ["search"], searchResults: ["search"], searchError: ["search"] };
const LIVE_KEYS = new Set<keyof State>(["gps", "saving", "awake", "following"]); // updated in place (patchTrip, patchHike)
const HIKE_KEYS = new Set<keyof State>(["hikes", "log", "who"]);  // on Saved and a trip's page these matter only when they'd say something else
const HIKE_TICK_MS = 20_000; // how old the last position is, while the hike page is open
const PLAN_LIMIT_MS = 120_000;
const RECONNECT_MS = 15_000;
const LOG_TIMEOUT_MS = 15_000;
const BOOT_TIMEOUT_MS = 5000; // with saved trips on the phone, don't wait longer than this for the server
const BOOT_TIMEOUT_NO_SAVED_MS = 15_000; // without them, still don't leave a blank screen for ever

export function startApp(doc: Document, mapEl: HTMLElement, panel: HTMLElement, handle: HTMLElement, tabs: HTMLElement, storage: Storage = localStorage) {
  const hikes = hikeStore(storage), last = lastLogin(storage);
  const win = doc.defaultView;
  // From the first moment the page the address names, when it can be shown before anything has loaded.
  const at = parseRoute(win?.location.hash ?? "")?.page, first: View = at === "plan" || at === "search" || at === "saved" || at === "stats" ? at : "explore";
  const store: Store = createStore({ ...loadPersisted(storage), hike: hikes.current(), hikes: hikes.records(), who: last.shared() ? undefined : last.get(), view: first });
  persist(store, storage);
  const geo = win?.navigator.geolocation;
  let map: TripMap | null = null;
  let abort: AbortController | null = null;
  let saveAbort: AbortController | null = null;
  let editingInPanel = false;
  let watchId: number | null = null;
  let pendingUpdate: (() => void) | null = null;
  let lastView: { view: Box; zoom: number } | null = null;
  let lastTarget: Target | null = null;  // the last area opened, for "Try again"
  let loadingRegion: string | null = null;  // the area whose trails are on their way: nobody needs to pick it again
  let loadedRegion: string | null = null;  // the area whose trails are here
  let areaTrails: TrailFeatureCollection | null = null;  // the open area's; a saved trip shows its own instead
  let drawnTrails: string | null = null;  // whose lines are on the map
  let live: AbortController | null = null;  // the search still holding the server, until it has really stopped
  let tapped: string | null = null;  // the card on Explore that was tapped last: it's the one that opens
  let planning = false;  // a trip search is running
  let openSeq = 0;  // the latest area open or region pick; slower earlier ones change nothing when they land

  const sync: SyncDeps = { put: putMyTrip, del: deleteMyTrip, changeTrip, listTrips, deletes: storedDeletes(storage) };

  const signedIn = (): string | null | undefined => { const { me } = store.get(); return me ? me.login : undefined; };
  const hikeSync: HikeSync = { hikes, put: putHike, del: deleteHike, login: signedIn,
    deletes: (login) => storedDeletes(storage, `backcountry.pendingHikeDeletes${login === null ? "" : `:${login}`}`),
    took: (h, login) => { showHikes(); hikeLog.took(h, login); }, changed: () => hikeLog.changed() };
  /** The hike log, for Stats and Saved. The answer doesn't say whose it is, so that is asked with it: on a shared phone it
   * may be someone else since the app was opened. */
  const hikeLog = createLog({ get: store.get, set: store.set, read: readLog, keep: keepLog, now: () => new Date().toISOString(), last: last.get,
    login: () => { const now = signedIn(); return now === undefined && store.get().offline ? last.get() : now; },
    pendingDeletes: (login) => hikeSync.deletes(login).list(),
    getHikes: async () => {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), LOG_TIMEOUT_MS);
      try {
        const asked = getHikes(ctl.signal);
        asked.catch(() => { /* said below, once it's known who asks */ });
        const me = await getMe(ctl.signal), same = me.login === signedIn();
        if (!same) setMe(me);
        const { hikes } = await asked;
        if (same) sendHikes();  // it answers: what's still waiting can go
        return { login: me.login, hikes };
      } catch (e) {
        const lost = ctl.signal.aborted ? new ApiError("The server didn't answer.", 0) : e;
        if (signedIn() === undefined && lost instanceof ApiError && lost.status === 0) store.set({ who: last.get() });  // nobody to ask: the last person's
        throw lost;
      } finally { clearTimeout(timer); }
    } });
  let sending: Promise<void> | null = null, again = false;
  function showHikes() {
    const now = hikes.records();
    if (JSON.stringify(now) !== JSON.stringify(store.get().hikes)) store.set({ hikes: now });
  }
  /** Sends finished hikes the server doesn't have. One at a time; asked during one, it goes round once more. */
  function sendHikes() {
    if (sending) { again = true; return; }
    sending = syncHikes(hikeSync).then((sent) => { showHikes(); if (sent) void hikeLog.load(); }, () => { /* tried again later */ })
      .finally(() => { sending = null; if (again) { again = false; sendHikes(); } });
  }
  win?.addEventListener("online", () => { if (store.get().me) { sendHikes(); void hikeLog.load(); } else startBeta(); });

  /** Who is signed in; before the server says, who was last. */
  const byWhom = () => { const now = signedIn(); return now === undefined ? last.get() : now; };

  function setMe(me: Me) {
    const before = signedIn(), { log } = store.get();
    store.set({ me, who: me.login, ...(log && log.login !== me.login ? { log: null } : {}),
      ...(before !== undefined && before !== me.login ? { myTrips: null, friends: null, friendTrips: null } : {}) });  // someone else on this phone now
    last.set(me.login);
    sendHikes();
    void hikeLog.load();
  }

  /** Who is signed in and, in beta mode, the start-up sync: when the server first answers, at boot or later. */
  function startBeta() {
    initBeta({ getMe, setMe, sync, after: async (sent) => { if (sent) await refreshSaved(); await refreshMyTrips(); } })
      .catch(() => { /* the note stays hidden */ });
  }
  const inBeta = () => store.get().me?.beta === true;

  /** Private beta: the server's list of my trips (for the visible-to-friends toggles and other devices' trips). */
  async function refreshMyTrips() {
    if (!inBeta()) return;
    try { store.set({ myTrips: await getMyTrips() }); } catch { /* the toggles stay as they were */ }
  }

  async function refreshFriends() {
    try {
      const [friends, friendTrips] = await Promise.all([getFriends(), getFriendTrips()]);
      store.set({ friends, friendTrips });
    } catch (e) { store.set({ error: (e as Error).message }); }
  }

  /** A friends change, then the lists again; `done` is the status to show when it worked. */
  async function friendCall(fn: () => Promise<unknown>, done: string) {
    try { await fn(); store.set({ status: done, error: null }); } catch (e) { store.set({ status: "", error: (e as Error).message }); }
    await refreshFriends();
  }

  function updateMapNote() {
    const s = store.get();
    const rec = s.savedId ? s.saved.find((t) => t.id === s.savedId) : undefined;
    const offline = s.offline || win?.navigator.onLine === false;
    const note = rec && lastView && onTrip(s.view) && offline ? coverageNote(rec.box, lastView.view, lastView.zoom, s.basemap, rec.tiles.basemaps ?? ["topo"]) : null;
    if (note !== s.mapNote) store.set({ mapNote: note });
  }

  /** One way: the finishes that fit the current start and miles (the newest ask wins). */
  let finishAsk = 0;
  async function loadFinishes() {
    const s = store.get(), f = s.form, ask = ++finishAsk;
    if (!s.region || !f.trailhead || !/^\s*\d+(\.\d+)?\s*-\s*\d+(\.\d+)?\s*$/.test(f.total)) return store.set({ finishes: null });
    store.set({ finishes: null });
    try {
      const finishes = await getFinishes(s.region, f.trailhead.trim(), f.total.trim(), s.destination?.ref);
      if (ask === finishAsk) store.set({ finishes });
    } catch (e) { if (ask === finishAsk) store.set({ finishes: "failed", error: (e as Error).message }); }
  }

  /** The open area's park notices (closures, permits, fees): fetched when an area opens, asked again every 5 s while the
   * server is still fetching them, for up to 2 minutes. A fetch that fails leaves the line off; the trip still gets its block. */
  let noticesAsk = 0;
  const NOTICES_POLL_MS = 5_000, NOTICES_GIVE_UP_MS = 120_000;
  async function loadParkNotices(region: string) {
    const ask = ++noticesAsk, started = Date.now();
    store.set({ parkNotices: null });
    while (ask === noticesAsk && store.get().region === region) {
      let p;
      try { p = await getRegionNotices(region); } catch { return; }
      if (ask !== noticesAsk || store.get().region !== region) return;
      if (p.pending && Date.now() - started > NOTICES_GIVE_UP_MS) {  // nothing is checking any more: don't say so
        store.set({ parkNotices: { ...p, pending: false } });
        return;
      }
      store.set({ parkNotices: p });
      if (!p.pending) return;
      await new Promise((r) => setTimeout(r, NOTICES_POLL_MS));
    }
  }

  /** The open trip's "Before you go", re-matched against the park's current notices when online: for saved trips
   * (the refreshed snapshot is stored with the trip; what wasn't there before is marked) and for plans made before the
   * park's first fetch had finished (asked again every 5 s while pending, up to 2 minutes). */
  let noticesRefreshAsk = 0;
  async function refreshTripNotices() {
    const s = store.get(), run = s.run;
    if (!run || run.run_id === "partial" || run.run_id === "shared" || s.offline || win?.navigator.onLine === false) return;
    const ask = ++noticesRefreshAsk, started = Date.now(), n = s.selected, runId = run.run_id;
    for (;;) {
      const cur = store.get();
      if (ask !== noticesRefreshAsk || cur.run?.run_id !== runId || cur.selected !== n || !onTrip(cur.view)) return;
      const rec = cur.savedId ? cur.saved.find((t) => t.id === cur.savedId) ?? null : null;
      let out, waited = false;
      try {
        // a friend's trip whose area was removed to make room: it's being set up again; ask until it's back
        ({ value: out, waited } = await whilePreparing(() => refreshNotices(cur.run!, n, rec, { getRunNotices, update: changeTrip }), {
          wait: (ms) => new Promise((r) => setTimeout(r, ms)), now: () => Date.now(),
          onWait: (message) => { if (ask === noticesRefreshAsk) store.set({ status: message }); },
        }, NOTICES_POLL_MS, NOTICES_GIVE_UP_MS));
      } catch { return; }
      if (waited && ask === noticesRefreshAsk) {
        store.set({ status: "" });
        if (rec) void offerUpdate(rec);  // the newer-data check failed while the area was away
      }
      if (!out || ask !== noticesRefreshAsk || store.get().run?.run_id !== runId) return;
      const gaveUp = out.pending && Date.now() - started > NOTICES_GIVE_UP_MS;
      const shown = gaveUp ? { ...out.run, search: { ...out.run.search, notices_pending: false } } : out.run;  // not checking any more
      store.set((x) => ({ run: shown, noticesNew: out!.noticesNew.length ? out!.noticesNew : x.noticesNew }));
      if (rec) await refreshSaved();
      if (!out.pending || gaveUp) return;
      await new Promise((r) => setTimeout(r, NOTICES_POLL_MS));
    }
  }

  /** What web pages say about the open trip's area: asked for when Before you go is open, and once after a save, so the
   * copy on the phone has it. Each check uses the month's searches, so no other page asks. */
  const onWeb = createOnWeb({ get: () => store.get().web, set: (web) => store.set({ web }), ask: getWebNotices, refresh: refreshWebNotices, thisMonth: () => monthsAhead(new Date(), 1)[0]!,
    keep: async (id, web) => {
      const rec = store.get().saved.find((t) => t.id === id);
      if (!rec || JSON.stringify(rec.web) === JSON.stringify(web)) return;
      // only this is new in the list: nothing that shows it is drawn again (onlyWeb below)
      try { if (await changeTrip(id, (t) => ({ ...t, web }))) store.set((x) => ({ saved: x.saved.map((t) => (t.id === id ? { ...t, web } : t)) })); } catch { /* it's on the page all the same, and is asked for again next time */ }
    } });
  function lookOnWeb() {
    const s = store.get(), id = openTripId(s);
    if (s.view !== "before" || !id || !s.run || s.offline || win?.navigator.onLine === false) return;
    void onWeb.open(id, s.run.region, s.saved.find((t) => t.id === id)?.web ?? null);
  }
  win?.addEventListener("online", lookOnWeb);

  /** Offer newer trail data for an open saved trip, if the server has it. */
  async function offerUpdate(rec: SavedTrip) {
    if (store.get().hike?.tripId === rec.id) return;  // not under someone walking it
    const offer = await checkForUpdate(rec, { online: () => !store.get().offline && win?.navigator.onLine !== false, updateCheck });
    if (offer && store.get().savedId === rec.id) store.set({ tripUpdate: offer });
  }

  async function refreshSaved() {
    try { store.set({ saved: await listTrips() }); } catch { /* no IndexedDB here: no saved trips */ }
  }

  /** Online: give trips saved before levels existed their levels (offline/levels.ts), then show them. */
  async function refreshTripLevels() {
    const done = await refreshLevels(store.get().saved, { difficulty, change: changeTrip, now: () => new Date().toISOString() });
    if (done.length) await refreshSaved();
  }

  // Saved trips store the change first and show it after, so what's on screen is what's on the phone
  // (closing the app right after a move can't lose it).
  async function setCamps(campsM: number[] | null) {
    const id = store.get().savedId;
    if (id) {
      try {
        await changeTrip(id, (rec) => ({ ...rec, campsM }));
      } catch (e) {
        store.set({ error: `Couldn't store the camp change on this phone: ${(e as Error).message}` });
        syncMap(store.get()); // markers go back to the stored camps
        return;
      }
    }
    store.set({ campsM, error: null });
    if (id) await refreshSaved();
  }

  // --- the hike page: location and the screen, only while it's open ---
  const awake = createWakeLock((win ?? window).navigator, doc, (state) => store.set({ awake: state }));
  let hikeTick: ReturnType<typeof setInterval> | null = null;

  /** Keeps the hike in the store and on the phone together; false when the phone couldn't store it. */
  function setHike(hike: Hike): boolean {
    store.set({ hike });
    return hikes.setCurrent(hike);
  }

  /** Puts a position on the page; `at` is when the phone took it, which can be a while ago. */
  function place(fix: Fix, at: number) {
    const s = store.get(), c = currentCandidate(s);
    if (!s.hike || !c || s.view !== "hike" || openTripId(s) !== s.hike.tripId) return;
    const r = track(c, fix, s.hike.progress);
    const hike = r.progress === s.hike.progress ? s.hike : walked(s.hike, r.progress, r.track.on ? r.track.day : null, new Date(at));
    const day = r.track.on ? r.track.day : null, was = s.gps.mode === "on" && s.gps.track.on ? s.gps.track.day : null;
    store.set({ hike, gps: { mode: "on", fix, track: r.track, at } });
    if (hike !== s.hike) hikes.setCurrent(hike);
    if (day !== null && day !== was) map?.setDay(day);
    map?.setPosition(fix);
    map?.setInset(panelCovers());
    map?.follow(fix.lon, fix.lat);
  }

  function stopWatch() {
    if (watchId !== null) geo?.clearWatch(watchId);
    watchId = null;
  }

  function watch() {
    stopWatch();
    const fail = (message: string) => store.set({ gps: { mode: "error", message } });
    if (!win?.isSecureContext) return fail("Location needs a secure (https) address; see the README's Tailscale step.");
    if (!geo) return fail("This browser has no location service.");
    if (store.get().gps.mode !== "on") store.set({ gps: { mode: "waiting" } });
    watchId = geo.watchPosition(
      (p) => {
        const now = Date.now();  // some browsers have counted from another year: then it's as good as now
        place({ lon: p.coords.longitude, lat: p.coords.latitude, accuracyM: p.coords.accuracy }, p.timestamp > 1e12 ? Math.min(now, p.timestamp) : now);
      },
      (err) => {
        if (err.code === 1) { map?.setPosition(null); fail("Location is off for this app. Turn it on in your phone's settings, then come back."); }
        else if (store.get().gps.mode !== "on") fail("Your phone can't find its position yet. Still trying.");  // a known one stays, with its age
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 });
  }

  function enterHike() {
    openSeq++;  // an area still opening must not take the page over when it's ready: Explore opens it again
    loadingRegion = null;
    store.set({ ...(planning ? {} : { busy: false }), areaBusy: false, elevationPending: false });
    fitTrip();  // the whole trip until the first position; this also starts following
    store.set({ following: true });
    watch();
    if (store.get().hike?.keepAwake) void awake.on();
    hikeTick ??= setInterval(() => { patchHike(panel, store.get()); }, HIKE_TICK_MS);
  }

  function leaveHike() {
    stopWatch();
    if (hikeTick) clearInterval(hikeTick);
    hikeTick = null;
    void awake.off();
    map?.setPosition(null);
    store.set({ gps: { mode: "off" }, ending: false });
  }
  // Phones stop watching while the page is hidden, and some don't start again by themselves.
  doc.addEventListener("visibilitychange", () => { if (doc.visibilityState === "visible" && store.get().view === "hike") {
      patchHike(panel, store.get());  // how old the last position is, before anything else
      watch();
    }
  });
  // Ended, or started, in another tab.
  win?.addEventListener("storage", (e) => {
    if (e.storageArea !== storage) return;
    const hike = hikes.current(), s = store.get();
    if (s.hike && hike?.id !== s.hike.id && s.view === "hike") nav.up(() => store.set({ hike, hikes: hikes.records(), view: "trip", ending: false }));
    else if (hike?.id !== s.hike?.id || e.key === "backcountry.hikes") store.set({ hike, hikes: hikes.records() });
    if (e.key === "backcountry.hikes") { hikeLog.changed(); void hikeLog.load(); }
  });

  // The keyboard covers the bottom of the page on phones that don't make the page shorter for it.
  const vv = win?.visualViewport;
  const keyboard = (e: Event) => {
    if (vv!.scale > 1.01) return;  // zoomed in: what's covered isn't a keyboard
    const covered = Math.max(0, Math.round(win!.innerHeight - vv!.height - vv!.offsetTop));
    doc.body.style.setProperty("--keyboard", `${covered > 80 ? covered : 0}px`);
    if (e.type === "resize" && store.get().view === "chat" && covered > 80) panel.scrollTop = panel.scrollHeight;
  };
  vv?.addEventListener("resize", keyboard); vv?.addEventListener("scroll", keyboard);

  const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const feed = createFeed({ startFeed, getPage: getFeedPage, openTrip: openFeedTrip, get: () => store.get().feed, set: (f) => store.set({ feed: f }), storage, wait: pause });
  /** News is asked for only while the list is on screen. */
  const watchFeed = () => feed.watch(store.get().view === "explore" && !store.get().offline && doc.visibilityState !== "hidden");
  doc.addEventListener("visibilitychange", watchFeed);

  /** The open area's trails and starts: for the trail picker, the planner, and the map beside the list on a wide screen. */
  function needArea() {
    const s = store.get();
    if (!s.region || loadingRegion || loadedRegion === s.region || s.areaBusy || s.offline) return;
    if (knownAreas(s).some((a) => a.id === s.region)) void actions.pickRegion(s.region);
  }
  const wide = () => !!win && win.innerWidth >= 900;
  /** What belongs to one area and must not follow anyone to another: its starts, its trails, and the place every trip goes to. */
  const cleared = (s: State): Partial<State> => ({ trailheads: [], trailNames: [], finishes: null, destination: null, form: { ...s.form, trailhead: "", finish: "", mustVisit: [], avoid: [] }, filters: { ...s.filters, mustVisit: [], avoid: [] } });
  const usesArea = (v: View) => v === "plan" || v === "search" || (wide() && v === "explore");
  /** On the lists a message lies over the cards: a status goes by itself, an error when it's tapped. */
  let sayTimer: ReturnType<typeof setTimeout> | undefined;
  store.subscribe((s, prev) => {
    if (s.status === prev.status && s.view === prev.view) return;
    clearTimeout(sayTimer);
    if (s.status && (s.view === "explore" || s.view === "compare" || s.view === "stats")) sayTimer = setTimeout(() => store.set({ status: "" }), 6000);
  });
  panel.addEventListener("click", (e) => { if ((e.target as Element).closest(".x-message")) store.set({ status: "", error: null }); });
  const HIKING = "You're hiking this trip. End the hike first.";

  async function showSavedTrip(rec: SavedTrip, view: "trip" | "hike") {
    const tilesGone = !(await tilesPresent(rec));
    store.set({ run: rec.run, selected: rec.index, savedId: rec.id, campsM: rec.campsM, view, sheet: "half", day: null, status: "", tilesMissing: tilesGone,
      noticesNew: [], error: !tilesGone ? null
        : `This trip's offline map was cleared by the browser. ${view === "hike" ? "On the trip's page, tap" : "Tap"} Save again while online to get the map back.` });
    void refreshTripNotices();
    store.set({ tripUpdate: null });
    void offerUpdate(rec);
  }

  const actions = {
    /** A hand-made region, or a generated area (from the recent list, or with its box when just prepared). */
    async pickRegion(id: string, bbox?: Region["bbox"], destination?: Destination | null) {
      const s0 = store.get();
      const b = s0.regions.find((r) => r.id === id)?.bbox ?? s0.recentAreas.find((r) => r.id === id)?.bbox ?? bbox;
      if (!b) return;
      const seq = ++openSeq;
      const moved = id !== s0.region;  // a start and the picked trails belong to their area: another area begins with none
      const here = usesArea(s0.view), said = here && s0.view !== "explore";  // else they're elsewhere: nothing moves or speaks there
      store.set({ region: id, trailheads: [], ...(said ? { status: "Loading trails…", ...(bbox || destination !== undefined ? { error: null } : {}) } : {}), areaBusy: false,  // loaded by itself: it says nothing about an error they haven't read
        ...(s0.pickingArea ? {} : { searchQuery: "", searchResults: null, searching: null, searchError: null }),  // they may be typing the next one
        elevationPending: false, canRetryOpen: false, finishes: null, ...(moved ? cleared(s0) : {}), ...(destination === undefined ? {} : { destination }) });
      loadingRegion = id;
      if (here) { map?.setInset(panelCovers()); map?.fitBounds(destination ? aroundPlace(destination.center) : [b.west, b.south, b.east, b.north]); }
      void loadParkNotices(id);
      try {
        let dest = store.get().destination;
        let [ths, trails] = await Promise.all([getTrailheads(id, dest?.ref), getTrails(id)]);
        const mine = () => seq === openSeq && store.get().region === id;  // else the user opened something else meanwhile
        while (mine() && store.get().destination?.ref !== dest?.ref) {  // a trip's settings brought another place: the starts are listed for that one
          dest = store.get().destination;
          ths = await getTrailheads(id, dest?.ref);
        }
        if (!mine()) return;
        store.set({ trailheads: ths, trailNames: trailNamesOf(trails), ...(said ? { status: "" } : {}) });
        loadedRegion = id;
        areaTrails = trails; drawnTrails = null;
        syncTrails(store.get());
        map?.setTrailheads(ths, (th) => actions.pickTrailhead(th));
        map?.setDestination(dest);
        const f = store.get().form;
        if (f.type === "one_way" && f.trailhead) void loadFinishes();
      } catch (e) { if (seq === openSeq && said) store.set({ status: "", error: (e as Error).message }); }
      finally { if (seq === openSeq) loadingRegion = null; }
    },
    setQuery(q: string) { store.set({ searchQuery: q }); },
    async searchAreas(q: string) {
      store.set({ searchQuery: q, searching: q.trim() || null, searchError: null });
      if (!q.trim()) return store.set({ searchResults: null });
      try {
        const { results, close } = await search(q.trim());
        if (store.get().searchQuery === q) store.set({ searchResults: results, searchedFor: q.trim(), searching: null, searchError: null, searchClose: close === true });  // a later keystroke wins
      } catch (e) { if (store.get().searchQuery === q && store.get().searching) store.set({ searchResults: null, searching: null, searchError: (e as Error).message }); }  // inside the results: the keyboard stays. The same text can be on its way twice: an answer that came is kept
    },
    openTarget(t: Target) {
      lastTarget = t;
      let seq = ++openSeq, place: Destination | null = null;  // it comes with its area: until that's ready the old one is still the one shown
      store.set({ canRetryOpen: false, pickingArea: false, areaBusy: true, error: null });
      return openSearchResult(t, {
        openArea, areaStatus, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        current: () => seq === openSeq,
        pickRegion: (id, bbox) => {  // its own pick takes a new turn: that turn is still this open's
          const opened = actions.pickRegion(id, bbox, place);
          seq = openSeq;
          return opened;
        },
        setStatus: (message) => store.set({ status: message, error: null, areaBusy: true }),
        setError: (message) => {
          loadingRegion = null;  // an area this open interrupted won't arrive either: it's picked again when it's needed
          store.set({ error: message, status: "", areaBusy: false, elevationPending: false, canRetryOpen: true });
        },
        setElevationPending: (on) => store.set({ elevationPending: on, status: "" }),
        setDestination: (destination) => { place = destination; },
        addRecent: (a: RecentArea) => store.set((s) => ({ recentAreas: [a, ...s.recentAreas.filter((r) => r.id !== a.id)].slice(0, 8) })),
      });
    },
    retryOpen() { if (lastTarget) void actions.openTarget(lastTarget); else void boot(); },
    async openKnown(id: string) {
      store.set({ pickingArea: false });
      await actions.pickRegion(id, undefined, null);  // an area opened from the list is not a place to go to
    },
    clearPlace() { store.set({ destination: null, finishes: null }); map?.setDestination(null); },
    // --- Search and Explore ---
    setFilters(filters: Filters) { store.set({ filters, picked: true }); },
    pickArea(on: boolean) { store.set({ pickingArea: on, searchQuery: "", searchResults: null, searching: null, searchError: null }); },
    /** Search, from Explore: with the choices its list was made from, unless another area has been picked since. */
    toSearch() {
      const s = store.get(), a = s.asked;
      if (a && a.region === s.region) store.set({ filters: a.filters, destination: a.destination });
      actions.showSearch();
    },
    showSearch() { store.set((s) => ({ view: "search", pickingArea: s.view === "search" && s.pickingArea, error: null, ...(s.areaBusy || loadingRegion ? {} : { status: "" }) })); },
    showTrips() {
      const s = store.get();
      if (!s.region) return;
      if (s.filters.type === "one_way") return actions.toPlanner();
      actions.searchFor({ region: s.region, regionName: areaName(s, s.region), filters: s.filters, destination: s.destination });
    },
    /** The one way a new search starts. */
    searchFor(asked: Asked) {
      const req = toFeedRequest(asked.filters, asked.destination?.ref ?? null), f = store.get().feed;
      if (!req) return;
      store.set({ asked });
      // the list first, at its page 1, then the page: else the address to come back to would be the old list's page
      if (f?.key !== filtersKey(asked.region, req) || (f.phase !== "live" && f.phase !== "starting")) void feed.start(asked.region, asked.regionName, req);
      store.set({ view: "explore", status: "", error: null });
      panel.scrollTop = 0;
    },
    searchAgain() { const { asked } = store.get(); if (asked) actions.searchFor(asked); },
    dropFilter() {
      const s = store.get(), drop = s.asked && filterToDrop(s.asked.filters);
      if (!s.asked || !drop) return;
      if (s.region === s.asked.region) store.set({ filters: drop.next });
      actions.searchFor({ ...s.asked, filters: drop.next });
    },
    /** Explore: the list of the last search, picked up where it was. Search, before there has been one. */
    async showFeed(page?: number) {
      const s = store.get(), a = s.asked, req = a && toFeedRequest(a.filters, a.destination?.ref ?? null), f = s.feed;
      if (!a || !req) return actions.showSearch();
      store.set({ view: "explore", status: "", error: null });
      if (f && f.key === filtersKey(a.region, req) && f.phase !== "failed") {
        if (page && page !== f.page) await Promise.race([feed.show(page), pause(1500)]);  // never held up: until this is done no address is kept
        return;
      }
      if (s.offline) return;
      await Promise.race([feed.resume(a.region, a.regionName, req, page), pause(1500)]);  // back where they were scrolled, if it answers soon
    },
    showFeedPage(n: number) { tapped = null; void feed.show(n); },
    async openFeedTrip(id: string) {
      const s = store.get(), card = s.feed?.pages[s.feed.page]?.trips.find((t) => t.trip_id === id), saved = card && savedFor(s, card);
      tapped = id;
      if (saved) return actions.openSaved(saved.id);  // it's on this phone: no list or signal is needed
      store.set({ status: "Opening the trip…", error: null });
      const still = () => tapped === id && store.get().view === "explore";
      try {
        const opened = await feed.open(id);
        if (still()) actions.openRun(opened, 1);
      } catch (e) { if (still()) store.set({ status: "", error: (e as Error).message }); }
    },
    async saveFeedTrip(id: string) {
      const s = store.get(), card = s.feed?.pages[s.feed.page]?.trips.find((t) => t.trip_id === id), saved = card && savedFor(s, card);
      if (saved) return actions.deleteSaved(saved.id);
      if (s.saving || s.savingCard) return store.set({ status: "One trip is being saved already.", error: null });
      store.set({ savingCard: id, status: "", error: null });
      try { await actions.saveRun(await feed.open(id), 1); } catch (e) { store.set({ error: `Couldn't save this trip: ${(e as Error).message}` }); }
      finally { store.set({ savingCard: null }); }
    },
    openPlanNote() { if (store.get().planNote?.results) actions.backToCompare(); else actions.toPlan(); },
    /** The planner, with what was just picked on Search. */
    toPlanner() {
      const s = store.get();
      const carry = s.picked || s.filters.type === "one_way";
      if (carry) store.set({ form: toForm(s.filters, s.form), picked: false });
      actions.toPlan();
      if (carry && s.filters.levels.length > 1) store.set({ status: "The planner takes one difficulty. Pick it below." });
      if (store.get().form.type === "one_way") void loadFinishes();
    },
    findFinishes() { store.set({ error: null }); void loadFinishes(); },
    planHere() {
      if (!lastView) return Promise.resolve(store.set({ error: "Move the map to the area first." }));
      return actions.openTarget({ box: lastView.view });
    },
    pickTrailhead(th: Trailhead) {
      store.set((s) => ({ form: { ...s.form, trailhead: th.id }, error: null, view: "plan" }));
      if (store.get().form.type === "one_way") void loadFinishes();
    },
    tapPoint(lon: number, lat: number, trailName: string | null) {
      if (store.get().view !== "plan") return;
      store.set((s) => ({ form: { ...s.form, trailhead: `${lat.toFixed(5)},${lon.toFixed(5)}` }, error: null, status: tapMessage(trailName) }));
    },
    async generate() {
      const s = store.get();
      const built = toRequest(s.form, s.trailheads, s.destination?.ref ?? null);
      if ("error" in built) return store.set({ error: built.error });
      const region = s.region;
      if (!region) return store.set({ error: "Pick a region first." });
      abort?.abort();
      abort = new AbortController();
      const mine = abort, timer = setTimeout(() => mine.abort(), PLAN_LIMIT_MS), start = live ? startInPlace(startPlan, pause) : startPlan;
      live = mine;
      planning = true;
      store.set({ busy: true, error: null, planNote: null, status: "Searching… the first trips show in about 8 s." });
      const formAtStart = store.get().form;
      try {
        const signal = abort.signal;
        const run = await runPlanJob({
          startPlan: start, getPlan, cancelPlan, sleep: pause,
          // the first trips found: shown while the search goes on (status stays busy; not saved)
          onPartial: (partial) => { if (onPlanner(store.get().view)) store.set({ run: partial, selected: 1, view: "compare", savedId: null, campsM: null, day: null }); },
        }, region, built.request, signal);
        const now = store.get();
        const untouched = now.form === formAtStart;  // the user may have gone back and edited while the search went on
        const left = now.run?.partial && now.view !== "compare";
        // nobody is pulled off another page, or loses what they were filling in there: Explore leads to the results
        const away = !onPlanner(now.view), planNote = away ? { text: "Your trips from a trailhead are ready.", results: true } : null, elsewhere = { status: "Your trips from a trailhead are ready. See them in Explore." };
        store.set({ results: run, planNote });
        if (onTrip(now.view)) return store.set({ busy: false, ...(now.view === "trip" ? elsewhere : {}) });
        store.set({ run, selected: 1, busy: false, savedId: null, campsM: null, ...(away ? {} : { day: null }),  // a friend's trip may have a day picked
          ...(untouched ? { form: fromRun(run) } : {}),
          ...(now.view === "explore" ? {} : away ? elsewhere : left ? { status: "The results are ready: see the last results." } : { view: "compare", status: "" }) });
      } catch (e) {
        if (abort !== mine && planning) return;  // another search took its place, and the page is that one's
        const msg = abort !== mine ? "That search was stopped for the one in your chat." : (e as Error).name === "AbortError"
          ? "The search took longer than 2 minutes and was stopped. Try a narrower range or fewer must-visits."
          : e instanceof ApiError ? plainRefusal(e.message) : `Unexpected error: ${(e as Error).message}`;
        const { view, run } = store.get();
        if (!onPlanner(view)) store.set({ planNote: { text: msg, results: false } });
        // the run from before this plan stays, and so does the page they went to
        store.set(onTrip(view) || view === "explore" ? { busy: false, ...(run?.partial ? { run: s.run } : {}) } : onPlanner(view) ? afterFailedPlan(run, s.run, msg) : { ...afterFailedPlan(run, s.run, msg), view });
      } finally { clearTimeout(timer); if (abort === mine) planning = false; if (live === mine) live = null; }
    },
    /** One of the planner's results: this phone's copy when it's saved, with its camps where they were moved. */
    openFound(i: number) {
      const s = store.get(), c = s.run?.candidates[i - 1], saved = s.run && c && savedAs(s, s.run, c);
      if (saved && saved.id !== tripId(s.run!, i)) void actions.openSaved(saved.id); else actions.openTrip(i);
    },
    openTrip(i: number, from?: Run) {
      const s = store.get(), run = from ?? s.run;
      const rec = run ? s.saved.find((t) => t.id === tripId(run, i)) : undefined;
      // in one change: a run set while the results are still showing would be taken for the latest search's
      store.set({ ...(from ? { run: from, tripUpdate: null } : {}), selected: i, view: "trip", sheet: "half", savedId: rec?.id ?? null, campsM: rec?.campsM ?? null, tilesMissing: false, status: "", error: null,
        noticesNew: [], day: null });
      if (rec) void tilesPresent(rec).then((ok) => { if (!ok && openTripId(store.get()) === rec.id) store.set({ tilesMissing: true }); });
      void refreshTripNotices();
    },
    /** The trip page's Back: where the user came from; without that, Saved for a saved trip, else the results. */
    back() {
      nav.back(() => {
        const s = store.get();
        if (s.savedId) return void actions.showSaved();
        if (s.run && s.run.candidates.length > 1) store.set({ results: s.run });  // a planner's trip opened by its address: its results are here
        if (s.run && s.run.run_id === store.get().results?.run_id) actions.backToCompare(); else void actions.showFeed();
      });
    },
    /** The planner's results at an address: these, whatever search is running or came after. */
    showResults(run?: Run) {
      if (run && store.get().run?.run_id !== run.run_id) store.set({ run, selected: 1, savedId: null, campsM: null, day: null });
      actions.backToCompare();
    },
    backToCompare() {
      // by id: a refresh of its notices replaces the run, and the picked trip stays picked
      const { run: now, results } = store.get();
      if (results && !now?.partial && now?.run_id !== results.run_id) store.set({ run: results, selected: 1, savedId: null, campsM: null, day: null });
      store.set((s) => ({ view: "compare", status: "", error: null, planNote: s.planNote?.results ? null : s.planNote }));
    },
    /** A trip from a run already in hand (an address, or one from another device). */
    openRun(run: Run, n: number) { actions.openTrip(n, run); },
    openBefore() { store.set({ view: "before" }); },
    webMonth(month: string) { void onWeb.pick(month); },
    webAgain() { void onWeb.again(); },
    closeBefore() { nav.back(() => nav.replace(() => store.set({ view: "trip" }))); },  // replaced: else the two pages lead only to each other
    pickDay(day: number | null) {
      store.set({ day });
      fitTrip(true);
      // The buttons stick to the top, so measure the days below them: a long day scrolled down starts again at its top.
      const nav = panel.querySelector<HTMLElement>(".day-nav"), days = panel.querySelector<HTMLElement>(".days");
      if (nav && days) {
        const above = panel.getBoundingClientRect().top + nav.offsetHeight - days.getBoundingClientRect().top;
        if (above > 0) panel.scrollTop -= above;
      }
      nav?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      showPickedDay();
    },
    async replan() {
      const s = store.get(), run = s.run;
      if (!run) return store.set({ view: "plan" });
      const d = run.search.destination, ref = run.request.destination;
      const destination = d && ref ? { ref, name: d.name, center: d.center } : null;
      const here = run.region === s.region, trip = { form: fromRun(run), destination, finishes: null, picked: false };
      // in one change: the page loads its area when it isn't here yet, and the starts are listed for this trip's place
      store.set({ view: "plan", status: "", error: null, ...(here ? trip : {}) });
      if (!here) {  // a saved trip or a friend's copy from another area (not always in this phone's lists: its route's bounds do)
        const opened = actions.pickRegion(run.region, runBox(run, s.selected) ?? undefined, destination);
        store.set(trip);  // filled in at once, not when the area has come: by then they may be somewhere else
        return opened;
      }
      map?.setDestination(destination);
      if (run.request.type === "one_way") void loadFinishes();
      if (destination) {
        try { const trailheads = await getTrailheads(run.region, ref); if (store.get().region === run.region) store.set({ trailheads }); } catch { /* the plain list stays */ }
      }
    },
    openChat() { store.set({ view: "chat", status: "", error: null }); },
    leaveChat() { nav.up(() => store.set({ view: "trip" })); },
    async sendChat(text: string) {
      const s = store.get(), message = text.trim(), tripKey = openTripId(s);
      if (!message || !s.run || !tripKey || s.chatBusy) return;
      const history = historyFor(s.chat, tripKey);
      store.set({ chat: [...s.chat, { role: "user", text: message, tripKey }], chatBusy: tripKey, chatError: null });
      try {
        const a = await chat({ run_id: s.run.run_id, candidate: s.selected, message, history });
        store.set((x) => ({ chatBusy: null, chat: [...x.chat, { role: "assistant", text: a.reply, proposal: a.proposal, note: a.note,
          withheld: a.withheld, status: a.proposal ? "open" : undefined, tripKey }] }));
      } catch (e) {
        store.set({ chatBusy: null, chatError: { tripKey, text: (e as Error).message } }); // the rest of the app keeps working
      }
    },
    /** Looks for a suggested change and answers in the conversation: the open trip and page stay as they are. */
    async findProposal(i: number) {
      const s = store.get(), m = s.chat[i], mine = currentCandidate(s), region = planRegion(s);
      if (!m?.proposal || (m.status !== "open" && m.status !== "failed") || !mine || !region || m.tripKey !== openTripId(s)) return;
      const mark = (patch: Partial<ChatMessage>) => store.set((x) => ({ chat: x.chat.map((c, j) => (j === i ? { ...c, ...patch } : c)) }));
      abort?.abort();
      const ctl = abort = new AbortController(), timer = setTimeout(() => ctl.abort(), PLAN_LIMIT_MS), start = live ? startInPlace(startPlan, pause) : startPlan;
      live = ctl;
      planning = false;  // a search on Explore gives way, and says so there
      mark({ status: "searching", problem: undefined });
      try {
        const run = await runPlanJob({ startPlan: start, getPlan, cancelPlan, sleep: pause, onPartial: () => { /* the best trip is worth the wait */ } },
          region, m.proposal.request, ctl.signal);
        const text = foundText(run, mine);
        if (!text) return mark({ status: "failed", problem: "No trip fits that. Try asking for a smaller change." });
        // right after the change it answers, whatever was said meanwhile
        store.set((x) => ({ chat: [...x.chat.map((c, j) => (j === i ? { ...c, status: "ran" as const } : c)), { role: "assistant", text, tripKey: m.tripKey, status: "found", found: run }] }));
      } catch (e) {
        mark({ status: "failed", problem: ctl !== abort ? "Stopped." : (e as Error).name === "AbortError" ? "That took longer than 2 minutes and was stopped. Try a smaller change." : (e as Error).message });
      } finally { clearTimeout(timer); if (live === ctl) live = null; }
    },
    keepMine(i: number) { store.set((x) => ({ chat: x.chat.map((c, j) => (j === i ? { ...c, status: "dismissed" } : c)) })); },
    useFound(i: number) {
      const run = store.get().chat[i]?.found;
      if (!run) return;
      store.set({ results: run });
      actions.openRun(run, 1);
    },
    seeAllFound(i: number) {
      const run = store.get().chat[i]?.found;
      if (!run) return;
      store.set({ results: run, run, selected: 1, savedId: null, campsM: null, day: null, view: "compare", status: "", error: null });
    },
    setBasemap(b: Basemap) { store.set({ basemap: b }); map?.setBasemap(b); updateMapNote(); },
    showJunctions(show: boolean) { store.set({ junctions: show }); map?.setJunctions(currentCandidate(store.get()), show); },
    sheet(gesture: "tap" | "up" | "down") { store.set((s) => ({ sheet: nextSheet(s.sheet, gesture) })); },
    // Edits typed into the plan panel: record them without re-rendering the panel (a re-render on blur
    // would replace the Generate button under the user's finger and lose the tap).
    editForm(form: FormState, redraw = false) {
      const before = store.get().form;
      const mine = { form, picked: false };  // set here since, so what was picked on Search before no longer replaces it
      if (redraw) store.set(mine);
      else { editingInPanel = true; try { store.set(mine); } finally { editingInPanel = false; } }
      if (form.type === "one_way" && (form.trailhead !== before.trailhead || form.total !== before.total || before.type !== "one_way")) {
        void loadFinishes();
      }
    },

    async save() { const s = store.get(); if (s.run) await actions.saveRun(s.run, s.selected); },
    /** Saves a trip for offline: the open one, or one on a card. */
    async saveRun(run: Run, n: number) {
      const s = store.get(), c = run.candidates[n - 1];
      if (s.saving || !c) return;
      saveAbort = new AbortController();
      const id = tripId(run, n);
      const before = s.saved.find((t) => t.id === id); // a re-save keeps the camps the user moved
      const known = s.trailheads.some((t) => t.id === run.request.trailhead && t.name);  // its area may not be the open one
      const name = before?.startName ?? (known ? null : startName(c)) ?? startLabel(run.request.trailhead, s.trailheads);
      store.set({ saving: { id, done: 0, total: 0, failed: 0 }, error: null, status: "" });
      try {
        let rec: SavedTrip | null = await saveTrip(run, n, name, (p) => store.set({ saving: { id, ...p } }), saveAbort.signal, undefined, before?.campsM ?? null);
        if (inBeta()) { rec = await recordSave(rec, sync); await refreshMyTrips(); }
        await refreshSaved();
        if (!rec) return store.set({ saving: null });  // deleted meanwhile
        void onWeb.fetchFor(rec.id, run.region, rec.web ?? null);
        // The save took a while: only mark the trip on screen as saved if it is still this one.
        const open = openTripId(store.get()) === rec.id;
        store.set(open ? { saving: null, savedId: rec.id, campsM: rec.campsM, tilesMissing: false, status: rec.complete ? "Saved for offline." : "" }
          : { saving: null, status: rec.complete ? `Saved ${tripName(run, c)} for offline.` : "Saved, but some of its map is missing. Saved has it." });
      } catch (e) {
        const deleted = before && !(await getTrip(id).catch(() => before));  // that ended the save: they know
        store.set((e as Error).name === "AbortError"
          ? { saving: null, status: deleted ? "" : before ? "Save cancelled; the copy you had is unchanged." : "Save cancelled; nothing was kept." }
          : { saving: null, error: `Couldn't save this trip: ${(e as Error).message}` });
      } finally { saveAbort = null; }
    },
    /** Save on one of the planner's results; tapped again, it's deleted, after asking. */
    async saveFound(i: number) {
      const s = store.get(), c = s.run?.candidates[i - 1], saved = s.run && c && savedAs(s, s.run, c);
      if (!s.run || !c) return;
      if (saved) return actions.deleteSaved(saved.id);
      if (s.saving) return store.set({ status: "One trip is being saved already.", error: null });
      await actions.saveRun(s.run, i);
    },
    cancelSave() { saveAbort?.abort(); },
    /** The page first, then its list: a tab tapped while the list is read must not be undone by it. */
    async showSaved() { store.set({ view: "saved", status: "", error: null }); if (store.get().savedFilter === "friends") void refreshFriends(); void refreshMyTrips(); void hikeLog.load(); await refreshSaved(); },
    // --- stats ---
    showStats() { store.set((s) => ({ view: "stats", status: "", error: null, editHike: s.view === "stats" ? s.editHike : null })); void hikeLog.load(); },
    askLog() { void hikeLog.load(); },
    editHike(id: string | null) {
      store.set({ editHike: id, status: "", error: null });
      panel.querySelector(".edit-hike")?.scrollIntoView({ block: "nearest" });
    },
    /** A hike's new dates, or how far they got: here at once, on the server now or later. */
    saveHike(id: string, end: HikeEnd) {
      const s = store.get(), h = hikesNow(s).find((x) => x.hike_id === id);
      if (!h) return store.set({ editHike: null, status: "", error: "That hike isn't in your list any more." });
      const t = s.saved.find((x) => x.id === h.tripId && x.run.run_id === h.trip.run_id);
      const done = editRecord(h, hikes.records().find((r) => r.hike_id === id), end, undefined, t?.campsM ?? null);
      if ("error" in done) return store.set({ status: "", error: done.error });
      if (!hikes.add({ ...done, by: done.by === undefined ? byWhom() : done.by })) return store.set({ status: "", error: "This phone couldn't store the change." });
      store.set({ hikes: hikes.records(), editHike: null, status: "Changes saved.", error: null });
      sendHikes();
    },
    /** A hike's trip: this phone's copy, else the server's. */
    async openLogged(id: string) {
      const h = hikesNow(store.get()).find((x) => x.hike_id === id);
      if (!h) return;
      if (store.get().saved.some((t) => t.id === h.tripId)) return actions.openSaved(h.tripId);
      store.set({ status: "Opening the trip…", error: null });
      const still = () => store.get().view === "stats";
      try {
        const run = await getRun(h.trip.run_id);
        if (still()) actions.openRun(run, h.trip.candidate);
      } catch (e) { if (still()) store.set({ status: "", error: e instanceof ApiError && e.status === 404 ? "Its trip is no longer on the server." : (e as Error).message }); }
    },
    // --- friends (private beta) ---
    async showFriends() {
      store.set({ view: "friends", status: "", error: null, friendTrip: null });
      void refreshFriends();
    },
    async request(login: string) { await friendCall(() => requestFriend(login), "Request sent."); },
    async accept(login: string) { await friendCall(() => acceptFriend(login), ""); },
    async decline(login: string) { await friendCall(() => declineFriend(login), ""); },
    async cancel(login: string) { await friendCall(() => cancelRequest(login), ""); },
    async unfriend(login: string) { await friendCall(() => unfriend(login), ""); },
    leaveFriendTrip() { nav.back(() => void actions.showFriends()); },
    async openFriendTrip(owner: string, tripId: string) {
      try {
        const v = await getFriendTrip(owner, tripId);
        friendRoutes.set(routeKey(owner, tripId), v.candidate);
        store.set(openFriendTripPatch(v));
      } catch (e) {
        store.set({ error: (e as Error).message });
        await refreshFriends();
      }
    },
    async copyTrip() {
      const v = store.get().friendTrip;
      if (!v) return;
      try {
        const { run_id } = await copyFriendTrip(v.owner.login, v.trip_id);
        const run = await getRun(run_id);
        store.set({ run, selected: 1, savedId: null, campsM: null, friendTrip: null, view: "trip", day: null, error: null,
          status: "Saved a copy to your plans. Tap Save for offline to keep it on this phone." });
      } catch (e) { store.set({ error: `Couldn't copy this trip: ${(e as Error).message}` }); }
    },
    async setVisible(tripId: string, visible: boolean) {
      try { await setTripVisible(tripId, visible); } catch (e) { store.set({ error: `Couldn't change who sees it: ${(e as Error).message}` }); }
      await refreshMyTrips();
    },
    async removeMine(tripId: string) {
      if (!win?.confirm("Remove this trip from My trips? Friends will stop seeing it.")) return;
      if (!(await recordDelete(tripId, sync))) store.set({ error: "Couldn't reach the server; it will be removed next time the app starts online." });
      await refreshMyTrips();
    },
    async openMine(tripId: string) {
      const m = store.get().myTrips?.find((t) => t.trip_id === tripId);
      if (!m) return;
      try {
        const run = await getRun(m.run_id);
        actions.openRun(run, m.n);
      } catch (e) { store.set({ error: (e as Error).message }); }
    },
    toPlan() { store.set({ view: "plan", error: null, status: loadingRegion && !store.get().offline ? "Loading trails…" : "" }); },
    async openSaved(id: string) {
      const rec = await getTrip(id);
      if (!rec) return store.set({ error: "That saved trip is gone." });
      await showSavedTrip(rec, "trip");
    },
    // Newer trail data for the open saved trip: each step waits for the user's tap (panels/update.ts).
    async reviewUpdate() {
      const s = store.get(), u = s.tripUpdate, rec = s.saved.find((t) => t.id === s.savedId);
      if (!rec || u?.phase !== "offer") return;
      store.set({ tripUpdate: { id: rec.id, phase: "busy" } });
      store.set({ tripUpdate: await reviewUpdate(rec, u.latest, { updateTrip }) });
    },
    laterUpdate() { store.set({ tripUpdate: null }); },  // offered again the next time the trip is opened
    async declineUpdate() {
      const s = store.get(), u = s.tripUpdate, rec = s.saved.find((t) => t.id === s.savedId);
      if (!rec || !u || (u.phase !== "offer" && u.phase !== "review")) return;
      await declineUpdate(rec.id, u.latest, { change: changeTrip });
      await refreshSaved();
      store.set({ tripUpdate: null, status: "Kept your trip as it was." });
    },
    async acceptUpdate() {
      const s = store.get(), u = s.tripUpdate, rec = s.saved.find((t) => t.id === s.savedId);
      if (!rec || u?.phase !== "review") return;
      if (s.hike?.tripId === rec.id) return store.set({ error: HIKING });
      if (s.saving) return;
      // saving from this moment, not from the first tile: no hike may start on a trip about to be replaced
      store.set({ tripUpdate: { id: rec.id, phase: "busy" }, saving: { id: tripId(u.run, 1), done: 0, total: 0, failed: 0 }, error: null });
      try {
        const saved = await acceptUpdate(rec, u, {
          save: (run, n, name, campsM) => saveTrip(run, n, name, (p) => store.set({ saving: { id: tripId(run, n), ...p } }),
            new AbortController().signal, undefined, campsM),
          put: putTrip, remove: deleteTrip,
        });
        if (inBeta()) {
          const visible = visibleAfterUpdate(store.get().myTrips, rec.id);
          await recordReplace(rec.id, saved, sync, visible);
          await refreshMyTrips();
        }
        hikes.move(rec.id, saved.id);
        await refreshSaved();
        store.set({ saving: null, tripUpdate: null, hikes: hikes.records() });
        await actions.openSaved(saved.id);
        store.set({ status: "Updated to the newer trail data." });
        void onWeb.fetchFor(saved.id, saved.run.region, rec.web ?? null);
      } catch (e) {
        store.set({ saving: null, tripUpdate: { id: rec.id, phase: "failed", message: `Couldn't save the updated trip: ${(e as Error).message} Your trip is unchanged.` } });
      }
    },
    async deleteSaved(id: string) {
      if (store.get().hike?.tripId === id) return store.set({ error: HIKING });
      const u = store.get().tripUpdate;
      if (u?.id === id && u.phase === "busy") return store.set({ error: "This trip is being updated. Delete it when that's done." });  // else its new version would come back
      if (!win?.confirm("Delete this saved trip and its offline map?")) return;
      await deleteTrip(id);
      if (store.get().saving?.id === id) saveAbort?.abort();  // being saved again: that must not bring it back
      // me unknown (the app started offline): it may be the beta, so tell the server, or remember to
      if (store.get().me?.beta !== false) {
        const told = await recordDelete(id, sync);
        if (!told && inBeta()) store.set({ error: "Deleted here. Friends will stop seeing it once this phone reaches the server." });
        await refreshMyTrips();
      }
      await refreshSaved();
      if (store.get().savedId === id) store.set({ savedId: null, campsM: null });
    },
    // --- start hike ---
    async startHike() {
      const s = store.get(), run = s.run;
      if (!run || !currentCandidate(s) || s.saving) return;
      const id = tripId(run, s.selected);
      if (s.hike?.tripId === id) { store.set({ view: "hike", status: "", error: null }); return; }
      if (s.hike) return store.set({ status: "", error: `You're on another hike: ${hikeName(s)}. End that one first.` });
      if (!s.saved.some((t) => t.id === id)) {
        if (s.offline) return store.set({ error: "Save this trip while you have a connection, then start it." });
        await actions.save();
        const now = store.get();
        if (!now.saved.some((t) => t.id === id) || now.hike || now.view !== "trip" || openTripId(now) !== id) return;  // it says why, or they went elsewhere
      }
      const hike = startHike(id, new Date(), crypto.randomUUID());
      if (!hikes.setCurrent(hike)) return store.set({ error: "This phone couldn't store the hike, so it wasn't started." });
      store.set({ hike, view: "hike", status: "", error: null });
    },
    /** Opens the hike under way, from the phone's copy of its trip. */
    async resumeHike(): Promise<boolean> {
      const s = store.get(), hike = s.hike;
      if (!hike) return false;
      if (s.savedId === hike.tripId && openTripId(s) === hike.tripId) { store.set({ view: "hike", status: "", error: null }); return true; }
      // Phones fail to read their storage now and then. That is never taken for the trip being gone.
      let rec: SavedTrip | undefined, failed = true;
      for (let i = 0; i < 3 && failed; i++) {
        if (i) await new Promise((r) => setTimeout(r, 300));
        try { rec = await getTrip(hike.tripId); failed = false; } catch { /* once more */ }
      }
      if (failed) {
        store.set({ status: "", error: "This phone couldn't read your trip just now. Your hike is kept: tap it above to try again." });
        return false;
      }
      if (!rec) {
        hikes.setCurrent(null);
        store.set({ hike: null, status: "", error: "The trip you were hiking isn't on this phone any more, so its hike was closed." });
        return false;
      }
      if (!store.get().saved.some((t) => t.id === rec!.id)) await refreshSaved();
      await showSavedTrip(rec, "hike");
      return true;
    },
    leaveHike() { nav.up(() => store.set({ view: "trip" })); },
    thisPass(m: number) {
      const s = store.get();
      if (!s.hike) return;
      setHike({ ...s.hike, progress: { anchorM: m, furthestM: Math.max(m, s.hike.progress.furthestM) } });
      if (s.gps.mode === "on") place(s.gps.fix, s.gps.at);
    },
    recenter() {
      const g = store.get().gps;
      store.set({ following: true });
      map?.setInset(panelCovers());
      if (g.mode === "on") map?.recenter(g.fix.lon, g.fix.lat); else fitTrip(true);
    },
    keepAwake(on: boolean) {
      const h = store.get().hike;
      if (h) setHike({ ...h, keepAwake: on });
      void (on ? awake.on() : awake.off());
    },
    async campTonight(n: number) {
      const s = store.get(), c = currentCandidate(s), t = s.gps.mode === "on" && s.gps.track.on ? s.gps.track : null;
      if (!n || !s.hike || !c?.plan || !t || t.rough || t.reverse || isOld(s, Date.now())) return;
      const res = moveCamp(campsOf(c), n, t.alongM, c.length_m);
      if ("error" in res) return store.set({ error: res.error, status: "" });
      await setCamps(res.campsM);
      if (store.get().error) return;
      if (s.gps.mode === "on") place(s.gps.fix, s.gps.at);  // the day and what's left follow the camp
      store.set({ status: `Camp ${n} is now at mile ${(t.alongM / M_PER_MI).toFixed(1)}.` });
    },
    askEnd() { store.set({ ending: true, status: "", error: null }); panel.scrollTop = 0; },
    cancelEnd() { store.set({ ending: false, error: null }); },
    async end(e: HikeEnd) {
      const s = store.get();
      if (!s.hike) return;
      const rec = await getTrip(s.hike.tripId).catch(() => undefined) ?? s.saved.find((t) => t.id === s.hike!.tripId);
      if (!rec) return store.set({ error: "This phone couldn't read your trip just now, so the hike is still under way. Try again." });
      const done = finishHike(s.hike, rec, e);
      if ("error" in done) return store.set({ error: done.error });
      if (!hikes.add({ ...done, by: byWhom() })) return store.set({ error: "This phone couldn't store the record, so the hike is still under way." });
      closeHike("Your hike is recorded. See it in Stats.");
      sendHikes();
    },
    discardHike() { if (win?.confirm("End this hike without recording it?")) closeHike(""); },
    async removeHike(id: string) {
      if (!win?.confirm("Remove this hike from your record?")) return;
      const done = removeHike(id, hikeSync, byWhom());  // gone here at once; the server hears of it now or later
      hikeLog.dropped(id);
      store.set({ hikes: hikes.records() });
      await done;
    },
    /** "I hiked this" on a saved trip. */
    recordPast(id: string, startedOn: string, finishedOn: string) {
      const rec = store.get().saved.find((t) => t.id === id);
      if (!rec) return;
      const done = finishHike(startHike(id, new Date(), crypto.randomUUID()), rec, { startedOn, finishedOn, walkedM: null });
      if ("error" in done) return store.set({ status: "", error: done.error });
      const rec2 = { ...done, by: byWhom() };
      if (!hikes.add(rec2)) return store.set({ status: "", error: "This phone couldn't store that hike." });
      store.set({ hikes: hikes.records(), hikedForm: null, status: `Added: ${hikedText(rec2.body).replace("Hiked", "hiked")}.`, error: null });
      sendHikes();
    },
    filterSaved(savedFilter: State["savedFilter"]) {
      store.set({ savedFilter, cardOpen: null, hikedForm: null, status: "", error: null });
      if (savedFilter === "friends") void refreshFriends();
    },
    openCard(cardOpen: string | null) { store.set({ cardOpen, hikedForm: null }); },
    askHiked(hikedForm: string | null) { store.set({ hikedForm, cardOpen: null, status: "", error: null }); },
    async saveAgain(id: string) {
      await actions.openSaved(id);
      if (openTripId(store.get()) === id) await actions.save();
    },
    async moveCampTo(index: number, lon: number, lat: number) {
      const s = store.get();
      const base = s.run?.candidates[s.selected - 1];
      const c = currentCandidate(s);
      if (!base || !c?.plan) return;
      const current = campsOf(c);
      const { snap } = RouteLine.of(base).nearest(lon, lat, current[index - 1] ?? null);
      const res = snap.offM > DRAG_SNAP_M
        ? { error: "Drop the camp on the route line; camps can't leave the route." }
        : moveCamp(current, index, snap.alongM, c.length_m);
      if ("error" in res) { store.set({ error: res.error }); map?.setTrip(c, evidenceHtml); return; } // the marker goes back
      await setCamps(res.campsM);
    },
    resetCamps() { void setCamps(null); },
    downloadSaved(which: string) {
      const s = store.get();
      const rec = s.saved.find((t) => t.id === s.savedId);
      if (!rec) return;
      const text = which === "whole" ? rec.gpx.whole : rec.gpx.days[Number(which) - 1] ?? null;
      if (!text) return store.set({ error: "That GPX file wasn't saved with this trip." });
      const url = URL.createObjectURL(new Blob([text], { type: "application/gpx+xml" }));
      const a = doc.createElement("a");
      a.href = url;
      a.download = `${rec.run.run_id}_candidate_${rec.index}${which === "whole" ? "" : `_day_${which}`}.gpx`;
      doc.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    },
    updateReady(apply: () => void) { pendingUpdate = apply; store.set({ updateReady: true }); },
    applyUpdate() { pendingUpdate?.(); },
  };

  function hikeName(s: State): string {
    const rec = s.saved.find((t) => t.id === s.hike?.tripId), c = rec?.run.candidates[rec.index - 1];
    return rec && c ? tripName(rec.run, c) : "your trip";
  }
  function closeHike(status: string) {
    hikes.setCurrent(null);
    // up, not on: Back must not lead to a hike that's over
    nav.up(() => store.set({ hike: null, hikes: hikes.records(), view: "trip", day: null, ending: false, status, error: null }));
  }

  const renderers: Record<string, (s: State) => string> = { explore: renderExplore, search: renderSearchPage, plan: renderPlan, compare: renderCompare, trip: renderTrip, hike: (s) => renderHike(s), chat: renderChatPage, before: renderBefore, saved: renderSaved, stats: renderStats,
    friends: renderFriends, "friend-trip": renderFriendTrip };
  const binders: Record<string, (root: HTMLElement) => void> = {
    explore: (root) => bindExplore(root, { ...actions, openFeedTrip: (id) => void actions.openFeedTrip(id), saveFeedTrip: (id) => void actions.saveFeedTrip(id), showSaved: () => void actions.showSaved() }),
    search: (root) => bindSearchPage(root, store.get, actions),
    plan: (root) => bindPlan(root, store, actions),
    compare: (root) => bindCompare(root, store, { ...actions, openTrip: actions.openFound, saveFound: (i) => void actions.saveFound(i), replan: () => void actions.replan() }),
    trip: (root) => bindTrip(root, store, actions),
    chat: (root) => bindChat(root, store.get, actions),
    hike: (root) => bindHike(root, actions),
    before: (root) => bindBefore(root, actions),
    saved: (root) => bindSaved(root, store.get, actions),
    stats: (root) => bindStats(root, store.get, { ...actions, openLogged: (id) => void actions.openLogged(id), showSaved: () => void actions.showSaved() }),
    friends: (root) => bindFriends(root, actions, (q) => win?.confirm(q) ?? false),
    "friend-trip": (root) => bindFriendTrip(root, actions),
  };
  // Friends' small maps: the list has no route, so each trip is fetched when its card is scrolled to, two at a time.
  const waiting: HTMLElement[] = [];
  let fetching = 0;
  const asked = new Set<string>();  // on their way
  const seen = win && "IntersectionObserver" in win ? new win.IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { seen!.unobserve(e.target); waiting.push(e.target as HTMLElement); }
    fetchRoutes();
  }, { root: panel, rootMargin: "200px" }) : null;
  function fetchRoutes() {
    while (fetching < 2 && waiting.length) {
      const el = waiting.shift()!, owner = el.dataset.of!, id = el.dataset.route!, key = routeKey(owner, id);
      if (!el.isConnected || friendRoutes.has(key) || asked.has(key)) continue;  // drawn again since: the new card asks for itself
      fetching++;
      asked.add(key);
      // gone (404) stays without a map; anything else is asked again when the page is next drawn
      getFriendTrip(owner, id).then((v) => v.candidate, (e) => (e instanceof ApiError && e.status === 404 ? null : undefined)).then((c) => {
        if (c === undefined) return;
        friendRoutes.set(key, c);
        for (const box of panel.querySelectorAll<HTMLElement>("[data-route]")) {
          if (box.dataset.route !== id || box.dataset.of !== owner) continue;
          const item = store.get().friendTrips?.find((t) => t.trip_id === id && t.owner.login === owner), title = box.parentElement!.querySelector(".card-open");
          if (c) { if (item && title) title.textContent = friendTitle(item, c); box.outerHTML = cardMap(c, "satellite"); } else { box.parentElement!.classList.add("no-map"); box.remove(); }
        }
      }).finally(() => { asked.delete(key); fetching--; fetchRoutes(); });
    }
  }

  let shownView: string | null = null;
  /** On a long trip the day buttons scroll sideways: brings the picked one into view, moving nothing else. */
  function showPickedDay() {
    const strip = panel.querySelector<HTMLElement>(".day-nav"), on = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!strip || !on) return;
    const s = strip.getBoundingClientRect(), b = on.getBoundingClientRect(), edge = 18;
    if (b.left < s.left + edge) strip.scrollLeft -= s.left + edge - b.left;
    else if (b.right > s.right - edge) strip.scrollLeft += b.right - s.right + edge;
  }
  function render() {
    const s = store.get();
    const banner = s.updateReady ? `<div class="warn" id="update">A new version of the app is ready. <button class="link" id="apply-update">Reload</button></div>` : "";
    const offline = s.offline ? `<div class="warn" id="offline-note">Offline. Saved trips still work; planning needs the server.</div>` : "";
    // What the user opened stays open when the same page is redrawn (park notices arriving, a save finishing).
    const open = s.view === shownView ? [...panel.querySelectorAll<HTMLElement>("details[data-key][open]")].map((d) => d.dataset.key) : [];
    const strip = s.view === shownView ? panel.querySelector(".day-nav")?.scrollLeft ?? 0 : 0;
    const was = s.view === shownView ? panel.querySelector(".sky") : null, sky = was?.firstChild && was.scrollLeft + was.clientWidth < was.scrollWidth - 2 ? was.scrollLeft : null;  // else at the newest, where it opens
    const hiking = s.hike && s.view !== "hike" ? `<button class="nav-row hiking" id="resume-hike"><span>On a hike: <b>${esc(hikeName(s))}</b></span><span aria-hidden="true">›</span></button>` : "";
    // a half-filled End hike form is kept too: the page is redrawn when notices or map notes arrive
    const formOf = () => panel.querySelector<HTMLElement>("#hiked-save")?.dataset.trip ?? panel.querySelector<HTMLElement>("#edit-save")?.dataset.hike ?? "";  // each one's form is its own
    const form = s.view === shownView ? [...panel.querySelectorAll<HTMLInputElement>("#hike-end input, #hiked-form input, .edit-hike input")].map((el) => ({ name: el.name, value: el.value, byHand: el.dataset.byHand, on: el.type === "radio" ? el.checked : null })) : [], formTrip = formOf();
    // what's being typed stays, with the keyboard: the same page can be redrawn at any moment
    const at = doc.activeElement, field = s.view === shownView && at && panel.contains(at) && at.matches("input:not([type=checkbox]):not([type=radio]):not([type=date]), textarea") ? at as HTMLInputElement : null;
    const typed = field && { same: sameControl(field), value: field.value, from: field.selectionStart, to: field.selectionEnd };
    panel.innerHTML = banner + offline + hiking + (renderers[s.view]?.(s) ?? "");
    panel.querySelectorAll<HTMLDetailsElement>("details[data-key]").forEach((d) => { if (open.includes(d.dataset.key)) d.open = true; });
    if (formOf() === formTrip) for (const { name, value, byHand, on } of form) {
      const el = panel.querySelector<HTMLInputElement>(`:is(#hike-end, #hiked-form, .edit-hike) [name="${name}"]${on === null ? "" : `[value="${value}"]`}`);
      if (el && on !== null) el.checked = on;
      else if (el) { el.value = value; if (byHand) el.dataset.byHand = byHand; }
    }
    const again = typed && panel.querySelector<HTMLInputElement>(typed.same);
    if (again) { again.value = typed.value; again.focus({ preventScroll: true }); try { again.setSelectionRange(typed.from, typed.to); } catch { /* not every field has one */ }
      // the browser takes the text put back as the field's own, so leaving the field must say it was typed
      again.addEventListener("blur", () => again.dispatchEvent(new Event("change", { bubbles: true })), { once: true });
    }
    binders[s.view]?.(panel);
    panel.querySelector("#resume-hike")?.addEventListener("click", () => void actions.resumeHike());
    seen?.disconnect();
    panel.querySelectorAll("[data-route]").forEach((el) => seen?.observe(el));
    panel.querySelector("#apply-update")?.addEventListener("click", () => actions.applyUpdate());
    handle.parentElement!.className = `sheet sheet-${s.sheet}`;
    doc.body.dataset.layout = layoutOf(s.view);
    doc.body.dataset.view = s.view;
    tabs.hidden = !showTabs(s.view);
    setPart(tabs, renderTabs(s));  // only when it changes, and the tab with the keyboard keeps it
    if (sky !== null) panel.querySelector(".sky")!.scrollLeft = sky;
    if (strip) panel.querySelector(".day-nav")!.scrollLeft = strip;
    else if (s.view !== shownView) showPickedDay();
    if (s.view === "chat") panel.scrollTop = panel.scrollHeight;  // the newest message
    else if (s.view !== shownView) panel.scrollTop = 0; // a new view starts at its heading, not where the last one was scrolled
    shownView = s.view;
  }
  // Before the render below: it notes how far down the old page was scrolled, for coming back to it.
  const nav = createNav(win ?? window, store, (r) => openRoute(r, {
    store, results: () => { const s = store.get(); return s.results ?? (s.run?.partial ? s.run : null); }, getRun, openSaved: actions.openSaved, openRun: actions.openRun, openFriendTrip: actions.openFriendTrip,
    showExplore: actions.showFeed, showSearch: actions.showSearch, showPlanner: actions.toPlan, showResults: actions.showResults, showSaved: actions.showSaved, showStats: actions.showStats, showFriends: actions.showFriends,
    inBeta: async () => (store.get().me ?? await getMe().catch(() => null))?.beta === true,
    resumeHike: actions.resumeHike,
    refreshNotices: () => void refreshTripNotices(),
  }), panel);
  store.subscribe((s, prev) => { if (s.view === "compare" && s.run && !s.run.partial && s.run !== prev.run && s.results !== s.run) store.set({ results: s.run }); });
  /** The part of the map the panel covers: on a phone, everything below the panel's top edge. */
  function panelCovers(): number {
    if (!win || win.innerWidth >= 900) return 0;
    if (store.get().view === "hike") return Math.round(win.innerHeight - handle.parentElement!.getBoundingClientRect().top);  // as tall as its words
    const share = { collapsed: 0.1, half: 0.56, full: 0.56 }[store.get().sheet];  // full: nothing to see anyway, fit as for half
    return Math.round(win.innerHeight * share) + (tabs.hidden ? 0 : tabs.offsetHeight);
  }
  /** Shows the open trip, or its picked day, in the part of the map that can be seen. */
  function fitTrip(animate = false) {
    const s = store.get(), c = tripOnMap(s), box = c ? dayBox(c, s.day) : null;
    map?.setInset(panelCovers());
    if (box) map?.fitBounds(box, animate);
  }
  /** New messages in place; the newest stays in sight, unless they've scrolled up to read. */
  function patchChatPage(s: State, prev: State): boolean {
    const atEnd = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 120, key = openTripId(s);
    const mine = key !== null && s.chat.length > prev.chat.length && s.chat.at(-1)!.role === "user";  // just sent
    if (!patchChat(panel, s)) return false;
    if (atEnd || mine) panel.scrollTop = panel.scrollHeight;
    return true;
  }
  /** The trail lines around what's shown: a saved trip's own (it may be from another area), else the open area's. */
  function syncTrails(s: State) {
    const rec = onTrip(s.view) && s.savedId ? s.saved.find((t) => t.id === s.savedId) : undefined;
    const whose = rec ? `${rec.id} ${rec.savedAt}` : "area";
    if (whose === drawnTrails) return;
    drawnTrails = whose;
    map?.setTrails(rec ? rec.trails : areaTrails);
  }
  function syncMap(s: State) {
    syncTrails(s);
    if (s.view !== "hike") map?.setDay(s.day);
    map?.showStarts(!onTrip(s.view) && s.view !== "friend-trip");
    if (s.view === "friend-trip") {  // drawn from the friend's trip, never from your own run
      map?.clearCandidates(); map?.setJunctions(null, false); map?.setCampDrag(null); map?.setTrip(tripOnMap(s), evidenceHtml);
      return;
    }
    if (!s.run || (!onTrip(s.view) && s.view !== "compare")) { map?.clearCandidates(); map?.setTrip(null); map?.setJunctions(null, false); return; }
    if (onTrip(s.view)) {
      const c = tripOnMap(s);
      map?.clearCandidates(); map?.setJunctions(c, s.junctions);
      map?.setCampDrag(s.view === "trip" && s.savedId && c?.plan ? (i, lon, lat) => void actions.moveCampTo(i, lon, lat) : null);
      map?.setTrip(c, evidenceHtml);
    } else {
      map?.setTrip(null); map?.setJunctions(null, false);
      map?.setCandidates(s.run.candidates, 0, (i) => { if (!store.get().run?.partial) actions.openFound(i); });
    }
  }
  store.subscribe((s, prev) => {
    const changed = RENDER_KEYS.filter((k) => s[k] !== prev[k] && (PAGE_KEYS[k]?.includes(s.view) ?? true) && !(k === "saved" && s.view !== "before" && onlyWeb(prev.saved, s.saved)) && !(s.view === "stats" ? LIVE_KEYS.has(k) : HIKE_KEYS.has(k) && sameHikes(prev, s)));
    const formChanged = s.form !== prev.form && !editingInPanel;
    // on the chat page nothing but the banners and another trip draws the page again: someone may be typing
    const inChat = s.view === "chat" && prev.view === "chat" && openTripId(s) === openTripId(prev) && !changed.includes("offline") && !changed.includes("updateReady");
    const live = changed.length > 0 && !formChanged && (inChat || changed.every((k) => LIVE_KEYS.has(k)));
    // GPS fixes and save progress arrive several times a second: patch them in place in the trip view and
    // don't touch other views, so buttons and form fields aren't replaced under the user's finger.
    // Explore and Search are updated in place while they stay open: trips and areas arrive at any moment
    const inPlace = s.view === prev.view && !changed.includes("offline") && !changed.includes("updateReady") && (changed.length > 0 || formChanged)
      && (s.view === "explore" ? patchExplore(panel, s) : s.view === "search" ? patchSearchPage(panel, s, store.get, actions) : s.view === "compare" ? patchCompare(panel, s) : s.view === "before" ? patchBefore(panel, s) : s.view === "stats" ? patchStats(panel, s) : s.view === "plan" && !formChanged ? patchPlan(panel, s) : false);
    if (s.sheet !== prev.sheet) handle.parentElement!.className = `sheet sheet-${s.sheet}`;  // never a redraw: a drag mid-typing keeps the text
    if (s.view !== "explore") tapped = null;
    if (inPlace) { if (s.me !== prev.me) setPart(tabs, renderTabs(s)); }  // Friends is only there in the beta
    else if (live && (s.view === "hike" ? patchHike(panel, s) : s.view === "chat" ? patchChatPage(s, prev) : s.view !== "trip" || patchTrip(panel, prev, s))) { /* nothing else to redraw */ }
    else if (changed.length || formChanged) {
      render();
      if (s.view === "explore" && prev.view === "explore" && s.feed?.page !== prev.feed?.page) panel.scrollTop = 0;  // another page starts at its top
    }
    if (prev.view === "plan" && s.view !== "plan" && s.planNote) store.set({ planNote: null });  // read there
    if (s.view !== prev.view || s.offline !== prev.offline) {
      watchFeed();
      if (usesArea(s.view) || (s.view === "trip" && !s.savedId && s.run?.region === s.region)) needArea();  // a trip's map shows the trails around it
    }
    if (s.run !== prev.run || s.selected !== prev.selected || s.view !== prev.view || s.campsM !== prev.campsM || s.savedId !== prev.savedId || s.friendTrip !== prev.friendTrip) syncMap(s);
    if (s.view === "trip" && (s.web !== prev.web || s.saved !== prev.saved)) patchBeforeRow(panel, s);
    if (s.view === "before" && (prev.view !== "before" || openTripId(s) !== openTripId(prev) || s.offline !== prev.offline)) lookOnWeb();
    if (s.day !== prev.day && s.view !== "hike") map?.setDay(s.day);
    const wasOpen = openTripId(prev), isOpen = openTripId(s);
    if (wide() && s.view === "compare" && s.run && (prev.view !== "compare" || s.run !== prev.run)) { const box = resultsBox(s.run); if (box) { map?.setInset(0); map?.fitBounds(box); } }
    if ((isOpen && isOpen !== wasOpen) || (s.friendTrip && s.friendTrip !== prev.friendTrip)) fitTrip();
    if (s.view === "hike" && prev.view !== "hike") enterHike();
    else if (s.view !== "hike" && prev.view === "hike") { leaveHike(); if (isOpen) fitTrip(); }  // the whole trip again
    if (s.sheet !== prev.sheet && isOpen && !map?.movedByUser()) fitTrip(true);  // never away from where the user moved it
  });
  tabs.addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab;
    if (tab === "saved") void actions.showSaved();
    else if (tab === "stats") { if (store.get().view === "stats") panel.scrollTop = 0; actions.showStats(); }
    else if (tab === "friends") void actions.showFriends();
    else if (tab === "explore") { if (store.get().view === "explore") panel.scrollTop = 0; else void actions.showFeed(); }
  });
  // Tap cycles the sheet; a vertical drag of more than 30px on the handle moves it one step up or down.
  let dragStart: number | null = null;
  handle.addEventListener("pointerdown", (e) => { dragStart = e.clientY; });
  handle.addEventListener("pointerup", (e) => {
    const dy = dragStart == null ? 0 : e.clientY - dragStart;
    dragStart = null;
    actions.sheet(dy < -30 ? "up" : dy > 30 ? "down" : "tap");
  });

  const basemapEl = doc.createElement("select");
  basemapEl.id = "basemap";
  basemapEl.setAttribute("aria-label", "Base map");
  basemapEl.innerHTML = Object.entries(BASEMAPS).map(([k, b]) => `<option value="${k}"${k === store.get().basemap ? " selected" : ""}>${esc(b.name)}</option>`).join("");
  basemapEl.addEventListener("change", () => actions.setBasemap(basemapEl.value as Basemap));
  map = createMap(mapEl, store.get().basemap, [-79.35, 39.02], 11, basemapEl);
  map.onMapTap((lon, lat, name) => actions.tapPoint(lon, lat, name));
  map.onMove((view, zoom) => { lastView = { view, zoom }; updateMapNote();
    if (store.get().view === "hike" && store.get().following === map!.movedByUser()) store.set({ following: !map!.movedByUser() });
  });
  let addressed = false;  // the pages have their addresses
  /** From here the address and the page keep in step. Before it, the first page is chosen: it adds nothing to go back to. */
  async function startNav(moved = false) {
    if (addressed) return;
    addressed = true;
    if (!parseRoute(win?.location.hash ?? "") && store.get().view === "explore") void actions.showFeed(1);
    await nav.start(moved);
  }
  let reconnecting = false;
  /** The server again, after starting without it: planning and Explore come back without leaving the page they're on. */
  async function reconnect() {
    if (reconnecting || !store.get().offline) return;
    reconnecting = true;
    try {
      const { regions, recent_areas: recentAreas } = await getRegions(BOOT_TIMEOUT_NO_SAVED_MS);
      if (!store.get().offline) return;
      store.set((s) => ({ regions, recentAreas, offline: false, canRetryOpen: false, error: s.canRetryOpen ? null : s.error, region: s.region ?? regions[0]?.id ?? null }));
      if (usesArea(store.get().view)) needArea();
      if (store.get().view === "explore") void actions.showFeed(store.get().feed?.page);
      void refreshTripLevels(); startBeta();
    } catch { /* still offline */ } finally { reconnecting = false; }
  }
  // Turning a VPN back on, or a server coming back, sends no event: ask now and then while someone is looking. Not on the trail.
  doc.addEventListener("visibilitychange", () => { if (doc.visibilityState === "visible") void reconnect(); });
  setInterval(() => {
    if (doc.visibilityState !== "visible" || store.get().view === "hike") return;
    void reconnect();
    const login = signedIn();
    if (login !== undefined && (hikes.records().some((r) => r.sent === false && (r.by === undefined || r.by === login)) || hikeSync.deletes(login).list().length)) sendHikes();
  }, RECONNECT_MS);
  win?.addEventListener("online", () => { void reconnect(); });
  async function boot() {
    await cleanOrphans().catch(() => []);
    await refreshSaved();
    const hasSaved = store.get().saved.length > 0;
    // A hike under way opens at once: on the trail nobody should wait for a server that isn't there.
    let opened = false;
    if (store.get().hike && ["", "#", "#/", "#/hike"].includes(win?.location.hash ?? "") && await actions.resumeHike()) {
      await startNav();  // from here the pages are theirs: the server's answer moves nobody
      opened = true;
    }
    const kept = opened ? null : store.get().error;
    if (!opened) store.set({ status: "Connecting to the server…", error: null, canRetryOpen: false });
    const moved = () => store.get().view !== first;  // a tap while the server was still to answer: they stay where it took them
    try {
      const { regions, recent_areas: recentAreas } = await getRegions(hasSaved ? BOOT_TIMEOUT_MS : BOOT_TIMEOUT_NO_SAVED_MS);
      store.set({ regions, recentAreas, offline: false, ...(opened ? {} : { status: "" }) });
      void refreshTripLevels();
      startBeta();
      const saved = store.get().region;
      const known = (id: string) => regions.some((r) => r.id === id) || recentAreas.some((r) => r.id === id);
      const id = saved && known(saved) ? saved : regions[0]?.id;
      const typing = store.get().view === "search" && !saved && (!!store.get().searchQuery || doc.activeElement?.id === "area-search");  // where they want to go: the box stays theirs
      if (id && id !== saved) store.set((s) => ({ ...cleared(s), region: id, pickingArea: s.pickingArea || typing }));
      if (opened) { if (usesArea(store.get().view)) needArea(); return; }  // else the area is loaded when a page needs it
      if (kept) store.set({ error: kept });
      if (addressed) { if (store.get().view === "explore") void actions.showFeed(store.get().feed?.page); }  // tried again
      else await startNav(moved());
      if (usesArea(store.get().view)) needArea();
      if (id) return;
      store.set({ error: "No region has cached data yet. Run `backcountry ingest` and `backcountry dem` first." });
    } catch (e) {
      const unreachable = e instanceof ApiError && e.status === 0;
      if (unreachable && hasSaved) {
        const theirs = moved();
        store.set({ who: last.get() });
        store.set(opened ? { offline: true } : { offline: true, ...(theirs ? {} : { view: "saved" as const }), status: "", error: kept });
        if (!opened) await startNav(theirs);
        void reconnect();  // it may still answer: a slow signal
      }
      else if (!opened) {
        store.set({ offline: unreachable });
        await startNav(moved());
        store.set({ status: "", error: (e as Error).message, canRetryOpen: true });  // Try again re-connects
      }
      if (unreachable) void hikeLog.load();  // the last copy
    }
  }
  watchFeed();  // the first page can be Explore: nothing has changed yet that would start it
  render();
  void boot();

  return { store, actions, map };
}
