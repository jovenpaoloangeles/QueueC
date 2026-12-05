# Plan 013: Bad API input is always a clean 4xx — complete lineups, a real `enabled` flag, string names/labels, no not-here players in corrections, consistent attendance and duration edits

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat ab686f2..HEAD -- server/routes/matches.js server/routes/courts.js server/routes/players.js server/routes/sessions.js server/routes/queue.js server/routes/validation.test.js`
> Plan 011 also edits `sessions.js`, `matches.js` (substitute handler) and `queue.js` (one query) — if it landed first, those diffs are expected; the excerpts below must still match.

## Status

- **Priority**: P2
- **Effort**: M (seven small guards + one test case each)
- **Risk**: LOW (validation only; client already sends valid shapes)
- **Depends on**: land **after** plan 011 (same files, different regions) — sequential, not parallel worktrees
- **Category**: bug
- **Planned at**: commit `ab686f2`, 2026-12-02

## Why this matters

QueueC's server (Bun + Hono + bun:sqlite) is a trust boundary: any device on the venue Wi-Fi can call it. Request validation exists on most routes (plan 004, `server/routes/validation.test.js`), and the v1.8.2 worst-case test (`server/routes/worst-case.test.js`) asserts a list of junk requests all return 4xx. These holes remain — each either returns a **500** or stores an impossible state:

1. `POST /api/matches` checks only the seats that are present: `{team1_p1}` alone → INSERT violates NOT NULL on `team2_p1` → **500**; three seats → a 3-player "doubles" match that later skews the leaderboard and per-game payment split.
2. `PATCH /api/courts/:id` stores `enabled` as sent: `null` → NOT NULL violation → **500**; `"off"` is stored as text and routes disagree (`matches.js` treats it truthy = enabled; `slate.js` requires `=== 1`; automatch's SQL requires `enabled = 1`).
3. `POST /api/players` does `(body.name ?? "").trim()` → a number/object name throws → **500**. `POST /api/sessions` does `(cfg?.label ?? "").trim()` on each court config **after the session row is inserted and outside a transaction** → **500 and a half-made session with no courts** that becomes the "active" session.
4. `PATCH /api/matches/:id/correct` (fixing a finished game) accepts any entry of the session, including `away` ones (picked but not at the venue). An away entry referenced by a match can never be deleted (foreign key), so that player can't arrive and `/end` fails its transaction → **the session can't be ended**.
5. `POST /api/sessions/:id/attendance` returns 409 "already checked in" for an `away` player instead of arriving them (the shared `checkinPlayer` handles away→arrived).
6. `PATCH /api/courts/:id` with `duration_minutes` (no `expires_at`) recomputes `expires_at = session.started_at + duration` — a court added at 21:00 with 60 min, edited to 90, gets a closing time in the past. POST anchors on `now`.

## Current state

- `server/routes/matches.js:38-41, 70-83` — POST `/` (excerpt):

  ```js
  const { session_id, court_number, team1_p1, team1_p2, team2_p1, team2_p2 } = await c.req.json().catch(() => ({}));
  ...
  const slots = [team1_p1, team1_p2, team2_p1, team2_p2].filter(Boolean);
  if (new Set(slots).size !== slots.length) return c.json({ error: "duplicate entry in team slots" }, 400);
  for (const id of slots) { ... must be 'waiting' ... }
  const format = team1_p2 ? "doubles" : "singles";
  ```
- `server/routes/matches.js:370-398` — `/correct`'s `b.players` validation uses `const inSession = db.prepare("SELECT id FROM queue_entries WHERE id = ? AND session_id = ?");` (no status check).
- `server/routes/courts.js:8-15` — `badTime(b)` validator (pattern to follow for a new check). `:81` `const nextEnabled = enabled !== undefined ? enabled : court.enabled;`. `:70-79` the `duration_minutes` branch using `session.started_at`.
- `server/routes/players.js` POST: `const name = (body.name ?? "").trim();`. PATCH already uses `String(body.name).trim()`.
- `server/routes/sessions.js` POST: validation block, then `INSERT INTO sessions ...` (line ~85), then `db.transaction(() => { courts.forEach(cfg => { const label = (cfg?.label ?? "").trim() || \`Court ${idx + 1}\`; ... }) })()`.
- `server/routes/queue.js:142-176` — POST attendance: `if (db.prepare("SELECT id FROM queue_entries WHERE session_id = ? AND player_id = ?").get(id, player_id)) return c.json({ error: "Player already checked in" }, 409);` then, for a live session, `result = checkinPlayer(id, player_id);`.
- Test pattern: `server/routes/validation.test.js` ("one case per rule", plain bun script, `node:assert/strict`, shared server at `QC_TEST_BASE`), registered in `tests/scripts/run-server-tests.js`. Note: match creation needs a real court id of the session — get it from `GET /api/sessions/:id/courts` → `courts[0].id` (a hardcoded `court_number: 1` is rejected since v1.8.2).

## Commands you will need

| Purpose      | Command                                                                                                                                                                                                          | Expected |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Server tests | `bun run --cwd tests test:server`                                                                                                                                                                                | exit 0   |
| Lint         | `bunx biome check server`                                                                                                                                                                                        | exit 0   |
| Smoke e2e    | `bun run --cwd client build && cd tests && PW_BASE_PORT=3600 bunx playwright test e2e/45-corrections.spec.js e2e/44-session-detail.spec.js e2e/53-court-edit.spec.js e2e/07-match-start.spec.js --reporter=line` | all pass |

Never run tests against port 3001.

## Scope

**In scope**: `server/routes/matches.js` (POST `/` and `/correct` validation only), `server/routes/courts.js`, `server/routes/players.js`, `server/routes/sessions.js` (POST `/` only), `server/routes/queue.js` (attendance route only), `server/routes/validation.test.js`, `CHANGELOG.md`.
**Out of scope**: client code; the extend endpoint; any response-shape change.

## Git workflow

Branch `advisor/013-api-input-sweep`; one commit per numbered item, e.g. `fix(server): POST /matches requires a complete lineup`. Do not push.

## Steps

### Step 1: Complete lineups only

In POST `/matches`, before the duplicate check: singles = `team1_p1` and `team2_p1` set, both `p2` unset; doubles = all four set. Otherwise `400 { error: "A match needs 2 (singles) or 4 (doubles) players" }`.
**Verify**: `bun run --cwd tests test:server` exit 0.

### Step 2: `enabled` must be 0/1/boolean

In PATCH `/courts/:id`: if `enabled !== undefined` and not one of `0, 1, true, false` → 400 `"enabled must be 0 or 1"`; store `enabled ? 1 : 0`.
**Verify**: same.

### Step 3: Names and labels must be strings

- players POST: `if (body.name !== undefined && typeof body.name !== "string") return 400 "Name must be text"` before trimming.
- sessions POST: in the validation block **before the INSERT**, if `courts` is an array, reject any `cfg?.label` that is not `undefined`, `null` or a string → 400 `"court label must be text"`. Also move the session INSERT into the same `db.transaction` as the court inserts so any future throw can't leave a court-less session.
- courts POST: default a missing/blank label like sessions do (`String(label ?? "").trim() || \`Court ${n}\``where`n` = existing court count + 1) instead of inserting NULL.
**Verify**: same.

### Step 4: Corrections only use attended entries

In `/correct`, change `inSession` to `SELECT id FROM queue_entries WHERE id = ? AND session_id = ? AND status != 'away'`.
**Verify**: same.

### Step 5: Attendance arrives an away player

In POST attendance, make the duplicate check ignore away entries: `... AND player_id = ? AND status != 'away'` — `checkinPlayer` then replaces the away entry. (For an **ended** session, away entries no longer exist — `/end` deletes them — so the ended-session branch is unaffected.)
**Verify**: same.

### Step 6: Duration edits anchor on the court's own start

In PATCH `/courts/:id`'s duration branch, use `const base = Math.max(court.active_from ?? session.started_at, session.started_at)` — STOP if `session.started_at` can be null on this path (then keep the existing null behavior).
**Verify**: same.

## Test plan

Append one case per step to `server/routes/validation.test.js` (its own fresh session; end any active session first like the file does):
1. POST `/api/matches` with only `team1_p1` → 400; with three seats → 400.
2. PATCH `/api/courts/:id` `{enabled: null}` → 400; `{enabled: "off"}` → 400; `{enabled: true}` → 200 and stored `1`.
3. POST `/api/players` `{name: 42}` → 400; POST `/api/sessions` with `courts: [{label: 1}]` → 400 **and** `GET /api/sessions/active` still returns the previous state (no new session).
4. End a game, then `/correct` with an away entry in `players` → 400.
5. Away check-in on a live session, then POST attendance for that player → 201 and the entry's status is `waiting`.
6. Court with `active_from = now - 60` (PATCH), then PATCH `{duration_minutes: 90}` → `expires_at` ≈ `active_from + 5400`.

## Done criteria

- [ ] `bun run --cwd tests test:server` exit 0, with the new cases
- [ ] `bunx biome check server` exit 0
- [ ] Smoke e2e command → all pass
- [ ] `git status` → only in-scope files
- [ ] CHANGELOG `## [Unreleased]` `### Fixed` bullet(s)
- [ ] `plans/README.md` row updated

## STOP conditions

- Excerpts don't match (other than plan 011's expected edits).
- The client is found sending a shape the new guards reject (e.g. `enabled` as something other than 0/1/bool, or a 3-seat match) — grep `client/src` for `updateCourt(`, `startMatch(` first; report rather than loosen.
- Any existing server or e2e test fails twice.

## Maintenance notes

New routes should validate at the boundary the way `badTime()` does — one small validator per field family, rejecting before any write. Multi-row creates belong in one `db.transaction`.
