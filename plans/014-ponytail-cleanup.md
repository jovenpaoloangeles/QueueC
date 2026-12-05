# Plan 014: Cut dead weight — stale docs, unused shadcn parts, a dead route and exports, one "court open now" check per side, and lucide-react

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat ab686f2..HEAD -- queue-algorithm.md docs/todo.md client/src/components/ui server/logic/smartQueue.js server/routes/stats.js server/routes/matches.js server/routes/slate.js client/src/api.js client/src/lib/utils.js client/src/components/CourtsRow.jsx client/src/components/Header.jsx client/src/components/StartMatchConfirmDialog.jsx client/package.json`
> Plans 010–013 touch `matches.js`, `Header.jsx`-adjacent and `StartMatchConfirmDialog.jsx` (012 adds a class); those diffs are expected. **Run this plan last.**

## Status

- **Priority**: P3
- **Effort**: M (many small deletions; each step independently verifiable)
- **Risk**: LOW (deletions verified by grep; one behavior-neutral refactor)
- **Depends on**: 010, 011, 012, 013 landed first (shared files — avoids conflicts)
- **Category**: tech-debt
- **Planned at**: commit `ab686f2`, 2026-12-02

## Why this matters

An over-engineering audit found ~1,000 removable lines and one removable dependency with no behavior change. Less code = less to read during an event-day bug hunt. Each item below was verified with grep at `ab686f2`; re-verify before deleting.

## Current state (evidence per item)

1. `queue-algorithm.md` (repo root, 471 lines) — superseded by `docs/algorithm.md`. Only reference outside `plans/`: `server/logic/smartQueue.js:1` `// Two-stage ε-lexicographic doubles matcher (queue-algorithm.md).`
2. `docs/todo.md` (27 lines) — its "Remaining" items all shipped (fees: `setFees` in `client/src/api.js`; export: `server/routes/export.js`; max-consecutive: `MATCH_CONFIG.maxConsecutive`). ROADMAP.md is the live list.
3. Unused shadcn parts in `client/src/components/ui/`:
   - `empty.jsx` (89 lines): 0 imports.
   - `separator.jsx`: imported only by `field.jsx` for `FieldSeparator`.
   - `field.jsx`: app code uses only `Field`, `FieldGroup`, `FieldLabel`; unused: `FieldSet`, `FieldLegend`, `FieldContent`, `FieldTitle`, `FieldDescription`, `FieldSeparator`, `FieldError`.
   - `card.jsx`: `CardAction`, `CardDescription`, `CardFooter` unused. `select.jsx`: `SelectGroup`, `SelectLabel`, `SelectSeparator` unused (keep the scroll buttons — used internally). `dialog.jsx`: `DialogTrigger`, `DialogClose` unused.
   - Check command: `grep -rn "<Name>" client/src --include=*.jsx | grep -v "components/ui/"` → must be empty for each name before deleting.
4. Dead server/client code:
   - `GET /players/:id/history` (`server/routes/stats.js:451-474`) and its wrapper `getPlayerHistory` (`client/src/api.js:54`): 0 callers in `client/src` and `tests/`.
   - `SKILL_WEIGHT_MAP` (`server/logic/smartQueue.js:7-16`): 0 users.
   - `export { balanceHint };` (`client/src/components/StartMatchConfirmDialog.jsx:12`): 0 importers (everyone imports it from `@/lib/utils`).
5. "Court open right now" is written out 7 times:
   - server: `server/routes/automatch.js:14-17` (SQL — leave it, it's a query), `server/routes/matches.js:201-205` (`usable = court?.enabled && (court.active_from == null || now >= court.active_from) && (court.expires_at == null || now < court.expires_at) && (court.active_until == null || now < court.active_until)`), `server/routes/slate.js:159-163` (same, with `court.enabled === 1`). `matches.js:55-61` returns one error per reason — leave it.
   - client: `client/src/lib/utils.js:120-130` `freeCourts`, `client/src/components/CourtsRow.jsx:8-18` `isLive`, `client/src/components/Header.jsx:75-81` `courtsLive` filter.
6. `lucide-react` provides only 4 icons: `XIcon` (`ui/dialog.jsx:5`), `CheckIcon`, `ChevronDownIcon`, `ChevronUpIcon` (`ui/select.jsx:5`). `client/src/components/OnDeckStrip.jsx` already hand-rolls an inline SVG `Chevron` (~line 33) — the pattern to copy.

**Not in this plan (deferred, needs the maintainer)**: deleting pre-v1.6 migration branches in `server/db.js:110-299` (must be re-tested against the v1.6 production backup first); replacing `framer-motion` with a CSS height transition (`tests/e2e/29-layout.spec.js:36-44` asserts `ondeck-body` is hidden/visible — unmount semantics would change).

## Commands you will need

| Purpose                                   | Command                                          | Expected                 |
| ----------------------------------------- | ------------------------------------------------ | ------------------------ |
| Lint                                      | `bunx biome ci .`                                | exit 0                   |
| Build                                     | `bun run --cwd client build`                     | exit 0                   |
| Server tests                              | `bun run --cwd tests test:server`                | exit 0                   |
| Unit                                      | `bun run --cwd tests test:unit`                  | exit 0                   |
| Full e2e (once, at the end, backgrounded) | `cd tests && PW_BASE_PORT=3600 bun run test:e2e` | all pass                 |
| Install after dep removal                 | `bun install --cwd client`                       | exit 0, lockfile updated |

Never run tests against port 3001.

## Scope

**In scope**: files listed in items 1–6, a new `server/logic/courtOpen.js`, `client/package.json` + `client/bun.lock` (lucide removal), `CHANGELOG.md`.
**Out of scope**: `server/db.js` migrations; `framer-motion`; `automatch.js` SQL; `matches.js:55-61` per-reason errors; any UI change.

## Git workflow

Branch `advisor/014-ponytail-cleanup`; one commit per step, e.g. `chore: delete stale queue-algorithm.md`. Do not push.

## Steps

### Step 1: Delete stale docs

`git rm queue-algorithm.md docs/todo.md`; change `smartQueue.js:1` to reference `docs/algorithm.md`. `grep -rn "queue-algorithm.md\|docs/todo.md" --exclude-dir=node_modules --exclude-dir=plans .` → empty (fix any other hit by pointing at `docs/algorithm.md` / `ROADMAP.md`).
**Verify**: the grep → no output.

### Step 2: Delete unused shadcn parts

Delete `empty.jsx`, `separator.jsx`, and the unused named components (function + export entry) in `field.jsx`, `card.jsx`, `select.jsx`, `dialog.jsx`. Run the check command for every name first.
**Verify**: `bun run --cwd client build` exit 0; `bunx biome ci .` exit 0.

### Step 3: Delete the dead route and exports

Remove the `/players/:id/history` handler, `getPlayerHistory`, `SKILL_WEIGHT_MAP`, and the `export { balanceHint };` line.
**Verify**: build exit 0; `bun run --cwd tests test:server` exit 0; `grep -rn "getPlayerHistory\|SKILL_WEIGHT_MAP\|/history\`" client/src server` → no matches for the removed names.

### Step 4: One court-open predicate per side

- Server: create `server/logic/courtOpen.js`:

  ```js
  /** Enabled and inside its open/close window at `now` (epoch s). */
  export const courtOpen = (c, now) =>
    !!c?.enabled &&
    (c.active_from == null || now >= c.active_from) &&
    (c.expires_at == null || now < c.expires_at) &&
    (c.active_until == null || now < c.active_until);
  ```

  Use it in `matches.js` (`const usable = courtOpen(court, now);`) and `slate.js` (`const courtFree = courtOpen(court, now) && !occupied;`).
- Client: export the same `courtOpen` from `client/src/lib/utils.js`; use it in `freeCourts`, as `CourtsRow.jsx`'s `isLive` (keep `isLive`'s comment; body becomes `return courtOpen(court, serverTime);`), and in `Header.jsx`'s `courtsLive` filter.
  **Verify**: build, server tests, unit tests all exit 0; then `cd tests && PW_BASE_PORT=3600 bunx playwright test e2e/25-court-expiry.spec.js e2e/30-staggered-courts.spec.js e2e/53-court-edit.spec.js e2e/28-on-deck.spec.js --reporter=line` → all pass.

### Step 5: Drop lucide-react

Replace the 4 icons with inline SVGs (24×24 viewBox, `stroke="currentColor"`, `strokeWidth={2}`, `fill="none"`, keep the existing `className`/`aria-hidden`): X = two lines `M18 6 6 18` and `m6 6 12 12`; Check = `M20 6 9 17l-5-5`; ChevronDown = `m6 9 6 6 6-6`; ChevronUp = `m18 15-6-6-6 6`. Remove `lucide-react` from `client/package.json`, run `bun install --cwd client`.
**Verify**: `grep -rn "lucide" client/src client/package.json` → empty; build exit 0.

### Step 6: Full suite once, backgrounded

Run the full e2e command; record pass count.
**Verify**: all pass.

## Test plan

No new tests — every step is behavior-neutral and covered by the existing suites listed per step. Step 4's e2e set is the coverage for the predicate refactor.

## Done criteria

- [ ] `bunx biome ci .` exit 0; `bun run --cwd client build` exit 0
- [ ] `bun run --cwd tests test:server` and `test:unit` exit 0
- [ ] Full e2e suite passes
- [ ] `git diff --stat ab686f2..HEAD` shows net negative lines (≈ −900 or more)
- [ ] `lucide-react` gone from `client/package.json`
- [ ] CHANGELOG `## [Unreleased]` gets a one-line `### Changed` note ("internal cleanup, no behavior change")
- [ ] `plans/README.md` row updated

## STOP conditions

- Any grep check finds a user of something marked unused.
- Step 4 changes a test outcome — the copies differ subtly (e.g. `slate.js` uses `=== 1`); report which.
- Build output changes visibly (icons misaligned) — report with a screenshot path rather than tweaking styles.

## Maintenance notes

- New court-availability logic must call `courtOpen` (server or client), not re-spell the window check.
- shadcn components re-added later via the CLI will bring the deleted sub-exports back; that's fine — delete unused ones in the same PR.
