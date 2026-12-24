// Private beta: keeps the server's "My trips" in step with the trips saved on this phone. The phone is the record
// of what's saved here; the server's list is what friends see. A call the server misses is marked "pending" and
// tried again next time the app starts online; a trip saved before friends existed is uploaded once, as private.
import { ApiError } from "./api";
import type { SavedTrip } from "./offline/db";
import { tripName } from "./tripname";
import type { Me, MyTrip } from "./types";

export interface SyncDeps {
  put: (tripId: string, body: { name: string; visible?: boolean; visible_if_new?: boolean }) => Promise<unknown>;
  del: (tripId: string) => Promise<unknown>;
  putTrip: (rec: SavedTrip) => Promise<void>;
  listTrips: () => Promise<SavedTrip[]>;
  /** The trip as stored now (a start-up upload marks that, not the list it started from). */
  getTrip: (id: string) => Promise<SavedTrip | undefined>;
  /** Trips deleted on this phone that the server hasn't heard about yet (kept on the phone, sent at next start). */
  deletes: { list(): string[]; add(id: string): void; remove(id: string): void };
}

/** A store for `deletes` in localStorage. */
export function storedDeletes(storage: Storage, key = "backcountry.pendingDeletes"): SyncDeps["deletes"] {
  const read = (): string[] => { try { const v = JSON.parse(storage.getItem(key) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; } };
  const write = (ids: string[]) => { try { storage.setItem(key, JSON.stringify(ids)); } catch { /* storage full: tried again next delete */ } };
  return {
    list: read,
    add: (id) => { const ids = read(); if (!ids.includes(id)) write([...ids, id]); },
    remove: (id) => write(read().filter((x) => x !== id)),
  };
}

/** `migrate`: a trip saved before friends existed; private if the server doesn't have it yet, and as it was if it
 * does (another phone may already have uploaded and shared it). */
async function send(rec: SavedTrip, deps: SyncDeps, visible?: boolean, migrate = false): Promise<boolean> {
  const c = rec.run?.candidates?.[rec.index - 1], name = c?.segments ? tripName(rec.run, c) : rec.startName;
  try {
    await deps.put(rec.id, migrate ? { name, visible_if_new: false }
      : visible === undefined ? { name } : { name, visible });
    return true;
  } catch { return false; }
}

/** After a save on this phone: tell the server (new trips are visible to friends unless `visible` says otherwise). */
export async function recordSave(rec: SavedTrip, deps: SyncDeps, visible?: boolean): Promise<SavedTrip> {
  deps.deletes.remove(rec.id);  // saved again after a delete the server missed: that delete is obsolete
  const sent = await send(rec, deps, visible);
  const { serverVisible: _old, ...rest } = rec;
  // a retry must ask for the same visibility: a private trip's update is never re-sent as the default (visible)
  const out: SavedTrip = sent ? { ...rest, server: "done" }
    : { ...rest, server: "pending", ...(visible === undefined ? {} : { serverVisible: visible }) };
  await deps.putTrip(out);
  return out;
}

async function sendDelete(id: string, deps: SyncDeps): Promise<boolean> {
  try { await deps.del(id); } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) return false;  // 404: it was never there, or is already gone
  }
  deps.deletes.remove(id);
  return true;
}

/** After a delete on this phone. False when the server didn't hear it: it's remembered and sent at the next start,
 * so a deleted trip can't stay shared with friends. */
export async function recordDelete(id: string, deps: SyncDeps): Promise<boolean> {
  deps.deletes.add(id);  // before asking: the app may be closed before the answer
  return sendDelete(id, deps);
}

/** A reviewed update saved the trip under a new plan: the new one replaces the old in My trips. */
export async function recordReplace(oldId: string, rec: SavedTrip, deps: SyncDeps, visible: boolean): Promise<SavedTrip> {
  const out = await recordSave(rec, deps, visible);
  if (oldId !== rec.id) await recordDelete(oldId, deps);
  return out;
}

/** On start, online: retry pending trips, and upload trips saved before friends existed as private. Returns how
 * many the server took. A trip the server refuses stays as it was (it's tried again next start). */
export async function syncOnStart(deps: SyncDeps): Promise<number> {
  for (const id of deps.deletes.list()) await sendDelete(id, deps);
  let sent = 0;
  for (const rec of await deps.listTrips()) {
    if (rec.server === "done") continue;
    if (await send(rec, deps, rec.serverVisible, rec.server === undefined)) {
      const now = await deps.getTrip(rec.id);  // changed or deleted while the upload was in flight?
      if (!now) { await recordDelete(rec.id, deps); continue; }  // deleted: it mustn't stay shared, or come back here
      const { serverVisible: _v, ...rest } = now;
      await deps.putTrip({ ...rest, server: "done" });
      sent++;
    }
  }
  return sent;
}

/** Whether friends see a trip after a reviewed update replaces it: as before, and private when that isn't known
 * (the server's list hadn't loaded), so a private trip is never shared by an update. */
export function visibleAfterUpdate(myTrips: MyTrip[] | null, oldId: string): boolean {
  return myTrips?.find((t) => t.trip_id === oldId)?.visible ?? false;
}

/** Once the server answers (at start, or later after an offline start): who is signed in, and in beta mode the
 * start-up sync. `after` gets how many trips were sent (the caller refreshes its lists). */
export async function initBeta(deps: { getMe: () => Promise<Me>; setMe: (me: Me) => void; sync: SyncDeps;
  after: (sent: number) => Promise<void> }): Promise<void> {
  const me = await deps.getMe();
  deps.setMe(me);
  if (!me.beta) return;
  await deps.after(await syncOnStart(deps.sync));
}
