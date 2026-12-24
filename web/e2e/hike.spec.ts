import { expect, test, type BrowserContext, type Page } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.route(/basemap\.nationalmap\.gov/, (route) => route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }));
});

interface App {
  store: { get(): { run: { candidates: { length_m: number; geometry: { coordinates: [number, number][] }; plan: { camps: { dist_m: number }[] } }[] }; selected: number; campsM: number[] | null; hike: { progress: object } | null } };
  map: { project(lon: number, lat: number): [number, number] };
}
type Win = { backcountry: App };

async function openTrip(page: Page) {
  await page.goto("/");
  const options = page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
  await expect(options).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options.first().getAttribute("value"))!);
  await page.fill('input[name="total"]', "2.4-5.1"); await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4"); await page.fill('input[name="maxGainDay"]', "");
  await page.click("#generate");
  await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await page.click("#open-trip"); await expect(page.locator("#start-hike")).toBeVisible();
}
/** A point of the open trip, `share` of the way along it. */
const pointAt = (page: Page, share: number) => page.evaluate((f) => {
  const s = (window as unknown as Win).backcountry.store.get(), co = s.run.candidates[s.selected - 1]!.geometry.coordinates;
  const k = Math.cos((co[0]![1] * Math.PI) / 180), d = co.map((p, i) => (i ? Math.hypot((p[0] - co[i - 1]![0]) * k, p[1] - co[i - 1]![1]) : 0));
  let left = f * d.reduce((a, b) => a + b, 0), i = 1;
  while (i < co.length - 1 && left > d[i]!) left -= d[i++]!;
  const t = left / d[i]!;
  return [co[i - 1]![0] + t * (co[i]![0] - co[i - 1]![0]), co[i - 1]![1] + t * (co[i]![1] - co[i - 1]![1])] as [number, number];
}, share);
async function standAt(page: Page, context: BrowserContext, share: number) {
  const [longitude, latitude] = await pointAt(page, share);
  await context.setGeolocation({ longitude, latitude, accuracy: 10 });
  return [longitude, latitude] as [number, number];
}
async function start(page: Page, context: BrowserContext, share = 0.1) {
  await context.grantPermissions(["geolocation"]);
  await openTrip(page);
  const p = await standAt(page, context, share);
  await page.click("#start-hike");
  await expect(page.locator("#hike-now .go")).toContainText(/mi to Camp 1/, { timeout: 60_000 });
  return p;
}
const onScreen = (page: Page, p: [number, number]) => page.evaluate(([lon, lat]) => (window as unknown as Win).backcountry.map.project(lon, lat), p);

test("Start hike saves the trip, follows me along it, and knows the day", async ({ page, context }) => {
  await start(page, context);
  await expect(page).toHaveURL(/#\/hike$/); await expect(page.locator("#hike-day")).toHaveText("Day 1 of 2");
  const day2 = await standAt(page, context, 0.8);
  await expect(page.locator("#hike-day")).toHaveText("Day 2 of 2"); await expect(page.locator("#hike-now .go")).toContainText("mi back to the start");
  const card = async () => (await page.locator("#sheet").boundingBox())!.y;
  await expect.poll(async () => { const [x, y] = await onScreen(page, day2); return Math.abs(x - 195) < 40 && y > 60 && y < await card(); }).toBe(true);
  // off the route: a distance to it, and no day
  await context.setGeolocation({ longitude: day2[0] + 0.05, latitude: day2[1], accuracy: 10 });
  await expect(page.locator("#hike-now")).toContainText("Off the route"); await expect(page.locator("#hike-day")).toHaveText("2 days");
  await page.click("#hike-back"); await expect(page.locator("#start-hike")).toHaveText("Back to your hike");
  // the trip page's map shows the whole trip again
  const ends = [await pointAt(page, 0.02), await pointAt(page, 0.5)];
  await expect.poll(async () => { for (const e of ends) { const [x, y] = await onScreen(page, e); if (x < 0 || x > 390 || y < 0 || y > await card()) return false; } return true; }).toBe(true);
});

test("closing the app with no signal comes back to the hike at once", async ({ page, context }) => {
  await start(page, context);
  await standAt(page, context, 0.8); await expect(page.locator("#hike-day")).toHaveText("Day 2 of 2");
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await context.setOffline(true);
  await page.close();
  const again = await context.newPage(); await again.goto("/");
  await expect(again.locator("#hike-day")).toHaveText("Day 2 of 2"); await expect(again).toHaveURL(/#\/hike$/);
  await again.click("#hike-back"); await expect(again.locator(".facts")).toBeVisible();  // and there is a way out
  await again.click("#back-compare"); await expect(again.locator(".saved-trip")).toContainText("Hiking now");
  await again.click("#resume-hike"); await expect(again.locator("#hike-day")).toHaveText("Day 2 of 2");
});

test("a server that never answers doesn't hold up the hike", async ({ page, context }) => {
  await start(page, context);
  await page.route("**/api/regions", () => {});
  await page.goto("about:blank"); await page.goto("/");
  await expect(page.locator("#hike-day")).toHaveText("Day 1 of 2", { timeout: 3000 });
});

test("moving the map stops following; Recenter follows again", async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const p = await start(page, context);
  await expect(page.locator("#recenter")).toBeHidden();
  await page.mouse.move(200, 200); await page.mouse.down(); await page.mouse.move(90, 120, { steps: 5 }); await page.waitForTimeout(120); await page.mouse.up();
  await expect(page.locator("#recenter")).toBeVisible();
  const mine = await onScreen(page, p);
  const next = await standAt(page, context, 0.13); await page.waitForTimeout(400);
  expect(Math.abs((await onScreen(page, p))[0] - mine[0])).toBeLessThan(2);
  await page.click("#recenter"); await expect(page.locator("#recenter")).toBeHidden();
  await expect.poll(async () => Math.abs((await onScreen(page, next))[0] - 195)).toBeLessThan(3);
});

test("Camp here tonight moves the camp, and it stays moved", async ({ page, context }) => {
  await start(page, context, 0.3);
  await expect(page.locator("#camp-tonight")).toHaveText("Camp here tonight (Camp 1)");
  await page.click("#camp-tonight"); await expect(page.locator("#status")).toContainText(/Camp 1 is now at mile \d/);
  await expect(page.locator("#hike-now")).toContainText("At Camp 1");
  await page.reload(); await expect(page.locator("#hike-now")).toContainText("At Camp 1");
});

test("location refused says how to fix it, and the hike can still be ended", async ({ page, context }) => {
  await openTrip(page); await context.clearPermissions();
  await page.evaluate(() => { navigator.geolocation.watchPosition = (_ok, fail) => { setTimeout(() => fail?.({ code: 1, message: "denied" } as GeolocationPositionError), 10); return 1; }; });
  await page.click("#start-hike");
  await expect(page.locator("#hike-now")).toContainText("Turn it on in your phone's settings", { timeout: 60_000 });
  await page.click("#end-hike"); await page.click("#end-finished");
  await expect(page.locator("#status")).toContainText("Recorded on this phone.");
});

test("stopping early records how far, and the record can be removed", async ({ page, context }) => {
  page.on("dialog", (d) => d.accept());
  await start(page, context, 0.4);
  await page.click("#end-hike"); await expect(page.locator("[name=walked]")).toHaveValue("");  // one position isn't enough to say
  await page.click("#end-cancel"); await standAt(page, context, 0.42); await expect.poll(() => page.evaluate(() => (JSON.parse(localStorage.getItem("backcountry.hike")!) as { progress: { furthestM: number } }).progress.furthestM)).toBeGreaterThan(0);
  await page.click("#end-hike"); await expect(page.locator("[name=walked]")).toHaveValue(/^[1-9]/);
  await page.fill("[name=finished]", "2020-01-01"); await page.click("#end-early");
  await expect(page.locator("#status")).toContainText("The finish can't be before the start.");
  await expect(page.locator("[name=finished]")).toHaveValue("2020-01-01");  // the redraw keeps what was typed
  await page.fill("[name=finished]", await page.inputValue("[name=started]")); await page.fill("[name=walked]", "1.2"); await page.click("#end-early");
  await expect(page.locator(".hiked")).toContainText("1.2 miles of it");
  // the server's hike log takes the record exactly as it's kept
  const [rec] = await page.evaluate(() => JSON.parse(localStorage.getItem("backcountry.hikes")!) as { hike_id: string; body: object }[]);
  const answer = await page.request.put(`/api/hikes/${rec!.hike_id}`, { data: rec!.body });
  expect(await answer.json()).toMatchObject({ hike_id: rec!.hike_id, complete: false }); expect(answer.status()).toBe(200); await expect(page.locator("#resume-hike")).toHaveCount(0);
  await page.goBack(); await expect(page.locator("#hike-day")).toHaveCount(0);  // no way back into a hike that's over
  await page.goto("/#/saved"); await page.click("[data-open]"); await page.click("[data-unhike]"); await expect(page.locator(".hiked")).toHaveCount(0);
});

for (const [width, height] of [[320, 640], [844, 340]] as const) {
  test(`the hike page fits ${width}x${height}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await start(page, context, 0.3);
    const check = async (where: string) => expect(await page.evaluate(() => {
      const out: string[] = [], panel = document.querySelector("#panel")!, sheet = document.querySelector("#sheet")!.getBoundingClientRect();
      if (document.documentElement.scrollWidth > innerWidth || panel.scrollWidth > panel.clientWidth) out.push("scrolls sideways");
      if (sheet.top < 120) out.push(`only ${sheet.top} px of map`);
      for (const el of document.querySelectorAll<HTMLElement>("#panel button, #panel input:not([type=checkbox])")) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height < 43.5) out.push(`${el.id || el.textContent}: ${Math.round(r.height)} px`);
      }
      return out;
    }), where).toEqual([]);
    await check("walking"); await page.click("#end-hike"); await check("ending");
    await page.click("#end-cancel"); await page.locator("#keep-awake").check(); await expect(page.locator("#keep-awake")).toBeChecked();
  });
}

// --- what the review of this page found ---
const stored = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem("backcountry.hike") ?? "null") as { tripId: string } | null);

test("the phone failing to read the trip never loses the hike", async ({ page, context }) => {
  await start(page, context);
  await page.addInitScript(() => {
    const real = IDBObjectStore.prototype.get, w = window as unknown as { failReads: number }; w.failReads = Number(sessionStorage.getItem("fail") ?? 0);
    IDBObjectStore.prototype.get = function (k) { if (w.failReads-- > 0) throw new DOMException("lost", "UnknownError"); return real.call(this, k); };
  });
  await page.evaluate(() => sessionStorage.setItem("fail", "1")); await page.reload();
  await expect(page.locator("#hike-day")).toHaveText("Day 1 of 2");  // tried again by itself
  await page.evaluate(() => sessionStorage.setItem("fail", "50")); await page.reload();
  await expect(page).toHaveURL(/#\/explore$/);  // it has stopped trying: before that it would open by itself
  await expect(page.locator("#panel")).toContainText("Your hike is kept"); expect(await stored(page)).not.toBeNull();
  await page.evaluate(() => { (window as unknown as { failReads: number }).failReads = 0; });
  await page.click("#resume-hike"); await expect(page.locator("#hike-day")).toHaveText("Day 1 of 2");
});

test("a camp moved while park notices load stays moved", async ({ page, context }) => {
  await start(page, context, 0.3);
  let release = () => {}; const held = new Promise<void>((r) => { release = r; }); let asked = 0;
  await page.route(/\/api\/runs\/[^/]+\/notices/, async (route) => { asked++; await held; await route.fulfill({ json: { pending: false, notices: [] } }); });
  await page.reload(); await expect.poll(() => asked).toBeGreaterThan(0);
  await expect(page.locator("#camp-tonight")).toBeEnabled(); await page.click("#camp-tonight"); await expect(page.locator("#status")).toContainText("Camp 1 is now at mile");
  release(); await page.waitForTimeout(500); await page.reload();
  await expect(page.locator("#hike-now")).toContainText("At Camp 1");
});

test("coming back after hours says how old the position is at once, and sets no camp from it", async ({ page, context }) => {
  await page.clock.install();
  await start(page, context, 0.3);
  await page.evaluate(() => { navigator.geolocation.watchPosition = () => 1; });  // no new fix yet
  await page.clock.setSystemTime(Date.now() + 5 * 3600_000);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.locator("#hike-fix")).toContainText(/Last position (29|30)\d minutes ago/); await expect(page.locator("#camp-tonight")).toBeDisabled();
});

test("a search that finishes in the background leaves the hike page alone, and its results are kept", async ({ page, context }) => {
  await start(page, context);
  await page.click("#hike-back"); await page.click("#back-compare");
  let release = () => {}; const held = new Promise<void>((r) => { release = r; });
  await page.route(/\/api\/plans\/[0-9a-f]+$/, async (route) => { await held; await route.continue().catch(() => {}); });
  await page.goto("/#/explore"); await expect(page.locator("#generate")).toBeEnabled();
  await page.click("#generate"); await page.click("#resume-hike"); await expect(page.locator("#hike-day")).toHaveText("Day 1 of 2");
  release(); await page.waitForTimeout(3000);
  await expect(page).toHaveURL(/#\/hike$/); await expect(page.locator("#hike-day")).toHaveText("Day 1 of 2");
});

test("a slow server doesn't pull someone back to a page they left", async ({ page, context }) => {
  await start(page, context);
  await page.route("**/api/regions", async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue(); });
  await page.reload(); await expect(page.locator("#hike-day")).toHaveText("Day 1 of 2");
  await page.click("#hike-back"); await page.click("#back-compare"); await page.click('[data-tab="saved"]').catch(() => {});
  await page.waitForTimeout(3500);
  await expect(page).toHaveURL(/#\/saved$/); await expect(page.locator(".saved-trip")).toBeVisible();
  await page.click('[data-tab="explore"]'); await expect(page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option")).not.toHaveCount(0);
});

test("a hike ended in one tab is over in the other", async ({ page, context }) => {
  await start(page, context);
  const other = await context.newPage(); await other.goto("/"); await expect(other.locator("#hike-day")).toHaveText("Day 1 of 2");
  await other.click("#end-hike"); await other.click("#end-finished"); await expect(other.locator(".hiked")).toBeVisible();
  await expect(page.locator("#hike-day")).toHaveCount(0); await standAt(page, context, 0.8); await page.waitForTimeout(300);
  expect(await stored(page)).toBeNull();
});

test("no hike starts on a trip that's being replaced by newer data", async ({ page, context }) => {
  await openTrip(page); await page.click("#save-offline"); await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
  await context.route(/basemap\.nationalmap\.gov/, () => {});  // the update's first tile never arrives
  await page.evaluate(() => {
    const { store } = (window as unknown as { backcountry: { store: { get(): { savedId: string; run: object }; set(p: object): void } } }).backcountry, s = store.get();
    store.set({ tripUpdate: { id: s.savedId, phase: "review", latest: "2026-12-01", run: { ...s.run, run_id: "newer" }, changes: ["No changes to this trip."] } });
  });
  await expect(page.locator("#start-hike")).toBeEnabled();
  await page.click("#update-accept");
  await expect(page.locator("#start-hike")).toBeDisabled(); expect(await stored(page)).toBeNull();
});
