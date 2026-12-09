// The state tables in states.js, and the DB triggers built from them: every
// listed entry transition is accepted, every unlisted one is refused, and
// match/session rewinds abort. Own temp DB, in-process.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), "qc-states-")), "t.db");
process.env.PLAYERS_PATH = "/nonexistent";
const { default: db } = await import("../db.js");
const { ENTRY, ENTRY_STATES, TRIGGERS, courtPhase, courtOpen, entryCan, matchPhase, sessionPhase } =
  await import("./states.js");

const sid = db
  .prepare("INSERT INTO sessions (name, scheduled_start, scheduled_end, court_count) VALUES ('s', 0, 1, 1)")
  .run().lastInsertRowid;
const pid = db
  .prepare("INSERT INTO players (name, skill_level, created_at) VALUES ('p', 'beginner', 0)")
  .run().lastInsertRowid;
const eid = db
  .prepare("INSERT INTO queue_entries (session_id, player_id, checked_in_at, sort_order) VALUES (?, ?, 0, 0)")
  .run(sid, pid).lastInsertRowid;
const setStatus = (s) => db.prepare("UPDATE queue_entries SET status = ? WHERE id = ?").run(s, eid);
const force = (s) => {
  db.exec("DROP TRIGGER qe_status_transition");
  setStatus(s);
  db.exec(TRIGGERS.qe_status_transition);
};

for (const from of ENTRY_STATES) {
  for (const to of ENTRY_STATES) {
    force(from);
    if (entryCan(from, to)) assert.doesNotThrow(() => setStatus(to), `${from} → ${to}`);
    else assert.throws(() => setStatus(to), /illegal queue entry transition/, `${from} → ${to}`);
  }
}
assert.deepEqual(ENTRY.away, [], "away only leaves by being replaced on arrival");

// matches: no un-ending, no un-starting, a slated row can't be ended
const mid = db
  .prepare(
    "INSERT INTO matches (session_id, court_number, format, state, team1_p1, team2_p1, started_at) VALUES (?, 1, 'singles', 'slated', ?, ?, 0)",
  )
  .run(sid, eid, eid).lastInsertRowid;
assert.throws(() => db.prepare("UPDATE matches SET ended_at = 5 WHERE id = ?").run(mid), /illegal match/);
db.prepare("UPDATE matches SET state = 'active' WHERE id = ?").run(mid);
assert.throws(() => db.prepare("UPDATE matches SET state = 'slated' WHERE id = ?").run(mid), /illegal match/);
db.prepare("UPDATE matches SET ended_at = 5 WHERE id = ?").run(mid);
assert.throws(() => db.prepare("UPDATE matches SET ended_at = NULL WHERE id = ?").run(mid), /illegal match/);
assert.equal(matchPhase(db.prepare("SELECT * FROM matches WHERE id = ?").get(mid)), "ended");

// sessions: can't pause a draft, can't un-start, can't stay paused once ended
const sess = () => db.prepare("SELECT * FROM sessions WHERE id = ?").get(sid);
assert.equal(sessionPhase(sess()), "draft");
assert.throws(() => db.prepare("UPDATE sessions SET paused_at = 1 WHERE id = ?").run(sid), /illegal session/);
db.prepare("UPDATE sessions SET started_at = 1 WHERE id = ?").run(sid);
db.prepare("UPDATE sessions SET paused_at = 2 WHERE id = ?").run(sid);
assert.equal(sessionPhase(sess()), "paused");
assert.throws(() => db.prepare("UPDATE sessions SET ended_at = 3 WHERE id = ?").run(sid), /illegal session/);
db.prepare("UPDATE sessions SET ended_at = 3, paused_at = NULL WHERE id = ?").run(sid);
assert.equal(sessionPhase(sess()), "ended");
assert.throws(
  () => db.prepare("UPDATE sessions SET started_at = NULL WHERE id = ?").run(sid),
  /illegal session/,
);

// courts
const c = { enabled: 1, active_from: 100, expires_at: 100 + 3600, active_until: null };
assert.equal(courtPhase({ ...c, enabled: 0 }, 200), "off");
assert.equal(courtPhase(c, 50), "not_open");
assert.equal(courtPhase(c, 200), "open");
assert.equal(courtPhase(c, 100 + 3600 - 60), "last_call");
assert.equal(courtPhase(c, 100 + 3600), "closed");
assert.equal(courtPhase({ ...c, expires_at: null, active_until: 300 }, 300), "closed");
assert.ok(courtOpen(c, 200) && courtOpen(c, 3650) && !courtOpen(c, 3700) && !courtOpen(c, 50));
console.log("states.test.js: all assertions passed");
