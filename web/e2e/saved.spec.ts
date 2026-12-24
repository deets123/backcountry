import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.route(/basemap\.nationalmap\.gov/, (route) => route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }));
});

async function saveOne(page: Page) {
  await page.goto("/");
  const options = page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
  await expect(options).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options.first().getAttribute("value"))!);
  await page.fill('input[name="total"]', "2.4-5.1"); await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4"); await page.fill('input[name="maxGainDay"]', "");
  await page.click("#generate"); await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await page.click("#open-trip"); await page.click("#save-offline"); await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await page.goto("/#/saved"); await expect(page.locator(".saved-trip")).toBeVisible();
}
const log = async (page: Page) => (await (await page.request.get("/api/hikes")).json()).hikes as { hike_id: string; run?: string; trip: { run_id: string }; started_on: string }[];
const savedRun = (page: Page) => page.locator("[data-open]").getAttribute("data-open").then((id) => id!.replace(/-\d+$/, ""));

test("offline, a saved trip's card draws its map from the phone alone", async ({ page, context }) => {
  await saveOne(page);
  await context.unrouteAll({ behavior: "ignoreErrors" }); await context.setOffline(true); await page.reload();
  await expect(page.locator(".saved-trip svg.card-map image").first()).toBeAttached();
  const hrefs = await page.locator(".saved-trip svg.card-map image").evaluateAll((els) => els.map((e) => e.getAttribute("href")!));
  expect(hrefs.length).toBeGreaterThan(0);
  const loaded = await page.evaluate((urls) => Promise.all(urls.map((u) => new Promise<boolean>((r) => { const i = new Image(); i.onload = () => r(true); i.onerror = () => r(false); i.src = u; }))), hrefs);
  expect(loaded.every(Boolean)).toBe(true);
});

test("I hiked this with no signal is kept, filtered, sent once when back online, and removed everywhere", async ({ page, context }) => {
  page.on("dialog", (d) => d.accept());
  await saveOne(page); const run = await savedRun(page), mine = async () => (await log(page)).filter((h) => h.trip.run_id === run);
  await page.route("**/api/hikes/**", (route) => route.abort());
  await page.click('[data-hiked]:not([data-hiked=""])'); await page.fill('#hiked-form [name="started"]', "2026-10-09"); await expect(page.locator('#hiked-form [name="finished"]')).toHaveValue("2026-10-10");
  await page.click("#hiked-save"); await expect(page.locator(".saved-trip")).toContainText("Hiked Oct 9 to Oct 10, 2026"); await expect(page.locator(".saved-trip")).toContainText("Not sent yet.");
  await page.click('[data-filter="to-hike"]'); await expect(page.locator(".saved-trip")).toHaveCount(0); await page.click('[data-filter="hiked"]'); await expect(page.locator(".saved-trip")).toHaveCount(1);
  expect(await mine()).toHaveLength(0);
  await page.unroute("**/api/hikes/**"); await context.setOffline(true); await context.setOffline(false);
  await expect(page.locator(".saved-trip")).not.toContainText("Not sent yet."); expect(await mine()).toHaveLength(1); expect((await mine())[0]!.started_on).toBe("2026-10-09");
  await page.reload(); await page.waitForTimeout(800); expect(await mine()).toHaveLength(1);
  await page.click("[data-open]"); await page.click("[data-unhike]"); await expect(page.locator(".hiked")).toHaveCount(0); await expect.poll(async () => (await mine()).length).toBe(0);
});

test("a hike that starts in the future is refused, and the form stays", async ({ page }) => {
  await saveOne(page); await page.click('[data-hiked]:not([data-hiked=""])');
  await page.fill('#hiked-form [name="started"]', "2036-10-09"); await page.click("#hiked-save");
  await expect(page.locator("#status")).toContainText("The start can't be in the future."); await expect(page.locator('#hiked-form [name="started"]')).toHaveValue("2036-10-09");
});

test("tapping a card opens it, its options don't, and it fits 320 px", async ({ page }) => {
  await saveOne(page); await page.setViewportSize({ width: 320, height: 640 });
  await page.click("[data-more]"); await expect(page.locator("[data-delete]")).toBeVisible(); await expect(page).toHaveURL(/saved$/);
  await page.click('[data-hiked]:not([data-hiked=""])'); await expect(page.locator("#hiked-form")).toBeVisible();
  expect(await page.evaluate(() => { const p = document.querySelector("#panel")!; return document.documentElement.scrollWidth <= innerWidth && p.scrollWidth <= p.clientWidth; })).toBe(true);
  for (const el of await page.locator("#panel button:visible:not(.card-open), #panel input:visible").all()) { const b = await el.boundingBox(); if (b) expect(b.height, await el.evaluate((e) => e.outerHTML.slice(0, 90))).toBeGreaterThanOrEqual(43.5); }
  const map = (await page.locator(".saved-trip .card-map").boundingBox())!; await page.mouse.click(map.x + 40, map.y + 40); await expect(page.locator(".facts")).toBeVisible();
});

test("I hiked this on another trip starts with its own dates, and says when it's added", async ({ page }) => {
  await saveOne(page);
  await page.goto("/#/results").catch(() => {}); await page.evaluate(async () => {  // a second saved trip: a copy under another id
    const db = await new Promise<IDBDatabase>((r) => { const q = indexedDB.open("backcountry"); q.onsuccess = () => r(q.result); });
    await new Promise<void>((r) => { const tx = db.transaction("trips", "readwrite"), st = tx.objectStore("trips"), g = st.getAll(); g.onsuccess = () => { const c = structuredClone(g.result[0]); c.id = "copy-1"; c.run.run_id = "copy"; st.put(c); }; tx.oncomplete = () => r(); });
  });
  await page.goto("/#/saved"); await page.reload(); await expect(page.locator(".saved-trip")).toHaveCount(2);
  const buttons = page.locator('[data-hiked]:not([data-hiked=""])');
  await buttons.nth(0).click(); await page.fill('#hiked-form [name="started"]', "2026-10-09"); await page.fill('#hiked-form [name="finished"]', "2026-10-12");
  await page.evaluate(() => (window as unknown as { backcountry: { store: { get(): { saved: object[] }; set(p: object): void } } }).backcountry.store.set({ saved: [...(window as unknown as { backcountry: { store: { get(): { saved: object[] } } } }).backcountry.store.get().saved] }));
  await expect(page.locator('#hiked-form [name="finished"]')).toHaveValue("2026-10-12"); await page.fill('#hiked-form [name="started"]', "2026-10-08"); await expect(page.locator('#hiked-form [name="finished"]')).toHaveValue("2026-10-12");  // set by hand
  await buttons.nth(1).click(); await expect(page.locator('#hiked-form [name="started"]')).not.toHaveValue("2026-10-08"); await expect(page.locator('#hiked-form [name="finished"]')).not.toHaveValue("2026-10-12");
  await page.click('#hiked-form [data-hiked=""]'); await page.click('[data-filter="to-hike"]'); await buttons.nth(0).click(); await page.click("#hiked-save");
  await expect(page.locator(".saved-trip")).toHaveCount(1); await expect(page.locator("#status")).toContainText(/Added: hiked /);
});

// A search held back until `answer` is called, with the "I hiked this" form open on Saved meanwhile.
async function hikedFormDuringSearch(page: Page, withFirstTrips: boolean, end: object | null) {
  await saveOne(page);
  let answered = false, polls = 0;
  await page.route(/\/api\/plans\/[0-9a-f]+$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const real = await route.fetch(), job = await real.json();
    if (answered) return end ? route.fulfill({ json: { ...job, ...end } }) : route.fulfill({ response: real });
    polls++;
    await route.fulfill({ json: { ...job, status: "searching", run: withFirstTrips && job.run ? { ...job.run, partial: true } : null } });
  });
  await page.click('[data-tab="explore"]'); await expect(page.locator("#generate")).toBeEnabled(); await page.click("#generate");
  if (withFirstTrips) await expect(page.locator("#panel")).toContainText("Still looking for better trips", { timeout: 20_000 }); else await expect.poll(() => polls).toBeGreaterThan(0);
  await page.click('[data-tab="saved"]'); await page.click('[data-hiked]:not([data-hiked=""])'); await page.fill('#hiked-form [name="started"]', "2026-10-09");
  return () => { answered = true; };
}
const busy = (page: Page) => page.evaluate(() => (window as unknown as { backcountry: { store: { get(): { busy: boolean } } } }).backcountry.store.get().busy);

for (const first of [false, true]) test(`a search that finishes ${first ? "after its first trips showed" : "in the background"} leaves Saved and its form alone`, async ({ page }) => {
  const answer = await hikedFormDuringSearch(page, first, null); answer();
  await expect.poll(() => busy(page), { timeout: 20_000 }).toBe(false);
  await expect(page).toHaveURL(/#\/saved$/); await expect(page.locator('#hiked-form [name="started"]')).toHaveValue("2026-10-09"); await expect(page.locator("#status")).toContainText("Your search is done");
  await page.click('[data-tab="explore"]'); await expect(page.locator("#status")).toContainText("Your search is done: see the last results.");
  await page.click("#back-to-compare"); await expect(page.locator(".card")).toHaveCount(3); await expect(page.locator("#panel")).not.toContainText("Still looking");
});

test("a search that fails after its first trips showed leaves Saved and its form alone", async ({ page }) => {
  const answer = await hikedFormDuringSearch(page, true, { status: "failed", run: null, message: "It broke." }); answer();
  await expect.poll(() => busy(page), { timeout: 20_000 }).toBe(false);
  await expect(page).toHaveURL(/#\/saved$/); await expect(page.locator('#hiked-form [name="started"]')).toHaveValue("2026-10-09");
  await page.click('[data-tab="explore"]'); await expect(page.locator("#status")).toContainText("It broke.");
});
