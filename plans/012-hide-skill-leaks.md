# Plan 012: Hide skill hides everything that reveals a level — balance verdicts, the new-player skill picker, and a stale tier filter

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Drift check (run first)**:
> `git diff --stat ab686f2..HEAD -- client/src/components/StartMatchConfirmDialog.jsx client/src/components/OnDeckStrip.jsx client/src/components/PlayerSearchAdd.jsx client/src/components/SetupScreen.jsx client/src/lib/theme.js tests/e2e/54-hide-skill.spec.js`
> Empty = no drift; otherwise compare excerpts, mismatch = STOP.

## Status

- **Priority**: P2
- **Effort**: S
- **Risk**: LOW (CSS class additions + one small event)
- **Depends on**: none (independent of 010/011)
- **Category**: bug
- **Planned at**: commit `ab686f2`, 2026-12-02

## Why this matters

QueueC has a **Hide skill** toggle (eye icon in the header, `data-testid="btn-hide-skill"`) so players glancing at the QM's screen can't see each other's skill levels. It works by putting the class `hide-skill` on `<html>`; CSS then hides anything with class `tier` or `skill-info`:

```css
/* client/src/index.css:239-241 */
.hide-skill .tier,
.hide-skill .skill-info {
  display: none !important;
}
```

Three things still leak with it on:
1. **Balance verdicts** — "Even" / "Slight edge" / "Lopsided" pills on the Start-match confirm dialog and On Deck cards. They're computed from the teams' average skill (`client/src/lib/utils.js:110-118`, `balanceHint`), so "Lopsided" next to a newbie/expert pairing tells onlookers who's who. The maintainer asked for skill to be hidden "just in case someone sees the app"; the matcher still balances by skill regardless of what's shown. Decision taken in this plan: **hide them** (they're a skill readout).
2. **The new-player skill picker** in search (`PlayerSearchAdd.jsx:334-345`) has no `skill-info` class, unlike the setup screen's edit picker and tier filter.
3. **A tier filter set before hiding keeps filtering** the setup pool (`SetupScreen.jsx:279`) after its control is hidden, with "No players in this tier." still visible (`:697`) — a list of only beginners appears with no visible reason.

## Current state

- `client/src/components/StartMatchConfirmDialog.jsx:51-55`:

  ```jsx
        {hint && (
          <span data-testid="start-confirm-balance" className={hint.tone}>
            {hint.label}
          </span>
        )}
  ```
- `client/src/components/OnDeckStrip.jsx:547-551` (`data-testid="ondeck-draft-balance"`, `className={verdictPill(draftHint)}`) and `:829-833` (`data-testid="on-deck-balance"`, `className={cn("mr-auto", verdictPill(hint))}`). `cn` is already imported in both files (from `@/lib/utils`); import it in StartMatchConfirmDialog if missing (it already imports `cn` at line 10).
- `client/src/components/PlayerSearchAdd.jsx:334-337`:

  ```jsx
              <select
                aria-label="New player skill level"
                className="rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground"
  ```
- `client/src/components/SetupScreen.jsx:252` `const [tierFilter, setTierFilter] = useState("");`, `:279` `const visiblePool = tierFilter ? pool.filter((p) => p.skill_level === tierFilter) : pool;`, `:697` `<span className="text-xs text-muted-foreground">No players in this tier.</span>`.
- `client/src/lib/theme.js:37-44`:

  ```js
  export function toggleSkillPrivacy() {
    const hidden = !document.documentElement.classList.contains("hide-skill");
    document.documentElement.classList.toggle("hide-skill", hidden);
    try {
      localStorage.setItem(SKILL_KEY, hidden ? "1" : "0");
    } catch {}
    return hidden;
  }
  ```
- Existing spec: `tests/e2e/54-hide-skill.spec.js` (5 tests; 54.1 counts visible `.tier` badges; 54.4 covers the setup screen). Model new tests on it.

## Commands you will need

| Purpose | Command                                                                                                                                                                                                       | Expected |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| Lint    | `bunx biome check client/src tests/e2e`                                                                                                                                                                       | exit 0   |
| Build   | `bun run --cwd client build`                                                                                                                                                                                  | exit 0   |
| Spec    | `cd tests && PW_BASE_PORT=3600 bunx playwright test e2e/54-hide-skill.spec.js e2e/28-on-deck.spec.js e2e/27-start-confirm.spec.js e2e/22-setup-pool.spec.js e2e/21-add-player-dialog.spec.js --reporter=line` | all pass |

Never test against port 3001. Rebuild the client before e2e.

## Scope

**In scope**: the five client files above, `tests/e2e/54-hide-skill.spec.js`, `CHANGELOG.md`.
**Out of scope**: the matcher/server (still balances by skill — correct); `index.css` (the two selectors already cover the fix); any redesign of the toggle.

## Git workflow

Branch `advisor/012-hide-skill-leaks`; one commit per step, e.g. `fix(client): Hide skill also hides balance verdicts`. Do not push.

## Steps

### Step 1: Mark the balance verdicts and the new-player picker as skill info

Add `skill-info` to the className of: the `start-confirm-balance` span (`className={cn("skill-info", hint.tone)}`), `ondeck-draft-balance` (`cn("skill-info", verdictPill(draftHint))`), `on-deck-balance` (`cn("skill-info mr-auto", verdictPill(hint))`), and the `New player skill level` select (append ` skill-info`).

**Verify**: `grep -c "skill-info" client/src/components/OnDeckStrip.jsx` → ≥ 2; build exit 0.

### Step 2: Hiding skill clears the setup tier filter

- In `theme.js` `toggleSkillPrivacy`, after toggling: `window.dispatchEvent(new Event("queuec-skill-privacy"));`.
- In `SetupScreen.jsx`, add an effect:

  ```jsx
  useEffect(() => {
    const clear = () => document.documentElement.classList.contains("hide-skill") && setTierFilter("");
    window.addEventListener("queuec-skill-privacy", clear);
    return () => window.removeEventListener("queuec-skill-privacy", clear);
  }, []);
  ```
- Add `skill-info` to the "No players in this tier." span's className.

**Verify**: build exit 0.

## Test plan

Add to `tests/e2e/54-hide-skill.spec.js` (follow its existing setup helpers):
- **54.6** with skill hidden, the On Deck card balance (`on-deck-balance`, after `seedSlate(page)` from helpers) and the Start-match confirm balance (`start-confirm-balance`) are not visible; after Show skill they are.
- **54.7** search a new name in live check-in → the `New player skill level` select (`getByLabel("New player skill level")`) is hidden while skill is hidden. (Find how existing specs open the search box: `grep -n "New player skill level\|Register" tests/e2e/*.js`.)
- **54.8** on the setup screen pick a tier in the filter, then click `btn-hide-skill` → the pool shows every player again (count equals the unfiltered count).

## Done criteria

- [ ] `bunx biome check client/src tests/e2e` exit 0
- [ ] `bun run --cwd client build` exit 0
- [ ] The spec command above → all pass incl. 54.6–54.8
- [ ] `git status` → only in-scope files
- [ ] CHANGELOG `## [Unreleased]` `### Fixed` bullet
- [ ] `plans/README.md` row updated

## STOP conditions

- Excerpts don't match.
- An existing spec asserts the balance pill is visible in a way that breaks when the default (skill shown) is used — it shouldn't; if it does, report.
- The maintainer's intent changes: if told verdicts should stay visible, skip Step 1's three verdict spans and keep the picker change.

## Maintenance notes

Any new UI that derives from skill (tier colours, averages, "balanced" hints) must carry `tier` or `skill-info`. A reviewer should grep new components for `skill_level`, `TIER_CLASS`, `balanceHint`, `shortSkill` and check for the class.
