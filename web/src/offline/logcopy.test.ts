import "fake-indexeddb/auto";
import { IDBFactory } from "fake-indexeddb";
import { beforeEach, describe, expect, it } from "vitest";
import fixture from "../fixtures/hikelog.json";
import type { LoggedHike } from "../types";
import { listTrips } from "./db";
import { keepLog, readLog } from "./logcopy";

const hikes = fixture.list.hikes as unknown as LoggedHike[];
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });
async function putRaw(key: string, value: unknown) {
  await keepLog({ login: "x", hikes: [], at: "" });  // makes the database
  const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open("backcountry-log"); q.onsuccess = () => r(q.result); });
  await new Promise<void>((r) => { const t = db.transaction("logs", "readwrite"); t.objectStore("logs").put(value, key); t.oncomplete = () => r(); }); db.close();
}

describe("the last copy of the hike log", () => {
  it("is kept for each person, and nobody reads another's", async () => {
    const mine = { login: "me@x.com", hikes, at: "2026-12-24T10:00:00Z" }; await keepLog(mine); await keepLog({ login: null, hikes: [], at: "2026-12-01T10:00:00Z" });
    expect(await readLog("me@x.com")).toEqual(mine); expect(await readLog("kim@x.com")).toBeNull(); expect((await readLog(null))!.hikes).toEqual([]);
    await keepLog({ ...mine, hikes: hikes.slice(1) }); expect((await readLog("me@x.com"))!.hikes).toHaveLength(5);
  });
  it.each([["words", "hello"], ["no list", { login: "me@x.com", at: "x" }], ["someone else's", { login: "kim@x.com", hikes, at: "x" }], ["a hike cut short", { login: "me@x.com", hikes: [{ hike_id: "a" }], at: "x" }]])("ignores a damaged one: %s", async (_, value) => {
    await putRaw("me@x.com", value); expect(await readLog("me@x.com")).toBeNull();
  });
  it("is apart from the saved trips", async () => { await keepLog({ login: null, hikes, at: "x" }); expect(await listTrips()).toEqual([]); });
});
