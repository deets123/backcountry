import { expect, test, type Page } from "@playwright/test";

// A 1x1 PNG stands in for every USGS tile: these tests never contact basemap.nationalmap.gov.
test.beforeEach(async ({ context }) => {
  await context.route(/basemap\.nationalmap\.gov/, (route) => route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }));
});

interface App { store: { get(): { run: { run_id: string; candidates: { pieces: { day: number; points: number[][] }[] }[] }; selected: number; view: string } }; map: { project(lon: number, lat: number): [number, number] } }

async function results(page: Page) {
  await page.goto("/");
  const options = page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
  await expect(options).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options.first().getAttribute("value"))!);
  await page.fill('input[name="total"]', "2.4-5.1");
  await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4");
  await page.fill('input[name="maxGainDay"]', "");
  await page.click("#generate");
  await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await expect(page.locator("#open-trip")).toBeEnabled();
}

/** Where a day's points (0: every day's) are on the screen, as [left, top, right, bottom]. */
const onScreen = (page: Page, day: number) => page.evaluate((d) => {
  const app = (window as unknown as { backcountry: App }).backcountry, s = app.store.get();
  const pts = s.run.candidates[s.selected - 1]!.pieces.filter((p) => !d || p.day === d).flatMap((p) => p.points).map(([lon, lat]) => app.map.project(lon!, lat!));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}, day);

test("day buttons change the stops, and the map moves to the day without the panel covering it", async ({ page }) => {
  await results(page);
  await page.click("#open-trip");
  await expect(page.locator("section.day")).toHaveCount(2);
  const top = (await page.locator("#sheet").boundingBox())!.y;
  const inView = async (day: number) => { const [l, t, r, b] = await onScreen(page, day); return l! >= 0 && t! >= 0 && r! <= 390 && b! <= top; };
  await expect.poll(() => inView(0)).toBe(true);
  const [l0, , r0] = await onScreen(page, 1);
  await page.click('[data-day="1"]');
  await expect(page.locator("section.day")).toHaveCount(1);
  await expect(page.locator(".stops")).toContainText("Camp 1");
  await expect(page.locator('[data-day="1"]')).toBeFocused();
  await expect.poll(async () => { const [l, , r] = await onScreen(page, 1); return r! - l! > r0! - l0!; }).toBe(true);  // closer in
  await expect.poll(() => inView(1)).toBe(true);
  await page.click('[data-day="all"]');
  await expect(page.locator("section.day")).toHaveCount(2);
});

test("Back goes from Before you go to the trip, then to the results", async ({ page }) => {
  await results(page);
  await page.click("#open-trip");
  await page.click("#open-before");
  await expect(page).toHaveURL(/#\/trip\/[^/]+\/1\/before$/);
  await page.goBack();
  await expect(page.locator(".facts")).toBeVisible();
  await page.goBack();
  await expect(page.locator(".card")).toHaveCount(3);
  await page.goForward();
  await expect(page.locator(".facts")).toBeVisible();
  await page.click("#open-before"); await page.click("#close-before"); await page.click("#back-compare");
  await expect(page.locator(".card")).toHaveCount(3);
});

test("a reload keeps the trip open: from the server, and from the phone when offline", async ({ page, context }) => {
  await results(page);
  await page.click("#open-trip");
  const name = await page.locator("h1").innerText();
  await page.reload();
  await expect(page.locator("h1")).toHaveText(name); await expect(page.locator(".facts")).toBeVisible();
  await page.click("#save-offline");
  await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await context.setOffline(true);
  await page.reload();
  await expect(page.locator("#offline-note")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("h1")).toHaveText(name); await expect(page.locator("#saved-line")).toBeVisible();
});

test("Saved comes back to where it was scrolled", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 });
  await results(page);
  await page.click("#open-trip"); await page.click("#save-offline");
  await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
  await page.click("#back-compare"); await page.click('[data-tab="saved"]');
  await expect(page.locator(".saved-trip")).toBeVisible();
  await page.locator("#panel").evaluate((el) => { const pad = document.createElement("style"); pad.textContent = ".saved-list { min-height: 1500px; }"; document.head.append(pad); el.scrollTop = 90; });
  await page.locator("[data-open]").evaluate((b) => (b as HTMLElement).click());
  await expect(page.locator(".facts")).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.locator("#panel").evaluate((el) => el.scrollTop)).toBe(90);
});

test("nothing scrolls sideways at 320 px, tap targets are big enough, and no engine words show", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const check = async (where: string) => {
    const bad = await page.evaluate(() => {
      const out: string[] = [], panel = document.querySelector("#panel")!;
      if (document.documentElement.scrollWidth > innerWidth || panel.scrollWidth > panel.clientWidth) out.push("scrolls sideways");
      for (const el of document.querySelectorAll<HTMLElement>("#panel button, #panel summary, #tabs button, #panel select, #panel input:not([type=checkbox])")) {
        const r = el.getBoundingClientRect();
        if (r.width && r.height < 43.5) out.push(`${el.id || el.className || el.textContent}: ${Math.round(r.height)} px`);
      }
      return out;
    });
    expect(bad, where).toEqual([]);
    expect(await page.locator("#panel").innerText(), where).not.toMatch(/candidate|penalty|waypoint pairs|\bsafe\b/i);
  };
  await results(page);
  await check("results");
  await page.click("#open-trip"); await check("trip");
  await page.click('[data-day="1"]'); await page.locator("summary.stop").first().click(); await check("a day with a stop open");
  await page.click("#open-before"); await check("before");
  await page.click("#close-before"); await page.click("#save-offline");
  await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
  await page.click("#back-compare"); await page.click('[data-tab="saved"]'); await expect(page.locator(".saved-trip")).toBeVisible(); await check("saved");
  await page.click('[data-tab="explore"]'); await expect(page.locator("#generate")).toBeVisible(); await check("explore");
});

test("the map credit shows in full, then folds away on a phone, and opens again", async ({ page }) => {
  await page.goto("/");
  const words = page.locator(".maplibregl-ctrl-attrib-inner");
  await expect(words).toBeVisible(); await expect(words).toContainText("OpenStreetMap contributors");
  await expect(words).toBeHidden({ timeout: 10_000 });
  await page.locator(".maplibregl-ctrl-attrib-button").click();
  await expect(words).toBeVisible();
});

type Win = { backcountry: { store: { get(): { region: string; form: { trailhead: string }; run: { partial?: boolean; run_id: string } | null; status: string } } } };
const state = (page: Page) => page.evaluate(() => { const s = (window as unknown as Win).backcountry.store.get(); return { region: s.region, start: s.form.trailhead, status: s.status, partial: !!s.run?.partial }; });

test("a reload on Explore keeps a recent area and its start", async ({ page }) => {
  await page.route("**/api/regions", async (route) => {
    const body = await (await route.fetch()).json();
    body.recent_areas = [{ id: "area-x", name: "Area X", type_label: null, state: null, bbox: body.regions[0].bbox }];
    await route.fulfill({ json: body });
  });
  const opened: string[] = [];
  await page.route(/\/api\/regions\/[^/]+\/(trailheads|trails|notices)/, async (route) => {
    const url = route.request().url();
    if (url.endsWith("/trailheads")) opened.push(url.split("/regions/")[1]!);
    await new Promise((r) => setTimeout(r, 300));  // still loading when the address is opened
    await route.continue({ url: url.replace("area-x", "dolly_sods") });
  });
  await page.addInitScript(() => localStorage.setItem("backcountry.v1", JSON.stringify({ region: "area-x", form: { trailhead: "123" }, look: 2, basemap: "topo" })));
  await page.goto("/#/explore");
  await expect(page.locator("#generate")).toBeVisible();
  await page.waitForTimeout(1200);
  expect(await state(page)).toMatchObject({ region: "area-x", start: "123" });
  expect(opened).toEqual(["area-x/trailheads"]);  // loaded once
});

test("results that finish while you're elsewhere can be opened, and Back keeps the trip you were on", async ({ page }) => {
  let release = () => {}; const held = new Promise<void>((r) => { release = r; });
  let done: { run: { run_id: string } } | null = null;
  await page.route(/\/api\/plans\/[0-9a-f]+$/, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const body = done ?? await (await route.fetch()).json();
    if (body.status !== "done") return route.fulfill({ json: body });
    done = body;
    let free = false; void held.then(() => { free = true; }); await Promise.resolve(); await Promise.resolve();
    await route.fulfill({ json: free ? body : { ...body, status: "searching", run: { ...body.run, run_id: "partial", partial: true } } });
  });
  await page.goto("/");
  const options = page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
  await expect(options).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options.first().getAttribute("value"))!);
  await page.fill('input[name="total"]', "2.4-5.1"); await page.fill('input[name="nights"]', "1"); await page.fill('input[name="daily"]', "0.5-4"); await page.fill('input[name="maxGainDay"]', "");
  await page.click("#generate");
  await expect(page.locator("#open-trip")).toBeDisabled({ timeout: 30_000 });
  await page.click('[data-tab="explore"]');
  release();
  await expect(page.locator("#status")).toContainText("The results are ready", { timeout: 20_000 });
  await page.click("#back-to-compare");
  await expect(page.locator("#open-trip")).toBeEnabled();
  await page.locator(".card").nth(2).click(); await page.click("#open-trip"); await expect(page.locator(".facts")).toBeVisible();
  await page.waitForTimeout(500);  // its notices are refreshed, which replaces the run
  await page.click("#back-compare");
  await expect(page.locator(".card.selected")).toHaveAttribute("data-index", "3");
});

test("Back works at once on a saved trip while the newer-data check is slow", async ({ page }) => {
  await results(page);
  await page.click("#open-trip"); await page.click("#save-offline");
  await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
  await page.route(/\/api\/runs\/[^/]+\/update/, async (route) => { await new Promise((r) => setTimeout(r, 6000)); await route.continue().catch(() => {}); });
  await page.reload();
  await expect(page.locator("#saved-line")).toBeVisible();
  await page.click("#open-before"); await page.click("#close-before");
  await expect(page.locator(".facts")).toBeVisible({ timeout: 2000 });
});

test("picking another day while scrolled down starts at the top of that day", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await results(page);
  await page.click("#open-trip"); await page.click('[data-day="1"]');
  await page.locator("#panel").evaluate((el) => { const s = document.createElement("style"); s.textContent = ".stops { min-height: 900px; }"; document.head.append(s); el.scrollTop = 700; });
  await page.click('[data-day="2"]');
  const nav = (await page.locator(".day-nav").boundingBox())!, head = (await page.locator('section[data-index="2"] h2').boundingBox())!;
  expect(head.y).toBeGreaterThanOrEqual(nav.y + nav.height - 1); expect(head.y).toBeLessThan(nav.y + nav.height + 40);
});
