// Before you go with lines from web pages, results that keep their address, and trips recognized as saved.
import { expect, type Page, test } from "@playwright/test";
import { mapTiles, openTrip, planGrid, resultCards, resultsShown, saveOne } from "./helpers";

const FS = "https://www.fs.usda.gov/dolly";
const answer = (over: object = {}) => ({ status: "ready", month: "2026-12", checked_at: "2026-12-25T16:47:22Z", message: null, checking: false, found: { permit: false, closure: true, rule: true, fee: false },
  items: [{ kind: "rule", quote: "Groups over 10 persons are prohibited in the Wilderness.", title: "Dolly Sods Wilderness | Forest Service", site: "fs.usda.gov", url: FS, source: "official", page_date: null },
    { kind: "closure", quote: "Forest Road 75 will close to vehicles on December 1 for repairs.", title: "Road to Dolly Sods closing", site: "wvpublic.org", url: "https://www.wvpublic.org/a", source: "news", page_date: "2026-12-01" }], ...over });
/** The server's web answers, by hand: the test server has no search key. Each answer is for the month asked for. */
async function web(page: Page, say: (month: string, n: number) => object | { fail: number; error: string }) {
  const log = { asked: [] as string[], again: 0, down: false };
  await page.route("**/web-notices**", async (route) => {
    if (log.down) return route.abort();
    const post = route.request().method() === "POST", month = post ? route.request().postDataJSON().month as string : new URL(route.request().url()).searchParams.get("month")!;
    if (post) log.again++; else log.asked.push(month);
    const a = say(month, log.asked.length + log.again) as { fail?: number; error?: string };
    await route.fulfill(a.fail ? { status: a.fail, json: { error: a.error } } : { json: { month, ...a } });
  });
  return log;
}
const said = (page: Page) => page.locator(".b-said"), box = (page: Page) => page.locator(".b-web");
async function toBefore(page: Page) { await planGrid(page); await openTrip(page); await page.click("#open-before"); await expect(page.getByRole("heading", { name: "Before you go" })).toBeVisible(); }
test.beforeEach(async ({ context }) => { await mapTiles(context); await context.clock.setSystemTime(new Date("2026-12-26T12:00:00")); });

test("web lines come in while it looks, under the page each is on, and nothing is asked for before", async ({ page }) => {
  const log = await web(page, (month, n) => (n < 3 ? answer({ month, status: "pending", checked_at: null, items: [], checking: true }) : answer({ month })));
  await planGrid(page); await openTrip(page); await expect(page.locator("#open-before")).toBeVisible(); expect(log.asked).toEqual([]);  // each check uses the month's searches
  await page.click("#open-before"); await expect(said(page)).toContainText("Looking at web pages for December 2026."); await expect(page.locator("#web-again")).toHaveCount(0);
  const picker = page.locator("#web-month"); await picker.focus(); await picker.evaluate((e) => { (window as unknown as { picker: Element }).picker = e; });
  await expect(box(page)).toContainText("“Groups over 10 persons are prohibited in the Wilderness.”", { timeout: 20_000 }); await expect(picker).toBeFocused(); expect(await page.evaluate(() => (window as unknown as { picker: Element }).picker.isConnected)).toBe(true);  // else a phone's open picker closes, and the pick is lost
  expect(log.asked).toEqual(["2026-12", "2026-12", "2026-12"]);
  await expect(box(page)).toContainText("fs.usda.gov, page date unknown"); await expect(box(page).getByRole("heading", { name: "Local news, not official" })).toBeVisible(); await expect(box(page)).toContainText("Nothing found about permits or fees. There may still be some.");
  await expect(box(page).getByRole("link", { name: "Dolly Sods Wilderness | Forest Service" })).toHaveAttribute("href", FS); await expect(page.locator("#before-page h2").last()).toHaveText("Still unknown");
  await page.click("#close-before"); await expect(page.locator("#open-before")).toContainText("On the web: 1 line about closures, 1 more");
});

test("another month asks for that month, and Check again says when it's too soon", async ({ page }) => {
  const log = await web(page, (month, n) => (n === 3 ? { fail: 429, error: "This area was checked less than an hour ago. Try again later." } : answer({ month })));
  await toBefore(page); await expect(box(page)).toContainText("For December 2026, checked Dec 25, 2026."); await page.selectOption("#web-month", "2027-04"); await expect(box(page)).toContainText("For April 2027"); expect(log.asked).toEqual(["2026-12", "2027-04"]);
  await page.click("#web-again"); await expect(said(page)).toContainText("checked less than an hour ago"); expect(log.again).toBe(1); await expect(box(page)).toContainText("Groups over 10");
  await page.click("#close-before"); await page.click("#open-before"); await expect(page.locator("#web-month")).toHaveValue("2027-04");
});

test("a server without a search key says web pages aren't checked", async ({ page }) => {
  await toBefore(page); await expect(said(page)).toHaveText("Web pages aren't checked on this server."); await expect(page.locator("#web-month")).toHaveCount(0);
});

test("a saved trip keeps the lines and its month for offline", async ({ page, context }) => {
  const log = await web(page, (month) => answer({ month })); await saveOne(page); await expect.poll(() => log.asked).toEqual(["2026-12"]);  // once, for the copy
  await page.click("[data-open]"); await expect(page.locator("#open-before")).toContainText("On the web: 1 line about closures, 1 more"); await page.click("#open-before"); await page.selectOption("#web-month", "2027-05"); await expect(box(page)).toContainText("For May 2027");
  await page.waitForTimeout(300); log.down = true; await context.setOffline(true); await page.reload(); await expect(box(page)).toContainText("For May 2027, checked Dec 25, 2026."); await expect(box(page)).toContainText("Groups over 10"); await expect(page.locator("#web-month, #web-again")).toHaveCount(0);
});

test("the page fits a small phone with long names, and its controls are big enough to tap", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 }); const long = "Monongahela".repeat(6);
  await web(page, (month) => answer({ month, items: [{ ...answer().items[0], title: long, quote: `${long} is closed.`, kind: "closure" }] })); await toBefore(page); await expect(box(page)).toContainText(long);
  expect(await page.evaluate(() => { const p = document.querySelector("#panel, .panel")!; return p.scrollWidth - p.clientWidth; })).toBeLessThanOrEqual(0);
  for (const id of ["#web-month", "#web-again"]) expect((await page.locator(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test("a reload on the results keeps them, and Back still leads to the planner", async ({ page }) => {
  await planGrid(page); await expect(page).toHaveURL(/#\/results\/[\w-]+$/); const names = await resultCards(page).allInnerTexts();
  await page.reload(); await resultsShown(page); expect(await resultCards(page).allInnerTexts()).toEqual(names); await openTrip(page, 2); await page.goBack(); await resultsShown(page); await page.goBack(); await expect(page.locator("#generate")).toBeVisible();
});

test("a trip saved from an earlier search is shown as saved by the next one, and opens as it was saved", async ({ page }) => {
  await saveOne(page); const id = await page.locator("[data-open]").first().getAttribute("data-open");
  await planGrid(page); await expect(page).not.toHaveURL(new RegExp(id!.replace(/-1$/, ""))); await expect(resultCards(page).locator(".card-save.on")).toHaveCount(1);
  await page.locator("#results .feed-card", { has: page.locator(".card-save.on") }).locator(".card-open").click(); await expect(page).toHaveURL(new RegExp(`#/trip/${id!.replace(/-1$/, "")}/1$`)); await expect(page.locator("#saved-line")).toBeVisible();
  await page.goBack(); await resultsShown(page); page.on("dialog", (d) => void d.accept()); await resultCards(page).locator(".card-save.on").click(); await expect(resultCards(page).locator(".card-save.on")).toHaveCount(0);
});

test("the tab someone is on by keyboard keeps the focus when the page changes under it", async ({ page }) => {
  await page.goto("/#/saved"); const stats = page.locator('[data-tab="stats"]'); await stats.focus(); await page.keyboard.press("Enter"); await expect(page).toHaveURL(/#\/stats$/); await expect(stats).toHaveAttribute("aria-current", "page"); await expect(stats).toBeFocused();
});

test("typing where to go before the areas have loaded isn't interrupted when they do", async ({ page }) => {
  let go = () => {}; const held = new Promise<void>((r) => { go = r; }); await page.route("**/api/regions", async (route) => { await held; await route.continue(); });
  await page.goto("/#/search"); const box = page.locator("#area-search"); await box.click(); await page.keyboard.type("al"); go(); await expect(page.locator("#keep-area")).toBeVisible(); await expect(box).toBeFocused(); await page.keyboard.type("um"); await expect(box).toHaveValue("alum");
});

test("an answer arriving on the trip page changes its row, and nothing under a finger", async ({ page }) => {
  let ready = false; await web(page, (month) => (ready ? answer({ month }) : answer({ month, status: "pending", checked_at: null, items: [], checking: true })));
  await toBefore(page); await expect(said(page)).toContainText("Looking"); await page.click("#close-before"); const save = page.locator("#save-offline"); await save.focus(); const at = (await save.boundingBox())!;
  await page.mouse.move(at.x + 20, at.y + 10); await page.mouse.down(); ready = true; await expect(page.locator("#open-before")).toContainText("On the web: 1 line about closures, 1 more", { timeout: 9000 }); await expect(save).toBeFocused(); await page.mouse.up(); await expect(page.locator("#saved-line")).toBeVisible({ timeout: 60_000 });
});

test("a trip deleted while it's saved again stays deleted", async ({ page }) => {
  await saveOne(page); await page.click("[data-open]"); await expect(page.locator("#saved-line")).toBeVisible(); let go = () => {}; const held = new Promise<void>((r) => { go = r; }); await page.route(/basemap\.nationalmap\.gov/, async (route) => { await held; await route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }).catch(() => {}); });
  await page.evaluate(() => { const { actions, store } = (window as unknown as { backcountry: { actions: { save(): Promise<void> }; store: { get(): { saving: unknown } } } }).backcountry; void actions.save(); return store.get().saving; });
  await page.evaluate(() => { location.hash = "#/saved"; }); await expect(page.locator(".saved-trip")).toHaveCount(1); page.on("dialog", (d) => void d.accept()); await page.locator("[data-more]").first().click(); await page.locator("[data-delete]").first().click(); await expect(page.locator(".saved-trip")).toHaveCount(0);
  go(); await page.waitForTimeout(1500); await expect(page.locator(".saved-trip")).toHaveCount(0); expect((await page.locator("#status").allInnerTexts()).join()).not.toMatch(/Saved|cancelled/); await page.reload(); await expect(page.getByText("No saved trips yet")).toBeVisible();
});

test("an address of results that aren't there any more says so plainly", async ({ page }) => {
  await page.goto("/#/results/gone123"); await expect(page.locator("#status")).toContainText("Those results aren't on the server any more."); await expect(page.locator("#status")).not.toContainText("Loading"); await expect(page.locator("#status")).toContainText("Those results");
});

test("a tab tapped while Saved is still reading its list isn't undone by it", async ({ page }) => {
  await page.addInitScript(() => {  // the tap lands exactly while the page's own read of the list is on its way
    const real = IDBObjectStore.prototype.getAll; let n = 0;
    IDBObjectStore.prototype.getAll = function (...a: Parameters<typeof real>) { if (this.name === "trips" && ++n === 3) void Promise.resolve().then(() => document.querySelector<HTMLElement>('[data-tab="stats"]')!.click()); return real.apply(this, a); };
  });
  await page.goto("/#/saved"); await expect(page).toHaveURL(/#\/stats$/); await page.waitForTimeout(500); await expect(page).toHaveURL(/#\/stats$/); await expect(page.locator('[data-tab="stats"]')).toHaveAttribute("aria-current", "page");
});

test("typing on: what's said is about the text that was looked for, and an older search that failed doesn't hide the newer answer", async ({ page }) => {
  const place = (name: string) => ({ kind: "place", ref: `node/${name.length}`, name, type_label: "Cliff", state: "Tennessee", bbox: [-79.4, 39, -79.35, 39.05], center: [-79.37, 39.02] }), reply: Record<string, () => void> = {};
  await page.route("**/api/search?q=*", async (route) => {
    const q = new URL(route.request().url()).searchParams.get("q")!; if (q !== "alum cav") await new Promise<void>((done) => { reply[q] = done; });
    await route.fulfill(q === "alum cave" ? { status: 503, json: { error: "The search is busy." } } : { json: q === "alum cav" ? { results: [place("Alum Cave")], close: true } : { results: [place("Alum Cave Trail")] } });
  });
  await page.goto("/#/search"); const list = page.locator("#search-results"); await page.click("#change-area"); await page.click("#area-search"); await page.keyboard.type("alum cav"); await expect(list).toContainText("Nothing is called “alum cav”.");
  await page.keyboard.type("e"); await expect.poll(() => !!reply["alum cave"]).toBe(true); await page.keyboard.type(" trail"); await expect.poll(() => !!reply["alum cave trail"]).toBe(true);
  const failed = page.waitForResponse((r) => r.status() === 503); reply["alum cave"]!(); await failed; await page.waitForTimeout(100); await expect(list).toContainText("Nothing is called “alum cav”."); await expect(list).not.toContainText("busy");
  reply["alum cave trail"]!(); await expect(list.locator("[data-result]")).toHaveText([/Alum Cave Trail/]); await expect(list).not.toContainText("Nothing is called");
});

test("a slow search says it's searching, keeps the earlier results, and stops saying so when it's answered, fails or is left", async ({ page }) => {
  const cave = { kind: "place", ref: "node/7", name: "Alum Cave", type_label: "Cliff", state: "Tennessee", bbox: [-79.4, 39, -79.35, 39.05], center: [-79.37, 39.02] }; let reply = (_: { status?: number; json: object }) => {};
  await page.route("**/api/search?q=*", async (route) => { const quick = new URL(route.request().url()).searchParams.get("q") === "alum cave"; await route.fulfill(quick ? { json: { results: [cave] } } : await new Promise((r) => { reply = r; })); });
  await page.goto("/#/search"); const list = page.locator("#search-results"), box = page.locator("#area-search"), slow = list.getByText("Searching for"); await page.click("#change-area"); await box.click(); await page.keyboard.type("alum cave"); await expect(list.locator("[data-result]")).toHaveCount(1); await expect(slow).toHaveCount(0);
  await page.keyboard.type(" bluffs"); await expect(list).toContainText("Searching for “alum cave bluffs”…"); await expect(list.locator("[data-result]")).toHaveCount(1); await expect(box).toBeFocused();
  reply({ json: { results: [cave], close: true } }); await expect(list).toContainText("Nothing is called “alum cave bluffs”."); await expect(slow).toHaveCount(0);
  await page.keyboard.type("x"); await expect(slow).toHaveCount(1); reply({ status: 503, json: { error: "The search is busy." } }); await expect(list).toContainText("The search is busy."); await expect(slow).toHaveCount(0);
  await page.keyboard.type("y"); await expect(slow).toHaveCount(1); await box.fill(""); await expect(slow).toHaveCount(0); await expect(list.locator("[data-known]").first()).toBeVisible();
});

test("a page drawn again during a search shows its answer, and doesn't go on saying it's searching", async ({ page }) => {
  type Win = { backcountry: { store: { set(s: object): void } } }; const cave = { kind: "place", ref: "node/7", name: "Alum Cave", type_label: "Cliff", state: "Tennessee", bbox: [-79.4, 39, -79.35, 39.05], center: [-79.37, 39.02] }; let reply: (() => void) | null = null;
  await page.route("**/api/search?q=*", async (route) => { await new Promise<void>((r) => { reply = r; }); await route.fulfill({ json: { results: [cave] } }); });
  const redraw = async () => { await page.locator("#search-page").evaluate((e) => { e.setAttribute("data-old", ""); }); await page.evaluate(() => (window as unknown as Win).backcountry.store.set({ updateReady: true })); await expect(page.locator("#search-page[data-old]")).toHaveCount(0); };
  await page.goto("/#/search"); const list = page.locator("#search-results"); await page.click("#change-area"); await page.click("#area-search"); await page.keyboard.type("alum cave"); await expect(list).toContainText("Searching for “alum cave”…");
  await redraw(); await expect(list).toContainText("Searching for “alum cave”…"); reply!(); await expect(list.locator("[data-result]")).toHaveCount(1); await expect(list).not.toContainText("Searching");
});

for (const first of ["fails before", "fails after"]) test(`the same text looked for twice: an older search that ${first} the newer one is answered doesn't hide the answer`, async ({ page }) => {
  const cave = { kind: "place", ref: "node/7", name: "Alum Cave", type_label: "Cliff", state: "Tennessee", bbox: [-79.4, 39, -79.35, 39.05], center: [-79.37, 39.02] }, reply: ((a: object) => void)[] = [];
  await page.route("**/api/search?q=*", async (route) => { await route.fulfill(await new Promise<object>((r) => { reply.push(r); })); });
  const send = async (i: number, a: object) => { const back = page.waitForResponse("**/api/search?q=*"); reply[i]!(a); await back; await page.waitForTimeout(100); }, busy = { status: 503, json: { error: "The search is busy." } }, found = { json: { results: [cave] } };
  await page.goto("/#/search"); const list = page.locator("#search-results"); await page.click("#change-area"); await page.click("#area-search"); await page.keyboard.type("alum"); await expect.poll(() => reply.length).toBe(1);
  await page.keyboard.type("x"); await page.keyboard.press("Backspace"); await expect.poll(() => reply.length).toBe(2);
  if (first === "fails before") { await send(0, busy); await send(1, found); } else { await send(1, found); await send(0, busy); }
  await expect(list.locator("[data-result]")).toHaveCount(1); await expect(list).not.toContainText("busy"); await expect(list).not.toContainText("Searching");
});
