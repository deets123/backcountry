// The steps many tests share, so a change to a page is a change here.
import { expect, type BrowserContext, type Page } from "@playwright/test";

const DATA_STARTS = "select[name='trailhead'] optgroup[label='Other start points from the data'] option";
export const starts = (page: Page) => page.locator(DATA_STARTS);

/** The exact planner, with the test area's start points loaded. */
export async function openPlanner(page: Page) {
  await page.goto("/#/plan");
  await expect(starts(page)).not.toHaveCount(0);
}
export async function toPlanner(page: Page) {
  await page.evaluate(() => { location.hash = "#/plan"; });
  await expect(page.locator("#generate")).toBeVisible();
}
export async function pickStart(page: Page) {
  await page.selectOption('select[name="trailhead"]', (await starts(page).first().getAttribute("value"))!);
}
/** A one-night trip on the synthetic grid, up to the button. */
export async function fillGrid(page: Page) {
  await pickStart(page);
  await page.fill('input[name="total"]', "2.4-5.1");
  await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4");
  await page.fill('input[name="maxGainDay"]', "");
}
export const resultCards = (page: Page) => page.locator("#results .feed-card");
/** Every result is in, and can be opened. */
export async function resultsShown(page: Page) {
  await expect(resultCards(page)).toHaveCount(3, { timeout: 30_000 });
  await expect(page.locator("#results .card-open")).toHaveCount(3, { timeout: 30_000 });
}
export async function planGrid(page: Page) {
  await openPlanner(page); await fillGrid(page); await page.click("#generate"); await resultsShown(page);
}
/** Opens the nth result (from 1). */
export async function openTrip(page: Page, n = 1) {
  await page.locator("#results .card-open").nth(n - 1).click();
}

/** Every browser test is the same person to the server, so its hike log holds the other tests' hikes too. This gives a page
 * the server's real answers, cut to the hikes made on it. `down` is no way to reach the server: routes answer offline too. */
export async function ownHikes(page: Page) {
  const net = { down: false, mine: new Set<string>(), asked: 0, hold: null as Promise<void> | null };
  await page.route("**/api/hikes/*", async (route) => {
    if (net.down) return route.abort();
    if (route.request().method() === "PUT") net.mine.add(route.request().url().split("/").pop()!);
    await route.continue();
  });
  await page.route("**/api/hikes", async (route) => {
    if (net.down) return route.abort();
    net.asked++;
    const real = await route.fetch().catch(() => null), all = await real?.json().catch(() => null) as { hikes: { hike_id: string }[] } | null;
    if (!real || !all) return;  // the page, or the test, went on without it
    if (net.hold) await net.hold;
    await route.fulfill({ response: real, json: { ...all, hikes: all.hikes.filter((h) => net.mine.has(h.hike_id)) } }).catch(() => {});
  });
  return net;
}
/** Saves the first planned trip and opens Saved. */
export async function saveOne(page: Page) {
  await planGrid(page);
  await openTrip(page); await page.click("#save-offline"); await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await page.goto("/#/saved"); await expect(page.locator(".saved-trip")).toBeVisible();
}
/** "I hiked this" on the saved trip, on these dates. */
export async function markHiked(page: Page, started: string, finished: string) {
  await page.click('[data-hiked]:not([data-hiked=""])'); await page.fill('#hiked-form [name="started"]', started); await page.fill('#hiked-form [name="finished"]', finished);
  await page.click("#hiked-save"); await expect(page.locator("#hiked-form")).toHaveCount(0);
}
export async function mapTiles(context: BrowserContext) {
  await context.route(/basemap\.nationalmap\.gov/, (route) => route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }));
}
