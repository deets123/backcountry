// The last copy of the hike log, for reading Stats with no signal: one for each person who has signed in on this phone. It
// has its own database, so nothing here can touch the saved trips; and localStorage, which holds the hike under way, is
// too small for years of hikes (2.2 kB each).
import type { HikeLog } from "../hikelog";

const DB = "backcountry-log", STORE = "logs", VERSION = 1;

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, VERSION);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode), req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error ?? req.error ?? new Error("The phone's storage refused the hike log."));
    });
  } finally { db.close(); }
}

const key = (login: string | null) => login ?? "";  // null: beta mode off, one person

const isHike = (h: unknown): boolean => {
  const x = h as HikeLog["hikes"][number] | null;
  return !!x && typeof x.hike_id === "string" && typeof x.started_on === "string" && typeof x.finished_on === "string" && Number.isFinite(x.length_m)
    && Array.isArray(x.days) && x.days.every((d) => Number.isFinite(d?.length_m) && Array.isArray(d.profile)) && typeof x.trip?.run_id === "string";
};

/** Someone's last copy, or null when there is none that can be read. */
export async function readLog(login: string | null): Promise<HikeLog | null> {
  const log = await run<HikeLog | undefined>("readonly", (s) => s.get(key(login)));
  return log && log.login === login && typeof log.at === "string" && Array.isArray(log.hikes) && log.hikes.every(isHike) ? log : null;
}

export async function keepLog(log: HikeLog): Promise<void> { await run("readwrite", (s) => s.put(log, key(log.login))); }
