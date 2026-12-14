import { Hono } from "hono";
import db, { resetPlayersToPreset } from "../db.js";
import { broadcast } from "./sse.js";

const router = new Hono();

router.get("/active", (c) => {
  const session = db
    .prepare("SELECT * FROM sessions WHERE ended_at IS NULL ORDER BY started_at DESC LIMIT 1")
    .get();
  return c.json({ session: session ?? null });
});

// v1.3 history list: ended sessions, newest first, with card aggregates.
router.get("/", (c) => {
  const sessions = db
    .prepare(
      "SELECT id, name, scheduled_start, ended_at, court_count FROM sessions WHERE ended_at IS NOT NULL ORDER BY ended_at DESC",
    )
    .all();
  const players = db.prepare("SELECT COUNT(DISTINCT player_id) AS n FROM queue_entries WHERE session_id = ?");
  const matches = db.prepare(
    "SELECT COUNT(*) AS n FROM matches WHERE session_id = ? AND state = 'active' AND ended_at IS NOT NULL",
  );
  const shuttles = db.prepare(
    `SELECT COALESCE((SELECT SUM(m.new_shuttles) FROM matches m WHERE m.session_id = s.id), 0) + s.shuttles_extra AS n
     FROM sessions s WHERE s.id = ?`,
  );
  for (const s of sessions) {
    s.players = players.get(s.id).n;
    s.matches = matches.get(s.id).n;
    s.shuttles_total = shuttles.get(s.id).n;
  }
  return c.json({ sessions });
});

router.post("/", async (c) => {
  const {
    name,
    scheduled_start,
    scheduled_end,
    court_count,
    courts,
    checkin_order,
    max_consecutive,
    rest_games,
    points_to_win,
  } = await c.req.json().catch(() => ({}));
  if (typeof name !== "string" || !name.trim()) {
    return c.json({ error: "Name is required" }, 400);
  }
  const count = Array.isArray(courts) && courts.length > 0 ? courts.length : (court_count ?? 2);
  if (!Number.isInteger(count) || count < 1 || count > 16) {
    return c.json({ error: "court_count must be an integer 1–16" }, 400);
  }
  for (const [n, v] of [
    ["scheduled_start", scheduled_start],
    ["scheduled_end", scheduled_end],
  ]) {
    // NOT NULL columns: missing binds NULL → 500, so a missing value is 400 too
    if (!Number.isInteger(v)) {
      return c.json({ error: `${n} must be epoch seconds` }, 400);
    }
  }
  if (checkin_order != null && !["alphabetical", "arrival"].includes(checkin_order)) {
    return c.json({ error: "checkin_order must be 'alphabetical' or 'arrival'" }, 400);
  }
  const maxConsec = max_consecutive ?? 2;
  if (!Number.isInteger(maxConsec) || maxConsec < 1 || maxConsec > 5) {
    return c.json({ error: "max_consecutive must be an integer 1–5" }, 400);
  }
  const restGames = rest_games ?? 0;
  if (!Number.isInteger(restGames) || restGames < 0 || restGames > 3) {
    return c.json({ error: "rest_games must be an integer 0–3" }, 400);
  }
  const pointsToWin = points_to_win ?? 31;
  if (![11, 15, 21, 31].includes(pointsToWin)) {
    return c.json({ error: "points_to_win must be one of 11, 15, 21, 31" }, 400);
  }
  if (Array.isArray(courts) && courts.some((cfg) => cfg?.label != null && typeof cfg.label !== "string")) {
    return c.json({ error: "court label must be text" }, 400);
  }
  const order = checkin_order ?? "alphabetical";

  // seed courts (custom configuration array or default Court 1..N)
  const insertCourt = db.prepare(
    "INSERT INTO courts (session_id, label, duration_minutes, active_from, active_until, opens_after) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const lastInsertRowid = db.transaction(() => {
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO sessions (name, scheduled_start, scheduled_end, court_count, checkin_order, max_consecutive, rest_games, points_to_win) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(name, scheduled_start, scheduled_end, count, order, maxConsec, restGames, pointsToWin);
    if (Array.isArray(courts) && courts.length > 0) {
      courts.forEach((cfg, idx) => {
        const label = (cfg?.label ?? "").trim() || `Court ${idx + 1}`;
        const dur =
          cfg?.duration_minutes != null && cfg?.duration_minutes !== "" ? Number(cfg.duration_minutes) : null;
        const from = cfg?.active_from != null && cfg?.active_from !== "" ? Number(cfg.active_from) : null;
        const until = cfg?.active_until != null && cfg?.active_until !== "" ? Number(cfg.active_until) : null;
        const opens = cfg?.opens_after != null && cfg?.opens_after !== "" ? Number(cfg.opens_after) : null;
        insertCourt.run(lastInsertRowid, label, dur, from, until, opens);
      });
    } else {
      for (let i = 1; i <= count; i++) {
        insertCourt.run(lastInsertRowid, `Court ${i}`, null, null, null, null);
      }
    }
    return lastInsertRowid;
  })();

  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(lastInsertRowid);
  broadcast();
  return c.json({ session }, 201);
});

router.patch("/:id/start", (c) => {
  const id = c.req.param("id");
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.ended_at) return c.json({ error: "Session already ended" }, 400);
  if (session.started_at != null) return c.json({ error: "Session already started" }, 400);
  const now = Math.floor(Date.now() / 1000);
  db.prepare("UPDATE sessions SET started_at = ? WHERE id = ?").run(now, id);
  // time on the setup screen isn't waiting: wait clocks start at Start
  db.prepare("UPDATE queue_entries SET checked_in_at = ? WHERE session_id = ? AND checked_in_at < ?").run(
    now,
    id,
    now,
  );
  // Staggered starts: a court with opens_after opens that many minutes after the
  // session start (lazy — availability is just active_from <= now everywhere it's
  // checked). Offsets anchor to the SCHEDULED start while it's still in the
  // future (the setup screen shows clock times — "9:00 AM" must mean 9:00 AM
  // even if Start is pressed early); otherwise to the actual start. Each court's
  // rental clock anchors to ITS OWN open time; no-offset courts are as before.
  const base0 = Math.max(now, session.scheduled_start ?? now);
  const updateCourt = db.prepare("UPDATE courts SET active_from = ?, expires_at = ? WHERE id = ?");
  for (const court of db.prepare("SELECT * FROM courts WHERE session_id = ?").all(id)) {
    const opensAt =
      court.opens_after != null && court.opens_after > 0 && court.active_from == null
        ? base0 + court.opens_after * 60
        : court.active_from;
    const base = opensAt != null && opensAt > now ? opensAt : now;
    const expires =
      court.duration_minutes != null && court.duration_minutes > 0 && court.expires_at == null
        ? base + court.duration_minutes * 60
        : court.expires_at;
    updateCourt.run(opensAt, expires, court.id);
  }
  const updated = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  broadcast();
  return c.json({ session: updated });
});

// Pause: freeze every clock by pinning SSE serverTime to paused_at (clients'
// countdowns stop for free). Resume shifts pause-anchored timestamps forward by
// the pause delta so all time math (net wait, match duration, court rental)
// continues as if no time passed.
router.patch("/:id/pause", (c) => {
  const id = c.req.param("id");
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.ended_at) return c.json({ error: "Session already ended" }, 400);
  if (session.started_at == null) return c.json({ error: "Session not started" }, 400);
  if (session.paused_at != null) return c.json({ error: "Session already paused" }, 400);
  const now = Math.floor(Date.now() / 1000);
  db.prepare("UPDATE sessions SET paused_at = ? WHERE id = ?").run(now, id);
  broadcast();
  return c.json({ session: db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) });
});

router.patch("/:id/resume", (c) => {
  const id = c.req.param("id");
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.ended_at != null) return c.json({ error: "Session already ended" }, 409);
  if (session.paused_at == null) return c.json({ error: "Session is not paused" }, 400);
  const now = Math.floor(Date.now() / 1000);
  const delta = now - session.paused_at;
  db.transaction(() => {
    // Clamped shift: writes made DURING the pause (check-ins, match starts) are
    // pinned to resume-now instead of being pushed into the future, which would
    // make wait clocks and match durations go negative.
    db.prepare("UPDATE queue_entries SET checked_in_at = min(checked_in_at + ?, ?) WHERE session_id = ?").run(
      delta,
      now,
      id,
    );
    db.prepare(
      "UPDATE queue_entries SET last_played_at = min(last_played_at + ?, ?) WHERE session_id = ? AND last_played_at IS NOT NULL",
    ).run(delta, now, id);
    // Ended matches keep their true timestamps — duration already fixed.
    db.prepare(
      "UPDATE matches SET started_at = min(started_at + ?, ?) WHERE session_id = ? AND ended_at IS NULL",
    ).run(delta, now, id);
    db.prepare(
      "UPDATE courts SET active_from = active_from + ? WHERE session_id = ? AND active_from IS NOT NULL",
    ).run(delta, id);
    db.prepare(
      "UPDATE courts SET expires_at = expires_at + ? WHERE session_id = ? AND expires_at IS NOT NULL",
    ).run(delta, id);
    // started_at shifts unclamped — it always predates the pause, and shifting
    // it is what keeps the header elapsed pill continuous across the break.
    db.prepare("UPDATE sessions SET paused_at = NULL, started_at = started_at + ? WHERE id = ?").run(
      delta,
      id,
    );
  })();
  broadcast();
  return c.json({ session: db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) });
});

// v1.6 payments: whole-peso court fee (session total) and per-shuttle price;
// split 'equal' = everything shared evenly, 'per_game' = court fee evenly +
// each game's shuttles among the players in it
router.patch("/:id/fees", async (c) => {
  const id = c.req.param("id");
  if (!db.prepare("SELECT id FROM sessions WHERE id = ?").get(id)) {
    return c.json({ error: "Session not found" }, 404);
  }
  const { court_fee, shuttle_price, fee_split } = await c.req.json().catch(() => ({}));
  for (const [name, v] of [
    ["court_fee", court_fee],
    ["shuttle_price", shuttle_price],
  ]) {
    if (v !== undefined && (!Number.isInteger(v) || v < 0 || v > 1_000_000)) {
      return c.json({ error: `${name} must be a whole amount ≥ 0` }, 400);
    }
  }
  if (fee_split !== undefined && !["equal", "per_game"].includes(fee_split)) {
    return c.json({ error: "fee_split must be 'equal' or 'per_game'" }, 400);
  }
  db.prepare(
    "UPDATE sessions SET court_fee = COALESCE(?, court_fee), shuttle_price = COALESCE(?, shuttle_price), fee_split = COALESCE(?, fee_split) WHERE id = ?",
  ).run(court_fee ?? null, shuttle_price ?? null, fee_split ?? null, id);
  broadcast();
  return c.json({ session: db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) });
});

router.patch("/:id/end", (c) => {
  const id = c.req.param("id");
  const found = db.prepare("SELECT ended_at FROM sessions WHERE id = ?").get(id);
  if (!found) return c.json({ error: "Session not found" }, 404);
  if (found.ended_at != null) return c.json({ error: "Session already ended" }, 409);
  const now = Math.floor(Date.now() / 1000);
  // End + reset atomically: a reset throw rolls ended_at back too, so a failed
  // end can't strand a dead session with an un-reset pool (d495f6f's harm).
  db.transaction(() => {
    // games still on court / on deck never finished: drop them so history
    // has no score-less rows (the end dialog warns before this)
    db.prepare("DELETE FROM matches WHERE session_id = ? AND ended_at IS NULL").run(id);
    db.prepare(
      "UPDATE queue_entries SET status = 'left', status_updated_at = ? WHERE session_id = ? AND status IN ('playing', 'staged')",
    ).run(now, id);
    // picked but never showed up: not attendance
    db.prepare("DELETE FROM queue_entries WHERE session_id = ? AND status = 'away'").run(id);
    db.prepare("UPDATE sessions SET ended_at = ?, paused_at = NULL WHERE id = ?").run(now, id);
    // Reset the pool only when this is the last unended session — ending one
    // session must not wipe other live sessions' registrants, queue entries
    // and in-flight slates.
    const { c: unended } = db.prepare("SELECT COUNT(*) AS c FROM sessions WHERE ended_at IS NULL").get();
    if (unended === 0) resetPlayersToPreset();
  })();
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  broadcast();
  return c.json({ session });
});

// History cleanup. An ended session goes with everything that hangs off it —
// games, attendance (queue entries) and courts. Career, leaderboard and the
// learned ratings are all derived from the remaining games on the next read,
// so they follow automatically. Players themselves are kept.
function deleteSessions(ids) {
  db.transaction(() => {
    for (const id of ids) {
      db.prepare("DELETE FROM matches WHERE session_id = ?").run(id);
      db.prepare("DELETE FROM queue_entries WHERE session_id = ?").run(id);
      db.prepare("DELETE FROM courts WHERE session_id = ?").run(id);
      db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    }
  })();
}

// Clear all history: every ENDED session. `?all=1` is required so a stray
// DELETE can't wipe the history; the live session is never touched.
router.delete("/", (c) => {
  if (c.req.query("all") !== "1") return c.json({ error: "Add ?all=1 to delete every ended session" }, 400);
  const ids = db
    .prepare("SELECT id FROM sessions WHERE ended_at IS NOT NULL")
    .all()
    .map((r) => r.id);
  deleteSessions(ids);
  return c.json({ deleted: ids.length });
});

router.delete("/:id", (c) => {
  const id = c.req.param("id");
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.ended_at == null) return c.json({ error: "End the session before deleting it" }, 409);
  deleteSessions([session.id]);
  return c.json({ deleted: 1 });
});

export default router;
