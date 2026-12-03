// tests/offline/offline.spec.js — the single-iPad build: whole app in the page, data in IndexedDB.
// Every test gets a fresh browser context, i.e. an empty IndexedDB.
import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

// fetch through the page's patched window.fetch (-> in-page Hono app)
const api = (page, path, method = "GET", data) =>
  page.evaluate(
    async ([path, method, data]) => {
      const res = await fetch(path, {
        method,
        headers: data ? { "Content-Type": "application/json" } : {},
        body: data ? JSON.stringify(data) : undefined,
      });
      return res.status === 204 ? null : res.json();
    },
    [path, method, data],
  );

const liveState = (page) =>
  page.evaluate(
    () =>
      new Promise((res) => {
        const es = new EventSource("/api/sse");
        es.addEventListener("state", (e) => {
          es.close();
          res(JSON.parse(e.data));
        });
      }),
  );

async function boot(page) {
  await page.goto("./");
  await expect(page.getByTestId("start-session")).toBeVisible();
}

// 4 players, 1 court, everyone checked in, session started, one doubles match live
async function seedLiveGame(page) {
  const ids = [];
  for (const name of ["Ann", "Bob", "Cy", "Di"]) {
    const { player } = await api(page, "/api/players", "POST", { name, skill_level: "intermediate" });
    ids.push(player.id);
  }
  const start = Math.floor(Date.now() / 1000);
  const { session } = await api(page, "/api/sessions", "POST", {
    name: "Offline",
    scheduled_start: start,
    scheduled_end: start + 7200,
    court_count: 1,
    courts: [{ label: "Court 1", duration_minutes: 120, opens_after: 0 }],
  });
  for (const id of ids) await api(page, `/api/sessions/${session.id}/checkin`, "POST", { player_id: id });
  await api(page, `/api/sessions/${session.id}/start`, "PATCH");
  const { courts } = await liveState(page);
  await api(page, "/api/matches", "POST", {
    session_id: session.id,
    court_number: courts[0].id,
    team1_p1: ids[0],
    team1_p2: ids[1],
    team2_p1: ids[2],
    team2_p2: ids[3],
  });
  return session;
}

test("O.1 boots under the Pages subpath with no session", async ({ page }) => {
  await boot(page);
  expect(await api(page, "/api/sessions/active")).toEqual({ session: null });
});

test("O.2 a full game: start, score through the UI, every player has 1 game", async ({ page }) => {
  await boot(page);
  await seedLiveGame(page);
  await page.getByTestId("court-winner-1").first().click();
  await page.getByLabel("Team 1").fill("21");
  await page.getByLabel("Team 2").fill("15");
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(page.getByTestId("court-winner-1")).toHaveCount(0);
  const st = await liveState(page);
  expect(st.activeMatches).toHaveLength(0);
  expect(st.queue.map((e) => e.games_played)).toEqual([1, 1, 1, 1]);
});

test("O.3 data survives a reload (IndexedDB)", async ({ page }) => {
  await boot(page);
  const session = await seedLiveGame(page);
  await expect(page.getByTestId("court-winner-1").first()).toBeVisible();
  await page.reload();
  await expect(page.getByTestId("court-winner-1").first()).toBeVisible();
  const { session: active } = await api(page, "/api/sessions/active");
  expect(active.id).toBe(session.id);
});

test("O.4 works with the network off after the service worker is ready", async ({ page, context }) => {
  await boot(page);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId("start-session")).toBeVisible();
  const res = await api(page, "/api/players", "POST", { name: "Offline Olly", skill_level: "intermediate" });
  expect(res.player.name).toBe("Offline Olly");
});

test("O.5 backup then restore brings the old data back", async ({ page }, testInfo) => {
  await boot(page);
  const session = await seedLiveGame(page);
  await api(page, `/api/sessions/${session.id}/end`, "PATCH");
  await expect(page.getByTestId("offline-backup")).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("offline-backup").click(),
  ]);
  const file = testInfo.outputPath("backup.db");
  await download.saveAs(file);
  expect(readFileSync(file).subarray(0, 15).toString()).toBe("SQLite format 3");

  await api(page, "/api/players", "POST", { name: "Extra", skill_level: "intermediate" });
  const names = async () => (await api(page, "/api/players")).players.map((p) => p.name);
  expect(await names()).toContain("Extra");

  page.once("dialog", (d) => d.accept());
  await page.getByTestId("offline-restore-input").setInputFiles(file);
  await page.waitForEvent("load");
  await expect(page.getByTestId("start-session")).toBeVisible();
  const after = await names();
  expect(after).not.toContain("Extra");
  expect(after).toEqual(expect.arrayContaining(["Ann", "Bob", "Cy", "Di"]));
});

test("O.6 restoring a file that isn't a backup is refused and keeps the data", async ({ page }) => {
  await boot(page);
  await api(page, "/api/players", "POST", { name: "Keeper", skill_level: "intermediate" });
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("offline-restore-input").setInputFiles({
    name: "x.db",
    mimeType: "application/octet-stream",
    buffer: Buffer.from("not a database"),
  });
  await expect(page.getByTestId("toast")).toHaveAttribute("data-toast-type", "error");
  await page.reload();
  await expect(page.getByTestId("start-session")).toBeVisible();
  expect((await api(page, "/api/players")).players.map((p) => p.name)).toContain("Keeper");
});
