// Search and Explore against the real feed on the synthetic grid. The server keeps one feed for each person and here
// everyone is the same one, so these run one after another, and no other file opens a feed.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { starts } from "./helpers";

test.describe.configure({ mode: "default" });
test.beforeEach(async ({ context }) => {
  await context.route(/basemap\.nationalmap\.gov/, (route) => route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }));
});

const cards = (page: Page) => page.locator(".feed-card"), panel = (page: Page) => page.locator("#panel");
const top = (page: Page) => panel(page).evaluate((el) => el.scrollTop);
const chip = (page: Page, set: string, value: string) => page.locator(`[data-set="${set}"][data-value="${value}"]`);
/** Day hikes under 5 miles: four trips on each of two pages here. */
async function dayHikes(page: Page) {
  await page.goto("/"); await expect(page.locator("#change-area")).toContainText("Dolly Sods");
  await chip(page, "kind", "day_hike").click(); await chip(page, "miles", "under").click(); await page.click("#show-trips");
  await expect(cards(page)).toHaveCount(4, { timeout: 20_000 }); await expect(page).toHaveURL(/#\/explore$/);
}
const ids = (page: Page) => cards(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.card));
const second = async (context: BrowserContext) => { const p = await context.newPage(); await p.goto("/"); return p; };

test("a first visit asks where and what, then shows trips; one opens, and Back returns to the same place", async ({ page }) => {
  await dayHikes(page);
  await expect(page.locator("#to-search")).toContainText("Day hike"); await expect(page.locator(".x-chips")).toContainText("Under 5 mi"); await expect(panel(page)).toContainText("Levels are unknown here (no elevation data).");
  const third = cards(page).nth(2), name = await third.locator(".card-open").innerText(); await third.scrollIntoViewIfNeeded(); const at = await top(page); expect(at).toBeGreaterThan(200);
  await third.locator(".card-open").click(); await expect(page.locator(".facts")).toBeVisible(); await expect(page.locator("h1")).toHaveText(name.replace(/, [\d.]+ mi$/, "")); expect(await top(page)).toBe(0);
  await page.click("#back-compare"); await expect(page).toHaveURL(/#\/explore$/); await expect(cards(page)).toHaveCount(4); expect(Math.abs((await top(page)) - at)).toBeLessThan(3);
});

test("a trip opened after coming back to the app has its area's trails on the map, and nobody is moved when they come", async ({ page }) => {
  await dayHikes(page); await page.goto("about:blank"); await page.goto("/"); await expect(cards(page)).toHaveCount(4); const loaded = () => page.evaluate(() => (window as unknown as { backcountry: { store: { get(): { trailheads: unknown[] } } } }).backcountry.store.get().trailheads.length);
  expect(await loaded()).toBe(0); await cards(page).first().locator(".card-open").click(); await expect.poll(loaded).toBeGreaterThan(0); await expect(page).toHaveURL(/#\/trip\//); await expect(page.locator(".facts")).toBeVisible();
});

test("page 2, Back to page 1, and a reload each keep their place without a new search", async ({ page }) => {
  await dayHikes(page); let started = 0; page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/feeds")) started++; });
  const first = await ids(page); await page.click(".pager >> text=Next page"); await expect(page).toHaveURL(/#\/explore\/2$/); await expect(cards(page).first()).toBeVisible(); expect(await top(page)).toBe(0);
  const next = await ids(page); expect(next.length).toBeGreaterThan(0); expect(next.filter((x) => first.includes(x))).toEqual([]);
  await page.reload(); await expect(cards(page)).toHaveCount(next.length); expect(await ids(page)).toEqual(next); await expect(page.locator('.pager [aria-current="page"]')).toHaveText("2");
  await page.goBack(); await expect(page).toHaveURL(/#\/explore$/); await expect.poll(() => ids(page)).toEqual(first); expect(started).toBe(0);
  await page.goto("about:blank"); await page.goto("/"); await expect.poll(() => ids(page)).toEqual(first); expect(started).toBe(0);  // opened again: the same list
});

test("Save on a card keeps the trip for offline, on the card, in Saved, and without a signal", async ({ page, context }) => {
  page.on("dialog", (d) => d.accept()); await dayHikes(page);
  const card = cards(page).nth(1), save = card.locator(".card-save"), name = (await card.locator(".card-open").innerText()).replace(/, [\d.]+ mi$/, "");
  await save.click(); await expect(save).toHaveClass(/\bon\b/, { timeout: 60_000 }); await expect(page).toHaveURL(/#\/explore$/); await expect(page.locator("#status")).toContainText(`Saved ${name} for offline.`); await expect(page.locator("#status")).toHaveCount(0, { timeout: 9000 });
  await page.reload(); await expect(cards(page).nth(1).locator(".card-save")).toHaveClass(/\bon\b/);  // remembered
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null); await context.setOffline(true); await page.goto("/#/saved"); await page.reload();
  await expect(page.locator(".saved-trip")).toContainText(name); await page.click("[data-open]"); await expect(page.locator(".facts")).toBeVisible();
  await context.setOffline(false); await page.click("#back-compare"); await page.click('[data-tab="explore"]'); await expect(cards(page)).toHaveCount(4, { timeout: 15_000 });
  await cards(page).nth(1).locator(".card-save").click(); await expect(cards(page).nth(1).locator(".card-save")).not.toHaveClass(/\bon\b/);  // tapped again: deleted, after asking
});

test("two phones: the one whose list ended says so and waits to be asked", async ({ page, context }) => {
  // its list never finishes by itself, so it goes on asking
  await page.route(/\/api\/feeds\/[0-9a-f]+\?page=1$/, async (route) => { const r = await route.fetch(); if (!r.ok()) return route.fulfill({ response: r }); await route.fulfill({ json: { ...(await r.json()), status: "searching", more: "maybe" } }); });
  await page.route(/\/feeds$/, async (route) => { const r = await route.fetch(); await route.fulfill({ json: { ...(await r.json()), status: "searching", more: "maybe" } }); });
  await dayHikes(page); let asks = 0, begun = 0; page.on("request", (r) => { if (/\/api\/feeds\//.test(r.url())) asks++; if (r.method() === "POST" && r.url().endsWith("/feeds")) begun++; });
  const other = await second(await context.browser()!.newContext()); await other.goto("/"); await chip(other, "kind", "day_hike").click(); await other.click("#show-trips"); await expect(cards(other).first()).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".x-state")).toContainText("This list has ended.", { timeout: 8000 }); await expect(cards(page)).toHaveCount(4); const then = asks; await page.waitForTimeout(4500); expect(asks).toBe(then); expect(begun).toBe(0);
  await cards(page).first().locator(".card-open").click(); await expect(page.locator("#status")).toContainText("This list has ended.");  // it can't be opened any more, and says why
  await page.click("#search-again"); await expect(page.locator(".x-state")).not.toContainText("This list has ended."); await expect(cards(page)).toHaveCount(4, { timeout: 20_000 }); expect(begun).toBe(1); await other.context().close();
});

test("trips arriving while someone reads or taps move nothing", async ({ page }) => {
  let shown = 1; const cut = (b: { trips: { name: string }[] }) => ({ ...b, status: "searching", more: "maybe", trips: b.trips.slice(0, shown).map((t, i) => (i === 0 && shown > 1 ? { ...t, name: `${t.name}, 9 mi` } : t)) });
  await page.route(/\/feeds$/, async (route) => route.fulfill({ json: cut(await (await route.fetch()).json()) })); await page.route(/\/api\/feeds\/[0-9a-f]+\?page=1$/, async (route) => route.fulfill({ json: cut(await (await route.fetch()).json()) }));
  await page.setViewportSize({ width: 390, height: 420 }); await page.goto("/"); await chip(page, "kind", "day_hike").click(); await chip(page, "miles", "under").click(); await page.click("#show-trips"); await expect(cards(page)).toHaveCount(1, { timeout: 20_000 });
  const first = await cards(page).first().elementHandle(), img = await cards(page).first().locator("img").first().elementHandle(), y = () => cards(page).first().evaluate((e) => e.getBoundingClientRect().top), was = await y(), name = await cards(page).first().locator(".card-open").innerText();
  await panel(page).evaluate((el) => { el.scrollTop = 60; }); shown = 3; await expect(cards(page)).toHaveCount(3, { timeout: 6000 }); expect(await y()).toBe(was - 60); expect(await img!.evaluate((e) => e.isConnected)).toBe(true); expect(await first!.evaluate((e) => e === document.querySelector(".feed-card"))).toBe(true);
  await expect(cards(page).first().locator(".card-open")).toHaveText(`${name}, 9 mi`);
});

test("no signal while it searches: the trips stay, and it carries on", async ({ page }) => {
  let dead = false; const more = async (route: import("@playwright/test").Route) => (dead ? route.abort() : route.fulfill({ json: { ...(await (await route.fetch()).json()), status: "searching", more: "maybe" } }));
  await page.route(/\/feeds$/, more); await page.route(/\/api\/feeds\/[0-9a-f]+\?page=1$/, more); await dayHikes(page);
  dead = true; await expect(page.locator(".x-state")).toContainText("Can't reach the server. Trying again.", { timeout: 6000 }); await expect(cards(page)).toHaveCount(4); dead = false; await expect(page.locator(".x-state")).toContainText("Looking for trips.", { timeout: 9000 });
});

test("nothing fits: it says so, and the filter it offers to drop finds some", async ({ page }) => {
  await page.goto("/"); await chip(page, "kind", "day_hike").click(); await chip(page, "miles", "under").click(); await chip(page, "level", "strenuous").click(); await page.click("#show-trips");
  await expect(page.locator(".x-state")).toContainText("No trips fit these settings in Dolly Sods Wilderness, WV. We searched from 2 starts.", { timeout: 20_000 }); await page.click('text=Search without "Strenuous"'); await expect(cards(page)).toHaveCount(4, { timeout: 20_000 }); await expect(page.locator(".x-chips")).not.toContainText("Strenuous");
  await page.click("#to-search"); await expect(chip(page, "level", "strenuous")).toHaveAttribute("aria-pressed", "false"); await expect(chip(page, "kind", "day_hike")).toHaveAttribute("aria-pressed", "true");
});

test("changing the search and leaving it leaves the list alone; a trail picked by name is kept to", async ({ page }) => {
  await dayHikes(page); const before = await ids(page); await page.click("#to-search"); await chip(page, "kind", "backpacking").click(); await page.goBack(); await expect.poll(() => ids(page)).toEqual(before); await expect(page.locator("#to-search")).toContainText("Day hike");
  await page.click("#to-search"); await page.click("#search-page summary"); await page.fill("#pick-mustVisit", "row 2"); await page.locator("[data-pick]").first().click(); await expect(page.locator("[data-unpick]")).toHaveText(/Row 2/); await expect(page.locator("#pick-mustVisit")).toBeFocused();
  await page.click("#show-trips"); await expect(page.locator(".x-chips")).toContainText("On Row 2"); await expect(cards(page).first()).toContainText("Row 2", { timeout: 20_000 });
});

test("one way leads to the planner with what was picked", async ({ page }) => {
  await page.goto("/"); await chip(page, "kind", "day_hike").click(); await chip(page, "miles", "under").click(); await chip(page, "type", "one_way").click(); await expect(panel(page)).toContainText("One-way trips need a finish"); await page.click("#show-trips");
  await expect(page).toHaveURL(/#\/plan$/); await expect(page.locator('select[name="type"]')).toHaveValue("one_way"); await expect(page.locator('input[name="total"]')).toHaveValue("1-5"); await expect(page.locator('[data-kind="day"]')).toHaveAttribute("aria-pressed", "true"); await expect(starts(page)).not.toHaveCount(0);
});

for (const [w, size] of [[320, 16], [390, 24]] as const) test(`Search and Explore at ${w} px${size > 16 ? " with large text" : ""}: nothing sideways, and targets big enough`, async ({ page }) => {
  await page.setViewportSize({ width: w, height: 640 }); await page.addInitScript((px) => addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize = `${px}px`; document.body.style.fontSize = `${px}px`; }), size);
  const check = async (where: string) => expect(await page.evaluate(() => {
    const p = document.querySelector("#panel")!, out: string[] = []; if (document.documentElement.scrollWidth > innerWidth || p.scrollWidth > p.clientWidth) out.push("scrolls sideways");
    for (const el of p.querySelectorAll<HTMLElement>("button:not(.card-open), summary, input:not([type=checkbox]), label:has(input[type=checkbox])")) { const r = el.getBoundingClientRect(); if (r.width && r.height < 43.5) out.push(`${el.id || el.className || el.textContent}: ${Math.round(r.height)} px`); }
    if (/candidate|penalty|\bsafe\b/i.test((p as HTMLElement).innerText)) out.push("engine words"); return out;
  }), where).toEqual([]);
  await page.goto("/"); await expect(page.locator("#change-area")).toContainText("Dolly"); await page.click("#search-page summary"); await page.fill("#pick-avoid", "row"); await page.locator("[data-pick]").first().click(); await page.fill("#pick-avoid", "col"); await check("Search"); await page.click("#change-area"); await check("Search, picking an area"); await page.click("#keep-area");
  await page.click("[data-unpick]"); await chip(page, "kind", "day_hike").click(); await chip(page, "miles", "under").click(); await page.click("#show-trips"); await expect(cards(page).first()).toBeVisible({ timeout: 20_000 }); await check("Explore");
});
