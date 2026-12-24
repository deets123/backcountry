import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ context }) => {
  await context.route(/basemap\.nationalmap\.gov/, (route) => route.fulfill({ status: 200, contentType: "image/png", path: "e2e/tile.png", headers: { "access-control-allow-origin": "*" } }));
});
type Win = { backcountry: { store: { get(): { view: string; run: { run_id: string; request: { daily: number[] } } } } } };
const runId = (page: Page) => page.evaluate(() => (window as unknown as Win).backcountry.store.get().run.run_id);

async function openChat(page: Page) {
  await page.goto("/");
  const options = page.locator("select[name='trailhead'] optgroup[label='Other start points from the data'] option");
  await expect(options).not.toHaveCount(0);
  await page.selectOption('select[name="trailhead"]', (await options.first().getAttribute("value"))!);
  await page.fill('input[name="total"]', "2.4-5.1"); await page.fill('input[name="nights"]', "1");
  await page.fill('input[name="daily"]', "0.5-4"); await page.fill('input[name="maxGainDay"]', "");
  await page.click("#generate"); await expect(page.locator(".card")).toHaveCount(3, { timeout: 30_000 });
  await page.click("#open-trip"); await page.click("#to-chat");
  await expect(page).toHaveURL(/\/1\/chat$/); await expect(page.locator("#chat-input")).toBeVisible();
}
async function ask(page: Page, text = "make day 1 shorter") { await page.fill("#chat-input", text); await page.keyboard.press("Enter"); }

test("a change suggested in chat comes back as a trip, and nothing changes until it's taken", async ({ page }) => {
  await openChat(page);
  const mine = await runId(page);
  await ask(page);
  await expect(page.locator(".change")).toContainText("Miles per day: 0.5-4 mi → 0.5-3 mi"); await expect(page.locator("#chat-log")).toContainText("This lowers the most miles allowed in a day.");
  await page.click("[data-find]");
  const card = page.locator("#chat-log .trip-card"); await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#chat-log")).toContainText(/Here's one: \d+\.\d miles|the trip you already have/); expect(await runId(page)).toBe(mine);
  await expect(card).toBeInViewport();
  await page.click("[data-use]"); await expect(page.locator(".facts")).toBeVisible();
  expect(await runId(page)).not.toBe(mine); expect(await page.evaluate(() => (window as unknown as Win).backcountry.store.get().run.request.daily)).toEqual([0.5, 3]);
  await page.goBack(); await expect(page.locator("#chat-log .trip-card")).toBeVisible(); expect(await runId(page)).toBe(mine);  // the conversation is still there
  await page.click("#leave-chat"); await expect(page.locator(".facts")).toBeVisible(); expect(await runId(page)).toBe(mine);
});

test("leaving while it thinks or searches takes nobody's page over, and the answers wait", async ({ page }) => {
  await page.route("**/api/chat", async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue(); });
  await openChat(page); await ask(page);
  await expect(page.locator(".thinking")).toBeVisible(); await page.click("#leave-chat"); await expect(page.locator(".facts")).toBeVisible();
  await page.waitForTimeout(1800); await expect(page.locator(".facts")).toBeVisible();
  await page.click("#to-chat"); await page.click("[data-find]"); await page.click("#leave-chat");
  await page.waitForTimeout(4000); await expect(page.locator(".facts")).toBeVisible();
  await page.click("#to-chat"); await expect(page.locator("#chat-log .trip-card")).toBeVisible({ timeout: 30_000 });
});

test("typing goes on while an answer arrives", async ({ page }) => {
  let release = () => {}; const held = new Promise<void>((r) => { release = r; });
  await page.route("**/api/chat", async (route) => { await held; await route.continue(); });
  await openChat(page); await ask(page);
  await page.locator("#chat-input").pressSequentially("and a l"); release();
  await expect(page.locator(".change")).toBeVisible(); await expect(page.locator("#chat-input")).toBeFocused();
  await page.locator("#chat-input").pressSequentially("onger day 2"); await expect(page.locator("#chat-input")).toHaveValue("and a longer day 2");
});

test("no trip that fits, and no connection, are said in the conversation", async ({ page, context }) => {
  await openChat(page); await ask(page);
  await page.route(/\/api\/plans\/[0-9a-f]+$/, (route) => route.request().method() === "GET" ? route.fulfill({ json: { status: "failed", message: "No loop fits those miles from this start.", run: null } }) : route.continue());
  await page.click("[data-find]"); await expect(page.locator(".change")).toContainText("No loop fits those miles from this start."); await expect(page.locator("[data-find]")).toHaveText("Try again");
  await page.click("[data-keep]"); await expect(page.locator(".change")).toContainText("Kept your trip.");
  await context.setOffline(true); await ask(page, "which day is hardest?");
  await expect(page.locator("#chat-status")).toBeVisible(); await expect(page.locator("#chat-log")).toContainText("which day is hardest?");
});

test("the message bar stays above a keyboard, and nothing scrolls sideways at 320 px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 }); await openChat(page);
  for (let i = 0; i < 3; i++) { await ask(page); await expect(page.locator(".change")).toHaveCount(i + 1); }
  const inside = async (h: number) => { const b = (await page.locator(".composer").boundingBox())!; return b.y >= 0 && b.y + b.height <= h; };
  expect(await inside(568)).toBe(true); await expect(page.locator(".change").last()).toBeInViewport();
  await page.setViewportSize({ width: 320, height: 300 }); await page.locator("#chat-input").focus();  // the page made shorter by a keyboard
  await expect.poll(() => inside(300)).toBe(true);
  expect(await page.evaluate(() => { const p = document.querySelector("#panel")!; return document.documentElement.scrollWidth <= innerWidth && p.scrollWidth <= p.clientWidth; })).toBe(true);
  for (const el of await page.locator("#panel button:visible").all()) { const b = await el.boundingBox(); if (b) expect(b.height, await el.innerText()).toBeGreaterThanOrEqual(43.5); }
});

test("a trip card scrolled behind the message bar doesn't take its taps", async ({ page }) => {
  await openChat(page); await ask(page); await page.click("[data-find]"); await expect(page.locator("[data-use]")).toBeVisible({ timeout: 30_000 });
  await page.addStyleTag({ content: "#chat-log { padding: 900px 0; }" });  // room to scroll the card behind the bar
  for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(size);
    const covered = await page.evaluate(() => {
      const panel = document.querySelector("#panel")!, out: string[] = [];
      for (let y = 0; y <= panel.scrollHeight; y += 8) { panel.scrollTop = y; const b = document.querySelector(".chat-bar")!.getBoundingClientRect();
        for (let x = b.left + 5; x < b.right; x += 20) for (let v = b.top + 3; v < b.bottom - 1; v += 10) { const el = document.elementFromPoint(x, v); if (el && !el.closest(".chat-bar")) out.push(el.outerHTML.slice(0, 60)); } }
      return out; });
    expect(covered).toEqual([]);
    expect(await page.evaluate(() => { const b = document.querySelector(".chat-bar")!.getBoundingClientRect(), s = document.querySelector("#sheet")!.getBoundingClientRect(); return Math.round(s.bottom - b.bottom); })).toBe(0);  // nothing shows below it
  }
});

test("an answer, or the signal coming back, never touches a form being filled in elsewhere", async ({ page }) => {
  let release = () => {}; const held = new Promise<void>((r) => { release = r; });
  await page.route("**/api/chat", async (route) => { await held; await route.continue(); });
  await openChat(page); await ask(page); await page.click("#leave-chat"); await page.click("#back-compare"); await page.click('[data-tab="explore"]');
  const total = page.locator('input[name="total"]'); await total.fill("12-1");
  await page.evaluate(() => window.dispatchEvent(new Event("online"))); await page.waitForTimeout(400); await expect(total).toHaveValue("12-1"); await expect(total).toBeFocused();
  release(); await page.waitForTimeout(800); await expect(total).toHaveValue("12-1"); await expect(total).toBeFocused();
});

test("reading further up isn't interrupted while an answer is on its way", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 420 }); await openChat(page);
  for (let i = 0; i < 3; i++) { await ask(page); await expect(page.locator(".change")).toHaveCount(i + 1); }
  await page.route("**/api/chat", () => {}); await ask(page, "one more"); await expect(page.locator(".thinking")).toBeVisible();
  await page.locator("#panel").evaluate((el) => { el.scrollTop = 0; });
  await page.evaluate(() => (window as unknown as { backcountry: { store: { set(p: object): void } } }).backcountry.store.set({ saving: { id: "x-1", done: 1, total: 9, failed: 0 } }));
  await page.waitForTimeout(200); expect(await page.locator("#panel").evaluate((el) => el.scrollTop)).toBe(0);
});

test("a search on Explore that the chat stopped says so there", async ({ page }) => {
  await openChat(page); await ask(page); await expect(page.locator("[data-find]")).toBeVisible(); await page.click("#leave-chat"); await page.click("#back-compare"); await page.click('[data-tab="explore"]');
  await page.route(/\/api\/plans\/[0-9a-f]+$/, (route) => route.request().method() === "GET" ? route.fulfill({ json: { status: "searching", run: null } }) : route.continue());
  await page.click("#generate"); await expect(page.locator("#status")).toContainText("Searching"); await page.evaluate(() => { location.hash = location.hash; });
  await page.goBack(); await page.click("#open-trip"); await page.click("#to-chat"); await page.click("[data-find]"); await page.waitForTimeout(2500);
  await page.click("#leave-chat"); await page.click("#back-compare"); await page.click('[data-tab="explore"]'); await expect(page.locator("#status")).toContainText("That search was stopped for the one in your chat.");
});
