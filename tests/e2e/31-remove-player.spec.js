// Remove-from-pool (check-in undo): the queue card's Remove action arms a
// confirm dialog — Keep aborts, Confirm DELETEs the entry and the card leaves
// the grid. The server-side 409-playing guard is covered API-level in
// server/routes/queue-remove.test.js; playing cards never render the button.
import { expect, test } from "../fixtures.js";
import { base, fullSetup, getQueueNames, liveState, startDoubles } from "../helpers.js";

test.beforeEach(async ({ page }) => {
  const { session } = await (await page.request.get(`${base()}/api/sessions/active`)).json();
  if (session) await page.request.fetch(`${base()}/api/sessions/${session.id}/end`, { method: "PATCH" });
  await fullSetup(page);
});

test("31.1 Remove asks for confirmation; Keep aborts", async ({ page }) => {
  const before = await getQueueNames(page);
  await page.getByTestId("remove-player").first().click();
  const dialog = page.getByTestId("remove-player-dialog");
  await expect(dialog).toBeVisible();
  await page.getByTestId("remove-player-abort").click();
  await expect(dialog).not.toBeVisible();
  expect(await getQueueNames(page)).toEqual(before);
});

test("31.2 Confirm removes the player from the pool", async ({ page }) => {
  const name = (await getQueueNames(page))[0].trim();
  await page.getByTestId("remove-player").first().click();
  await page.getByTestId("remove-player-confirm").click();
  await expect(page.getByTestId("remove-player-dialog")).not.toBeVisible();
  // the card leaves the grid entirely — not merely disabled
  await expect(page.locator("[data-entry-id]").filter({ hasText: name })).toHaveCount(0);
  expect(await getQueueNames(page)).not.toContain(name);
});

test("31.3 playing cards offer no Remove; resting cards do", async ({ page }) => {
  await startDoubles(page);
  await expect(page.locator("[data-playing-id]").getByTestId("remove-player")).toHaveCount(0); // the 4 on court
  await page.getByTestId("rest-toggle").first().click();
  await expect(page.locator("[data-resting-id]")).toBeVisible();
  await expect(page.locator("[data-resting-id]").getByTestId("remove-player")).toHaveCount(1);
});

test("31.4 a player removed on another device leaves the selection and an open Remove dialog", async ({
  page,
}) => {
  const cards = page.locator("[data-entry-id]");
  const ids = [];
  for (const i of [0, 1, 2]) {
    ids.push(Number(await cards.nth(i).getAttribute("data-entry-id")));
    await cards.nth(i).click();
  }
  await expect(page.getByTestId("selection-count")).toContainText("3");
  await page.request.fetch(`${base()}/api/queue/${ids[1]}`, { method: "DELETE" });
  await expect(page.getByTestId("selection-bar")).toContainText("2 selected");

  // Remove dialog open on a card that another device then removes: it closes
  await cards
    .filter({ has: page.getByTestId("remove-player") })
    .nth(3)
    .getByTestId("remove-player")
    .click();
  await expect(page.getByTestId("remove-player-dialog")).toBeVisible();
  const target = (await page.getByTestId("remove-player-dialog").textContent()).match(/Remove (.+)\?/)[1];
  const entry = (await liveState(page)).queue.find((e) => e.name === target);
  await page.request.fetch(`${base()}/api/queue/${entry.id}`, { method: "DELETE" });
  await expect(page.getByTestId("remove-player-dialog")).toHaveCount(0);
});
