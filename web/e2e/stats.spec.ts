import { expect, test, type Page } from "@playwright/test";
import { mapTiles, markHiked, openTrip, ownHikes, planGrid, saveOne } from "./helpers";

test.beforeEach(({ context }) => mapTiles(context));
const stats = (page: Page) => page.locator("#stats"), rows = (page: Page) => page.locator(".st-hike");
const toStats = async (page: Page) => { await page.click('[data-tab="stats"]'); await expect(stats(page)).toBeVisible(); };

test("before the first hike it leads to Saved; I hiked this puts the trip's own numbers in it", async ({ page }) => {
  await ownHikes(page); await saveOne(page);
  await toStats(page); await expect(page).toHaveURL(/#\/stats$/); await expect(page.locator("h1")).toHaveText("No hikes yet");
  await page.click("#to-saved"); await expect(page).toHaveURL(/#\/saved$/); const name = await page.locator(".saved-trip h3").textContent(), miles = (await page.locator(".saved-trip").textContent())!.match(/([\d.]+) mi/)![1]!;
  await markHiked(page, "2026-10-09", "2026-10-10"); await toStats(page);
  await expect(page.locator("h1")).toHaveText(`${miles} miles hiked`); await expect(rows(page)).toHaveCount(1); await expect(rows(page)).toContainText(name!); await expect(rows(page)).toContainText("Oct 9 to Oct 10, 2026"); await expect(rows(page)).toContainText(`${miles} mi, climbing unknown, 1 night, difficulty unknown`);
  await expect(rows(page)).not.toContainText("Not sent yet."); await expect(rows(page)).toContainText("Dolly Sods Wilderness"); await expect(page.locator(".st-totals")).toContainText("Nights out");
  await expect(stats(page)).toContainText("Miles and climbing come from the planned routes, not a GPS recording.");
  // reload stays, and Back goes to the page before
  await page.reload(); await expect(page.locator("h1")).toHaveText(`${miles} miles hiked`); await page.goBack(); await expect(page).toHaveURL(/#\/saved$/); await page.goForward(); await expect(rows(page)).toHaveCount(1);
  // its name opens the trip, and the trip's Back comes back here
  await page.click("[data-logged]"); await expect(page.locator(".facts")).toBeVisible(); await expect(page.locator("#saved-line")).toBeVisible(); await page.click("#back-compare"); await expect(page).toHaveURL(/#\/stats$/); await expect(rows(page)).toHaveCount(1);
});

test("with no signal: the last copy, and today's hike counted and marked; sent when it's back", async ({ page, context }) => {
  const net = await ownHikes(page); await saveOne(page); await markHiked(page, "2026-10-09", "2026-10-10"); await toStats(page); await expect(page.locator("h1")).toContainText("miles hiked"); const one = parseFloat((await page.locator("h1").textContent())!);
  net.down = true; await context.setOffline(true); await page.reload(); await expect(page.locator("h1")).toHaveText(`${one.toFixed(1)} miles hiked`, { timeout: 10_000 }); await expect(stats(page)).toContainText("Can't reach the server. This is from ");
  await page.click('[data-tab="saved"]'); await markHiked(page, "2026-11-01", "2026-11-02"); await toStats(page);
  await expect(rows(page)).toHaveCount(2); await expect(rows(page).first()).toContainText("Not sent yet."); await expect(rows(page).last()).not.toContainText("Not sent yet."); expect(parseFloat((await page.locator("h1").textContent())!)).toBeCloseTo(2 * one, 0);
  net.down = false; await context.setOffline(false); await expect(stats(page)).not.toContainText("Not sent yet.", { timeout: 20_000 }); await expect(stats(page)).not.toContainText("This is from"); await expect(rows(page)).toHaveCount(2);
});

test("the first time with no signal it says so, and never 0 miles", async ({ page, context }) => {
  const net = await ownHikes(page); net.down = true; await saveOne(page); await context.setOffline(true); await markHiked(page, "2026-10-09", "2026-10-10"); await page.goto("/#/stats"); await page.reload();
  await expect(stats(page)).toContainText("Stats need a connection the first time.", { timeout: 10_000 }); await expect(rows(page)).toHaveCount(1); await expect(rows(page)).toContainText("Not sent yet."); await expect(stats(page)).not.toContainText("miles hiked");
});

test("a hike ended on Start hike is in Stats, and the page says where", async ({ page, context }) => {
  await ownHikes(page); await context.grantPermissions(["geolocation"]); await planGrid(page); await openTrip(page); await page.click("#start-hike"); await expect(page.locator("#end-hike")).toBeVisible({ timeout: 60_000 });
  await page.click("#end-hike"); await page.click("#end-finished"); await expect(page.locator("#status")).toContainText("Your hike is recorded. See it in Stats.");
  await page.goto("/#/stats"); await expect(rows(page)).toHaveCount(1); await expect(page.locator("h1")).toContainText("miles hiked");
});

for (const width of [320, 390]) test(`the page fits ${width} px, with large text too`, async ({ page }) => {
  await page.setViewportSize({ width, height: 640 }); await ownHikes(page); await saveOne(page); await markHiked(page, "2026-10-09", "2026-10-10"); await toStats(page); await expect(rows(page)).toHaveCount(1);
  const check = async (where: string) => expect(await page.evaluate(() => {
    const out: string[] = [], panel = document.querySelector("#panel")!;
    if (document.documentElement.scrollWidth > innerWidth || panel.scrollWidth > panel.clientWidth) out.push(`scrolls sideways: ${panel.scrollWidth} in ${panel.clientWidth}`);
    for (const el of document.querySelectorAll<HTMLElement>("#panel button, #tabs button")) { const r = el.getBoundingClientRect(); if (r.width && r.height < 43.5) out.push(`${el.id || el.textContent}: ${Math.round(r.height)} px`); }
    for (const el of document.querySelectorAll<HTMLElement>("#tabs button")) if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.textContent} doesn't fit its tab`);
    return out;
  }), where).toEqual([]);
  await check("as it is"); await page.addStyleTag({ content: "html, body { font-size: 24px !important } .st-hike p, .st-hike p.note, .st-totals small { font-size: 21px !important } .st-hike h3, .st-totals dd { font-size: 30px !important } #tabs button { font-size: 17px !important }" }); await check("large text");
});
