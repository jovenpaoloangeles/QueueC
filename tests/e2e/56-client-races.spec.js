// 56 — Client races: Edit courts vs another device, Extend double tap,
// `e` shortcut team names, "All here" with a failing check-in.
import { expect, test } from "../fixtures.js";
import { base, fullSetup, liveState, seedLiveMatch } from "../helpers.js";

const FOUR = ["Inter C1", "Inter C2", "Inter C3", "Inter C4"];

const api = (page, path, method, data) => page.request.fetch(`${base()}${path}`, { method, data });
const openEditor = async (page) => {
  await page.getByTestId("courts-edit").click();
  await expect(page.getByTestId("courts-edit-dialog")).toBeVisible();
  return page.getByTestId("courts-edit-row");
};

test.beforeEach(async ({ page }) => {
  const { session } = await (await page.request.get(`${base()}/api/sessions/active`)).json();
  if (session) await page.request.fetch(`${base()}/api/sessions/${session.id}/end`, { method: "PATCH" });
});

test("56.1 Edit courts doesn't revert a change made elsewhere", async ({ page }) => {
  await fullSetup(page, { courts: 2, playerNames: FOUR });
  const rows = await openEditor(page);
  const { courts } = await liveState(page);
  await api(page, `/api/courts/${courts[1].id}`, "PATCH", { label: "Elsewhere" });
  await rows.nth(0).getByLabel("Court name").fill("Renamed");
  await page.getByTestId("courts-edit-save").click();
  await expect(page.getByTestId("courts-edit-dialog")).toHaveCount(0);
  const after = (await liveState(page)).courts;
  expect(after.map((c) => c.label)).toEqual(["Renamed", "Elsewhere"]);
});

test("56.2 Edit courts survives a court deleted elsewhere", async ({ page }) => {
  await fullSetup(page, { courts: 2, playerNames: FOUR });
  const rows = await openEditor(page);
  const { courts } = await liveState(page);
  await api(page, `/api/courts/${courts[1].id}`, "DELETE");
  await rows.nth(0).getByLabel("Court name").fill("Renamed");
  await page.getByTestId("courts-edit-save").click();
  await expect(page.getByTestId("toast").first()).toHaveAttribute("data-toast-type", "success");
  await expect(page.getByTestId("courts-edit-dialog")).toHaveCount(0);
});

test("56.3 Extend double tap adds one hour", async ({ page }) => {
  await fullSetup(page, { courts: 1, playerNames: FOUR });
  const { courts } = await liveState(page);
  const now = () => Math.floor(Date.now() / 1000);
  await api(page, `/api/courts/${courts[0].id}`, "PATCH", { expires_at: now() - 60 });
  const btn = page.getByTestId("btn-extend-court").first();
  await expect(btn).toBeVisible();
  await btn.dblclick();
  await expect
    .poll(async () => (await liveState(page)).courts[0].expires_at > now(), { timeout: 5000 })
    .toBe(true);
  const left = (await liveState(page)).courts[0].expires_at - now();
  expect(left).toBeGreaterThan(3500);
  expect(left).toBeLessThanOrEqual(3600);
});

test("56.4 e shows team names", async ({ page }) => {
  await fullSetup(page, { courts: 1, playerNames: FOUR });
  await seedLiveMatch(page);
  await page.keyboard.press("e");
  await expect(page.getByRole("dialog")).toContainText("Inter C1");
  await expect(page.getByRole("dialog")).toContainText("Inter C4");
});

test("56.5 All here reports skipped players", async ({ page }) => {
  await fullSetup(page, { playerNames: FOUR, away: ["Pro F1", "Pro F2", "Upper D1"] });
  const st = await liveState(page);
  const f2 = st.queue.find((e) => e.name === "Pro F2").player_id;
  await page.route("**/api/sessions/*/checkin", (route) =>
    route.request().postDataJSON()?.player_id === f2
      ? route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' })
      : route.continue(),
  );
  await page.getByTestId("away-all").click();
  await expect(page.getByTestId("toast").first()).toContainText("Pro F2");
  await expect(page.getByTestId("toast").first()).toHaveAttribute("data-toast-type", "error");
  await expect(page.getByTestId("away-chip")).toHaveCount(1);
});
