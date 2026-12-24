import { trip } from "../fixtures/trip";
import { describe, expect, it, vi } from "vitest";
import { INITIAL, type State } from "../store";
import type { Candidate, FriendTripView } from "../types";
import { bindFriends, bindFriendTrip, friendCard, friendRoutes, friendRun, openFriendTripPatch, renderFriends, renderFriendTrip, routeKey, tripOnMap } from "./friends";

const cand = (over: Partial<Candidate> = {}): Candidate => ({ index: 2, kind: "loop", length_m: 1609.344 * 19.4, gain_ft: 2023, loss_ft: 2023, road_m: 0,
  last_resort_m: 0, repeated_m: 0, penalty: 0, segments: [], geometry: { type: "LineString", coordinates: [] },
  pieces: [{ name: "Route", points: [], start_m: 0, end_m: 1, length_m: 1, gain_ft: 1, loss_ft: 1, day: 1 }], waypoints: [],
  plan: { nights: 1, daily_min_m: 1, daily_max_m: 2, max_gain_ft: 1, ok: true, penalty: 0, notes: [], violations: [], camps: [],
    days: [{ index: 1, start_m: 0, end_m: 1, length_m: 1, gain_ft: 1, loss_ft: 1, start_label: "Start", end_label: "Camp 1" },
      { index: 2, start_m: 1, end_m: 2, length_m: 1, gain_ft: 1, loss_ft: 1, start_label: "Camp 1", end_label: "End" }] },
  features: [], profile: { d_m: [0, 1], z_m: [1, 1] }, title: "t", description: "d", notes: [], ...over } as Candidate);

const view = (over: Partial<FriendTripView> = {}): FriendTripView => ({ trip_id: "r-2", owner: { login: "sam@x.com", name: "Sam" }, name: "Acadia loop",
  region: "acadia", data_cut: null, data_sources: [{ name: "OpenStreetMap", retrieved_at: "2026-10-26", attribution: "© OSM" }],
  known_gaps: ["permits: not checked"], candidate: cand(), ...over });

const me = { beta: true, login: "me@x.com", name: null };

describe("renderFriends", () => {
  it("shows requests, friends and their trips, escaping what other people typed", () => {
    const s: State = { ...INITIAL, view: "friends", me,
      friends: { friends: [{ login: "sam@x.com", name: "<b>Sam</b>" }], incoming: [{ login: "jo@x.com" }], outgoing: [{ login: "al@x.com" }] },
      friendTrips: [{ trip_id: "r-2", owner: { login: "sam@x.com", name: "<b>Sam</b>" }, name: "Acadia <loop>", saved_at: "2026-12-01T00:00:00Z",
        summary: { region: "acadia", kind: "loop", length_m: 1609.344 * 19.4, gain_ft: 2000, days: 3 } }] };
    const html = renderFriends(s);
    expect(html).toContain("They'll see your saved trips unless you mark them private.");
    expect(html).toContain('data-accept="jo@x.com"'); expect(html).toContain('data-decline="jo@x.com"');
    expect(html).toContain('data-cancel="al@x.com"'); expect(html).toContain('data-unfriend="sam@x.com"');
    expect(html).toContain("19.4 mi"); expect(html).toContain("Acadia &lt;loop&gt;");
    expect(html).toContain('data-friend-trip="r-2"'); expect(html).not.toContain("<b>Sam</b>");
  });
  it("says when there are no friends or trips yet", () => {
    const html = renderFriends({ ...INITIAL, view: "friends", me, friends: { friends: [], incoming: [], outgoing: [] }, friendTrips: [] });
    expect(html).toContain("No friends yet"); expect(html).toContain('id="friend-email"');
  });
});

describe("renderFriendTrip", () => {
  it("is read-only: the route, days as planned, GPX from the friend link and Save a copy", () => {
    const html = renderFriendTrip({ ...INITIAL, view: "friend-trip", me, friendTrip: view() });
    expect(html).toContain("Sam's trip"); expect(html).toContain("Acadia loop"); expect(html).toContain("Day split as planned.");
    expect(html).toContain('href="/api/friends/trips/sam%40x.com/r-2.gpx"'); expect(html).toContain('href="/api/friends/trips/sam%40x.com/r-2.gpx?day=2"');
    expect(html).toContain('id="copy-trip"'); expect(html).toContain("permits: not checked");
    expect(html).not.toContain("Save for offline"); expect(html).not.toContain('id="chat'); expect(html).not.toContain("Drag a camp");
    expect(html).not.toMatch(/\bsafe\b/i);
  });
  it("names the friend by login when Tailscale sent no name", () => {
    expect(renderFriendTrip({ ...INITIAL, view: "friend-trip", me, friendTrip: view({ owner: { login: "sam@x.com" } }) })).toContain("sam@x.com's trip");
  });
});

describe("friendRun", () => {
  it("draws the shared option as a one-candidate run that is never refreshed or saved", () => {
    const r = friendRun(view());
    expect(r.run_id).toBe("shared"); expect(r.candidates).toHaveLength(1); expect(r.candidates[0]!.index).toBe(1);
  });
});

function dom(html: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

describe("bindFriends", () => {
  const actions = () => ({ request: vi.fn(), accept: vi.fn(), decline: vi.fn(), cancel: vi.fn(), unfriend: vi.fn(), openFriendTrip: vi.fn() });
  const s: State = { ...INITIAL, view: "friends", me, friends: { friends: [{ login: "sam@x.com" }], incoming: [], outgoing: [] },
    friendTrips: [{ trip_id: "r-2", owner: { login: "sam@x.com" }, name: "x", saved_at: "", summary: { region: "a", kind: "loop", length_m: 1, gain_ft: 1, days: 1 } }] };

  it("sends a request with what was typed", () => {
    const root = dom(renderFriends(s)), a = actions();
    bindFriends(root, a, () => true);
    root.querySelector<HTMLInputElement>("#friend-email")!.value = " jo@x.com ";
    root.querySelector<HTMLFormElement>("#friend-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(a.request).toHaveBeenCalledWith("jo@x.com");
  });
  it("unfriends only after confirming, and opens a friend's trip", () => {
    const root = dom(renderFriends(s)), a = actions();
    bindFriends(root, a, () => false);
    root.querySelector<HTMLElement>('[data-unfriend="sam@x.com"]')!.click();
    expect(a.unfriend).not.toHaveBeenCalled();
    const root2 = dom(renderFriends(s)), b = actions();
    bindFriends(root2, b, () => true);
    root2.querySelector<HTMLElement>('[data-unfriend="sam@x.com"]')!.click();
    expect(b.unfriend).toHaveBeenCalledWith("sam@x.com");
    root2.querySelector<HTMLElement>('[data-friend-trip="r-2"]')!.click();
    expect(b.openFriendTrip).toHaveBeenCalledWith("sam@x.com", "r-2");
  });
});

describe("bindFriendTrip", () => {
  it("copies the trip and goes back", () => {
    const root = dom(renderFriendTrip({ ...INITIAL, view: "friend-trip", me, friendTrip: view() }));
    const a = { copyTrip: vi.fn(), leaveFriendTrip: vi.fn(), pickDay: vi.fn() };
    bindFriendTrip(root, a);
    root.querySelector<HTMLElement>("#copy-trip")!.click(); root.querySelector<HTMLElement>("#back-friends")!.click();
    expect(a.copyTrip).toHaveBeenCalled(); expect(a.leaveFriendTrip).toHaveBeenCalled();
    root.querySelector<HTMLElement>('[data-day="2"]')!.click();
    expect(a.pickDay).toHaveBeenCalledWith(2);
  });
});

describe("typing an email while the lists load", () => {
  it("keeps what was typed when the view redraws, and clears it once sent", () => {
    const s: State = { ...INITIAL, view: "friends", me, friends: null };
    const a = { request: vi.fn(), accept: vi.fn(), decline: vi.fn(), cancel: vi.fn(), unfriend: vi.fn(), openFriendTrip: vi.fn() };
    const root = dom(renderFriends(s));
    bindFriends(root, a, () => true);
    const input = root.querySelector<HTMLInputElement>("#friend-email")!;
    input.value = "jo@x.com"; input.dispatchEvent(new Event("input"));
    const again = dom(renderFriends({ ...s, friends: { friends: [], incoming: [], outgoing: [] } }));
    expect(again.querySelector<HTMLInputElement>("#friend-email")!.value).toBe("jo@x.com");
    bindFriends(again, a, () => true);
    again.querySelector<HTMLFormElement>("#friend-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(a.request).toHaveBeenCalledWith("jo@x.com");
    expect(dom(renderFriends(s)).querySelector<HTMLInputElement>("#friend-email")!.value).toBe("");
  });
});

describe("opening a friend's trip leaves your own plans alone", () => {
  it("changes only the friend's trip and the view, never the run, form or selection", () => {
    const patch = openFriendTripPatch(view());
    expect(patch).toEqual({ friendTrip: view(), view: "friend-trip", sheet: "half", day: null, status: "", error: null });
  });
  it("the map draws the friend's route in that view and your trip otherwise", () => {
    const ownRun = { ...friendRun(view()), run_id: "mine", candidates: [cand({ index: 1, length_m: 5 })] };
    const s: State = { ...INITIAL, me, run: ownRun, selected: 1, friendTrip: view(), view: "friend-trip" };
    expect(tripOnMap(s)?.length_m).toBe(view().candidate.length_m);
    expect(tripOnMap({ ...s, view: "trip" })?.length_m).toBe(5);
    expect(tripOnMap({ ...s, view: "compare" })).toBeNull();
  });
});

describe("a friend's trip shows its notices", () => {
  it("lists the permits and closures that came with the route", () => {
    const notices = [{ kind: "closure", text: "Trail closed for <repairs>", source: "nps", matched: true, applies_to: "Bear Trail", links: [] },
      { kind: "unknown", text: "Other permits: unknown", source: "", matched: false, applies_to: null, links: [] }];
    const html = renderFriendTrip({ ...INITIAL, view: "friend-trip", me, friendTrip: view({ candidate: cand({ notices } as unknown as Partial<Candidate>) }) });
    expect(html).toContain("Before you go"); expect(html).toContain("Trail closed for &lt;repairs&gt;"); expect(html).toContain("Other permits: unknown");
  });
  it("says when notices weren't checked", () => {
    expect(renderFriendTrip({ ...INITIAL, view: "friend-trip", me, friendTrip: view() })).toContain("Permits and closures weren't checked");
  });
});

describe("friends' trips as cards", () => {
  const item = { trip_id: "f1-1", owner: { login: "sam@x.com", name: "Sam <b>" }, name: "<img src=x> loop", saved_at: "", summary: { region: "z", kind: "loop", length_m: 16093.44, gain_ft: null, days: 3 } };
  const dom = (html: string) => { const el = document.createElement("div"); el.innerHTML = html; return el; };
  it("escape names, open on a tap, and wait for their map", () => {
    friendRoutes.clear();
    const el = dom(friendCard(item)); expect(el.querySelector("img,b")).toBeNull(); expect(el.textContent).toContain("Sam <b>'s <img src=x> loop"); expect(el.textContent).toContain("10.0 mi, 2 nights");
    expect(el.querySelector<HTMLElement>("[data-friend-trip]")!.dataset).toMatchObject({ friendTrip: "f1-1", owner: "sam@x.com" }); expect(el.querySelector("[data-route='f1-1']")).not.toBeNull();
  });
  it("show the map once its route is here, and work without it when it couldn't be fetched", () => {
    friendRoutes.set(routeKey("sam@x.com", "f1-1"), trip(12, [6])); expect(dom(friendCard(item)).textContent).toContain("Sam <b>'s Red Creek loop");  // its own name, not the start it was uploaded under
    expect(dom(friendCard(item)).querySelector("svg.card-map")).not.toBeNull();
    friendRoutes.set(routeKey("sam@x.com", "f1-1"), null); const el = dom(friendCard(item)); expect(el.querySelector(".card-map")).toBeNull(); expect(el.querySelector("[data-friend-trip]")).not.toBeNull(); friendRoutes.clear();
  });
  it("come after requests and before the list of friends", () => {
    const html = renderFriends({ ...INITIAL, friends: { friends: [{ login: "sam@x.com" }], incoming: [{ login: "kim@x.com" }], outgoing: [] }, friendTrips: [item] });
    expect(html.indexOf("kim@x.com")).toBeLessThan(html.indexOf("data-friend-trip")); expect(html.indexOf("data-friend-trip")).toBeLessThan(html.indexOf("data-unfriend"));
  });
});

describe("a friend's trip page", () => {
  const v = { trip_id: "f1-1", owner: { login: "sam@x.com", name: "Sam" }, name: "Zion loop", region: "z", data_cut: null, data_sources: [], known_gaps: [], candidate: trip(12, [6]) };
  it("looks like a trip page, read-only", () => {
    const el = document.createElement("div"); el.innerHTML = renderFriendTrip({ ...INITIAL, view: "friend-trip", friendTrip: v });
    expect(el.querySelector("h1")!.textContent).toBe("Red Creek loop"); expect(el.textContent).toContain("Sam's trip"); expect(el.querySelector(".facts")).not.toBeNull(); expect(el.querySelectorAll("[data-day]")).toHaveLength(3);
    expect(el.querySelector(".page-bar #copy-trip")).not.toBeNull(); expect(el.querySelector("#to-files")).not.toBeNull(); expect(el.querySelector("#back-friends")!.textContent).toBe("Back");
    expect(el.querySelector("#start-hike,#to-chat,#save-offline,#replan,#reset-camps")).toBeNull();
  });
});
