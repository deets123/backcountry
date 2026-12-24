import { acceptFriend, ApiError, areaStatus, cancelPlan, cancelRequest, chat, copyFriendTrip, declineFriend, deleteMyTrip, difficulty, getFinishes,
  getFriends, getFriendTrip, getFriendTrips, getMe, getMyTrips, getRun, putMyTrip, requestFriend, setTripVisible, unfriend, getPlan, getRegionNotices, getRegions, getRunNotices, getTrailheads, getTrails,
  openArea, search, startPlan, updateCheck, updateTrip } from "./api";
import { BASEMAPS } from "./basemaps";
import { evidenceHtml } from "./evidence";
import { initBeta, recordDelete, recordReplace, recordSave, storedDeletes, visibleAfterUpdate, type SyncDeps } from "./friends";
import { locate, type Fix } from "./gps";
import { createMap, type TripMap } from "./map";
import { cleanOrphans, deleteTrip, getTrip, listTrips, putTrip, type SavedTrip, tilesPresent } from "./offline/db";
import { refreshLevels } from "./offline/levels";
import { saveTrip, tripId } from "./offline/save";
import { createNav, openRoute } from "./nav";
import { afterFailedPlan, runPlanJob } from "./planjob";
import { coverageNote } from "./offline/tiles";
import { bindBefore, renderBefore } from "./panels/before";
import { bindChat } from "./panels/chat";
import { bindCompare, renderCompare, startLabel } from "./panels/compare";
import { refreshNotices, whilePreparing } from "./panels/notices";
import { esc } from "./panels/common";
import { bindPlan, patchFinishes, renderPlan, tapMessage } from "./panels/plan";
import { bindSaved, renderSaved } from "./panels/saved";
import { bindFriends, bindFriendTrip, openFriendTripPatch, renderFriends, renderFriendTrip, tripOnMap } from "./panels/friends";
import { openSearchResult, type Target } from "./panels/search";
import { acceptUpdate, checkForUpdate, declineUpdate, reviewUpdate } from "./panels/update";
import { layoutOf, renderTabs, showTabs } from "./panels/tabs";
import { bindTrip, patchTrip, renderTrip } from "./panels/trip";
import { fromRun, toRequest, type FormState } from "./request";
import { campHereIndex, campsOf, moveCamp } from "./resplit";
import { RouteLine } from "./routeline";
import { currentCandidate, dayBox, onTrip, openTripId, planRegion, runBox } from "./selectors";
import { nextSheet } from "./sheet";
import { createStore, loadPersisted, persist, type Basemap, type State, type Store } from "./store";
import type { Box } from "./offline/tiles";
import type { GenerateRequest, RecentArea, Region, Run, TrailFeatureCollection, Trailhead } from "./types";

const DRAG_SNAP_M = 150; // a dropped camp must land this close to the route line

// Changes to these re-render the panel. (Form edits typed in the panel don't; see editForm.)
const RENDER_KEYS: (keyof State)[] = ["view", "status", "error", "busy", "run", "selected", "trailheads", "regions", "recentAreas",
  "saved", "savedId", "campsM", "gps", "saving", "offline", "updateReady", "mapNote", "tilesMissing", "junctions",
  "chat", "chatBusy", "chatError", "tripUpdate", "elevationPending", "canRetryOpen", "destination",
  "me", "myTrips", "friends", "friendTrips", "friendTrip", "day"];
const LIVE_KEYS = new Set<keyof State>(["gps", "saving"]); // updated in place in the trip view (patchTrip)
const BOOT_TIMEOUT_MS = 5000; // with saved trips on the phone, don't wait longer than this for the server
const BOOT_TIMEOUT_NO_SAVED_MS = 15_000; // without them, still don't leave a blank screen for ever

export function startApp(doc: Document, mapEl: HTMLElement, panel: HTMLElement, handle: HTMLElement, tabs: HTMLElement, storage: Storage = localStorage) {
  const store: Store = createStore(loadPersisted(storage));
  persist(store, storage);
  const win = doc.defaultView;
  const geo = win?.navigator.geolocation;
  let map: TripMap | null = null;
  let abort: AbortController | null = null;
  let saveAbort: AbortController | null = null;
  let editingInPanel = false;
  let watchId: number | null = null;
  let lastAlongM: number | null = null;
  let pendingUpdate: (() => void) | null = null;
  let lastView: { view: Box; zoom: number } | null = null;
  let lastTarget: Target | null = null;  // the last area opened, for "Try again"
  let results: Run | null = null;  // the last search's results: opening a saved trip changes `run`, not this
  let loadingRegion: string | null = null;  // the area whose trails are on their way: nobody needs to pick it again
  let areaTrails: TrailFeatureCollection | null = null;  // the open area's; a saved trip shows its own instead
  let drawnTrails: string | null = null;  // whose lines are on the map
  let openSeq = 0;  // the latest area open or region pick; slower earlier ones change nothing when they land

  const sync: SyncDeps = { put: putMyTrip, del: deleteMyTrip, putTrip, listTrips, getTrip, deletes: storedDeletes(storage) };

  /** Who is signed in and, in beta mode, the start-up sync: when the server first answers, at boot or later. */
  function startBeta() {
    initBeta({ getMe, setMe: (me) => store.set({ me }), sync, after: async (sent) => { if (sent) await refreshSaved(); await refreshMyTrips(); } })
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
    } catch (e) { if (ask === finishAsk) store.set({ finishes: [], error: (e as Error).message }); }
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
        ({ value: out, waited } = await whilePreparing(() => refreshNotices(cur.run!, n, rec, { getRunNotices, put: putTrip }), {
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

  /** Offer newer trail data for an open saved trip, if the server has it. */
  async function offerUpdate(rec: SavedTrip) {
    const offer = await checkForUpdate(rec, { online: () => !store.get().offline && win?.navigator.onLine !== false, updateCheck });
    if (offer && store.get().savedId === rec.id) store.set({ tripUpdate: offer });
  }

  async function refreshSaved() {
    try { store.set({ saved: await listTrips() }); } catch { /* no IndexedDB here: no saved trips */ }
  }

  /** Online: give trips saved before levels existed their levels (offline/levels.ts), then show them. */
  async function refreshTripLevels() {
    const done = await refreshLevels(store.get().saved, { difficulty, put: putTrip, get: getTrip, now: () => new Date().toISOString() });
    if (done.length) await refreshSaved();
  }

  // Saved trips store the change first and show it after, so what's on screen is what's on the phone
  // (closing the app right after a move can't lose it).
  async function setCamps(campsM: number[] | null) {
    const id = store.get().savedId;
    if (id) {
      try {
        const rec = await getTrip(id);
        if (rec) await putTrip({ ...rec, campsM });
      } catch (e) {
        store.set({ error: `Couldn't store the camp change on this phone: ${(e as Error).message}` });
        syncMap(store.get()); // markers go back to the stored camps
        return;
      }
    }
    store.set({ campsM, error: null });
    if (id) await refreshSaved();
  }

  function onFix(p: GeolocationPosition) {
    const fix: Fix = { lon: p.coords.longitude, lat: p.coords.latitude, accuracyM: p.coords.accuracy };
    const c = currentCandidate(store.get());
    const where = c ? locate(c, fix, lastAlongM) : null;
    if (where?.onRoute) lastAlongM = where.alongM;
    store.set({ gps: { mode: "on", fix, where } });
    map?.setPosition(fix);
  }

  const actions = {
    /** A hand-made region, or a generated area (from the recent list, or with its box when just prepared). */
    async pickRegion(id: string, bbox?: Region["bbox"]) {
      const s0 = store.get();
      const b = s0.regions.find((r) => r.id === id)?.bbox ?? s0.recentAreas.find((r) => r.id === id)?.bbox ?? bbox;
      if (!b) return;
      const seq = ++openSeq;
      const moved = id !== s0.region;  // a start belongs to its area: another area starts with none
      store.set({ region: id, trailheads: [], run: null, savedId: null, campsM: null, view: "plan", status: "Loading trails…", error: null, busy: false,
        searchQuery: "", searchResults: null, searchError: null, elevationPending: false, canRetryOpen: false, finishes: null,
        form: moved ? { ...s0.form, trailhead: "", finish: "" } : s0.form });
      loadingRegion = id;
      map?.setInset(panelCovers());
      map?.fitBounds([b.west, b.south, b.east, b.north]);
      void loadParkNotices(id);
      try {
        const dest = store.get().destination;
        const [ths, trails] = await Promise.all([getTrailheads(id, dest?.ref), getTrails(id)]);
        if (seq !== openSeq || store.get().region !== id) return;  // the user opened something else meanwhile
        store.set({ trailheads: ths, status: "" });
        areaTrails = trails; drawnTrails = null;
        syncTrails(store.get());
        map?.setTrailheads(ths, (th) => actions.pickTrailhead(th));
        map?.setDestination(dest);
        const f = store.get().form;
        if (f.type === "one_way" && f.trailhead) void loadFinishes();
      } catch (e) { if (seq === openSeq) store.set({ status: "", error: (e as Error).message }); }
      finally { if (seq === openSeq) loadingRegion = null; }
    },
    setQuery(q: string) { store.set({ searchQuery: q }); },
    async searchAreas(q: string) {
      store.set({ searchQuery: q, searchError: null });
      if (!q.trim()) return store.set({ searchResults: null });
      try {
        const results = await search(q.trim());
        if (store.get().searchQuery === q) store.set({ searchResults: results });  // a later keystroke wins
      } catch (e) { store.set({ searchResults: [], searchError: (e as Error).message }); }  // inside the results: the keyboard stays
    },
    openTarget(t: Target) {
      lastTarget = t;
      let seq = ++openSeq;
      store.set({ canRetryOpen: false });
      return openSearchResult(t, {
        openArea, areaStatus, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        current: () => seq === openSeq,
        pickRegion: (id, bbox) => {  // its own pick takes a new turn: that turn is still this open's
          const picked = actions.pickRegion(id, bbox);
          seq = openSeq;
          return picked;
        },
        setStatus: (message) => store.set({ status: message, error: null, busy: true }),
        setError: (message) => {
          loadingRegion = null;  // an area this open interrupted won't arrive either: Explore picks it again
          store.set({ error: message, status: "", busy: false, elevationPending: false, canRetryOpen: true });
        },
        setElevationPending: (on) => store.set({ elevationPending: on, status: "" }),
        setDestination: (destination) => { store.set({ destination, finishes: null }); if (store.get().form.type === "one_way") void loadFinishes(); },
        addRecent: (a: RecentArea) => store.set((s) => ({ recentAreas: [a, ...s.recentAreas.filter((r) => r.id !== a.id)].slice(0, 8) })),
      });
    },
    retryOpen() { if (lastTarget) void actions.openTarget(lastTarget); else void boot(); },
    openRecent(r: RecentArea) {
      store.set({ destination: null, finishes: null });  // an area opened from the list is not a place to go to
      map?.setDestination(null);
      return actions.pickRegion(r.id, r.bbox);
    },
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
    async generate(override?: GenerateRequest) {
      const s = store.get();
      const built = override ? { request: override } : toRequest(s.form, s.trailheads, s.destination?.ref ?? null);
      if ("error" in built) return store.set({ error: built.error });
      // a chat proposal changes the open trip: it's planned in that trip's area (a copy may come from elsewhere)
      const region = override ? planRegion(s) : s.region;
      if (!region) return store.set({ error: "Pick a region first." });
      abort?.abort();
      abort = new AbortController();
      const timer = setTimeout(() => abort?.abort(), 120_000);
      store.set({ busy: true, error: null, status: "Searching… the first trips show in about 8 s." });
      const formAtStart = store.get().form;
      try {
        const signal = abort.signal;
        const run = await runPlanJob({
          startPlan, getPlan, cancelPlan, sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
          // the first trips found: shown while the search goes on (status stays busy; not saved)
          onPartial: (partial) => store.set({ run: partial, selected: 1, view: "compare", savedId: null, campsM: null, day: null }),
        }, region, built.request, signal);
        const now = store.get();
        const untouched = now.form === formAtStart;  // the user may have gone back and edited while the search went on
        const left = now.run?.partial && now.view !== "compare";
        results = run;
        store.set({ run, selected: 1, busy: false, savedId: null, campsM: null, day: null,
          ...(untouched ? { form: fromRun(run) } : {}),
          ...(left ? { status: "The results are ready: see the last results." } : { view: "compare", status: "" }) });
      } catch (e) {
        const msg = (e as Error).name === "AbortError"
          ? "The search took longer than 2 minutes and was stopped. Try a narrower range or fewer must-visits."
          : e instanceof ApiError ? e.message : `Unexpected error: ${(e as Error).message}`;
        store.set(afterFailedPlan(store.get().run, s.run, msg)); // the run from before this plan stays
      } finally { clearTimeout(timer); }
    },
    select(i: number) { store.set({ selected: i }); },
    openTrip(i: number, from?: Run) {
      const s = store.get(), run = from ?? s.run;
      const rec = run ? s.saved.find((t) => t.id === tripId(run, i)) : undefined;
      lastAlongM = null;
      // in one change: a run set while the results are still showing would be taken for the latest search's
      store.set({ ...(from ? { run: from, tripUpdate: null } : {}), selected: i, view: "trip", sheet: "half", savedId: rec?.id ?? null, campsM: rec?.campsM ?? null, tilesMissing: false, status: "", error: null,
        noticesNew: [], day: null });
      if (rec) void tilesPresent(rec).then((ok) => { if (!ok && openTripId(store.get()) === rec.id) store.set({ tilesMissing: true }); });
      void refreshTripNotices();
    },
    /** The trip page's Back: where the user came from; without that, Saved for a saved trip, else the results. */
    back() {
      nav.back(() => { if (store.get().savedId) void actions.showSaved(); else actions.backToCompare(); });
    },
    backToCompare() {
      // by id: a refresh of its notices replaces the run, and the picked trip stays picked
      const now = store.get().run;
      if (results && !now?.partial && now?.run_id !== results.run_id) store.set({ run: results, selected: 1, savedId: null, campsM: null, day: null });
      store.set({ view: "compare", status: "", error: null });
    },
    /** A trip from a run already in hand (an address, or one from another device). */
    openRun(run: Run, n: number) { actions.openTrip(n, run); },
    openBefore() { store.set({ view: "before" }); },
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
      // a saved trip or a friend's copy from another area (not always in this phone's lists: its route's bounds do)
      if (run.region !== s.region) await actions.pickRegion(run.region, runBox(run, s.selected) ?? undefined);
      const d = run.search.destination, ref = run.request.destination;
      const destination = d && ref ? { ref, name: d.name, center: d.center } : null;
      store.set({ view: "plan", form: fromRun(run), destination, finishes: null, status: "", error: null });
      map?.setDestination(destination);
      if (run.request.type === "one_way") void loadFinishes();
      if (destination && store.get().region === run.region) {
        try { store.set({ trailheads: await getTrailheads(run.region, ref) }); } catch { /* the plain list stays */ }
      }
    },
    async sendChat(text: string) {
      const s = store.get();
      const message = text.trim();
      if (!message || !s.run || s.chatBusy) return;
      const runId = s.run.run_id;
      const history = s.chat.filter((m) => m.runId === runId).slice(-6).map((m) => ({ role: m.role, text: m.text })); // this result's only
      store.set({ chat: [...s.chat, { role: "user", text: message, runId }], chatBusy: true, chatError: null });
      try {
        const a = await chat({ run_id: s.run.run_id, candidate: s.selected, message, history });
        store.set((x) => ({ chatBusy: false, chat: [...x.chat, { role: "assistant", text: a.reply, proposal: a.proposal, note: a.note,
          withheld: a.withheld, status: a.proposal ? "open" : undefined, runId }] }));
      } catch (e) {
        store.set({ chatBusy: false, chatError: (e as Error).message }); // the rest of the app keeps working
      }
    },
    async runProposal(i: number) {
      const m = store.get().chat[i];
      if (!m?.proposal || m.status !== "open" || m.runId !== store.get().run?.run_id) return;
      store.set((x) => ({ chat: x.chat.map((c, j) => (j === i ? { ...c, status: "ran" } : c)) }));
      await actions.generate(m.proposal.request);
    },
    dismissProposal(i: number) {
      store.set((x) => ({ chat: x.chat.map((c, j) => (j === i ? { ...c, status: "dismissed" } : c)) }));
    },
    setBasemap(b: Basemap) { store.set({ basemap: b }); map?.setBasemap(b); updateMapNote(); },
    showJunctions(show: boolean) { store.set({ junctions: show }); map?.setJunctions(currentCandidate(store.get()), show); },
    sheet(gesture: "tap" | "up" | "down") { store.set((s) => ({ sheet: nextSheet(s.sheet, gesture) })); },
    // Edits typed into the plan panel: record them without re-rendering the panel (a re-render on blur
    // would replace the Generate button under the user's finger and lose the tap).
    editForm(form: FormState, redraw = false) {
      const before = store.get().form;
      if (redraw) store.set({ form });
      else { editingInPanel = true; try { store.set({ form }); } finally { editingInPanel = false; } }
      if (form.type === "one_way" && (form.trailhead !== before.trailhead || form.total !== before.total || before.type !== "one_way")) {
        void loadFinishes();
      }
    },

    async save() {
      const s = store.get();
      if (!s.run || s.saving) return;
      saveAbort = new AbortController();
      const id = tripId(s.run, s.selected);
      const before = s.saved.find((t) => t.id === id); // a re-save keeps the camps the user moved
      const name = before?.startName ?? startLabel(s.run.request.trailhead, s.trailheads);
      store.set({ saving: { id, done: 0, total: 0, failed: 0 }, error: null, status: "" });
      try {
        let rec = await saveTrip(s.run, s.selected, name, (p) => store.set({ saving: { id, ...p } }), saveAbort.signal, undefined, before?.campsM ?? null);
        if (inBeta()) { rec = await recordSave(rec, sync); await refreshMyTrips(); }
        await refreshSaved();
        // The save took a while: only mark the trip on screen as saved if it is still this one.
        const open = openTripId(store.get()) === rec.id;
        store.set(open ? { saving: null, savedId: rec.id, campsM: rec.campsM, tilesMissing: false, status: rec.complete ? "Saved for offline." : "" }
          : { saving: null, status: rec.complete ? `Saved ${rec.startName} for offline.` : "" });
      } catch (e) {
        store.set((e as Error).name === "AbortError"
          ? { saving: null, status: before ? "Save cancelled; the copy you had is unchanged." : "Save cancelled; nothing was kept." }
          : { saving: null, error: `Couldn't save this trip: ${(e as Error).message}` });
      } finally { saveAbort = null; }
    },
    cancelSave() { saveAbort?.abort(); },
    async showSaved() { await refreshSaved(); void refreshMyTrips(); store.set({ view: "saved", status: "", error: null }); },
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
    async openFriendTrip(owner: string, tripId: string) {
      try {
        const v = await getFriendTrip(owner, tripId);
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
    toPlan() {
      const s = store.get();
      if (loadingRegion) { store.set({ view: "plan", error: null }); return; }  // it's on its way, and says so
      const known = [...s.regions, ...s.recentAreas].map((x) => x.id);
      if (!s.trailheads.length && known.length) { void actions.pickRegion(s.region && known.includes(s.region) ? s.region : known[0]!); return; }
      store.set({ view: "plan", status: "", error: null });
    },
    async openSaved(id: string) {
      const rec = await getTrip(id);
      if (!rec) return store.set({ error: "That saved trip is gone." });
      lastAlongM = null;
      const tilesGone = !(await tilesPresent(rec));
      store.set({ run: rec.run, selected: rec.index, savedId: rec.id, campsM: rec.campsM, view: "trip", sheet: "half", day: null, status: "", tilesMissing: tilesGone,
        noticesNew: [], error: tilesGone ? "This trip's offline map was cleared by the browser. Tap Save again while online to get the map back." : null });
      void refreshTripNotices();
      store.set({ tripUpdate: null });
      void offerUpdate(rec);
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
      await declineUpdate(rec, u.latest, { put: putTrip });
      await refreshSaved();
      store.set({ tripUpdate: null, status: "Kept your trip as it was." });
    },
    async acceptUpdate() {
      const s = store.get(), u = s.tripUpdate, rec = s.saved.find((t) => t.id === s.savedId);
      if (!rec || u?.phase !== "review") return;
      store.set({ tripUpdate: { id: rec.id, phase: "busy" }, error: null });
      try {
        const saved = await acceptUpdate(rec, u, {
          save: (run, n, name, campsM) => saveTrip(run, n, name, (p) => store.set({ saving: { id: tripId(run, n), ...p } }),
            new AbortController().signal, undefined, campsM),
          remove: deleteTrip,
        });
        if (inBeta()) {
          const visible = visibleAfterUpdate(store.get().myTrips, rec.id);
          await recordReplace(rec.id, saved, sync, visible);
          await refreshMyTrips();
        }
        await refreshSaved();
        store.set({ saving: null, tripUpdate: null });
        await actions.openSaved(saved.id);
        store.set({ status: "Updated to the newer trail data." });
      } catch (e) {
        store.set({ saving: null, tripUpdate: { id: rec.id, phase: "failed", message: `Couldn't save the updated trip: ${(e as Error).message} Your trip is unchanged.` } });
      }
    },
    async deleteSaved(id: string) {
      if (!win?.confirm("Delete this saved trip and its offline map?")) return;
      await deleteTrip(id);
      // me unknown (the app started offline): it may be the beta, so tell the server, or remember to
      if (store.get().me?.beta !== false) {
        const told = await recordDelete(id, sync);
        if (!told && inBeta()) store.set({ error: "Deleted here. Friends will stop seeing it once this phone reaches the server." });
        await refreshMyTrips();
      }
      await refreshSaved();
      if (store.get().savedId === id) store.set({ savedId: null, campsM: null });
    },
    toggleGps() {
      if (store.get().gps.mode !== "off") {
        if (watchId !== null) geo?.clearWatch(watchId);
        watchId = null; lastAlongM = null;
        store.set({ gps: { mode: "off" } });
        map?.setPosition(null);
        return;
      }
      if (!win?.isSecureContext) return store.set({ gps: { mode: "error", message: "location needs a secure (https) address; see the README's Tailscale step" } });
      if (!geo) return store.set({ gps: { mode: "error", message: "this browser has no location service" } });
      store.set({ gps: { mode: "waiting" } });
      watchId = geo.watchPosition(onFix, (err) => store.set({ gps: { mode: "error", message: err.message || "no position fix yet" } }),
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 30_000 });
    },
    async campHere() {
      const s = store.get();
      const c = currentCandidate(s);
      if (s.gps.mode !== "on" || !s.gps.where?.onRoute || !c?.plan) return;
      const index = campHereIndex(s.gps.where.day, c.plan.camps.length);
      if (index === null) return store.set({ error: "You're on the last day; there's no camp ahead to move." });
      const res = moveCamp(campsOf(c), index, s.gps.where.alongM, c.length_m);
      if ("error" in res) return store.set({ error: res.error });
      await setCamps(res.campsM);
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

  const renderers: Record<string, (s: State) => string> = { plan: renderPlan, compare: renderCompare, trip: renderTrip, before: renderBefore, saved: renderSaved,
    friends: renderFriends, "friend-trip": renderFriendTrip };
  const binders: Record<string, (root: HTMLElement) => void> = {
    plan: (root) => bindPlan(root, store, actions),
    compare: (root) => { bindCompare(root, store, actions); bindChat(root, actions); },
    trip: (root) => { bindTrip(root, store, actions); bindChat(root, actions); },
    before: (root) => bindBefore(root, actions),
    saved: (root) => bindSaved(root, actions),
    friends: (root) => bindFriends(root, actions, (q) => win?.confirm(q) ?? false),
    "friend-trip": (root) => bindFriendTrip(root, actions),
  };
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
    panel.innerHTML = banner + offline + (renderers[s.view]?.(s) ?? "");
    panel.querySelectorAll<HTMLDetailsElement>("details[data-key]").forEach((d) => { if (open.includes(d.dataset.key)) d.open = true; });
    binders[s.view]?.(panel);
    panel.querySelector("#apply-update")?.addEventListener("click", () => actions.applyUpdate());
    handle.parentElement!.className = `sheet sheet-${s.sheet}`;
    doc.body.dataset.layout = layoutOf(s.view);
    doc.body.dataset.view = s.view;
    tabs.hidden = !showTabs(s.view);
    tabs.innerHTML = renderTabs(s);
    if (strip) panel.querySelector(".day-nav")!.scrollLeft = strip;
    else if (s.view !== shownView) showPickedDay();
    if (s.view !== shownView) panel.scrollTop = 0; // a new view starts at its heading, not where the last one was scrolled
    shownView = s.view;
  }
  // Before the render below: it notes how far down the old page was scrolled, for coming back to it.
  const nav = createNav(win ?? window, store, (r) => openRoute(r, {
    store, results: () => results ?? store.get().run, getRun, openSaved: actions.openSaved, openRun: actions.openRun, openFriendTrip: actions.openFriendTrip,
    showExplore: actions.toPlan, showResults: actions.backToCompare, showSaved: actions.showSaved, showFriends: actions.showFriends,
    inBeta: async () => (store.get().me ?? await getMe().catch(() => null))?.beta === true,
    refreshNotices: () => void refreshTripNotices(),
  }), panel);
  store.subscribe((s, prev) => { if (s.view === "compare" && s.run && !s.run.partial && s.run !== prev.run) results = s.run; });
  /** The part of the map the panel covers: on a phone, everything below the panel's top edge. */
  function panelCovers(): number {
    if (!win || win.innerWidth >= 900) return 0;
    const share = { collapsed: 0.1, half: 0.56, full: 0.56 }[store.get().sheet];  // full: nothing to see anyway, fit as for half
    return Math.round(win.innerHeight * share) + (tabs.hidden ? 0 : tabs.offsetHeight);
  }
  /** Shows the open trip, or its picked day, in the part of the map that can be seen. */
  function fitTrip(animate = false) {
    const s = store.get(), c = tripOnMap(s), box = c ? dayBox(c, s.day) : null;
    map?.setInset(panelCovers());
    if (box) map?.fitBounds(box, animate);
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
    map?.setDay(s.day);
    map?.showStarts(!onTrip(s.view) && s.view !== "friend-trip");
    if (s.view === "friend-trip") {  // drawn from the friend's trip, never from your own run
      map?.clearCandidates(); map?.setJunctions(null, false); map?.setCampDrag(null); map?.setTrip(tripOnMap(s), evidenceHtml);
      return;
    }
    if (!s.run || s.view === "saved" || s.view === "friends") { map?.clearCandidates(); map?.setTrip(null); map?.setJunctions(null, false); return; }
    if (onTrip(s.view)) {
      const c = tripOnMap(s);
      map?.clearCandidates(); map?.setJunctions(c, s.junctions);
      map?.setCampDrag(s.savedId && c?.plan ? (i, lon, lat) => void actions.moveCampTo(i, lon, lat) : null);
      map?.setTrip(c, evidenceHtml);
    } else {
      map?.setTrip(null); map?.setJunctions(null, false);
      map?.setCandidates(s.run.candidates, s.selected, (i) => actions.select(i));
    }
  }
  store.subscribe((s, prev) => {
    const changed = RENDER_KEYS.filter((k) => s[k] !== prev[k]);
    const formChanged = s.form !== prev.form && !editingInPanel;
    const live = changed.length > 0 && !formChanged && changed.every((k) => LIVE_KEYS.has(k));
    // GPS fixes and save progress arrive several times a second: patch them in place in the trip view and
    // don't touch other views, so buttons and form fields aren't replaced under the user's finger.
    if (s.sheet !== prev.sheet) handle.parentElement!.className = `sheet sheet-${s.sheet}`;  // never a redraw: a drag mid-typing keeps the text
    if (live && (s.view !== "trip" || patchTrip(panel, prev, s))) { /* nothing else to redraw */ }
    else if (changed.length || formChanged) render();
    if (s.finishes !== prev.finishes && s.view === "plan" && !(changed.length || formChanged)) patchFinishes(panel, s);  // in place
    if (s.run !== prev.run || s.selected !== prev.selected || s.view !== prev.view || s.campsM !== prev.campsM || s.savedId !== prev.savedId || s.friendTrip !== prev.friendTrip) syncMap(s);
    if (s.day !== prev.day) map?.setDay(s.day);
    const wasOpen = openTripId(prev), isOpen = openTripId(s);
    if ((isOpen && isOpen !== wasOpen) || (s.friendTrip && s.friendTrip !== prev.friendTrip)) fitTrip();
    if (s.sheet !== prev.sheet && isOpen && !map?.movedByUser()) fitTrip(true);  // never away from where the user moved it
  });
  tabs.addEventListener("click", (e) => {
    const tab = (e.target as HTMLElement).closest<HTMLElement>("[data-tab]")?.dataset.tab;
    if (tab === "saved") void actions.showSaved();
    else if (tab === "friends") void actions.showFriends();
    else if (tab === "explore") actions.toPlan();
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
  map.onMove((view, zoom) => { lastView = { view, zoom }; updateMapNote(); });
  async function boot() {
    await cleanOrphans().catch(() => []);
    await refreshSaved();
    const hasSaved = store.get().saved.length > 0;
    store.set({ status: "Connecting to the server…", error: null, canRetryOpen: false });
    try {
      const { regions, recent_areas: recentAreas } = await getRegions(hasSaved ? BOOT_TIMEOUT_MS : BOOT_TIMEOUT_NO_SAVED_MS);
      store.set({ regions, recentAreas, offline: false, status: "" });
      void refreshTripLevels();
      startBeta();
      const saved = store.get().region;
      const known = (id: string) => regions.some((r) => r.id === id) || recentAreas.some((r) => r.id === id);
      const id = saved && known(saved) ? saved : regions[0]?.id;
      const picked = id ? actions.pickRegion(id) : null;
      await nav.start();  // the address wins over the planning form, which goes on loading behind it
      await picked;
      if (id) return;
      store.set({ error: "No region has cached data yet. Run `backcountry ingest` and `backcountry dem` first." });
    } catch (e) {
      const unreachable = e instanceof ApiError && e.status === 0;
      if (unreachable && hasSaved) {
        store.set({ offline: true, view: "saved", status: "", error: null });
        await nav.start();
        // If the server answers later (slow signal), planning comes back without leaving the saved trips.
        getRegions().then(({ regions, recent_areas: recentAreas }) => {
          store.set({ regions, recentAreas, offline: false });
          if (store.get().view === "plan") actions.toPlan();  // already on Explore: it has no area yet
          void refreshTripLevels(); startBeta();
        })
          .catch(() => { /* still offline */ });
      }
      else store.set({ offline: unreachable, status: "", error: (e as Error).message, canRetryOpen: true });  // Try again re-connects
    }
  }
  render();
  void boot();

  return { store, actions, map };
}
