// Finished hikes go to the server's hike log, so clearing the browser's data can't lose them. The phone's copy comes
// first: what the server doesn't hear is sent again later, under the same id, so nothing is counted twice.
import { ApiError } from "./api";
import type { SyncDeps } from "./friends";
import type { HikeStore } from "./hike";

export interface HikeSync {
  hikes: HikeStore;
  put(id: string, body: object): Promise<unknown>;
  del(id: string): Promise<unknown>;
  /** Hikes removed here that the server hasn't heard about yet. */
  deletes: SyncDeps["deletes"];
}

async function sendDelete(id: string, d: HikeSync): Promise<void> {
  try { await d.del(id); } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) { d.deletes.add(id); return; }  // 404: it isn't there, which is the point
  }
  d.deletes.remove(id);
}

/** Sends what the server doesn't have yet, oldest first, then removals it missed. Returns how many it took. */
export async function syncHikes(d: HikeSync): Promise<number> {
  let sent = 0;
  for (const r of d.hikes.records().filter((x) => x.sent === false).reverse()) {
    try {
      await d.put(r.hike_id, r.body);
      if (d.hikes.records().some((x) => x.hike_id === r.hike_id)) { d.hikes.update({ ...r, sent: true }); sent++; }
      else await sendDelete(r.hike_id, d);  // removed while it was on its way
    } catch (e) {
      // it will never take this one: the trip is gone there, or isn't this person's
      if (e instanceof ApiError && (e.status === 400 || e.status === 404)) d.hikes.update({ ...r, sent: "refused" });
    }
  }
  for (const id of d.deletes.list()) await sendDelete(id, d);
  return sent;
}

/** Removes a hike here and on the server. Also one marked as not sent: it may have arrived and the answer got lost. */
export async function removeHike(id: string, d: HikeSync): Promise<void> {
  d.hikes.remove(id);
  await sendDelete(id, d);
}
