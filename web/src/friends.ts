// Private beta: keeps the server's "My trips" in step with the trips saved on this phone. The phone is the record
// of what's saved here; the server's list is what friends see. A call the server misses is marked "pending" and
// tried again next time the app starts online; a trip saved before friends existed is uploaded once, as private.
import type { SavedTrip } from "./offline/db";

export interface SyncDeps {
  put: (tripId: string, body: { name: string; visible?: boolean }) => Promise<unknown>;
  del: (tripId: string) => Promise<unknown>;
  putTrip: (rec: SavedTrip) => Promise<void>;
  listTrips: () => Promise<SavedTrip[]>;
}

async function send(rec: SavedTrip, deps: SyncDeps, visible?: boolean): Promise<boolean> {
  try {
    await deps.put(rec.id, visible === undefined ? { name: rec.startName } : { name: rec.startName, visible });
    return true;
  } catch { return false; }
}

/** After a save on this phone: tell the server (new trips are visible to friends unless `visible` says otherwise). */
export async function recordSave(rec: SavedTrip, deps: SyncDeps, visible?: boolean): Promise<SavedTrip> {
  const out: SavedTrip = { ...rec, server: (await send(rec, deps, visible)) ? "done" : "pending" };
  await deps.putTrip(out);
  return out;
}

/** After a delete on this phone. False when the server didn't hear it (the caller says so). */
export async function recordDelete(id: string, deps: SyncDeps): Promise<boolean> {
  try { await deps.del(id); return true; } catch { return false; }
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
  let sent = 0;
  for (const rec of await deps.listTrips()) {
    if (rec.server === "done") continue;
    if (await send(rec, deps, rec.server === undefined ? false : undefined)) {
      await deps.putTrip({ ...rec, server: "done" });
      sent++;
    }
  }
  return sent;
}
