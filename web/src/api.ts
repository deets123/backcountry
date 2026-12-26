// Typed client for the piece-1 API. All errors become ApiError with the server's wording.
import type { DifficultyAnswer, DifficultyBody } from "./offline/levels";
import type { UpdateAnswer, UpdateCheck } from "./panels/update";
import type { ApiErrorBody, AreaOpened, FriendsList, FriendTripItem, FriendTripView, Me, MyTrip, AreaStatus, ChatAnswer, FeaturesInView, FeedPage, FeedRequest, Finish, GenerateRequest, ParkNotices, PlanJob, RecentArea, Region,
  Run, RunNotices, SearchResult, TrailFeatureCollection, Trailhead, HikeLogAnswer, LoggedHike, WebNotices } from "./types";

export class ApiError extends Error {
  constructor(message: string, public status: number, public field?: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError("Can't reach the Backcountry server at /api. Is `backcountry serve` running on this network?", 0);
  }
  const text = await res.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  if (res.ok && body === null && text.trim()) {  // a sign-in page or the wrong address answering for the server
    throw new ApiError("That answer didn't come from the Backcountry server. Are you on a Wi-Fi sign-in page, or is the address wrong?", 0);
  }
  if (!res.ok) {
    const err = body as ApiErrorBody | null;
    throw new ApiError(err?.error ?? `The server answered ${res.status} without a reason.`, res.status, err?.field);
  }
  return body as T;
}

/** Who is signed in (private beta); { beta: false } when the server runs locally. */
export function getMe(signal?: AbortSignal): Promise<Me> {
  return request<Me>("/api/me", { signal });
}

export interface RegionList { regions: Region[]; recent_areas: RecentArea[] }

/** Hand-made regions and recently opened areas. With `timeoutMs`, a server that doesn't answer in time counts as
 * unreachable (status 0). */
export async function getRegions(timeoutMs?: number): Promise<RegionList> {
  const list = (r: Partial<RegionList>): RegionList => ({ regions: r.regions ?? [], recent_areas: r.recent_areas ?? [] });
  if (timeoutMs === undefined) return list(await request<RegionList>("/api/regions"));
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return list(await request<RegionList>("/api/regions", { signal: ctl.signal }));
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new ApiError(`The Backcountry server didn't answer within ${Math.round(timeoutMs / 1000)} s.`, 0);
    throw e;
  } finally { clearTimeout(timer); }
}

/** `close`: nothing matched every word, and these are the nearest names. */
export async function search(q: string): Promise<{ results: SearchResult[]; close?: boolean }> {
  return request(`/api/search?q=${encodeURIComponent(q)}`);
}

export function openArea(body: { ref: string } | { refs: string[] } | { box: [number, number, number, number] } | { point: [number, number] }): Promise<AreaOpened> {
  return request("/api/areas", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** The park's current notices (closures, permits, fees), park-wide, for the plan screen. */
export function getRegionNotices(region: string): Promise<ParkNotices> {
  return request(`/api/regions/${encodeURIComponent(region)}/notices`);
}

/** What web pages say about an area's permits, closures, rules and fees for a month ("2026-12"). Asking starts a check when one is due. */
export function getWebNotices(region: string, month: string): Promise<WebNotices> {
  return request(`/api/regions/${encodeURIComponent(region)}/web-notices?month=${encodeURIComponent(month)}`);
}
/** "Check again": once an hour for each area (429 otherwise). */
export function refreshWebNotices(region: string, month: string): Promise<WebNotices> {
  return request(`/api/regions/${encodeURIComponent(region)}/web-notices/refresh`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ month }) });
}

/** A trip's "Before you go" re-matched against the park's current notices (saved trips, and plans made before the fetch). */
export function getRunNotices(runId: string, n: number): Promise<RunNotices> {
  return request(`/api/runs/${encodeURIComponent(runId)}/notices?candidate=${n}`);
}

export function updateCheck(runId: string, n: number): Promise<UpdateCheck> {
  return request(`/api/runs/${encodeURIComponent(runId)}/update?candidate=${n}`);
}

export function updateTrip(runId: string, n: number): Promise<UpdateAnswer> {
  return request(`/api/runs/${encodeURIComponent(runId)}/update`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ candidate: n }),
  });
}

export function areaStatus(id: string): Promise<AreaStatus> {
  return request(`/api/areas/${encodeURIComponent(id)}/status`);
}

/** With `destination` (a search result's ref), each trailhead carries its trail distance to it, nearest first. */
export async function getTrailheads(region: string, destination?: string | null): Promise<Trailhead[]> {
  const q = destination ? `?destination=${encodeURIComponent(destination)}` : "";
  return (await request<{ trailheads: Trailhead[] }>(`/api/regions/${region}/trailheads${q}`)).trailheads;
}

/** Trailheads a one-way trip from `trailhead` can finish at within `total` miles (via `destination`). */
export async function getFinishes(region: string, trailhead: string, total: string, destination?: string | null): Promise<Finish[]> {
  const q = new URLSearchParams({ trailhead, total });
  if (destination) q.set("destination", destination);
  return (await request<{ finishes: Finish[] }>(`/api/regions/${region}/finishes?${q}`)).finishes;
}

export function getTrails(region: string): Promise<TrailFeatureCollection> {
  return request(`/api/regions/${region}/trails`);
}

export function getFeatures(region: string, bbox: [number, number, number, number]): Promise<FeaturesInView> {
  return request(`/api/regions/${region}/features?bbox=${bbox.join(",")}`);
}

export function generate(region: string, req: GenerateRequest, signal?: AbortSignal): Promise<Run> {
  return request(`/api/regions/${region}/generate`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req), signal,
  });
}

export function startPlan(region: string, req: GenerateRequest, signal?: AbortSignal): Promise<{ job_id: string }> {
  return request(`/api/regions/${region}/plans`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(req), signal,
  });
}

export function getPlan(jobId: string, signal?: AbortSignal): Promise<PlanJob> {
  return request(`/api/plans/${encodeURIComponent(jobId)}`, { signal });
}

export function cancelPlan(jobId: string): Promise<{ ok: boolean }> {
  return request(`/api/plans/${encodeURIComponent(jobId)}`, { method: "DELETE" });
}

export function getRun(runId: string): Promise<Run> {
  return request(`/api/runs/${runId}`);
}

export function gpxUrl(runId: string, n: number, day?: number): string {
  return `/api/runs/${runId}/candidates/${n}.gpx${day ? `?day=${day}` : ""}`;
}

export function geojsonUrl(runId: string, n: number): string {
  return `/api/runs/${runId}/candidates/${n}.geojson`;
}

export function chat(body: { run_id: string; candidate: number; message: string; history: { role: string; text: string }[] }): Promise<ChatAnswer> {
  return request("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

/** Levels for a saved trip's route (offline/levels.ts). */
export function difficulty(body: DifficultyBody): Promise<DifficultyAnswer> {
  return request("/api/difficulty", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

// --- friends (private beta) ---

const json = (method: string, body: unknown): RequestInit =>
  ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const seg = encodeURIComponent;
type Ok = { ok: boolean };

export function getFriends(): Promise<FriendsList> { return request("/api/friends"); }
export function requestFriend(login: string): Promise<Ok> { return request("/api/friends/requests", json("POST", { login })); }
export function acceptFriend(login: string): Promise<Ok> { return request(`/api/friends/requests/${seg(login)}/accept`, json("POST", {})); }
export function declineFriend(login: string): Promise<Ok> { return request(`/api/friends/requests/${seg(login)}/decline`, json("POST", {})); }
export function cancelRequest(login: string): Promise<Ok> { return request(`/api/friends/requests/${seg(login)}`, { method: "DELETE" }); }
export function unfriend(login: string): Promise<Ok> { return request(`/api/friends/${seg(login)}`, { method: "DELETE" }); }

export function getMyTrips(): Promise<MyTrip[]> { return request("/api/trips"); }
export function putMyTrip(tripId: string, body: { name: string; visible?: boolean; visible_if_new?: boolean }): Promise<MyTrip> {
  return request(`/api/trips/${seg(tripId)}`, json("PUT", body));
}
export function setTripVisible(tripId: string, visible: boolean): Promise<Ok> { return request(`/api/trips/${seg(tripId)}`, json("PATCH", { visible })); }
export function deleteMyTrip(tripId: string): Promise<Ok> { return request(`/api/trips/${seg(tripId)}`, { method: "DELETE" }); }

export function getFriendTrips(): Promise<FriendTripItem[]> { return request("/api/friends/trips"); }
export function getFriendTrip(owner: string, tripId: string): Promise<FriendTripView> { return request(`/api/friends/trips/${seg(owner)}/${seg(tripId)}`); }
export function friendGpxUrl(owner: string, tripId: string, day?: number): string {
  return `/api/friends/trips/${seg(owner)}/${seg(tripId)}.gpx${day ? `?day=${day}` : ""}`;
}
export function copyFriendTrip(owner: string, tripId: string): Promise<{ run_id: string }> {
  return request(`/api/friends/trips/${seg(owner)}/${seg(tripId)}/copy`, json("POST", {}));
}

// --- the area feed ---
export function startFeed(region: string, req: FeedRequest, signal?: AbortSignal): Promise<FeedPage> { return request(`/api/regions/${seg(region)}/feeds`, { ...json("POST", req), signal }); }
export function getFeedPage(id: string, page: number, signal?: AbortSignal): Promise<FeedPage> { return request(`/api/feeds/${seg(id)}?page=${page}`, { signal }); }
export function openFeedTrip(id: string, tripId: string): Promise<Run> { return request(`/api/feeds/${seg(id)}/trips/${seg(tripId)}/open`, json("POST", {})); }

// --- the hike log ---
export function getHikes(signal?: AbortSignal): Promise<HikeLogAnswer> { return request("/api/hikes", { signal }); }
export function putHike(id: string, body: object): Promise<LoggedHike> { return request(`/api/hikes/${seg(id)}`, json("PUT", body)); }
export function deleteHike(id: string): Promise<unknown> { return request(`/api/hikes/${seg(id)}`, { method: "DELETE" }); }
