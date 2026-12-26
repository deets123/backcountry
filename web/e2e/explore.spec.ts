// Search and Explore against the real feed on the synthetic grid. The server keeps one feed for each person and here
// everyone is the same one, so these run one after another, and no other file opens a feed.
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { fillGrid, starts, toPlanner } from "./helpers";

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

// --- what the independent review found: each of these was wrong once ---
type Win = { backcountry: { store: { get(): { form: Record<string, unknown>; status: string; region: string }; set(p: object): void } } };
const form = (page: Page) => page.evaluate(() => (window as unknown as Win).backcountry.store.get().form);
/** A list that goes on searching, whatever the real one does. */
async function endless(page: Page) {
  const keep = async (route: import("@playwright/test").Route) => { const r = await route.fetch(); return r.ok() ? route.fulfill({ json: { ...(await r.json()), status: "searching", more: "maybe" } }) : route.fulfill({ response: r }); };
  await page.route(/\/feeds$/, keep); await page.route(/\/api\/feeds\/[0-9a-f]+\?page=\d+$/, keep);
}
/** A second area whose trails are the first one's, ready when `ready()` says. */
async function otherArea(page: Page, over: { open?: (route: import("@playwright/test").Route) => Promise<void> } = {}) {
  const bbox = { south: 39, west: -79.4, north: 39.05, east: -79.35 };
  await page.route("**/api/search?q=*", (route) => route.fulfill({ json: { results: [{ kind: "place", ref: "node/7", name: "Angels Landing", type_label: "Peak", state: "Utah", bbox: [-79.4, 39, -79.35, 39.05], center: [-79.37, 39.02] }] } }));
  await page.route("**/api/areas", over.open ?? ((route) => route.fulfill({ json: { area_id: "area-x", name: "Area X", status: "ready", message: null, bbox } })));
  await page.route("**/api/areas/area-x/status", (route) => route.fulfill({ json: { status: "ready", message: null, name: "Area X", bbox } }));
  await page.route(/\/api\/regions\/area-x\//, (route) => route.continue({ url: route.request().url().replace("area-x", "dolly_sods").replace(/\?destination=.*/, "") }));
  return { area_id: "area-x", name: "Area X", status: "ready", message: null, bbox };
}
async function toArea(page: Page) { await page.click("#change-area"); await page.fill("#area-search", "angels"); await page.locator("[data-result]").first().click(); }

test("opened again while it still searches, the list goes on filling", async ({ page }) => {
  await endless(page); await dayHikes(page); await page.goto("about:blank"); let asks = 0; page.on("request", (r) => { if (/\/api\/feeds\/.*page=/.test(r.url())) asks++; });
  await page.goto("/"); await expect(cards(page)).toHaveCount(4); await expect.poll(() => asks, { timeout: 9000 }).toBeGreaterThan(2); asks = 0; await page.reload(); await expect.poll(() => asks, { timeout: 9000 }).toBeGreaterThan(2);
});

test("the planner keeps its own settings when nothing was picked on Search", async ({ page }) => {
  await otherArea(page); await dayHikes(page); await page.goto("about:blank"); await page.goto("/#/plan"); await expect(starts(page)).not.toHaveCount(0);
  await page.fill('input[name="total"]', "30-34"); await page.fill('input[name="nights"]', "3"); await page.fill('input[name="daily"]', "7-9"); await page.locator('input[name="daily"]').blur(); const mine = { total: "30-34", nights: "3", daily: "7-9", dayHike: false };
  await page.click('[data-tab="explore"]'); await page.click("#to-search"); await page.click("#to-planner"); expect(await form(page)).toMatchObject(mine);  // the list's own choices came back, picked by nobody
  await page.click("#change-area"); await toArea(page); await expect(page.locator("#change-area")).toContainText("Area X"); await page.click("#to-planner"); expect(await form(page)).toMatchObject(mine);
  await page.click("#change-area"); await chip(page, "kind", "day_hike").click(); await chip(page, "kind", "backpacking").click(); await page.click('[data-nights="1"]'); await page.click("#to-planner"); expect(await form(page)).toMatchObject({ dayHike: false, daily: "6-11" });  // picked: carried
});

test("a searched place belongs to its own area, however slowly that comes, and never to the one shown before", async ({ page }) => {
  let go = () => {}; const held = new Promise<void>((r) => { go = r; }); let fail = true; const sent: { destination: string | null; region: string }[] = [];
  await otherArea(page, { open: async (route) => { await held; await route.fulfill(fail ? { status: 500, json: { error: "That area couldn't be set up." } } : { json: { area_id: "area-x", name: "Area X", status: "ready", message: null, bbox: { south: 39, west: -79.4, north: 39.05, east: -79.35 } } }); } });
  await page.route(/\/feeds$/, (route) => { sent.push({ destination: route.request().postDataJSON().destination, region: route.request().url().split("/regions/")[1]!.split("/")[0]! }); return route.fulfill({ status: 400, json: { error: "stop here" } }); });
  await page.goto("/"); await expect(page.locator("#change-area")).toContainText("Dolly"); await toArea(page); await expect(page.locator("#show-trips")).toBeDisabled(); await expect(panel(page)).not.toContainText("Angels Landing");
  go(); await expect(panel(page)).toContainText("couldn't be set up"); await expect(panel(page)).not.toContainText("Angels Landing"); await expect(page.locator("#show-trips")).toBeEnabled(); await page.reload(); await expect(page.locator("#change-area")).toContainText("Dolly"); await expect(panel(page)).not.toContainText("Angels Landing");
  fail = false; await toArea(page); await expect(panel(page)).toContainText("Search all of Area X instead"); await expect(page.locator("#change-area")).toContainText("Angels LandingIn Area X."); await page.click("#show-trips"); await expect(panel(page)).toContainText("stop here"); expect(sent).toEqual([{ destination: "node/7", region: "area-x" }]);
});

test("an area that's gone from the server takes its trails, its place and its start with it", async ({ page }) => {
  await page.addInitScript(() => { if (!sessionStorage.getItem("x")) { sessionStorage.setItem("x", "1"); localStorage.setItem("backcountry.v1", JSON.stringify({ region: "gone-r1", look: 2, form: { trailhead: "th9", mustVisit: ["West Rim Trail"] }, filters: { mustVisit: ["West Rim Trail"] }, destination: { ref: "node/1", name: "Angels Landing", center: [-113, 37] } })); } });
  await page.goto("/"); await expect(page.locator("#change-area")).toContainText("Dolly"); await expect(panel(page)).not.toContainText("Angels Landing"); await expect(page.locator("[data-unpick]")).toHaveCount(0); expect(await form(page)).toMatchObject({ trailhead: "", mustVisit: [] });
});

test("typing in the planner survives the area's trails arriving", async ({ page }) => {
  await page.route(/\/trailheads$/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue(); }); await page.goto("/#/plan");
  const total = page.locator('input[name="total"]'); await total.click(); await total.fill(""); await page.keyboard.type("20-2"); await expect(starts(page)).not.toHaveCount(0, { timeout: 8000 });
  await expect(total).toHaveValue("20-2"); await expect(total).toBeFocused(); await page.keyboard.type("4"); await expect(total).toHaveValue("20-24"); await total.blur(); await pickStartIn(page); expect(await form(page)).toMatchObject({ total: "20-24" });
});
const pickStartIn = async (page: Page) => { await page.selectOption('select[name="trailhead"]', (await starts(page).first().getAttribute("value"))!); expect((await form(page)).trailhead).toBeTruthy(); };

test("typing another area while the first is being prepared isn't wiped when that's ready", async ({ page }) => {
  let go = () => {}; const held = new Promise<void>((r) => { go = r; }); await otherArea(page, { open: async (route) => { await held; await route.fulfill({ json: { area_id: "area-x", name: "Area X", status: "ready", message: null, bbox: { south: 39, west: -79.4, north: 39.05, east: -79.35 } } }); } });
  await page.goto("/"); await expect(page.locator("#change-area")).toContainText("Dolly"); await toArea(page); await page.click("#change-area"); await page.click("#area-search"); await page.keyboard.type("shenan"); go(); await expect.poll(() => page.evaluate(() => (window as unknown as Win).backcountry.store.get().region)).toBe("area-x"); await page.waitForTimeout(500);
  await expect(page.locator("#area-search")).toHaveValue("shenan"); await expect(page.locator("#area-search")).toBeFocused();
});

test("on a slow signal, Back between pages doesn't hold up the next tap", async ({ page }) => {
  await dayHikes(page); await page.click(".pager >> text=Next page"); await expect(page).toHaveURL(/#\/explore\/2$/); await page.route(/page=1$/, async (route) => { await new Promise((r) => setTimeout(r, 6000)); await route.continue(); });
  await page.goBack(); await expect(cards(page)).toHaveCount(4); await page.click('[data-tab="saved"]'); await expect(page).toHaveURL(/#\/saved$/, { timeout: 2500 }); await page.goBack(); await expect(page).toHaveURL(/#\/explore$/, { timeout: 2500 });
});

test("opened with no connection and nothing saved: it can be tried again, addresses work, and it comes back by itself", async ({ page }) => {
  let dead = true; await page.route("**/api/**", (route) => (dead ? route.abort() : route.continue())); await page.goto("/");
  await expect(page.locator("#retry-open")).toBeVisible(); await expect(page.locator("#to-saved")).toHaveCount(0); await expect(panel(page)).toContainText("Can't reach the Backcountry server"); await page.click('[data-tab="saved"]'); await expect(page).toHaveURL(/#\/saved$/); await page.goBack(); await expect(page.locator("#retry-open")).toBeVisible();
  await page.click("#retry-open"); await page.waitForTimeout(900); await expect(page.locator("#retry-open")).toBeVisible(); dead = false;  // still no connection: still offered
  await page.click("#retry-open"); await expect(page.locator("#show-trips")).toBeEnabled({ timeout: 8000 }); await expect(page.locator("#offline-note")).toHaveCount(0);
  dead = true; await page.goto("about:blank"); await page.goto("/"); await expect(page.locator("#retry-open")).toBeVisible(); dead = false;  // the VPN back on: no event says so
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await expect(page.locator("#show-trips")).toBeEnabled({ timeout: 8000 });
});

test("Change the settings doesn't bring anyone back who has moved on", async ({ page }) => {
  await page.route(/\/api\/feeds\/[0-9a-f]+\/trips\/[0-9a-f]+\/open$/, async (route) => route.fulfill({ json: { ...(await (await route.fetch()).json()), region: "area-x" } }));
  await otherArea(page); await page.route(/\/api\/regions\/area-x\/trailheads/, async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.continue({ url: route.request().url().replace("area-x", "dolly_sods") }); });
  await dayHikes(page); await cards(page).first().locator(".card-open").click(); await page.click("#replan"); await expect(page).toHaveURL(/#\/plan$/); expect(await form(page)).toMatchObject({ total: "1-5", dayHike: true }); await page.click('[data-tab="saved"]'); await page.waitForTimeout(2200); await expect(page).toHaveURL(/#\/saved$/);
});

test("the last card tapped opens, and a page change cancels it", async ({ page }) => {
  await dayHikes(page); const want = (await ids(page))[1]!; let slow = true; await page.route(/\/trips\/[0-9a-f]+\/open$/, async (route) => { if (slow) { slow = false; await new Promise((r) => setTimeout(r, 1200)); } await route.continue(); });
  const second = await cards(page).nth(1).locator(".card-open").innerText(); await cards(page).nth(0).locator(".card-open").click(); await page.locator(`[data-trip="${want}"]`).click(); await expect(page.locator("h1")).toHaveText(second.replace(/, [\d.]+ mi$/, "")); await page.waitForTimeout(1500); await expect(page.locator("h1")).toHaveText(second.replace(/, [\d.]+ mi$/, ""));
  await page.click("#back-compare"); slow = true; await cards(page).nth(2).locator(".card-open").click(); await page.click(".pager >> text=Next page"); await page.waitForTimeout(1800); await expect(page).toHaveURL(/#\/explore\/2$/);
});

test("Back after a search made from page 2 leads to Search, and a saved card opens after its list has ended", async ({ page }) => {
  await dayHikes(page); await cards(page).first().locator(".card-save").click(); await expect(cards(page).first().locator(".card-save")).toHaveClass(/\bon\b/, { timeout: 60_000 });
  await page.route(/\/trips\/[0-9a-f]+\/open$/, (route) => route.fulfill({ status: 404, json: { error: "No such feed (it may have expired)." } })); await cards(page).first().locator(".card-open").click(); await expect(page.locator("#saved-line")).toBeVisible(); await page.goBack();
  await page.click(".pager >> text=Next page"); await page.click("#to-search"); await chip(page, "miles", "mid").click(); await page.click("#show-trips"); await expect(page).toHaveURL(/#\/explore$/); await page.goBack(); await expect(page).toHaveURL(/#\/search$/);
});

test("what's typed in the planner counts even when the whole page was redrawn meanwhile", async ({ page }) => {
  await page.goto("/#/plan"); await expect(starts(page)).not.toHaveCount(0); const total = page.locator('input[name="total"]'); await total.click(); await total.fill(""); await page.keyboard.type("21-25");
  await page.evaluate(() => { const { store } = (window as unknown as Win).backcountry, s = store.get(); store.set({ form: { ...s.form, noRoads: true } }); });  // a change from elsewhere draws the form again
  await expect(total).toHaveValue("21-25"); await expect(total).toBeFocused(); await page.keyboard.press("Tab"); expect(await form(page)).toMatchObject({ total: "21-25", noRoads: true });
});

// --- PR 27's review ---
for (const loading of [false, true]) test(`Change the settings on a saved trip to a place lists the starts that reach it${loading ? ", even with the area's plain list on its way" : ""}`, async ({ page }) => {
  await page.route(/\/trips\/[0-9a-f]+\/open$/, async (route) => { const run = await (await route.fetch()).json(); await route.fulfill({ json: { ...run, request: { ...run.request, destination: "node/7" }, search: { ...run.search, destination: { name: "Lion's Head", kind: "peak", center: [-79.37, 39.02], note: null } } } }); });
  await page.route(/\/trailheads\?destination=/, async (route) => { const body = await (await route.fetch({ url: route.request().url().replace(/\?.*/, "") })).json() as { trailheads: object[] }; await route.fulfill({ json: { trailheads: body.trailheads.map((t) => ({ ...t, to_destination_m: 100 })) } }); });
  await dayHikes(page); await cards(page).first().locator(".card-save").click(); await expect(cards(page).first().locator(".card-save")).toHaveClass(/\bon\b/, { timeout: 60_000 });
  let lines = 0; await page.route(/\/api\/regions\/dolly_sods\/trails$/, async (route) => { await new Promise((r) => setTimeout(r, 2500)); await route.continue(); lines++; });  // the trail lines come last, as on a phone's signal
  await page.goto("about:blank"); await page.goto(loading ? "/#/search" : "/#/saved"); if (loading) { await expect(page.locator("#change-area")).toContainText("Dolly"); await page.click('[data-tab="saved"]'); }
  await page.click("[data-open]"); await page.click("#replan"); await expect(panel(page)).toContainText("Going to Lion's Head"); await expect(starts(page)).not.toHaveCount(0);
  await expect.poll(() => lines, { timeout: 9000 }).toBeGreaterThan(0); await page.waitForTimeout(800); await expect(starts(page)).not.toHaveCount(0); await expect(panel(page)).not.toContainText("No start reaches it");
});

test("a search that fails while they're on Explore leaves no half-finished results behind", async ({ page }) => {
  await dayHikes(page); let fail = false;
  await page.route(/\/api\/plans\/[0-9a-f]+$/, async (route) => { if (route.request().method() !== "GET") return route.continue(); const job = await (await route.fetch()).json(); await route.fulfill({ json: fail ? { ...job, status: "failed", run: null, message: "It broke." } : { ...job, status: "searching", run: job.run ? { ...job.run, partial: true } : null } }); });
  await toPlanner(page); await expect(starts(page)).not.toHaveCount(0); await page.click('[data-kind="backpacking"]'); await fillGrid(page); await page.click("#generate"); await expect(panel(page)).toContainText("Still looking for better trips", { timeout: 30_000 });
  await page.click('[data-tab="explore"]'); await expect(cards(page)).toHaveCount(4); fail = true; await expect(page.locator("#plan-note")).toContainText("It broke.", { timeout: 20_000 }); await page.click("#plan-note");
  await expect(page.locator("#plan-ended")).toContainText("It broke."); await expect(page.locator("#generate")).toBeEnabled(); await expect(page.locator("#back-to-compare")).toHaveCount(0);
});

test("what was picked on Search reaches the planner after a reload too, once", async ({ page }) => {
  await page.goto("/"); await chip(page, "kind", "day_hike").click(); await chip(page, "miles", "over").click(); await page.reload(); await expect(chip(page, "kind", "day_hike")).toHaveAttribute("aria-pressed", "true"); await page.click("#to-planner");
  expect(await form(page)).toMatchObject({ dayHike: true, total: "10-20" }); await page.fill('input[name="total"]', "12-14"); await page.locator('input[name="total"]').blur(); await page.reload(); await page.click("#change-area"); await page.click("#to-planner"); expect(await form(page)).toMatchObject({ dayHike: true, total: "12-14" });
});

test("a trip's settings stay in the planner whatever was picked on Search before", async ({ page }) => {
  await dayHikes(page); await page.click("#to-search"); await chip(page, "kind", "backpacking").click(); await page.click('[data-tab="explore"]');
  await cards(page).first().locator(".card-open").click(); await page.click("#replan"); await expect(page).toHaveURL(/#\/plan$/); expect(await form(page)).toMatchObject({ dayHike: true, total: "1-5" });
  await page.click("#change-area"); await expect(chip(page, "kind", "backpacking")).toHaveAttribute("aria-pressed", "true"); await page.click("#to-planner"); expect(await form(page)).toMatchObject({ dayHike: true, total: "1-5" });
});
