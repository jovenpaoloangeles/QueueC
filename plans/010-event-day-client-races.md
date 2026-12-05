# Plan 010: Event-day client races — Edit courts never reverts another device's change, Extend can't double-fire, the `e` shortcut shows team names, "All here" reports what it skipped, quick taps don't lose the selection

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat ab686f2..HEAD -- client/src/components/CourtsEditDialog.jsx client/src/components/CourtCard.jsx client/src/App.jsx client/src/components/QueueGrid.jsx tests/e2e/53-court-edit.spec.js tests/e2e/52-arrivals.spec.js`
> Empty output = no drift. Otherwise compare the "Current state" excerpts below against the live code; a mismatch is a STOP condition.

## Status

- **Priority**: P1
- **Effort**: S (five small, independent client fixes; one commit each)
- **Risk**: LOW (client only; no API or schema change)
- **Depends on**: none
- **Category**: bug
- **Planned at**: commit `ab686f2`, 2026-12-02

## Why this matters

QueueC is a badminton queue manager run live at events by a queue master (QM), often with two devices open (laptop + phone). Every device gets the full state pushed over SSE on every change. Five client paths misbehave when the network is slow or a second device acts at the same time:

1. **Edit courts silently reverts other devices' changes.** The dialog copies the courts once when it opens, but on Save compares that copy against the _live_ `courts` prop. Any court another device changed meanwhile (Extend +1hr, rename, re-time) looks "edited" and gets PATCHed back to the old values. If another device deleted a court, `orig` is `undefined` and Save throws a TypeError mid-loop (half saved). If Save fails partway after adding a new court, pressing Save again adds that court a second time.
2. **"Extend Court (+1hr)?" has no in-flight guard**: a double tap on a laggy phone extends 2 hours (the server adds 60 min per call by design), no undo.
3. **The `e` keyboard shortcut** opens the score form without team names, so the labels read "Team 1"/"Team 2" — easy to score the wrong side, which feeds wrong results into leaderboards and learned ratings.
4. **"All here"** (bulk arrival) stops at the first error and then immediately overwrites the error toast with a success toast, so the remaining players silently stay "not here" (no wait clock).
5. **Rest / Wake / Gone home / drag-to-bench** update the selection from the `selection` captured at click time; selections made while the request was in flight are lost.

## Current state

Stack: React 18 + Vite client in `client/src`, Bun/Hono server, Playwright e2e in `tests/e2e`. Toasts: `const toast = useToast();` then `toast(message, "success" | "error" | "info", { undo, label, duration })` — one toast slot, a new toast replaces the old one.

### 1. `client/src/components/CourtsEditDialog.jsx`

```jsx
// :26-38
const rowOf = (c) => ({
  id: c.id,
  label: c.label ?? "",
  opens: hhmm(c.active_from),
  closes: hhmm(c.expires_at),
  enabled: !!c.enabled,
  remove: false,
});

export default function CourtsEditDialog({ session, courts, onClose }) {
  const toast = useToast();
  const [rows, setRows] = useState(() => courts.map(rowOf));
  const [saving, setSaving] = useState(false);
```

```jsx
// :62-98 (inside async function save())
for (const [i, r] of rows.entries()) {
  const fields = { label: r.label.trim(), active_from: toTs(r.opens), expires_at: toTs(r.closes) };
  if (r.id == null) {
    if (r.remove) continue;
    const { court } = await addCourt(session.id, {
      ...fields,
      label: fields.label || `Court ${i + 1}`,
    });
    if (!r.enabled) await updateCourt(court.id, { enabled: 0 });
    continue;
  }
  const orig = courts.find((c) => c.id === r.id); // ← LIVE prop, not the snapshot
  if (r.remove) {
    await deleteCourt(r.id).catch((err) => {
      throw new Error(
        err?.status === 409
          ? `${orig.label} has games on it — turn it off instead`
          : "Could not remove court",
      );
    });
    continue;
  }
  const was = rowOf(orig); // ← TypeError if orig is undefined
  const patch = {};
  if (fields.label && fields.label !== orig.label) patch.label = fields.label;
  if (r.opens !== was.opens) patch.active_from = fields.active_from;
  if (r.closes !== was.closes) patch.expires_at = fields.expires_at;
  if (r.enabled !== was.enabled) patch.enabled = r.enabled ? 1 : 0;
  if (Object.keys(patch).length) await updateCourt(r.id, patch);
}
```

### 2. `client/src/components/CourtCard.jsx`

```jsx
// :265-272
async function handleExtend() {
  try {
    await extendCourt(court.id, 60);
    toast("Court extended by 60 min", "success");
  } catch (err) {
    toast(err?.data?.error ?? "Could not extend court", "error");
  }
}
```
Two buttons call it, both `data-testid="btn-extend-court"`, at `:427-435` and `:484-492` (`onClick={handleExtend}`, no `disabled`).

How the card-level path builds team names (the pattern to reuse for item 3), `:227-232`:
```jsx
const nameOf = (id) => queue.find((e) => e.id === id)?.name;
const joinTeam = (ids) => ids.filter(Boolean).map(nameOf).join(" & ");
const teamNames = isActive
  ? { team1: joinTeam([match.team1_p1, match.team1_p2]), team2: joinTeam([match.team2_p1, match.team2_p2]) }
  : null;
```

### 3. `client/src/App.jsx`

```jsx
// :511-521
  function endLongestMatch() {
    const live = [...activeMatches].sort((a, b) => (a.started_at ?? 0) - (b.started_at ?? 0))[0];
    ...
    setEndTarget({
      match: live,
      courtLabel: courts.find((c) => c.id === live.court_number)?.label ?? `Court ${live.court_number}`,
    });
  }
```
```jsx
// :661-668
{
  endTarget && (
    <EndMatchModal
      match={endTarget.match}
      courtLabel={endTarget.courtLabel}
      onClose={() => setEndTarget(null)}
      pointsToWin={session?.points_to_win}
    />
  );
}
```
`EndMatchModal` accepts `teamNames={{ team1, team2 }}` (strings) and uses them as the score field labels. The SSE queue is available in App as the `queue` array (entries have `id`, `name`) — confirm the variable name with `grep -n "queue" client/src/App.jsx | head`.

### 4 & 5. `client/src/components/QueueGrid.jsx`

```jsx
// :60-89 (function arrive(entries))
    if (arriving) return;
    setArriving(true);
    let done = 0;
    let last = null;
    try {
      for (const e of entries) {
        last = (await checkinPlayer(session.id, e.player_id))?.entry;
        done++;
      }
    } catch (err) {
      toast(err?.data?.error ?? "Could not check in", "error");
    } finally {
      setArriving(false);
    }
    if (done === 1 && last) {
      ... single-arrival toast with Undo ...
    } else if (done > 1) toast(`${done} players arrived — wait starts now`, "success");
```
Stale-selection sites (all `onSelectionChange(selection.filter(...))` inside `.then` or after an await): lines `144`, `154`, `164`, `182`, `221`. `App.jsx:647` passes `onSelectionChange={setSelection}` (a React state setter, so a functional updater `(prev) => ...` works). `QueueGrid.jsx:136` (`onSelectionChange([...selection, entryId])`) is synchronous on click — leave it.

## Commands you will need

| Purpose      | Command                                                                                        | Expected on success             |
| ------------ | ---------------------------------------------------------------------------------------------- | ------------------------------- |
| Lint         | `bunx biome check client/src tests/e2e` (repo root)                                            | exit 0 (warnings OK, no errors) |
| Build client | `bun run --cwd client build`                                                                   | exit 0                          |
| One spec     | `cd tests && PW_BASE_PORT=3600 bunx playwright test e2e/53-court-edit.spec.js --reporter=line` | all pass                        |
| Unit         | `bun run --cwd tests test:unit`                                                                | exit 0                          |

**Never** point tests at port 3001 (a live instance). Rebuild the client before running e2e — the Playwright global setup refuses a stale `client/dist`.

## Scope

**In scope**: `client/src/components/CourtsEditDialog.jsx`, `client/src/components/CourtCard.jsx`, `client/src/App.jsx`, `client/src/components/QueueGrid.jsx`, `tests/e2e/53-court-edit.spec.js`, `tests/e2e/52-arrivals.spec.js`, new `tests/e2e/56-client-races.spec.js`, `CHANGELOG.md` (under `## [Unreleased]`).

**Out of scope**: any `server/` file (the server's +60/call extend is intended); `EndMatchModal.jsx` (its 404/"Match already ended" handling already exists); `SubstituteDialog.jsx` (separate known issue); the same-day-only time limitation in CourtsEditDialog (documented with a `ponytail:` comment).

## Git workflow

Branch `advisor/010-event-day-client-races`. One commit per step, conventional style as in `git log` (e.g. `fix(client): Edit courts compares against the courts as opened`). Do not push.

## Steps

### Step 1: Edit courts — diff against the snapshot, skip vanished courts, never re-add on retry

In `CourtsEditDialog.jsx`:
- Snapshot the courts when the dialog opens: `const [opened] = useState(() => courts);` and look up `orig` in `opened`, not `courts`.
- If a row's court no longer exists in the live `courts` prop (deleted on another device), skip that row (`continue`) — do not PATCH or DELETE it.
- After `addCourt` succeeds, write the new id back into that row so a retry PATCHes instead of re-adding: `setRows((rs) => rs.map((x, idx) => (idx === i ? { ...x, id: court.id } : x)))` **and** keep a local map for the rest of this loop (`rows` is captured at call time). Simplest: copy `rows` into a local array at the top of `save()` (`const work = rows.map((r) => ({ ...r }))`), mutate `work[i].id = court.id`, and `setRows(work)` in `finally` — so a failed save leaves ids filled in. For a row that now has an id from a previous attempt, its `orig` is not in `opened`; treat "no orig in snapshot" for an id-bearing row as "compare against the values just sent" — i.e. PATCH all its fields (label, active_from, expires_at, enabled) unconditionally. Keep it that simple.

**Verify**: `bun run --cwd client build` → exit 0; `grep -n "courts.find((c) => c.id === r.id)" client/src/components/CourtsEditDialog.jsx` → no match.

### Step 2: Extend can't double-fire

In `CourtCard.jsx` add `const [extending, setExtending] = useState(false);`. In `handleExtend`: `if (extending) return; setExtending(true);` and `finally { setExtending(false); }`. Add `disabled={extending}` to both `btn-extend-court` buttons.

**Verify**: `grep -c "disabled={extending}" client/src/components/CourtCard.jsx` → `2`.

### Step 3: `e` shortcut passes team names, and closes if the match ends elsewhere

In `App.jsx`, in `endLongestMatch`, compute team names exactly like `CourtCard.jsx:227-232` (from the queue entries) and store them in the target: `setEndTarget({ match: live, courtLabel, teamNames })`. Pass `teamNames={endTarget.teamNames}` to `EndMatchModal`. Add an effect that clears the target when its match is no longer live:
```jsx
useEffect(() => {
  if (endTarget && !activeMatches.some((m) => m.id === endTarget.match.id)) setEndTarget(null);
}, [endTarget, activeMatches]);
```
(mirrors `CourtCard.jsx:236-241`).

**Verify**: `grep -n "teamNames={endTarget.teamNames}" client/src/App.jsx` → one match.

### Step 4: "All here" keeps going past individual failures and says what it skipped

In `QueueGrid.jsx` `arrive()`: wrap each `checkinPlayer` call in its own try/catch. A 409 means the player already arrived elsewhere — count it as done-elsewhere, not a failure. Any other error: record the player's name in a `failed` list and continue. After the loop:
- if `failed.length`: `toast(\`Could not check in ${failed.join(", ")}\`, "error")` and **do not** show the success toast;
- else keep the existing single-arrival (with Undo) / `N players arrived` toasts.

**Verify**: build exit 0.

### Step 5: Selection updates use the latest selection

Replace each `onSelectionChange(selection.filter(...))` at the five sites listed in Current state with the functional form `onSelectionChange((prev) => prev.filter(...))`. Confirm first that every caller passes a state setter: `grep -n "onSelectionChange=" client/src -r` — if any caller passes something other than `setSelection`, STOP.

**Verify**: `grep -c "selection.filter" client/src/components/QueueGrid.jsx` → `0`.

## Test plan

New spec `tests/e2e/56-client-races.spec.js`, modeled on `tests/e2e/53-court-edit.spec.js` (imports `{ expect, test } from "../fixtures.js"` and helpers `base, fullSetup, liveState, seedLiveMatch` from `../helpers.js`; a `beforeEach` that ends any active session over the API — copy it from `52-arrivals.spec.js:16-19`). Cases:

1. **56.1 Edit courts doesn't revert a change made elsewhere**: `fullSetup(page, { courts: 2, playerNames: [...] })`; open the editor (copy `openEditor` from spec 53); while open, PATCH court 2's label over the API (`page.request.fetch(\`${base()}/api/courts/${id}\`, { method: "PATCH", data: { label: "Elsewhere" } })`); in the dialog rename court 1 only; Save; assert via `liveState(page)` that court 2's label is still "Elsewhere".
2. **56.2 Edit courts survives a court deleted elsewhere**: same, but DELETE an unused court over the API while the dialog is open; Save → no error toast (`page.getByTestId("toast")` has `data-toast-type="success"`), dialog closed.
3. **56.3 Extend double tap adds one hour**: the server's extend is `expires_at = MAX(expires_at, now) + 60*60` per call (`server/routes/courts.js` `PATCH /courts/:id/extend`). Make court 1 expired (PATCH `/api/courts/:id` with `expires_at: now - 60`), `dblclick()` `btn-extend-court`, then poll `liveState(page)` until that court's `expires_at > now`; assert `expires_at - Math.floor(Date.now()/1000)` is between 3500 and 3600 (one hour, not two).
4. **56.4 `e` shows team names**: `fullSetup` 4 players + `seedLiveMatch(page)`; `page.keyboard.press("e")`; the dialog contains the four player names (e.g. `expect(page.getByRole("dialog")).toContainText("Inter C1")`).
5. **56.5 All here reports skipped players**: `fullSetup(page, { playerNames: [...4], away: ["Pro F1", "Pro F2", "Pro F3"] })`; `page.route` the checkin endpoint to return 500 for the request whose JSON body has Pro F2's player_id only; click `away-all`; expect an error toast naming "Pro F2" and Pro F1 + Pro F3 arrived (two fewer chips).

No new test for Step 5 (timing-dependent; covered by review).

## Done criteria

- [ ] `bunx biome check client/src tests/e2e` exits 0
- [ ] `bun run --cwd client build` exits 0
- [ ] `cd tests && PW_BASE_PORT=3600 bunx playwright test e2e/56-client-races.spec.js e2e/53-court-edit.spec.js e2e/52-arrivals.spec.js e2e/08-match-end.spec.js e2e/37-shortcuts.spec.js e2e/25-court-expiry.spec.js e2e/09-queue-management.spec.js --reporter=line` → all pass
- [ ] `--repeat-each=3` on `56-client-races.spec.js` → all pass
- [ ] `git status` shows only in-scope files modified
- [ ] CHANGELOG `## [Unreleased]` has a `### Fixed` bullet per user-visible fix
- [ ] `plans/README.md` row updated

## STOP conditions

- Any excerpt above doesn't match the live code.
- A caller passes something other than a React state setter as `onSelectionChange`.
- Any existing spec in the done-criteria list fails twice after a fix attempt.

## Maintenance notes

- Any future dialog that edits live SSE-backed rows should diff against a snapshot taken on open, not the live prop — this is the same bug class.
- If the server ever adds a bulk check-in endpoint (see the deferred "setup start is N sequential requests" finding), `arrive()` should switch to it and the per-player error reporting moves server-side.
