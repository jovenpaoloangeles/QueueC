// 55 — "prepared for the worst": what a real event throws at the UI. Two QM
// devices fighting over one match, Wi-Fi dropping out, the server erroring,
// a reload mid-game, double taps, hostile names and a packed phone screen.
import { expect, test } from "../fixtures.js";
import { base, endMatch, expectMatchLive, fullSetup, liveState, seedLiveMatch } from "../helpers.js";

const INTERS = ["Inter C1", "Inter C2", "Inter C3", "Inter C4"];
const EIGHT = [...INTERS, "Upper D1", "Upper D2", "Upper D3", "Upper D4"];

const api = async (page, path, method = "GET", data) => {
  const res = await page.request.fetch(`${base()}${path}`, { method, data });
  return { status: res.status(), ...(await res.json().catch(() => ({}))) };
};
const gamesOf = async (page, name) => (await liveState(page)).queue.find((e) => e.name === name).games_played;

test.beforeEach(async ({ page }) => {
  const { session } = await (await page.request.get(`${base()}/api/sessions/active`)).json();
  if (session) await page.request.fetch(`${base()}/api/sessions/${session.id}/end`, { method: "PATCH" });
});

test("55.1 two QMs score the same game — the stale form closes, game counts once", async ({
  page,
  browser,
  baseURL,
}) => {
  await fullSetup(page, { courts: 1, playerNames: INTERS });
  await seedLiveMatch(page);
  const ctx = await browser.newContext({ baseURL });
  const other = await ctx.newPage();
  await other.goto("/");
  await expectMatchLive(other);

  // both open the score form; this device confirms first
  await other.getByTestId("court-winner-1").first().click();
  await expect(other.getByRole("dialog")).toBeVisible();
  await endMatch(page, null, { team1: 21, team2: 12 });
  await expect(page.getByTestId("court-winner-1")).toHaveCount(0);

  // the other device's form goes away with the match — no stale second score
  await expect(other.getByRole("dialog")).toHaveCount(0);
  await expect(other.getByTestId("court-winner-1")).toHaveCount(0);
  expect(await gamesOf(page, "Inter C1")).toBe(1);
  await ctx.close();
});

test("55.2 a double-tapped Confirm records the game once", async ({ page }) => {
  await fullSetup(page, { courts: 1, playerNames: INTERS });
  await seedLiveMatch(page);
  await page.getByTestId("court-winner-1").first().click();
  await page.getByLabel("Team 2").fill("17");
  await page.getByRole("button", { name: "Confirm" }).dblclick();
  await expect(page.getByTestId("court-winner-1")).toHaveCount(0);
  expect(await gamesOf(page, "Inter C1")).toBe(1);
});

test("55.3 Wi-Fi drops out: the screen catches up when it is back", async ({ page }) => {
  const { session } = await fullSetup(page, { courts: 1, playerNames: INTERS });
  await page.context().setOffline(true);
  // another device keeps working meanwhile
  const { players } = await api(page, "/api/players");
  const late = players.find((p) => p.name === "Pro F1");
  await api(page, `/api/sessions/${session.id}/checkin`, "POST", { player_id: late.id });
  await page.context().setOffline(false);
  await expect(page.locator("[data-entry-id]").filter({ hasText: "Pro F1" })).toHaveCount(1, {
    timeout: 15000,
  });
  await expect(page.getByTestId("sse-reconnecting")).toHaveCount(0);
});

test("55.4 the server errors on Start match: toast, no crash, retry works", async ({ page }) => {
  await fullSetup(page, { courts: 1, playerNames: INTERS });
  let fail = true;
  await page.route(/\/api\/matches$/, (route) =>
    fail && route.request().method() === "POST"
      ? route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"disk full"}' })
      : route.continue(),
  );
  for (let i = 0; i < 4; i++) await page.locator("[data-entry-id]").nth(i).click();
  await page.getByRole("button", { name: "Start Match" }).first().click();
  await page.getByTestId("start-confirm-yes").click();
  await expect(page.getByTestId("toast")).toContainText("disk full");
  await expect(page.getByTestId("court-winner-1")).toHaveCount(0);
  await expect(page.locator("[data-entry-id]")).toHaveCount(4); // app still alive, nobody lost

  fail = false;
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Start Match" }).first().click();
  await page.getByTestId("start-confirm-yes").click();
  await expectMatchLive(page);
});

test("55.5 reload mid-game keeps the court, queue and clock", async ({ page }) => {
  await fullSetup(page, { courts: 2, playerNames: EIGHT });
  await seedLiveMatch(page);
  const before = await liveState(page);
  await page.reload();
  await expectMatchLive(page);
  const after = await liveState(page);
  expect(after.activeMatches.map((m) => m.id)).toEqual(before.activeMatches.map((m) => m.id));
  expect(after.activeMatches[0].started_at).toBe(before.activeMatches[0].started_at);
  expect(after.queue.map((e) => `${e.id}:${e.status}`)).toEqual(
    before.queue.map((e) => `${e.id}:${e.status}`),
  );
});

test("55.6 a hostile player name renders as plain text", async ({ page }) => {
  const evil = '<img src=x onerror="window.__pwned=1">';
  const { player } = await api(page, "/api/players", "POST", { name: evil, skill_level: "intermediate" });
  const { session } = await fullSetup(page, { courts: 1, playerNames: INTERS });
  await api(page, `/api/sessions/${session.id}/checkin`, "POST", { player_id: player.id });
  await expect(page.locator("[data-entry-id]").filter({ hasText: evil })).toHaveCount(1);
  expect(await page.evaluate(() => window.__pwned)).toBeUndefined();
  await expect(page.locator("img[src='x']")).toHaveCount(0);
});

test("55.7 a pause on one device blocks scoring on another until resume", async ({
  page,
  browser,
  baseURL,
}) => {
  const { session } = await fullSetup(page, { courts: 1, playerNames: INTERS });
  await seedLiveMatch(page);
  await page.getByTestId("court-winner-1").first().click();
  await expect(page.getByRole("dialog")).toBeVisible();
  const ctx = await browser.newContext({ baseURL });
  const other = await ctx.newPage();
  await other.goto("/");
  await api(other, `/api/sessions/${session.id}/pause`, "PATCH");

  await page.getByLabel("Team 2").fill("10");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("toast")).toContainText("paused");
  await expect(page.getByRole("dialog")).toBeVisible(); // score kept for after the resume
  expect(await gamesOf(page, "Inter C1")).toBe(0);

  await api(other, `/api/sessions/${session.id}/resume`, "PATCH");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => gamesOf(page, "Inter C1")).toBe(1);
  await ctx.close();
});

test("55.8 the session is ended from another device mid-game", async ({ page, browser, baseURL }) => {
  const { session } = await fullSetup(page, { courts: 1, playerNames: INTERS });
  await seedLiveMatch(page);
  const ctx = await browser.newContext({ baseURL });
  const other = await ctx.newPage();
  await other.goto("/");
  await api(other, `/api/sessions/${session.id}/end`, "PATCH");
  // this device drops back to setup without a crash
  await expect(page.getByTestId("court-winner-1")).toHaveCount(0);
  await expect(page.locator("[data-entry-id]")).toHaveCount(0);
  expect((await api(page, "/api/sessions/active")).session ?? null).toBeNull();
  await ctx.close();
});

test("55.9 a packed event on a phone: 24 players, 4 courts, nothing spills sideways", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 740 });
  const { players } = await api(page, "/api/players");
  const names = players.slice(0, 24).map((p) => p.name);
  await fullSetup(page, { courts: 4, playerNames: names });
  await page.getByTestId("btn-smart-match").click();
  for (let i = 1; i <= 4; i++) {
    await page.getByRole("button", { name: "Start match" }).first().click();
    const yes = page.getByTestId("start-confirm-yes");
    if (await yes.isVisible().catch(() => false)) await yes.click();
    await expect.poll(async () => (await liveState(page)).activeMatches.length).toBe(i);
  }
  await expect.poll(async () => (await liveState(page)).activeMatches.length).toBe(4);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
