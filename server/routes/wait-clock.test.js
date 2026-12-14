// Wait clock (waitSecs in server/logic/states.js), on a fake clock with its own
// temp DB: time on the setup screen before Start is not waiting, the clock
// restarts when a player's game ends (or they're subbed out), and a pause
// freezes it.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const T0 = 1_800_000_000;
let clock = T0;
Date.now = () => clock * 1000;
const at = (min) => {
  clock = T0 + min * 60;
};
process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), "qc-wait-")), "t.db");
process.env.PLAYERS_PATH = "/nonexistent";
const { default: app } = await import("../app.js");
const { currentState } = await import("./sse.js");
const { waitSecs } = await import("../logic/states.js");

const api = async (path, method = "GET", body) =>
  (
    await app.fetch(
      new Request(`http://t/api${path}`, {
        method,
        headers: body ? { "Content-Type": "application/json" } : {},
        body: body ? JSON.stringify(body) : undefined,
      }),
    )
  ).json();
const waitMin = (entryId) => {
  const e = currentState().queue.find((q) => q.id === entryId);
  return waitSecs(clock, e) / 60;
};

const pids = [];
for (let i = 0; i < 5; i++) pids.push((await api("/players", "POST", { name: `W${i}` })).player.id);
const { session } = await api("/sessions", "POST", {
  name: "wait",
  scheduled_start: T0,
  scheduled_end: T0 + 3 * 3600,
  courts: [{ label: "C1" }],
});
const sid = session.id;
const entry = [];
for (const p of pids) entry.push((await api(`/sessions/${sid}/checkin`, "POST", { player_id: p })).entry.id);

// 30 min on the setup screen, then Start: nobody has waited yet
at(30);
await api(`/sessions/${sid}/start`, "PATCH");
for (const e of entry) assert.equal(waitMin(e), 0, "pre-start setup time is not wait");

// game 30→45; W4 waits, then subs in for W0 at 40
const { match } = await api("/matches", "POST", {
  session_id: sid,
  court_number: currentState().courts[0].id,
  format: "doubles",
  team1_p1: entry[0],
  team1_p2: entry[1],
  team2_p1: entry[2],
  team2_p2: entry[3],
});
assert.ok(match, "match started");
at(40);
await api(`/matches/${match.id}/substitute`, "PATCH", { out_entry: entry[0], in_entry: entry[4] });
at(45);
await api(`/matches/${match.id}/end`, "PATCH", { team1_score: 21, team2_score: 15 });
assert.equal(waitMin(entry[4]), 0, "the sub just came off court");
assert.equal(waitMin(entry[0]), 5, "subbed-out player played 30→40, off since 40");
assert.equal(waitMin(entry[1]), 0, "full-game players just came off");

// the clock restarts after each game — it is not the whole night's total
at(55);
assert.equal(waitMin(entry[1]), 10, "came off at 45, waiting since");
assert.equal(
  currentState().stats.avg_wait_seconds,
  600,
  "header avg uses the same clock (the 4 off at 45; W0 is resting)",
);

// a pause freezes it
await api(`/sessions/${sid}/pause`, "PATCH");
at(65);
await api(`/sessions/${sid}/resume`, "PATCH");
assert.equal(waitMin(entry[1]), 10, "10 paused minutes are not waiting");
console.log("wait-clock.test.js: all assertions passed");
