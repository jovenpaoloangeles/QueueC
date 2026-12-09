// 59 — a waiting player is never hidden from the queue by a draft that isn't
// on screen: a court draft whose court got taken, or the On Deck builder after
// the deck is collapsed.
import { readFileSync } from "node:fs";
import { expect, test } from "../fixtures.js";
import { base, fullSetup, liveState } from "../helpers.js";

const NAMES = JSON.parse(readFileSync(new URL("../fixtures/players.json", import.meta.url), "utf8"))
  .slice(0, 16)
  .map((p) => p.name);

/** waiting entries with no card anywhere — neither the queue nor a visible draft */
async function unseen(page) {
  const st = await liveState(page);
  const out = [];
  for (const e of st.queue.filter((q) => q.status === "waiting")) {
    const inQueue = await page.locator(`[data-entry-id="${e.id}"]`).count();
    const anywhere = await page.getByText(e.name, { exact: true }).count();
    if (!inQueue && !anywhere) out.push(e.name);
  }
  return out;
}

test.beforeEach(async ({ page }) => {
  const { session } = await (await page.request.get(`${base()}/api/sessions/active`)).json();
  if (session) await page.request.fetch(`${base()}/api/sessions/${session.id}/end`, { method: "PATCH" });
  await fullSetup(page, { playerNames: NAMES });
});

test("59.1 Smart Match draft on a court that then starts a deck lineup returns its players", async ({
  page,
}) => {
  await page.getByTestId("btn-smart-match").click();
  await expect.poll(async () => (await liveState(page)).slatedMatches.length).toBeGreaterThan(0);
  const st = await liveState(page);
  await page.request.fetch(`${base()}/api/matches/${st.slatedMatches[0].id}/start`, {
    method: "POST",
    data: { court_id: st.courts[0].id },
  });
  await expect.poll(async () => (await liveState(page)).activeMatches.length).toBe(1);
  await expect.poll(() => unseen(page)).toEqual([]);
});

test("59.2 builder players show in the queue while the deck is collapsed", async ({ page }) => {
  if (
    !(await page
      .getByTestId("ondeck-body")
      .isVisible()
      .catch(() => false))
  )
    await page.getByTestId("ondeck-collapse").click();
  await page.getByTestId("ondeck-builder-toggle").click();
  await page.getByTestId("ondeck-smart-add").click();
  await expect(page.locator('[data-testid^="ondeck-new-clear-"]')).toHaveCount(4);
  const queued = await page.locator("[data-entry-id]").count();
  await page.getByTestId("ondeck-collapse").click();
  await expect(page.locator("[data-entry-id]")).toHaveCount(queued + 4);
  expect(await unseen(page)).toEqual([]);
  // reopening restores the lineup being built (and hides them from the queue again)
  await page.getByTestId("ondeck-collapse").click();
  await expect(page.locator('[data-testid^="ondeck-new-clear-"]')).toHaveCount(4);
  await expect(page.locator("[data-entry-id]")).toHaveCount(queued);
});
