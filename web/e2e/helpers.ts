// The steps many tests share, so a change to a page is a change here.
import { expect, type Page } from "@playwright/test";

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
