// What a review of the redesign found: each of these was wrong once.
import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.route(/basemap\.nationalmap\.gov/, (route) => route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }));
});

interface App {
  store: { get(): { view: string; region: string; selected: number; error: string | null; elevationPending: boolean; trailheads: unknown[]; run: { run_id: string; region: string; search: Record<string, unknown>; candidates: { pieces: { points: number[][] }[] }[] } | null }; set(p: object): void };
  map: { project(lon: number, lat: number): [number, number]; setTrails(fc: { attribution: string } | null): void };
}
type Win = { backcountry: App; trails: string[] };

const options = (page: Page) => page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
const runId = (page: Page) => page.evaluate(() => (window as unknown as Win).backcountry.store.get().run?.run_id);

async function results(page: Page) {
  await page.goto("/");
  await expect(options(page)).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options(page).first().getAttribute("value"))!);
  await page.fill('input[name="total"]', "2.4-5.1"); await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4"); await page.fill('input[name="maxGainDay"]', "");
  await page.click("#generate");
  await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await expect(page.locator("#open-trip")).toBeEnabled();
}
async function saveOpenTrip(page: Page) {
  await page.click("#save-offline");
  await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
}
/** The app remembers area-x, which the server lists as recent; its data is the test grid's. */
async function areaX(page: Page) {
  await page.route("**/api/regions", async (route) => {
    const body = await (await route.fetch()).json();
    body.recent_areas = [{ id: "area-x", name: "Area X", type_label: null, state: null, bbox: body.regions[0].bbox }];
    await route.fulfill({ json: body });
  });
  await page.route(/\/api\/regions\/area-x\/(trailheads|notices)/, (route) => route.continue({ url: route.request().url().replace("area-x", "dolly_sods") }));
}
/** The trip on the screen: [left, top, right, bottom]. */
const onScreen = (page: Page) => page.evaluate(() => {
  const app = (window as unknown as Win).backcountry, s = app.store.get();
  const pts = s.run!.candidates[s.selected - 1]!.pieces.flatMap((p) => p.points).map(([lon, lat]) => app.map.project(lon!, lat!));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)] as [number, number, number, number];
});

test("Before you go opened by its address in a new tab leads back out", async ({ page, context }) => {
  await results(page); await page.click("#open-trip"); await page.click("#open-before");
  const tab = await context.newPage();
  await tab.goto(page.url());
  await tab.click("#close-before"); await expect(tab.locator(".facts")).toBeVisible();
  await tab.click("#back-compare"); await expect(tab.locator(".card").first()).toBeVisible();
});

test("going back to a trip from an older search keeps the newest results", async ({ page }) => {
  await results(page);
  await page.click("#open-trip");
  const older = await runId(page);
  await page.fill("#chat-input", "make day 1 shorter"); await page.click("#chat-send");
  await page.click("[data-run]");
  await expect.poll(async () => { const id = await runId(page); return id !== older && id !== "partial"; }, { timeout: 30_000 }).toBe(true);
  await expect(page.locator("#open-trip")).toBeEnabled({ timeout: 30_000 });
  const newer = await runId(page);
  await page.goBack(); await expect(page.locator(".facts")).toBeVisible(); expect(await runId(page)).toBe(older);
  await page.goForward(); await expect(page.locator(".card").first()).toBeVisible();
  expect(await runId(page)).toBe(newer);
});

test("Explore loads its area again after a search result that couldn't be opened", async ({ page }) => {
  let first = true;
  await page.route(/\/regions\/dolly_sods\/trails$/, async (route) => { if (first) { first = false; await new Promise((r) => setTimeout(r, 1500)); } await route.continue(); });
  await page.route("**/api/areas", (route) => route.fulfill({ status: 500, json: { error: "That area couldn't be set up." } }));
  await page.goto("/");
  await expect(page.locator("#status")).toContainText("Loading trails");
  await page.click("#plan-here");
  await expect(page.locator("#status")).toContainText("couldn't be set up");
  await page.waitForTimeout(1800);  // the first load's answer comes, too late to count
  await page.click('[data-tab="explore"]');
  await expect(options(page)).not.toHaveCount(0);
});

test("an area whose trails come before its elevation ends ready to plan", async ({ page }) => {
  let ready = false;
  const bbox = { south: 39, west: -79.4, north: 39.05, east: -79.35 };
  await page.route("**/api/areas", (route) => route.fulfill({ json: { area_id: "area-x", name: "Area X", status: "trails", message: "Adding elevation", bbox } }));
  await page.route("**/api/areas/area-x/status", (route) => route.fulfill({ json: { status: ready ? "ready" : "trails", message: null, name: "Area X", bbox } }));
  await page.route(/\/api\/regions\/area-x\//, (route) => route.continue({ url: route.request().url().replace("area-x", "dolly_sods") }));
  await page.goto("/"); await expect(options(page)).not.toHaveCount(0);
  await page.click("#plan-here");
  await expect(page.locator("#panel")).toContainText("Adding elevation…"); await expect(page.locator("#generate")).toBeDisabled();
  ready = true;
  await expect(page.locator("#generate")).toBeEnabled({ timeout: 8000 });
});

test("a saved trip from another area keeps its own trail lines, and Explore gets its area's back", async ({ page }) => {
  await results(page); await page.click("#open-trip"); await saveOpenTrip(page);
  await areaX(page);
  await page.route(/\/api\/regions\/area-x\/trails$/, async (route) => {
    const body = await (await route.fetch({ url: route.request().url().replace("area-x", "dolly_sods") })).json();
    await new Promise((r) => setTimeout(r, 1500));  // after the trip has opened
    await route.fulfill({ json: { ...body, attribution: "AREA-X" } });
  });
  await page.evaluate(() => { const k = "backcountry.v1"; localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)!), region: "area-x" })); });
  await page.addInitScript(() => {
    const w = window as unknown as Win; let app: App | undefined; w.trails = [];
    Object.defineProperty(w, "backcountry", { get: () => app, set: (a: App) => { app = a; const real = a.map.setTrails; a.map.setTrails = (fc) => { w.trails.push(fc?.attribution ?? "none"); real(fc); }; } });
  });
  await page.reload();
  await expect(page.locator("#saved-line")).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as Win).backcountry.store.get().trailheads.length), { timeout: 10_000 }).toBeGreaterThan(0);
  const last = () => page.evaluate(() => (window as unknown as Win).trails.at(-1));
  expect(await last()).toBeDefined(); expect(await last()).not.toBe("AREA-X");
  await page.click("#back-compare"); await page.click('[data-tab="explore"]');
  await expect(page.locator("#generate")).toBeVisible();
  await expect.poll(last).toBe("AREA-X");
});

test("resizing the panel fits the trip only until the user moves the map", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });  // no glide after the drag, so what's measured has settled
  await results(page); await page.click("#open-trip"); await page.waitForTimeout(700);
  const before = await onScreen(page);
  await page.click("#sheet-handle"); await page.click("#sheet-handle"); await page.waitForTimeout(700);  // half, full, collapsed: refitted to the bigger map
  expect(await onScreen(page)).not.toEqual(before);
  await page.mouse.move(200, 300); await page.mouse.down(); await page.mouse.move(120, 220, { steps: 5 }); await page.waitForTimeout(120); await page.mouse.up();
  await page.waitForTimeout(700);
  const mine = await onScreen(page);
  await page.click("#sheet-handle"); await page.waitForTimeout(700);
  const after = await onScreen(page);
  for (const i of [0, 1, 2, 3] as const) expect(Math.abs(after[i] - mine[i])).toBeLessThan(2);
});

test("on a phone held sideways the map still moves to the trip", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 340 });
  const warnings: string[] = []; page.on("console", (m) => { if (/cannot fit/i.test(m.text())) warnings.push(m.text()); });
  await results(page); await page.click("#open-trip"); await page.waitForTimeout(700);
  const [l, t, r, b] = await onScreen(page);
  expect(l).toBeGreaterThanOrEqual(0); expect(t).toBeGreaterThanOrEqual(0); expect(r).toBeLessThanOrEqual(844); expect(b).toBeLessThanOrEqual(340);
  expect(warnings).toEqual([]);
});

test("GPX and Chat land below the day buttons, not under them", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await results(page); await page.click("#open-trip");
  await page.addStyleTag({ content: "#panel::after { content: ''; display: block; height: 900px; }" });  // room to scroll either to the top
  for (const [button, target] of [["#to-files", "#files"], ["#to-chat", "#chat"]] as const) {
    await page.click(button);
    const nav = (await page.locator(".day-nav").boundingBox())!, box = (await page.locator(target).boundingBox())!;
    expect(box.y, target).toBeGreaterThanOrEqual(nav.y + nav.height - 1); expect(box.y, target).toBeLessThan(nav.y + nav.height + 40);
  }
});

test("the picked day's button stays in view, and so does a half-typed message", async ({ page }) => {
  await results(page); await page.click("#open-trip");
  await page.addStyleTag({ content: ".day-nav button { min-width: 220px !important; }" });
  await page.fill("#chat-input", "make day 2 shorter");
  const inView = async () => { const b = (await page.locator('[data-day="2"]').boundingBox())!; return b.x >= 0 && b.x + b.width <= 390; };
  await page.click('[data-day="2"]');
  await expect(page.locator('[data-day="2"]')).toHaveAttribute("aria-pressed", "true"); expect(await inView()).toBe(true);
  await expect(page.locator("#chat-input")).toHaveValue("make day 2 shorter");
  await page.click("#open-before"); await page.click("#close-before"); await expect(page.locator(".facts")).toBeVisible();
  expect(await inView()).toBe(true); await expect(page.locator("#chat-input")).toHaveValue("make day 2 shorter");
});

test("park notices are asked for again on coming back to a trip that was waiting for them", async ({ page }) => {
  let asked = 0, pending = true;
  await page.route(/\/api\/runs\/[^/]+\/notices/, (route) => { asked++; return route.fulfill({ json: { pending, notices: [] } }); });
  await results(page); await page.click("#open-trip");
  await expect.poll(() => asked).toBe(1);
  await expect(page.locator("#open-before")).toContainText(/checking/i);
  await page.goBack(); await page.goBack(); await expect(page.locator("#generate")).toBeVisible();
  await page.waitForTimeout(5500);  // the asking stops while the trip isn't open
  pending = false; const before = asked;
  await page.goForward(); await expect(page.locator(".card").first()).toBeVisible(); await page.goForward(); await expect(page.locator(".facts")).toBeVisible();
  await expect.poll(() => asked).toBeGreaterThan(before);
  await expect(page.locator("#open-before")).not.toContainText(/checking/i);
});

test("Explore opened offline fills in when the server answers", async ({ page, context }) => {
  await results(page); await page.click("#open-trip"); await saveOpenTrip(page);
  await page.waitForFunction(() => navigator.serviceWorker?.controller != null);
  await page.goto("/#/explore"); await expect(page.locator("#generate")).toBeVisible();
  let calls = 0;
  await context.route("**/api/regions", async (route) => { if (++calls === 1) return route.abort(); await new Promise((r) => setTimeout(r, 1500)); await route.continue(); });
  await page.reload();
  await expect(page.locator("#offline-note")).toBeVisible();
  await expect(page.locator("#offline-note")).toHaveCount(0, { timeout: 10_000 });
  await expect(options(page)).not.toHaveCount(0);
});
