// 57 — Import players on the setup screen from a text or JSON roster file.
import { expect, test } from "../fixtures.js";
import { base, createSession, poolRow } from "../helpers.js";

test.beforeEach(async ({ page }) => {
  const { session } = await (await page.request.get(`${base()}/api/sessions/active`)).json();
  if (session) await page.request.fetch(`${base()}/api/sessions/${session.id}/end`, { method: "PATCH" });
});

const pick = (page, name, text) =>
  page
    .getByTestId("import-players-input")
    .setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });

test("57.1 text roster: preview, import, everyone selected", async ({ page }) => {
  const tag = `T${Date.now().toString(36)}`;
  await createSession(page);
  await expect(page.getByText("0 selected")).toBeVisible();
  // "Beginner B1" is a fixture player → already registered, still selected
  await pick(page, "roster.txt", `name,skill\n${tag} Ana, beginner\n${tag} Ben\nBeginner B1\n`);
  await expect(page.getByTestId("import-dialog")).toBeVisible();
  await expect(page.getByTestId("import-summary")).toContainText("2 new · 1 already registered");
  await page.getByTestId("import-confirm").click();
  await expect(page.getByTestId("import-dialog")).toBeHidden();
  await expect(page.getByText("3 selected")).toBeVisible();
  for (const n of [`${tag} Ana`, `${tag} Ben`, "Beginner B1"]) {
    await expect(poolRow(page, n)).toHaveAttribute("aria-checked", "true");
  }
});

test("57.2 JSON roster with an unknown skill; a bad file only shows an error", async ({ page }) => {
  const tag = `J${Date.now().toString(36)}`;
  await createSession(page);
  await pick(page, "bad.json", '{"oops": true}');
  await expect(page.getByText(/Couldn't read that file/)).toBeVisible();
  await expect(page.getByTestId("import-dialog")).toBeHidden();

  await pick(
    page,
    "roster.json",
    JSON.stringify([
      { name: `${tag} Cy`, skill_level: "expert" },
      { name: `${tag} Di`, skill: "wizard" },
    ]),
  );
  await expect(page.getByTestId("import-notes")).toContainText(`Unknown skill for ${tag} Di`);
  await page.getByTestId("import-confirm").click();
  await expect(page.getByText("2 selected")).toBeVisible();
  const { players } = await (await page.request.get(`${base()}/api/players`)).json();
  expect(players.find((p) => p.name === `${tag} Di`).skill_level).toBe("intermediate");
});
