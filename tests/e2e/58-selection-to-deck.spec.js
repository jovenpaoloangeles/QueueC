// 58 — tap players in the queue, then "Add to On Deck" in the pinned selection
// bar: one lineup in tap order, no dragging. Clear drops the selection.
import { expect, test } from "../fixtures.js";
import { base, fullSetup, liveState } from "../helpers.js";

test.beforeEach(async ({ page }) => {
  const { session } = await (await page.request.get(`${base()}/api/sessions/active`)).json();
  if (session) await page.request.fetch(`${base()}/api/sessions/${session.id}/end`, { method: "PATCH" });
  await fullSetup(page);
});

test("58.1 four tapped players go On Deck in tap order", async ({ page }) => {
  const cards = page.locator("[data-entry-id]");
  await expect(page.getByTestId("selection-bar")).toHaveCount(0);
  const ids = [];
  for (const i of [3, 0, 2, 1]) {
    ids.push(Number(await cards.nth(i).getAttribute("data-entry-id")));
    await cards.nth(i).click();
  }
  await expect(page.getByTestId("selection-bar")).toContainText("4 selected");
  await page.getByTestId("selection-to-deck").click();
  await expect(page.getByTestId("toast")).toContainText("Added to On Deck");
  await expect(page.getByTestId("selection-bar")).toHaveCount(0);
  const [slate] = (await liveState(page)).slatedMatches;
  expect([slate.team1_p1, slate.team1_p2, slate.team2_p1, slate.team2_p2]).toEqual(ids);
  await expect(page.getByTestId("on-deck-count")).toHaveText("1");
});

test("58.2 fewer than 4 can't be added; Clear unselects", async ({ page }) => {
  const cards = page.locator("[data-entry-id]");
  await cards.nth(0).click();
  await cards.nth(1).click();
  await expect(page.getByTestId("selection-bar")).toContainText("2 selected · pick 4 for On Deck");
  await expect(page.getByTestId("selection-to-deck")).toBeDisabled();
  await page.getByTestId("selection-clear").click();
  await expect(page.getByTestId("selection-bar")).toHaveCount(0);
  expect((await liveState(page)).slatedMatches).toHaveLength(0);
});
