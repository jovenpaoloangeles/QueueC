# Plan 011: Pause/end time math is consistent — no resume after end, every court's clock shifts on resume, a mid-pause substitution doesn't credit paused minutes, and the late-arrival credit counts On Deck players

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat ab686f2..HEAD -- server/routes/sessions.js server/routes/matches.js server/routes/queue.js server/routes/pause.test.js`
> Empty = no drift. Otherwise compare the excerpts below to live code; a mismatch is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S
- **Risk**: MED (touches time math on live sessions; covered by API tests)
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `ab686f2`, 2026-12-02

## Why this matters

QueueC (badminton queue manager; Bun + Hono + bun:sqlite server) has a **Pause** that freezes every clock: while paused the SSE `serverTime` pins to `sessions.paused_at`; on **Resume** the server shifts pause-anchored timestamps forward by the pause length so waits, match durations and court rental continue as if no time passed. Four holes:

1. **Resume works on an ended session.** `/end` never clears `paused_at`, and `/resume` never checks `ended_at`. Pause → End → (a stale tab) Resume days later shifts the _ended_ session's `started_at` past its `ended_at` and rewrites every entry's `checked_in_at` to "now" — permanently corrupting that session's history (fairness gaps, exports).
2. **Resume shifts court times only `WHERE active_from IS NOT NULL`.** Courts without a staggered/explicit opening time (the default!) keep their `expires_at`, so after a 20-minute pause one court's rental ends 20 minutes "early" relative to a staggered neighbour. The comment above the route says court rental is meant to shift.
3. **A substitution during a pause** (an injury during the break) credits the player coming off with `now - match.started_at`, which includes the paused minutes, because `started_at` isn't shifted until resume. That lowers their wait priority for the rest of the night.
4. **The late-arrival credit ignores On Deck players.** A late arrival's `virt_offset` is the median "virtual games" of active players, but the query counts only `waiting, playing, resting` — not `staged` (drafted into an On Deck lineup). `docs/algorithm.md` §2 defines it as the median over _active_ players; staged players are at the venue and active. With a full deck, up to 12 of 20 players are excluded, skewing the credit.

## Current state

`server/routes/sessions.js:164-196` — resume:
```js
router.patch("/:id/resume", (c) => {
  const id = c.req.param("id");
  const session = db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
  if (!session) return c.json({ error: "Session not found" }, 404);
  if (session.paused_at == null) return c.json({ error: "Session is not paused" }, 400);
  const now = Math.floor(Date.now() / 1000);
  const delta = now - session.paused_at;
  db.transaction(() => {
    db.prepare("UPDATE queue_entries SET checked_in_at = min(checked_in_at + ?, ?) WHERE session_id = ?").run(
      delta,
      now,
      id,
    );
    db.prepare(
      "UPDATE matches SET started_at = min(started_at + ?, ?) WHERE session_id = ? AND ended_at IS NULL",
    ).run(delta, now, id);
    db.prepare(
      "UPDATE courts SET active_from = active_from + ?, expires_at = expires_at + ? WHERE session_id = ? AND active_from IS NOT NULL",
    ).run(delta, delta, id);
    db.prepare("UPDATE sessions SET paused_at = NULL, started_at = started_at + ? WHERE id = ?").run(
      delta,
      id,
    );
  })();
  broadcast();
  return c.json({ session: db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) });
});
```
Pause (`:151-162`) already refuses ended sessions with `if (session.ended_at) return c.json({ error: "Session already ended" }, 400);`.

`server/routes/sessions.js:225-245` — end: 404 if missing, 409 if already ended, then a transaction that deletes unfinished matches, marks playing/staged entries `left`, deletes `away` entries and runs `UPDATE sessions SET ended_at = ? WHERE id = ?`.

`server/routes/matches.js:293-318` — substitute (excerpt):
```js
  const now = Math.floor(Date.now() / 1000);
  db.transaction(() => {
    db.prepare(`UPDATE matches SET ${seat} = ? WHERE id = ?`).run(in_entry, match.id);
    db.prepare(
      "UPDATE queue_entries SET status = 'resting', status_updated_at = ?, rest_started_at = ?, total_seconds_played = total_seconds_played + ? WHERE id = ?",
    ).run(now, now, Math.max(0, now - match.started_at), out_entry);
```
Note `PATCH /matches/:id/end` refuses while paused (409 "Session is paused") — substitution is deliberately allowed during a pause (injuries happen in breaks); only its credit is wrong.

`server/routes/queue.js:110-116` — late-arrival credit:
```js
const gVirts = db.prepare(
  "SELECT games_played + virt_offset AS gv FROM queue_entries WHERE session_id = ? AND status IN ('waiting','playing','resting')",
);
```

Tests: API tests are plain `bun` scripts using `node:assert/strict` against a throwaway server; pattern = `server/routes/pause.test.js` (has `api()` and `readFirstState()` helpers). They are run by `tests/scripts/run-server-tests.js` (already registered: `pause.test.js`, `queue.test.js`).

## Commands you will need

| Purpose           | Command                                                                                                                                                                                                                                    | Expected                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- |
| Server API tests  | `bun run --cwd tests test:server`                                                                                                                                                                                                          | exit 0, every file prints "…passed"/"ok" |
| Lint              | `bunx biome check server`                                                                                                                                                                                                                  | exit 0                                   |
| Unit              | `bun run --cwd tests test:unit`                                                                                                                                                                                                            | exit 0                                   |
| Pause/stagger e2e | `bun run --cwd client build && cd tests && PW_BASE_PORT=3600 bunx playwright test e2e/33-pause-session.spec.js e2e/30-staggered-courts.spec.js e2e/25-court-expiry.spec.js e2e/50-v16-qol.spec.js e2e/52-arrivals.spec.js --reporter=line` | all pass                                 |

Never run tests against port 3001.

## Scope

**In scope**: `server/routes/sessions.js`, `server/routes/matches.js` (substitute handler only), `server/routes/queue.js` (the `gVirts` query only), `server/routes/pause.test.js`, `CHANGELOG.md`.

**Out of scope**: the known "pause credits rest time across resume" issue (`rest_started_at` not shifted) — leave it, it's tracked separately; client code; `docs/algorithm.md`.

## Git workflow

Branch `advisor/011-pause-end-fairness`; one commit per step, e.g. `fix(server): resume refuses an ended session`. Do not push.

## Steps

### Step 1: End clears the pause; Resume refuses ended sessions

- In `/end`'s transaction, change the session update to `UPDATE sessions SET ended_at = ?, paused_at = NULL WHERE id = ?`.
- In `/resume`, after the 404 check: `if (session.ended_at != null) return c.json({ error: "Session already ended" }, 409);`.

**Verify**: `bun run --cwd tests test:server` → exit 0.

### Step 2: Resume shifts every court's open and close time

Replace the courts UPDATE with two independent, null-safe shifts:
```js
db.prepare(
  "UPDATE courts SET active_from = active_from + ? WHERE session_id = ? AND active_from IS NOT NULL",
).run(delta, id);
db.prepare(
  "UPDATE courts SET expires_at = expires_at + ? WHERE session_id = ? AND expires_at IS NOT NULL",
).run(delta, id);
```

**Verify**: `bun run --cwd tests test:server` → exit 0.

### Step 3: Mid-pause substitution credits court time up to the pause only

In the substitute handler, load the session's `paused_at` (`db.prepare("SELECT paused_at FROM sessions WHERE id = ?").get(match.session_id)`) and use `const playedTo = paused_at ?? now;` with `Math.max(0, playedTo - match.started_at)`.

**Verify**: `bun run --cwd tests test:server` → exit 0.

### Step 4: Late-arrival median includes staged players

Change the status list to `('waiting','playing','resting','staged')`.

**Verify**: `bun run --cwd tests test:server` → exit 0 (if an existing assertion on `virt_offset` now fails, STOP and report it — do not edit the assertion).

## Test plan

Append to `server/routes/pause.test.js` (inside `main()`, before its final log line; use its `api` helper; each case on a fresh session — end any active one first, as the file already does):

1. Pause → End → Resume returns **409**; the ended session's `started_at` and `ended_at` are unchanged (read via `GET /api/sessions/:id/detail` → `session`, or `GET /api/sessions` list — check which returns them first) and `paused_at` is null.
2. Two courts, one with `opens_after: 0` explicit `active_from` (set via PATCH `/api/courts/:id` `{ active_from: now }`) and one plain, both with `expires_at` set (PATCH `{ expires_at: now + 3600 }`); pause, wait 2 s (`await new Promise(r => setTimeout(r, 2100))`), resume; **both** courts' `expires_at` increased by ≥ 2.
3. Live match, pause, wait 2 s, substitute (`PATCH /api/matches/:id/substitute { out_entry, in_entry }` with a waiting entry); the out entry's `total_seconds_played` (from SSE `readFirstState().queue`) ≤ (pause time − match start) + 1.
4. Stage a slate (`POST /api/matches/slate` with 4 waiting entries), end one game so others have `games_played` 1 … simplest robust check: with 4 staged entries at gv=0 and 4 waiting entries that played one game (gv=1), a new check-in's `virt_offset` equals the median over all 8 (=0.5 or per the code's median rule — read the median code at `queue.js:117-120` and compute the expected value from it).

## Done criteria

- [ ] `bun run --cwd tests test:server` exits 0, including the four new cases
- [ ] `bunx biome check server` exits 0
- [ ] The e2e command in the table → all pass
- [ ] `grep -n "AND active_from IS NOT NULL\"" server/routes/sessions.js` shows only the active_from-only update (no combined update)
- [ ] `git status` shows only in-scope files
- [ ] CHANGELOG `## [Unreleased]` → `### Fixed` bullets added
- [ ] `plans/README.md` row updated

## STOP conditions

- Excerpts don't match live code.
- An existing test asserting the _old_ court-shift or median behavior fails — report it; the maintainer decides.
- `e2e/30-staggered-courts.spec.js` or `33-pause-session.spec.js` fails twice.

## Maintenance notes

- Court `expires_at` set as a wall-clock time in the live **Edit courts** dialog will now move by the pause length too ("closes 22:00" becomes 22:20 after a 20-minute pause). That is consistent with "pause freezes every clock". If the venue's real closing time must not move, that's a product decision: add a per-court "hard close" flag then.
- Any new pause-anchored timestamp column must be added to the resume transaction.
