// Wait clock (net wait = now − checked_in_at − total_seconds_played), on a fake
// clock with its own temp DB: time on the setup screen before Start is not
// waiting, and a mid-match substitute is credited only the court time they
// actually played.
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
  return (clock - e.checked_in_at - e.total_seconds_played) / 60;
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
assert.equal(waitMin(entry[4]), 10, "sub waited 30→40, played 40→45");
assert.equal(waitMin(entry[0]), 5, "subbed-out player played 30→40, off since 40");
assert.equal(waitMin(entry[1]), 0, "full-game players just came off");
console.log("wait-clock.test.js: all assertions passed");
