// Finished hikes go to the server's hike log, so clearing the browser's data can't lose them. The phone's copy comes
// first: what the server doesn't hear is sent again later, under the same id, so nothing is counted twice. The log is
// personal, so a hike is sent and removed only while the person who recorded it is signed in.
import { ApiError } from "./api";
import type { SyncDeps } from "./friends";
import type { HikeRecord, HikeStore } from "./hike";
import type { LoggedHike } from "./types";

export interface HikeSync {
  hikes: HikeStore;
  put(id: string, body: object): Promise<LoggedHike>;
  del(id: string): Promise<unknown>;
  /** Who is signed in: null with beta mode off, undefined while the server hasn't said. */
  login(): string | null | undefined;
  /** Someone's hikes removed here that the server hasn't heard about yet. */
  deletes(login: string | null): SyncDeps["deletes"];
  /** The server took a hike, and has it like this. */
  took?(h: LoggedHike, login: string | null): void;
  /** The server has removed a hike: a list it read before that may still be on its way. */
  changed?(): void;
}

/** Who was signed in last, for marking what's recorded with no signal: null is beta mode off, undefined is nobody known yet. */
export function lastLogin(storage: Storage) {
  const KEY = "backcountry.login", SHARED = "backcountry.shared";
  return {
    get(): string | null | undefined { try { const v = storage.getItem(KEY); return v === null ? undefined : v || null; } catch { return undefined; } },
    set(login: string | null): void {
      try {
        if (![null, login ?? ""].includes(storage.getItem(KEY))) storage.setItem(SHARED, "1");
        storage.setItem(KEY, login ?? "");
      } catch { /* storage may be unavailable */ }
    },
    /** More than one person has signed in on this phone. */
    shared(): boolean { try { return storage.getItem(SHARED) !== null; } catch { return false; } },
  };
}

/** Hikes being uploaded now. A removal waits for the upload to end: overtaking it, it would find nothing to remove. */
const uploading = new Set<string>();

async function sendDelete(id: string, d: HikeSync, login: string | null): Promise<void> {
  const later = d.deletes(login);
  later.add(id);  // before asking: the app may be closed before the answer
  if (d.login() !== login || uploading.has(id)) return;
  try { await d.del(id); } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) return;  // 404: it isn't there, which is the point
  }
  d.changed?.();  // before it's forgotten here: from then on nothing else keeps it out of such a list
  later.remove(id);
}

const same = (a: HikeRecord, b: HikeRecord) => JSON.stringify(a.body) === JSON.stringify(b.body);

/** Sends what the server doesn't have yet, oldest first, then removals it missed. Returns how many it took. */
export async function syncHikes(d: HikeSync): Promise<number> {
  const login = d.login();
  if (login === undefined) return 0;
  let sent = 0;
  // recorded before anyone was known here: the first person to sign in is taken to be who recorded it, for good
  for (const r of d.hikes.records().filter((x) => x.by === undefined)) d.hikes.update({ ...r, by: login });
  for (const r of d.hikes.records().filter((x) => x.sent === false && x.by === login).reverse()) {
    if (d.login() !== login) return sent;
    const now = () => d.hikes.records().find((x) => x.hike_id === r.hike_id);  // as it is after the answer: its trip may have a new id
    try {
      uploading.add(r.hike_id);
      let answer: LoggedHike;
      try { answer = await d.put(r.hike_id, r.body); } finally { uploading.delete(r.hike_id); }
      const kept = now();
      if (kept) {
        if (same(kept, r)) d.hikes.update({ ...kept, sent: true, sentAt: new Date().toISOString() });  // else it was changed meanwhile, and that is sent next
        sent++; d.took?.(answer, login);
      }
      else await sendDelete(r.hike_id, d, login);  // removed while it was on its way
    } catch (e) {
      // it will never take this one: the trip is gone there, or something about the hike won't do
      const kept = now();
      if (!kept) d.deletes(login).add(r.hike_id);  // removed meanwhile, and it may have arrived with the answer lost
      if (kept && same(kept, r) && e instanceof ApiError && (e.status === 400 || e.status === 404)) d.hikes.update({ ...kept, sent: "refused", ...(e.status === 400 ? { why: e.message } : {}) });
    }
  }
  for (const id of d.deletes(login).list()) await sendDelete(id, d, login);
  return sent;
}

/** Removes a hike here and on the server. Also one marked as not sent: it may have arrived and the answer got lost.
 * `whose`: for one recorded on another device, whose it is, as far as this phone knows. */
export async function removeHike(id: string, d: HikeSync, whose: string | null | undefined = d.login()): Promise<void> {
  const by = d.hikes.records().find((x) => x.hike_id === id)?.by;
  d.hikes.remove(id);
  await sendDelete(id, d, by === undefined ? whose ?? null : by);
}
