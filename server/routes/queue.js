import { Hono } from "hono";
import db from "../db.js";
import { suggestPlayers } from "../logic/smartQueue.js";
import { broadcast } from "./sse.js";

const router = new Hono();

/** Next sort_order for a new entry in a session that already has `existingOrders`. */
export function assignSortOrder(existingOrders) {
  return existingOrders.length ? Math.max(...existingOrders) + 1 : 1;
}

const baseCmp = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" });

/** sort_order at which an entry named `name` slots alphabetically among `waiting`
 *  ([{ sort_order, name }]) — null when it goes after all of them. Scans in
 *  DISPLAY order: the new entry goes before the first waiting entry that sorts
 *  after it by name. (Re-sorting by name first would be wrong once a manual
 *  reorder has moved entries off alphabetical positions.) */
export function alphabeticalSortOrder(waiting, name) {
  const inOrder = [...waiting].sort((a, b) => a.sort_order - b.sort_order);
  const after = inOrder.find((e) => baseCmp(e.name, name) > 0);
  return after ? after.sort_order : null;
}

/** Keep only ids in `allowed`, in the given order, de-duplicated. */
export function normalizeOrder(order, allowed) {
  const ok = new Set(allowed);
  const seen = new Set();
  const out = [];
  for (const id of order ?? []) {
    if (ok.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

// Check-in body, shared by the live check-in route and the v1.3 attendance
// endpoint (which delegates to it for live sessions).
// `away`: picked for the session but not at the venue yet — the entry exists
// (one tap marks them arrived) but has no wait clock and can't be called.
// Arriving replaces it with a fresh check-in, so the clock, queue slot and
// late-arrival credit all date from the moment they walk in.
export function checkinPlayer(
  sessionId,
  playerId,
  when = Math.floor(Date.now() / 1000),
  { away = false } = {},
) {
  // a stale tab can hold a player the end-of-session pool reset deleted
  if (!db.prepare("SELECT id FROM players WHERE id = ?").get(playerId)) {
    return { error: "Player not found", status: 404 };
  }
  const session = db.prepare("SELECT ended_at FROM sessions WHERE id = ?").get(sessionId);
  if (!session) return { error: "Session not found", status: 404 };
  if (session.ended_at != null) return { error: "Session already ended", status: 409 };
  const existing = db
    .prepare("SELECT id, status FROM queue_entries WHERE session_id = ? AND player_id = ?")
    .get(sessionId, playerId);
  // v1.6: a player who went home and came back rejoins on their old entry
  // (history and games intact); wait keeps accruing like rest does
  const ended = session.ended_at != null;
  if (existing?.status === "left" && !ended) {
    db.prepare("UPDATE queue_entries SET status = 'waiting', status_updated_at = ? WHERE id = ?").run(
      when,
      existing.id,
    );
    return { entry: db.prepare("SELECT * FROM queue_entries WHERE id = ?").get(existing.id), status: 200 };
  }
  if (existing?.status === "away" && !away) {
    db.prepare("DELETE FROM queue_entries WHERE id = ?").run(existing.id);
  } else if (existing) return { error: "Player already checked in", status: 409 };

  const existingOrders = db
    .prepare("SELECT sort_order FROM queue_entries WHERE session_id = ?")
    .all(sessionId)
    .map((r) => r.sort_order);

  // New check-ins slot into alphabetical position among the current WAITING
  // entries (case-insensitive); everything at or after that spot shifts down one.
  // Sessions with checkin_order='arrival' skip that and just append.
  const name = db.prepare("SELECT name FROM players WHERE id = ?").get(playerId)?.name;
  const arrivalOrder =
    db.prepare("SELECT checkin_order FROM sessions WHERE id = ?").get(sessionId)?.checkin_order === "arrival";
  const insertAt =
    arrivalOrder || away
      ? null
      : alphabeticalSortOrder(
          db
            .prepare(
              "SELECT qe.sort_order, p.name FROM queue_entries qe JOIN players p ON p.id = qe.player_id WHERE qe.session_id = ? AND qe.status = 'waiting'",
            )
            .all(sessionId),
          name ?? "",
        );
  let sortOrder;
  if (insertAt == null) {
    sortOrder = assignSortOrder(existingOrders);
  } else {
    sortOrder = insertAt;
    db.prepare(
      "UPDATE queue_entries SET sort_order = sort_order + 1 WHERE session_id = ? AND sort_order >= ?",
    ).run(sessionId, insertAt);
  }

  // Late arrivals inherit the median virtual game count of active players
  // (§2): g_virt = games_played + virt_offset, so they don't queue from zero
  // behind players who've been playing all session.
  const gVirts = db
    .prepare(
      "SELECT games_played + virt_offset AS gv FROM queue_entries WHERE session_id = ? AND status IN ('waiting','playing','resting','staged')",
    )
    .all(sessionId)
    .map((r) => r.gv)
    .sort((a, b) => a - b);
  const virtOffset = gVirts.length
    ? (gVirts[Math.floor((gVirts.length - 1) / 2)] + gVirts[Math.ceil((gVirts.length - 1) / 2)]) / 2
    : 0;

  const { lastInsertRowid } = db
    .prepare(
      "INSERT INTO queue_entries (session_id, player_id, checked_in_at, sort_order, virt_offset, status_updated_at, status) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(sessionId, playerId, when, sortOrder, virtOffset, when, away ? "away" : "waiting");

  return { entry: db.prepare("SELECT * FROM queue_entries WHERE id = ?").get(lastInsertRowid), status: 201 };
}

router.post("/sessions/:id/checkin", async (c) => {
  const id = c.req.param("id");
  const { player_id, away } = await c.req.json().catch(() => ({}));
  const result = checkinPlayer(id, player_id, undefined, { away: away === true });
  if (result.error) return c.json({ error: result.error }, result.status);
  broadcast();
  return c.json({ entry: result.entry }, result.status);
});

// v1.3 attendance: a live session takes a normal check-in; an ended session
// back-fills a plain attendance row (status 'left') with the given timestamp.
router.post("/sessions/:id/attendance", async (c) => {
  const id = c.req.param("id");
  const { player_id, checked_in_at } = await c.req.json().catch(() => ({}));
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  if (!db.prepare("SELECT id FROM players WHERE id = ?").get(player_id)) {
    return c.json({ error: "Player not found" }, 404);
  }
  if (checked_in_at !== undefined && !Number.isInteger(checked_in_at)) {
    return c.json({ error: "checked_in_at must be epoch seconds" }, 400);
  }
  if (
    db
      .prepare("SELECT id FROM queue_entries WHERE session_id = ? AND player_id = ? AND status != 'away'")
      .get(id, player_id)
  ) {
    return c.json({ error: "Player already checked in" }, 409);
  }

  let result;
  if (session.ended_at == null) {
    result = checkinPlayer(id, player_id);
  } else {
    const maxOrder = db
      .prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM queue_entries WHERE session_id = ?")
      .get(id).m;
    const { lastInsertRowid } = db
      .prepare(
        "INSERT INTO queue_entries (session_id, player_id, checked_in_at, sort_order, virt_offset, status, status_updated_at) VALUES (?, ?, ?, ?, 0, 'left', ?)",
      )
      .run(id, player_id, checked_in_at ?? Math.floor(Date.now() / 1000), maxOrder + 1, session.ended_at);
    result = {
      entry: db.prepare("SELECT * FROM queue_entries WHERE id = ?").get(lastInsertRowid),
      status: 201,
    };
  }
  if (result.error) return c.json({ error: result.error }, result.status);
  broadcast();
  return c.json({ entry: result.entry }, result.status);
});

router.delete("/queue/:entryId", (c) => {
  const entryId = c.req.param("entryId");
  const entry = db.prepare("SELECT * FROM queue_entries WHERE id = ?").get(entryId);
  if (!entry) return c.json({ error: "Entry not found" }, 404);
  // a playing entry's match (or a staged slate row) would be orphaned —
  // removal is for check-in undo only. 'staged' matters for the arm-then-confirm
  // race: the card can leave the grid via SSE between arm and Confirm.
  if (entry.status === "playing" || entry.status === "staged") {
    return c.json({ error: "Cannot remove a playing entry" }, 409);
  }
  // v1.3: any match appearance is history — fix or delete the match instead.
  const inMatch = db
    .prepare(`SELECT 1 FROM matches WHERE ? IN (team1_p1, team1_p2, team2_p1, team2_p2) LIMIT 1`)
    .get(Number(entryId));
  if (inMatch) {
    return c.json({ error: "Entry has match history — fix the match instead" }, 409);
  }
  db.prepare("DELETE FROM queue_entries WHERE id = ?").run(entryId);
  broadcast();
  return c.json({ ok: true });
});

router.patch("/queue/:entryId/status", async (c) => {
  const entryId = c.req.param("entryId");
  const { status } = await c.req.json().catch(() => ({}));
  const cur = db.prepare("SELECT * FROM queue_entries WHERE id = ?").get(entryId);
  if (!cur) return c.json({ error: "Entry not found" }, 404);
  // playing/staged are owned by the match and slate routes
  if (!["waiting", "resting", "left"].includes(status)) {
    return c.json({ error: "status must be waiting, resting or left" }, 400);
  }
  if (cur.status === "away") {
    return c.json({ error: "Not here yet — check them in when they arrive" }, 409);
  }
  if (status === "left" && (cur.status === "playing" || cur.status === "staged")) {
    return c.json({ error: "Player is on court or on deck" }, 409);
  }
  if (status === "resting" && cur.status === "playing") {
    return c.json({ error: "Cannot rest a player who is on court" }, 409);
  }
  if (status === "resting" && cur.status === "staged") {
    return c.json({ error: "Cannot rest a player drafted into a slated match" }, 409);
  }
  if (cur.status === "playing" && status === "waiting") {
    return c.json({ error: "Player must finish the match first" }, 409);
  }
  if (cur.status === "staged" && status === "waiting") {
    return c.json({ error: "Player is drafted into a slated match — cancel or edit the slate first" }, 409);
  }
  const now = Math.floor(Date.now() / 1000);
  // Rest does not pause the UI wait clock (R7). v1.7 records rest spans so
  // the matcher can stop crediting long rests as waiting.
  const resting = status === "resting" && cur.status !== "resting";
  const waking = cur.status === "resting" && status !== "resting";
  db.prepare(
    `UPDATE queue_entries SET status = ?, status_updated_at = ?,
       rest_started_at = CASE WHEN ? THEN ? WHEN ? THEN NULL ELSE rest_started_at END,
       rested_seconds = rested_seconds + CASE WHEN ? AND rest_started_at IS NOT NULL THEN ? - rest_started_at ELSE 0 END
     WHERE id = ?`,
  ).run(status, now, resting ? 1 : 0, now, waking ? 1 : 0, waking ? 1 : 0, now, entryId);
  const entry = db.prepare("SELECT * FROM queue_entries WHERE id = ?").get(entryId);
  broadcast();
  return c.json({ entry });
});

// v1.6 payments: mark an attendee paid / unpaid
router.patch("/queue/:entryId/paid", async (c) => {
  const { paid } = await c.req.json().catch(() => ({}));
  if (typeof paid !== "boolean") return c.json({ error: "paid must be true or false" }, 400);
  const res = db
    .prepare("UPDATE queue_entries SET paid = ? WHERE id = ?")
    .run(paid ? 1 : 0, c.req.param("entryId"));
  if (res.changes === 0) return c.json({ error: "Entry not found" }, 404);
  broadcast();
  return c.json({ ok: true });
});

router.patch("/queue/order", async (c) => {
  const { session_id, order } = await c.req.json().catch(() => ({}));
  const allowed = db
    .prepare("SELECT id FROM queue_entries WHERE session_id = ?")
    .all(session_id)
    .map((r) => r.id);

  const normalized = normalizeOrder(order, allowed);
  const write = db.prepare("UPDATE queue_entries SET sort_order = ? WHERE id = ?");
  const tx = db.transaction((ids) =>
    ids.forEach((id, i) => {
      write.run(i + 1, id);
    }),
  );
  tx(normalized);

  broadcast();
  return c.json({ ok: true });
});

router.get("/sessions/:id/suggest", (c) => {
  const id = c.req.param("id");
  const mode = c.req.query("mode");
  if (mode !== "singles" && mode !== "doubles") {
    return c.json({ error: "mode must be singles or doubles" }, 400);
  }
  const entries = db
    .prepare(
      "SELECT qe.*, p.skill_level FROM queue_entries qe JOIN players p ON p.id = qe.player_id WHERE qe.session_id = ? AND qe.status = 'waiting'",
    )
    .all(id);
  // Completed matches, oldest→newest — the matcher's P/O + consecutive input.
  const history = db
    .prepare(
      "SELECT team1_p1, team1_p2, team2_p1, team2_p2, started_at, ended_at FROM matches WHERE session_id = ? AND ended_at IS NOT NULL ORDER BY started_at, id",
    )
    .all(id)
    .map((m) => ({
      team1: [m.team1_p1, m.team1_p2].filter((x) => x != null),
      team2: [m.team2_p1, m.team2_p2].filter((x) => x != null),
      started_at: m.started_at,
      ended_at: m.ended_at,
    }));
  const suggestion = suggestPlayers(entries, mode, { history });
  return c.json({ suggestion });
});

export default router;
