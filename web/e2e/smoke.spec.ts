import { expect, test } from "@playwright/test";
import { openPlanner, pickStart, starts, fillGrid, planGrid, resultsShown, resultCards, openTrip } from "./helpers";

/** The open trip's name, worked out by the page itself: the heading must be the picked trip's. */
const openTripId = (page: import("@playwright/test").Page) => page.evaluate(() => {
  const s = (window as unknown as { backcountry: { store: { get(): { run: { run_id: string }; selected: number } } } }).backcountry.store.get();
  return `${s.run.run_id}/${s.selected}`;
});

test("plan, compare, open a trip, download its GPX", async ({ page }) => {
  await page.goto("/#/plan");
  await expect(page.locator("#map canvas")).toBeVisible();
  const trailhead = page.locator('select[name="trailhead"]');
  await expect(trailhead.locator("optgroup[label='Other start points from the data'] option")).not.toHaveCount(0);
  const first = await trailhead.locator("optgroup[label='Other start points from the data'] option").first().getAttribute("value");
  await trailhead.selectOption(first!);
  await page.fill('input[name="total"]', "2.4-5.1");
  await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4");
  await page.fill('input[name="maxGainDay"]', "");
  await page.selectOption('select[name="type"]', "loop");
  await page.click("#generate");
  await resultsShown(page);
  await expect(page.locator(".status.error")).toHaveCount(0);  // the compare view replaced the plan panel; no error anywhere
  const name = await resultCards(page).nth(1).locator(".card-open").innerText();
  await openTrip(page, 2);
  await expect(page.locator("h1")).toHaveText(name);
  expect(await openTripId(page)).toMatch(/\/2$/);
  await expect(page.locator("#known-gaps")).toContainText("Not checked by this tool");
  await expect(page.locator(".days")).toContainText("Day 1");
  const [download] = (await page.click("#to-files"), await Promise.all([page.waitForEvent("download"), page.click('a[href$="/candidates/2.gpx"]')]));
  expect(download.suggestedFilename()).toMatch(/candidate_2\.gpx$/);
  const text = (await (await download.createReadStream()).toArray()).join("");  // chunks stringify as UTF-8
  expect(text).toContain("<trk>");
});

test("a bad range is refused with the field named, and the map stays", async ({ page }) => {
  await openPlanner(page); await pickStart(page);
  await page.fill('input[name="total"]', "26-18");
  await page.click("#generate");
  await expect(page.locator("#status")).toContainText("total must look like 18-26");
  await expect(page.locator("#map canvas")).toBeVisible();
});

test("every view opens scrolled to its top", async ({ page }) => {
  await planGrid(page);
  await openTrip(page);
  await expect(page.locator(".facts")).toBeVisible();
  // Before you go: the test server has no NPS key, so the page says so and ends with the unknown line
  await page.click("#open-before");
  await expect(page.getByRole("heading", { name: "Before you go" })).toBeVisible();
  await expect(page.getByText("Park notices from the National Park Service aren't set up on this server.")).toBeVisible();
  await expect(page.getByText("Everything else (water, conditions, permits and closures the sources don't list): unknown.")).toBeVisible();
  await page.click("#close-before");
  await page.locator("#panel").evaluate((el) => { el.scrollTop = el.scrollHeight; });  // thumb scrolled to the bottom buttons
  expect(await page.locator("#panel").evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  await page.click("#replan");
  await expect(page.locator("#generate")).toBeVisible();
  expect(await page.locator("#panel").evaluate((el) => el.scrollTop)).toBe(0);
});

test("attribution and the base-map switcher are reachable on a phone", async ({ page }) => {
  await page.goto("/#/plan");
  await expect(page.locator("#map canvas")).toBeVisible();
  for (const sel of [".maplibregl-ctrl-attrib", "#basemap"]) {
    const box = (await page.locator(sel).boundingBox())!;
    const hit = await page.evaluate(([x, y, s]) => document.elementFromPoint(x as number, y as number)?.closest(s as string) != null,
      [box.x + box.width / 2, box.y + box.height / 2, sel]);
    expect(hit, `${sel} is covered`).toBe(true);
  }
});

test("attribution and the base-map switcher are reachable beside the docked panel", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.goto("/#/plan");
  await expect(page.locator("#map canvas")).toBeVisible();
  for (const sel of [".maplibregl-ctrl-attrib", "#basemap"]) {
    const box = (await page.locator(sel).boundingBox())!;
    const hit = await page.evaluate(([x, y, s]) => document.elementFromPoint(x as number, y as number)?.closest(s as string) != null,
      [box.x + box.width / 2, box.y + box.height / 2, sel]);
    expect(hit, `${sel} is covered`).toBe(true);
  }
});

test("data-derived start points are drawn as a map layer, not one DOM marker each", async ({ page }) => {
  await page.goto("/#/plan");
  await expect(page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option")).not.toHaveCount(0);
  await expect(page.locator("#map canvas")).toBeVisible();
  await page.waitForTimeout(1500);  // markers are added once the map has loaded
  await expect(page.locator(".marker")).toHaveCount(0);  // the grid's yaml trailheads are off the network, so no badges at all
});

test("set day 1 easy in the day strip and generate", async ({ page }) => {
  await openPlanner(page); await fillGrid(page);
  await page.check('input[name="perDay"]');
  await expect(page.locator(".day-block")).toHaveCount(2);
  await page.locator(".day-block").first().click();
  await page.locator('.day-editor [data-level="easy"]').click();
  await expect(page.locator(".day-block").first()).toHaveText("D1 Easy");
  await page.click("#generate");
  await resultsShown(page);
  await openTrip(page);
  await expect(page.locator(".day .why").first()).toContainText(/Easy|Moderate|Hard|Strenuous|Difficulty unknown/);  // unknown without a DEM
});

test("search for a place and open it", async ({ page }) => {
  await page.goto("/#/plan");
  await expect(page.locator(".where")).toContainText("Dolly Sods");
  await page.click("#change-area"); await expect(page).toHaveURL(/#\/search$/); await page.click("#change-area");
  await page.fill("#area-search", "Dolly");
  const result = page.locator("#search-results [data-result]").first();
  await expect(result).toContainText("Dolly Sods Wilderness");
  await expect(result).toContainText("Region");
  await result.click(); await expect(page.locator("#change-area")).toContainText("Dolly Sods"); await page.click("#to-planner");
  await expect(page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option")).not.toHaveCount(0);
  await expect(page.locator("#panel")).not.toContainText(/download|geofabrik/i);
});

test("one way: pick a suggested finish, plan, and see the shuttle links", async ({ page }) => {
  await page.goto("/#/plan");
  const trailhead = page.locator('select[name="trailhead"]');
  const starts = trailhead.locator("optgroup[label='Other start points from the data'] option");
  await expect(starts).not.toHaveCount(0);
  await page.click('[data-kind="day"]');
  await expect(page.locator('input[name="nights"]')).toHaveCount(0);
  await page.fill('input[name="total"]', "0.3-4");
  await page.selectOption('select[name="type"]', "one_way");
  await trailhead.selectOption((await starts.first().getAttribute("value"))!);
  const finish = page.locator("[data-finish]").first();
  await expect(finish).toContainText("apart in a straight line", { timeout: 15_000 });
  await finish.click();
  await expect(page.locator("[data-finish].on")).toHaveCount(1);
  await page.click("#generate");
  await expect(resultCards(page).first()).toContainText("one way", { timeout: 30_000, ignoreCase: true });
  await openTrip(page);
  await expect(page.locator("a", { hasText: "Shuttle drive in Google Maps" })).toHaveAttribute("href", /google\.com\/maps\/dir\/\?api=1&origin=/);
  await expect(page.locator("#panel")).toContainText("Check road conditions");
});

test("a tap on the map sets the start, named by its trail", async ({ page }) => {
  await openPlanner(page); await fillGrid(page);
  type App = { backcountry: { map: { project(lon: number, lat: number): [number, number]; fitBounds(b: [number, number, number, number]): void } } };
  const ends = await page.evaluate(async () => {  // the test's trails aren't where the area's map opens: go to them
    const fc = await (await fetch("/api/regions/dolly_sods/trails")).json() as { features: { geometry: { coordinates: [number, number][] } }[] }, pts = fc.features.flatMap((f) => f.geometry.coordinates), lon = pts.map((p) => p[0]), lat = pts.map((p) => p[1]);
    (window as unknown as App).backcountry.map.fitBounds([Math.min(...lon), Math.min(...lat), Math.max(...lon), Math.max(...lat)]); const c = fc.features[4]!.geometry.coordinates; return [c[0]!, c.at(-1)!];
  });
  await page.waitForTimeout(800);
  const at = await page.evaluate(([a, b]) => { const { map } = (window as unknown as App).backcountry, p = map.project(...a!), q = map.project(...b!); return [p[0] + (q[0] - p[0]) * 0.1, p[1] + (q[1] - p[1]) * 0.1]; }, ends);  // on the trail, close to its junction
  await page.mouse.click(at[0]!, at[1]!); await expect(page.locator("#status")).toContainText("Start set to the tapped point on "); await expect(page.locator('select[name="trailhead"] option:checked')).toContainText("(map point)");
  await page.click("#generate"); await expect(page.locator("#results h1")).toContainText("From Map point", { timeout: 30_000 });
});

test("a park's closures and permits show in the planner whenever they arrive, and stay open", async ({ page }) => {
  let answer = 0; const closure = { kind: "closure", text: "West Rim closed for rockfall.", applies_to: "park", matched: false, source: { name: "NPS", ref: null, as_of: null, checked_at: null }, links: [] };
  await page.route(/\/api\/regions\/[^/]+\/notices$/, async (route) => {
    if (answer++ === 0) return route.fulfill({ json: { configured: true, park: { code: "zion", name: "Zion" }, pending: true, stale: false, error: null, checked_at: null, notices: [] } });
    await route.fulfill({ json: { configured: true, park: { code: "zion", name: "Zion" }, pending: false, stale: false, error: null, checked_at: "2026-12-24T12:00:00Z", notices: [closure] } });
  });
  await openPlanner(page); await expect(page.locator("#park-notices")).toContainText(/closure/i, { timeout: 9000 }); await page.locator("#park-notices summary").click(); await expect(page.locator("#park-notices")).toContainText("West Rim closed for rockfall.");
  await pickStart(page); await page.locator('input[name="total"]').fill("20-24"); await page.evaluate(() => (window as unknown as { backcountry: { store: { set(p: object): void } } }).backcountry.store.set({ status: "x" })); await expect(page.locator("#park-notices")).toHaveAttribute("open", ""); await expect(page.locator('input[name="total"]')).toHaveValue("20-24");
});

test("one way: finishes that couldn't be looked up say so, and can be asked for again", async ({ page }) => {
  let dead = true; await page.route(/\/finishes\?/, (route) => (dead ? route.fulfill({ status: 500, json: { error: "It broke." } }) : route.continue()));
  await openPlanner(page); await page.click('[data-kind="day"]'); await page.fill('input[name="total"]', "0.3-4"); await page.selectOption('select[name="type"]', "one_way"); await pickStart(page);
  const box = page.locator("#finishes-box"); await expect(page.locator("#status")).toContainText("It broke."); await expect(box).toContainText("Couldn't look up where a one-way trip can finish."); await expect(box).not.toContainText(/Finding where|No finishing trailhead/);
  dead = false; await page.click("#finishes-again"); await expect(page.locator("[data-finish]").first()).toBeVisible({ timeout: 15_000 }); await expect(page.locator("#status")).not.toContainText("It broke.");
});

test("who is signed in shows in the planner even when the server says so late", async ({ page }) => {
  let go = () => {}; const held = new Promise<void>((r) => { go = r; }); await page.route("**/api/me", async (route) => { await held; await route.fulfill({ json: { beta: true, login: "ann@example.com", name: "Ann" } }); });
  await openPlanner(page); await expect(page.locator("#signed-in")).toHaveCount(0); go(); await expect(page.locator("#signed-in")).toContainText("Signed in as Ann");
});

test("an included trailhead has its name again after a reload", async ({ page }) => {
  await page.route(/\/trailheads$/, async (route) => { const body = await (await route.fetch()).json() as { trailheads: { source: string; name: string | null }[] }; body.trailheads.find((t) => t.source === "data")!.name = "Bear Rocks Trailhead"; await new Promise((r) => setTimeout(r, 400)); await route.fulfill({ json: body }); });
  await openPlanner(page); await page.click('[data-key="plan-more"] summary'); await page.fill("#pick-mustVisit", "bear"); await page.locator("[data-pick]").first().click(); const tag = page.locator('[data-picker="mustVisit"] .tag'); await expect(tag).toHaveText("Bear Rocks Trailhead×");
  await page.reload(); await expect(starts(page)).not.toHaveCount(0); await expect(tag).toHaveText("Bear Rocks Trailhead×");
});
