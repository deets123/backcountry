import { expect, test } from "@playwright/test";

/** The open trip's name, worked out by the page itself: the heading must be the picked trip's. */
const openTrip = (page: import("@playwright/test").Page) => page.evaluate(() => {
  const s = (window as unknown as { backcountry: { store: { get(): { run: { run_id: string }; selected: number } } } }).backcountry.store.get();
  return `${s.run.run_id}/${s.selected}`;
});

test("plan, compare, open a trip, download its GPX", async ({ page }) => {
  await page.goto("/");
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
  await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await expect(page.locator(".status.error")).toHaveCount(0);  // the compare view replaced the plan panel; no error anywhere
  await page.locator(".card").nth(1).click();
  const name = await page.locator(".card.selected b").first().innerText();
  await expect(page.locator(".card.selected")).toHaveAttribute("data-index", "2");
  await page.click("#open-trip");
  await expect(page.locator("h1")).toHaveText(name);
  expect(await openTrip(page)).toMatch(/\/2$/);
  await expect(page.locator("#known-gaps")).toContainText("Not checked by this tool");
  await expect(page.locator(".days")).toContainText("Day 1");
  const [download] = (await page.click("#to-files"), await Promise.all([page.waitForEvent("download"), page.click('a[href$="/candidates/2.gpx"]')]));
  expect(download.suggestedFilename()).toMatch(/candidate_2\.gpx$/);
  const text = (await (await download.createReadStream()).toArray()).join("");  // chunks stringify as UTF-8
  expect(text).toContain("<trk>");
});

test("a bad range is refused with the field named, and the map stays", async ({ page }) => {
  await page.goto("/");
  const options = page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
  await expect(options).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options.first().getAttribute("value"))!);
  await page.fill('input[name="total"]', "26-18");
  await page.click("#generate");
  await expect(page.locator("#status")).toContainText("total must look like 18-26");
  await expect(page.locator("#map canvas")).toBeVisible();
});

async function pickDataStart(page: import("@playwright/test").Page) {
  const options = page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
  await expect(options).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options.first().getAttribute("value"))!);
}

test("every view opens scrolled to its top", async ({ page }) => {
  await page.goto("/");
  await pickDataStart(page);
  await page.fill('input[name="total"]', "2.4-5.1");
  await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4");
  await page.fill('input[name="maxGainDay"]', "");
  await page.click("#generate");
  await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await page.click("#open-trip");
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
  await page.goto("/");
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
  await page.goto("/");
  await expect(page.locator("#map canvas")).toBeVisible();
  for (const sel of [".maplibregl-ctrl-attrib", "#basemap"]) {
    const box = (await page.locator(sel).boundingBox())!;
    const hit = await page.evaluate(([x, y, s]) => document.elementFromPoint(x as number, y as number)?.closest(s as string) != null,
      [box.x + box.width / 2, box.y + box.height / 2, sel]);
    expect(hit, `${sel} is covered`).toBe(true);
  }
});

test("data-derived start points are drawn as a map layer, not one DOM marker each", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option")).not.toHaveCount(0);
  await expect(page.locator("#map canvas")).toBeVisible();
  await page.waitForTimeout(1500);  // markers are added once the map has loaded
  await expect(page.locator(".marker")).toHaveCount(0);  // the grid's yaml trailheads are off the network, so no badges at all
});

test("set day 1 easy in the day strip and generate", async ({ page }) => {
  await page.goto("/");
  await pickDataStart(page);
  await page.fill('input[name="total"]', "2.4-5.1");
  await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4");
  await page.fill('input[name="maxGainDay"]', "");
  await page.check('input[name="perDay"]');
  await expect(page.locator(".day-block")).toHaveCount(2);
  await page.locator(".day-block").first().click();
  await page.locator('.day-editor [data-level="easy"]').click();
  await expect(page.locator(".day-block").first()).toHaveText("D1 Easy");
  await page.click("#generate");
  await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await page.click("#open-trip");
  await expect(page.locator(".day .why").first()).toContainText(/Easy|Moderate|Hard|Strenuous|Difficulty unknown/);  // unknown without a DEM
});

test("search for a place and open it", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".where")).toContainText("Dolly Sods");
  await page.fill("#area-search", "Dolly");
  const result = page.locator("#search-results [data-result]").first();
  await expect(result).toContainText("Dolly Sods Wilderness");
  await expect(result).toContainText("Region");
  await result.click();
  await expect(page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option")).not.toHaveCount(0);
  await expect(page.locator("#panel")).not.toContainText(/download|geofabrik/i);
});

test("one way: pick a suggested finish, plan, and see the shuttle links", async ({ page }) => {
  await page.goto("/");
  const trailhead = page.locator('select[name="trailhead"]');
  const starts = trailhead.locator("optgroup[label='Other start points from the data'] option");
  await expect(starts).not.toHaveCount(0);
  await page.check('input[name="dayHike"]');
  await expect(page.locator('input[name="nights"]')).toHaveCount(0);
  await page.fill('input[name="total"]', "0.3-4");
  await page.selectOption('select[name="type"]', "one_way");
  await trailhead.selectOption((await starts.first().getAttribute("value"))!);
  const finish = page.locator("[data-finish]").first();
  await expect(finish).toContainText("apart in a straight line", { timeout: 15_000 });
  await finish.click();
  await expect(page.locator("[data-finish].on")).toHaveCount(1);
  await page.click("#generate");
  await expect(page.locator(".card").first()).toContainText("one way", { timeout: 30_000, ignoreCase: true });
  await page.click("#open-trip");
  await expect(page.locator("a", { hasText: "Shuttle drive in Google Maps" })).toHaveAttribute("href", /google\.com\/maps\/dir\/\?api=1&origin=/);
  await expect(page.locator("#panel")).toContainText("Check road conditions");
});
