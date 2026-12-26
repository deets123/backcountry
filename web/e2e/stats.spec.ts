import { expect, test, type Page } from "@playwright/test";
import hikelog from "../src/fixtures/hikelog.json" with { type: "json" };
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
    for (const el of document.querySelectorAll<HTMLElement>("#panel button, #panel .edit-hike label, #tabs button")) { const r = el.getBoundingClientRect(); if (r.width && r.height < 43.5) out.push(`${el.id || el.textContent}: ${Math.round(r.height)} px`); }
    for (const el of document.querySelectorAll<HTMLElement>("#tabs button")) if (el.scrollWidth > el.clientWidth + 1) out.push(`${el.textContent} doesn't fit its tab`);
    return out;
  }), where).toEqual([]);
  await page.click("[data-edit]"); await expect(page.locator(".edit-hike")).toBeVisible();
  await check("as it is"); await page.addStyleTag({ content: "html, body { font-size: 24px !important } .st-hike p, .st-hike p.note, .st-totals small { font-size: 21px !important } .st-hike h3, .st-totals dd { font-size: 30px !important } #tabs button { font-size: 17px !important }" }); await check("large text");
});

const boxes = (page: Page) => page.locator(".edit-hike");
/** One hike, made here, with Stats open. */
async function oneHike(page: Page) { const net = await ownHikes(page); await saveOne(page); await markHiked(page, "2026-10-09", "2026-10-10"); await toStats(page); await expect(rows(page)).toHaveCount(1); await expect(stats(page)).not.toContainText("Not sent yet."); return net; }
const server = async (page: Page, id: string) => ((await (await page.request.get("/api/hikes")).json()).hikes as { hike_id: string; started_on: string; finished_on: string; walked_m: number | null }[]).find((h) => h.hike_id === id);

test("a hike's dates and how far are fixed, here, in Saved and on the server", async ({ page }) => {
  await oneHike(page); const id = (await rows(page).getAttribute("data-hike"))!;
  await page.click("[data-edit]"); await page.fill('.edit-hike [name="started"]', "2026-10-01"); await expect(page.locator('.edit-hike [name="finished"]')).toHaveValue("2026-10-02");
  await page.fill('.edit-hike [name="finished"]', "2026-09-01"); await page.click("#edit-save"); await expect(page.locator(".edit-hike [role=alert]")).toContainText("The finish can't be before the start."); await expect(page.locator('.edit-hike [name="started"]')).toHaveValue("2026-10-01");
  await page.fill('.edit-hike [name="finished"]', "2026-10-03"); await page.fill('.edit-hike [name="walked"]', "1.2"); await page.click("#edit-save"); await expect(boxes(page)).toHaveCount(0);
  await expect(rows(page)).toContainText("Oct 1 to Oct 3, 2026"); await expect(rows(page)).toContainText(/Stopped early, 1\.2 of [\d.]+ mi/); await expect(page.locator("h1")).toHaveText("1.2 miles hiked"); await expect(rows(page)).not.toContainText("isn't sent yet");
  await expect.poll(() => server(page, id)).toMatchObject({ started_on: "2026-10-01", finished_on: "2026-10-03", walked_m: 1.2 * 1609.344 });
  await page.click('[data-tab="saved"]'); await expect(page.locator(".saved-trip")).toContainText("Hiked Oct 1 to Oct 3, 2026, 1.2 miles of it"); await page.reload(); await expect(page.locator(".saved-trip")).toContainText("Hiked Oct 1 to Oct 3, 2026");
});

test("an edit and a removal with no signal show at once, and reach the server later", async ({ page, context }) => {
  page.on("dialog", (d) => d.accept());
  const net = await oneHike(page), id = (await rows(page).getAttribute("data-hike"))!;
  await page.click('[data-tab="saved"]'); await markHiked(page, "2026-11-01", "2026-11-02"); await toStats(page); await expect(rows(page)).toHaveCount(2); await expect(stats(page)).not.toContainText("Not sent yet."); const other = (await rows(page).first().getAttribute("data-hike"))!;
  net.down = true; await context.setOffline(true); await page.reload(); await expect(rows(page)).toHaveCount(2);
  const edit = page.locator(`[data-edit="${id}"]`); await edit.click(); await page.fill('.edit-hike [name="started"]', "2026-10-05"); await page.click("#edit-save"); await expect(rows(page).last()).toContainText("Oct 5 to Oct 6, 2026"); await expect(rows(page).last()).toContainText("Your change isn't sent yet.");
  await edit.click(); await page.fill('.edit-hike [name="started"]', "2026-10-07"); await page.click("#edit-save"); await expect(rows(page).last()).toContainText("Oct 7 to Oct 8, 2026");  // and again before it's sent
  await page.click(`[data-remove-hike="${other}"]`); await expect(rows(page)).toHaveCount(1); await page.reload(); await expect(rows(page)).toHaveCount(1); await expect(rows(page)).toContainText("Oct 7 to Oct 8, 2026");
  net.down = false; await context.setOffline(false); await expect(stats(page)).not.toContainText("isn't sent yet", { timeout: 20_000 }); await expect.poll(() => server(page, other)).toBeUndefined(); expect(await server(page, id)).toMatchObject({ started_on: "2026-10-07", finished_on: "2026-10-08" });
  await page.reload(); await expect(rows(page)).toHaveCount(1); await page.click('[data-tab="saved"]'); await expect(page.locator(".saved-trip")).toContainText("Hiked Oct 7 to Oct 8, 2026"); await expect(page.locator(".saved-trip")).not.toContainText("Nov 1");
});

test("the list arriving leaves the form being filled in alone, and so does losing the signal", async ({ page, context }) => {
  const net = await oneHike(page); let release = () => {}; net.hold = new Promise((r) => { release = r; });
  await page.reload(); await expect(rows(page)).toHaveCount(1); await page.click("[data-edit]"); await page.fill('.edit-hike [name="started"]', "2026-10-01"); await page.fill('.edit-hike [name="walked"]', "1.1"); const asked = net.asked;
  release(); net.hold = null; await page.waitForTimeout(500); expect(asked).toBeGreaterThan(0); await expect(page.locator('.edit-hike [name="walked"]')).toBeFocused();
  await page.evaluate(() => (window as unknown as { backcountry: { store: { set(p: object): void } } }).backcountry.store.set({ offline: true })); await expect(page.locator("#offline-note")).toBeVisible();
  await expect(page.locator('.edit-hike [name="started"]')).toHaveValue("2026-10-01"); await expect(page.locator('.edit-hike [name="walked"]')).toHaveValue("1.1"); await expect(page.locator('.edit-hike [value="early"]')).toBeChecked(); await expect(page.locator('.edit-hike [name="walked"]')).toBeFocused();
  await context.setOffline(false);
});

test("a hike from another device is under Hiked in Saved, can be fixed here, and goes from both", async ({ page }) => {
  page.on("dialog", (d) => d.accept());
  const net = await ownHikes(page); await saveOne(page); const run = (await page.locator("[data-open]").getAttribute("data-open"))!.replace(/-\d+$/, ""), id = crypto.randomUUID(); net.mine.add(id);
  const put = await page.request.put(`/api/hikes/${id}`, { data: { run_id: run, candidate: 1, started_on: "2026-08-01", finished_on: "2026-08-02", walked_m: null, day_ends_m: null } }); expect(put.status()).toBe(200);
  await page.reload(); await page.click('[data-filter="hiked"]'); await expect(page.locator(".saved-trip")).toContainText("Hiked Aug 1 to Aug 2, 2026");
  await toStats(page); await page.click("[data-edit]"); await page.fill('.edit-hike [name="started"]', "2026-08-03"); await page.click("#edit-save"); await expect.poll(async () => (await server(page, id))!.started_on).toBe("2026-08-03");
  await page.click("[data-remove-hike]"); await expect(page.locator("h1")).toHaveText("No hikes yet"); await expect.poll(() => server(page, id)).toBeUndefined(); await page.click("#to-saved"); await expect(page.locator(".saved-trip")).toHaveCount(0); await page.click('[data-filter="all"]'); await expect(page.locator(".saved-trip")).not.toContainText("Hiked Aug");
});

const list = hikelog.list as { hikes: { hike_id: string; started_on: string; finished_on: string }[] };
/** The server's list as it would be with these hikes: the test server's own trips have no elevation. */
const answers = (page: Page, hikes: object[]) => page.route("**/api/hikes", (route) => route.fulfill({ json: { hikes, totals: {} } }));
const strip = (page: Page) => page.locator(".sky").evaluate((el) => ({ left: Math.round(el.scrollLeft), max: el.scrollWidth - el.clientWidth }));

test("the skyline fills the width, scrolls once it's longer, opens at the newest and keeps its place", async ({ page }) => {
  await answers(page, list.hikes.slice(0, 2)); await page.goto("/#/stats"); await expect(page.locator(".sky-hike")).toHaveCount(2); expect(await strip(page)).toEqual({ left: 0, max: 0 }); const both = (await page.locator(".sky-hike").last().boundingBox())!; expect(Math.round(both.x + both.width)).toBe(390);
  const many = Array.from({ length: 5 }, (_, y) => list.hikes.map((h, i) => ({ ...h, hike_id: `${y}-${i}`, started_on: `${2026 - y}${h.started_on.slice(4)}`, finished_on: `${2026 - y}${h.finished_on.slice(4)}`, length_m: 30000 }))).flat();
  await page.unroute("**/api/hikes"); await answers(page, many); await page.reload(); await expect(page.locator(".sky-hike")).toHaveCount(30); const at = await strip(page); expect(at.max).toBeGreaterThan(3000); expect(at.left).toBe(at.max);
  expect(await page.evaluate(() => { const p = document.querySelector("#panel")!; return document.documentElement.scrollWidth <= innerWidth && p.scrollWidth <= p.clientWidth; })).toBe(true);
  await page.locator(".sky").evaluate((el) => { el.scrollLeft = 700; }); await page.evaluate(() => (window as unknown as { backcountry: { store: { set(p: object): void } } }).backcountry.store.set({ offline: true })); await expect(page.locator("#offline-note")).toBeVisible(); expect((await strip(page)).left).toBe(700);
  await page.unroute("**/api/hikes"); await answers(page, many.slice(1)); await page.click('[data-tab="stats"]'); await expect(page.locator(".sky-hike")).toHaveCount(29); expect((await strip(page)).left).toBe(700);
  await page.locator(".sky-hike").nth(3).click({ position: { x: 5, y: 170 }, force: true }); const picked = (await page.locator(".sky-hike").nth(3).getAttribute("data-to"))!; await expect(page.locator(`.st-hike[data-hike="${picked}"]`)).toBeInViewport();
});

test("300 hikes open and scroll without a pause", async ({ page }) => {
  const many = Array.from({ length: 300 }, (_, i) => { const h = list.hikes[i % 6]!, y = 2026 - Math.floor(i / 30); return { ...h, hike_id: `h${i}`, started_on: `${y}${h.started_on.slice(4)}`, finished_on: `${y}${h.finished_on.slice(4)}` }; });
  await answers(page, many); await page.goto("/#/saved"); await expect(page.locator("h1")).toHaveText("Saved trips"); await page.waitForTimeout(500);
  const took = await page.evaluate(async () => { const t = performance.now(); document.querySelector<HTMLElement>('[data-tab="stats"]')!.click(); await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0))); return Math.round(performance.now() - t); });
  await expect(page.locator(".st-hike")).toHaveCount(300); test.info().annotations.push({ type: "ms to open 300 hikes", description: String(took) }); console.log(`300 hikes opened in ${took} ms`); expect(took).toBeLessThan(1000);
});

for (const page_ of ["stats", "explore"]) test(`the Friends tab appears on ${page_} once the server says it's the beta`, async ({ page }) => {
  await page.route("**/api/me", async (route) => { await new Promise((r) => setTimeout(r, 400)); await route.fulfill({ json: { beta: true, login: "me@x.com", name: null } }); }); await page.route(/\/api\/(friends|trips|hikes)/, (route) => route.fulfill({ json: route.request().url().endsWith("hikes") ? { hikes: [], totals: {} } : [] }));
  if (page_ === "explore") await page.addInitScript(() => localStorage.setItem("backcountry.v1", JSON.stringify({ region: "dolly_sods", asked: { region: "dolly_sods", regionName: "Dolly Sods", filters: {}, destination: null } })));
  await page.goto(`/#/${page_}`); await expect(page.locator(`#${page_}`)).toBeVisible(); await expect(page.locator('[data-tab="friends"]')).toBeVisible(); await expect(page).toHaveURL(new RegExp(`#/${page_}`)); await expect(page.locator('#tabs [aria-current="page"]')).toHaveAttribute("data-tab", page_);
});

// --- what the review found ---
test("a hike removed with no signal stays gone when the list was read just before the server heard of it", async ({ page, context }) => {
  page.on("dialog", (d) => d.accept());
  const net = await oneHike(page), id = (await rows(page).getAttribute("data-hike"))!; net.down = true; await context.setOffline(true); await page.click("[data-remove-hike]"); await expect(rows(page)).toHaveCount(0);
  // the server reads its list, then removes the hike; the answer to the removal arrives first
  let read = () => {}, removed = () => {}; const wasRead = new Promise<void>((r) => { read = r; }), wasRemoved = new Promise<void>((r) => { removed = r; }); let lists = 0;
  await page.route("**/api/hikes/*", async (route) => { if (route.request().method() !== "DELETE") return route.fallback(); await wasRead; await route.fulfill({ response: await route.fetch() }); removed(); });
  await page.route("**/api/hikes", async (route) => { const real = await route.fetch(), all = await real.json() as { hikes: { hike_id: string }[] }; if (!lists++) { read(); await wasRemoved; await new Promise((r) => setTimeout(r, 300)); } await route.fulfill({ response: real, json: { ...all, hikes: all.hikes.filter((h) => h.hike_id === id) } }).catch(() => {}); });
  await page.evaluate(() => { const w = window as unknown as { back: string[] }; w.back = []; new MutationObserver(() => { document.querySelectorAll<HTMLElement>(".st-hike").forEach((e) => w.back.push(e.dataset.hike!)); }).observe(document.body, { childList: true, subtree: true }); });
  net.down = false; await context.setOffline(false); await expect.poll(() => lists).toBeGreaterThan(1); await page.waitForTimeout(500); await expect(rows(page)).toHaveCount(0); expect(await page.evaluate(() => (window as unknown as { back: string[] }).back)).toEqual([]); expect(await server(page, id)).toBeUndefined();
});

test("a hike that couldn't be sent goes once the server answers again, with no word from the phone's network", async ({ page }) => {
  const net = await ownHikes(page); await saveOne(page); net.down = true; await markHiked(page, "2026-10-09", "2026-10-10"); await toStats(page); await expect(stats(page)).toContainText("Not sent yet."); const id = (await rows(page).getAttribute("data-hike"))!;
  net.down = false; await page.click('[data-tab="stats"]'); await expect(stats(page)).not.toContainText("Not sent yet."); expect(await server(page, id)).toMatchObject({ started_on: "2026-10-09" });
});

test("a form being filled in on the first visit, with no signal, is left alone when it returns", async ({ page, context }) => {
  const net = await ownHikes(page); net.down = true; await saveOne(page); await context.setOffline(true); await markHiked(page, "2026-10-09", "2026-10-10"); await page.goto("/#/stats"); await page.reload(); await expect(stats(page)).toContainText("Stats need a connection the first time.", { timeout: 10_000 });
  await page.click("[data-edit]"); await page.fill('.edit-hike [name="started"]', "2026-10-01"); await page.fill('.edit-hike [name="walked"]', "1.1"); net.down = false; await context.setOffline(false);
  await expect(page.locator("h1")).toContainText("miles hiked", { timeout: 20_000 }); await expect(page.locator('.edit-hike [name="started"]')).toHaveValue("2026-10-01"); await expect(page.locator('.edit-hike [name="walked"]')).toHaveValue("1.1"); await expect(page.locator('.edit-hike [name="walked"]')).toBeFocused();
});

test("on a phone two people use, Saved waits to know who it is", async ({ page }) => {
  const me = (login: string, wait = 0) => page.route("**/api/me", async (route) => { await new Promise((r) => setTimeout(r, wait)); await route.fulfill({ json: { beta: true, login, name: null } }).catch(() => {}); });
  await page.route(/\/api\/(friends|trips)/, (route) => route.fulfill({ json: route.request().method() === "GET" ? [] : { ok: true } })); await ownHikes(page); await me("me@x.com"); await saveOne(page); await markHiked(page, "2026-10-09", "2026-10-10"); await expect(page.locator(".saved-trip")).toContainText("Hiked Oct 9");
  for (const [login, theirs, shared] of [["kim@x.com", false, false], ["me@x.com", true, true], ["kim@x.com", false, true]] as const) {
    await page.unroute("**/api/me"); await me(login, 1500); if (login === "kim@x.com") await page.route("**/api/hikes", (route) => route.fulfill({ json: { hikes: [], totals: {} } }), { times: 5 }); else { await page.unroute("**/api/hikes"); await page.route("**/api/hikes", (route) => route.abort()); }
    await page.reload(); await expect(page.locator(".saved-trip")).toBeVisible(); await page.waitForTimeout(300);
    if (shared) await expect(page.locator(".saved-trip")).not.toContainText("Hiked Oct 9");  // not known yet
    await page.waitForTimeout(2200); if (theirs) await expect(page.locator(".saved-trip")).toContainText("Hiked Oct 9"); else await expect(page.locator(".saved-trip")).not.toContainText("Hiked Oct 9");
  }
});

// --- PR 30 review ---
for (const [what, fails] of [["the hike log can't be read", "hikes"], ["the server won't say who it is", "me"]] as const) test(`someone else on this phone never sees the last person's hikes when ${what}`, async ({ page }) => {
  await page.route(/\/api\/(friends|trips)/, (route) => route.fulfill({ json: [] })); await page.route("**/api/me", (route) => route.fulfill({ json: { beta: true, login: "me@x.com", name: null } })); await answers(page, list.hikes); await page.goto("/#/stats"); await expect(rows(page)).toHaveCount(6); await page.waitForTimeout(300);
  await page.addInitScript(() => { const w = window as unknown as { seen: number }; w.seen = 0; new MutationObserver(() => { w.seen = Math.max(w.seen, document.querySelectorAll(".st-hike").length); }).observe(document, { childList: true, subtree: true }); });
  await page.unroute("**/api/me"); await page.unroute("**/api/hikes"); await page.route("**/api/hikes", (route) => route.fulfill({ status: 503, json: { error: "Your hike log can't be read right now." } }));
  await page.route("**/api/me", async (route) => { await new Promise((r) => setTimeout(r, 1500)); await route.fulfill(fails === "me" ? { status: 403, json: { error: "This login isn't on the list." } } : { json: { beta: true, login: "kim@x.com", name: null } }).catch(() => {}); });
  await page.reload(); await expect(stats(page)).toContainText(fails === "me" ? "This login isn't on the list." : "Your hike log can't be read right now.", { timeout: 10_000 }); await page.waitForTimeout(500); expect(await page.evaluate(() => (window as unknown as { seen: number }).seen)).toBe(0);
});
