# Changelog

Notable user-facing changes. Format follows Keep a Changelog; versions follow
semver once there is a public API surface to break (the Docker image tag is
the version that matters for self-hosters).

## [Unreleased]

## [1.10.2] — 2026-12-14

### Changed

- "Went home" now asks for confirmation first, like Remove.

### Fixed

- A player who was subbed out of their only game showed Remove instead of
  Went home, and removing them erased their court time from the session. The
  server now refuses to remove anyone who has been on court.
- A selected player who was removed, went home or was put on court from
  another device stayed counted in "N selected". The selection now drops them.
- The Remove dialog now closes by itself if that player leaves the queue
  while it is open.

## [1.10.1] — 2026-12-14

### Changed

- Ending a game no longer sends the next On Deck lineup onto the court. The
  court stays empty until you start a lineup there. If the deck has lineups,
  it still refills from the players coming off court; an empty deck stays empty.
- Adding or removing a court in Edit courts now asks "Are you sure…?" before saving.

### Fixed

- The wait clock restarts when a player's game ends (or they're subbed out),
  instead of counting every non-playing minute of the night. This is the clock
  the matcher already used. The header's longest and average wait follow it,
  and a pause no longer adds to it.

## [1.10.0] — 2026-12-09

### Added

- Tap players in the queue and a bar pins to the bottom of the screen: **Add to On Deck** sends the 4 you tapped as a lineup (1st + 2nd vs 3rd + 4th) with Undo, and **Clear** unselects. No dragging and no scrolling to the On Deck panel.

### Changed

- The live screen now runs Courts → Queue → On Deck. The queue sits between the two places you drag players to, so building a lineup On Deck takes less scrolling.
- Smart Match is greyed out while the session is paused (hover says to resume first). It used to accept the tap and then show an error.

### Fixed

- Players no longer vanish from the queue. If Smart Match had pre-filled a court and that court was then taken (an On Deck lineup started on it, another tablet started a game, the court was switched off or its rental ended), those 4 players were hidden until the court was free again. They now return to the queue. Players placed in the On Deck lineup builder also show in the queue again when On Deck is collapsed or the builder is closed. The builder keeps its lineup for when you reopen it.
- Wait times no longer count the minutes spent on the setup screen: everyone's wait clock starts when you press Start, so early check-ins don't jump ahead of players who arrive after the start.
- A mid-game substitute's wait time keeps the part of the game they sat out. They were credited the whole game, so their wait showed too low and Smart Match called them later than it should.

## [1.9.2] — 2026-12-05

### Fixed

- The self-refilling On Deck no longer puts the same four players together game after game. It always leaves at least 4 players waiting, so each new lineup is picked from 8 or more instead of from only the 4 who just came off court. In a 20-player, 2-court test run, 40 games went from 7 different foursomes (one repeated 8 times) to 40. When the deck is empty it still takes one lineup from 5 or more waiting, so play keeps flowing; only when exactly the 4 who just finished are free does the court wait for a Smart Match tap.

## [1.9.1] — 2026-12-05

### Added

- **Import…** on the setup screen: pick a `.txt`, `.csv` or `.json` roster and see a preview, then import. New names are registered, names already registered are matched, and everyone in the file is selected for the session. Text files take one name per line (list numbers like `1.` are ignored), optionally followed by `, skill`; JSON takes a list of names or `{ "name", "skill_level" }` objects. Works in the offline iPad build too.

## [1.9.0] — 2026-12-05

Offline iPad build, plus event-day race and input fixes.

### Added

- Offline single-iPad build (`build:offline`): the whole app runs in the browser, works without a network after the first visit, with Backup/Restore.

### Fixed

- Resuming a session that was already ended (a stale tab after Pause then End) is refused, so it can no longer rewrite that session's history. Ending a session also clears its pause.
- Resume now moves every court's closing time by the pause length, not just courts with a staggered opening time.
- A substitution made during a pause no longer credits the player coming off with the paused minutes.
- A late arrival's starting credit now counts players on deck (staged) as active, like waiting, playing and resting players.
- Bad API input is a clean 400 instead of a 500 or a stored impossible state: matches need a full singles or doubles lineup, a court's `enabled` must be 0/1/boolean, player names and court labels must be text (a bad court label no longer leaves a court-less session), and new courts get a default label.
- Corrections to a finished game can no longer use a player who is away, which could block ending the session. Checking in an away player through the attendance route now arrives them. Editing a court's duration counts from the court's own opening time, not the session start.
- Edit courts no longer reverts a change made on another device (Extend, rename, re-time), survives a court deleted elsewhere, and a retried Save no longer adds the same new court twice.
- Extend Court (+1hr) can't be double-fired by a double tap.
- The `e` shortcut now shows the player names on the score form, and the form closes if the game ended on another device.
- "All here" keeps checking people in after one fails and names anyone it couldn't check in.
- Rest / Wake / Gone home / drag-to-bench no longer drop players you selected while the request was in flight.
- Hide skill now also hides the balance verdicts (Even / Slight edge / Lopsided) on On Deck and the Start-match confirm, the new-player skill picker in check-in search, and clears a setup-screen tier filter so a hidden filter can't keep narrowing the pool.

### Changed

- Internal cleanup, no behavior change: removed stale docs, unused UI parts, a dead route and the lucide-react dependency; one shared "court open" check.

## [1.8.2] — 2026-12-02

### Fixed

- Pressing Confirm twice on a score (double tap, slow Wi-Fi, or two devices) no longer counts the game twice. If another device already scored it, the score form closes and says so.
- A match can no longer list the same player on both teams, or start on a court that isn't in this session.
- Ending a session that already ended no longer changes its end time. Ending one that doesn't exist now returns "not found".
- Duplicate-name checks now catch accented names in different cases, such as "Peña" and "PEÑA".

### Tests

- New worst-case coverage: two Queue Masters racing on the same game, court, or Smart Match; bursts of check-ins; junk input (always a 4xx, never a crash); and the server being killed mid-game and rebooted with nothing lost. In the browser: a dropped Wi-Fi connection, server errors on Start, reloading mid-game, a pause or End Session from another device, a hostile player name, and 24 players on 4 courts on a phone screen.

## [1.8.1] — 2026-11-27

### Fixed

- Coming back to the live view (← Back from History, a session page or a career page) no longer flashes the setup screen for a moment before the session appears. This also made one test pass by accident locally and fail in CI, which left the v1.8.0 tag's CI red.

## [1.8.0] — 2026-11-27

Event-day release: fewer taps for the queue master, and the fixes asked for
after the 2026-11-26 wellness event.

### Added

- **Edit courts** on a live session (Courts header): rename a court, change when it opens or closes, switch it off or on, add one, or remove one that has no games — no more restarting the session to fix a setup mistake. The header's time range follows the courts' real hours. `POST /api/sessions/:id/courts` accepts an exact `expires_at`; court times must be epoch seconds or null.
- **Hide skill** (header): one tap hides every skill level — queue and court badges, On Deck, the setup pool, tier filter and skill pickers, the career rating — for when players can see the screen. Remembered per device (other devices keep their own setting); matching still uses skill as before.
- **Not here yet.** Players picked in setup are listed, not clocked in: they wait on a strip above the queue until tapped in (or **All here**), so a late arrival doesn't start with a long wait or get called while still on the road. Arriving is a fresh check-in. No-shows are dropped from attendance when the session ends. API: `POST /api/sessions/:id/checkin` takes `away: true`; a normal check-in of an away player is their arrival.

### Changed

- **On Deck refills itself.** When a game ends and the next lineup steps on, QueueC plans replacements up to 3 lineups deep — no more re-pressing Smart Match. New **↻ Rerun** (On Deck header) throws the deck away and re-plans it without reusing any old pairing; Undo restores the previous lineups. Cancelling a lineup or starting one with ▶ Start now does not refill.
- Smart Add can be re-clicked while the lineup builder is full: it re-picks a
  fresh quartet around the rest of the queue instead of greying out. The
  automatch dry-run accepts `excluded` entry ids alongside `locked`. (The first
  cut of this capped `excluded` at 3 while the re-click sends all four drafted
  players, so the re-click only produced an error toast.)
- Ending a game is one tap: the live court shows a winner button under each team instead of an End match button plus a confirm dialog. The score form opens with the winner's score preset to the session's **Points per game** (new setup select: 11 / 15 / 21 / 31, default 31) and the cursor in the loser's field.
- **Smart Match is one click.** It fills each free court's lineup slots for review and tops up On Deck (up to 3 lineups); the preview dialog is gone. Check the lineup on the court card (drag players in or out), then one tap on **Start match** starts it. The toast's **Undo** empties the slots it filled and cancels the new deck lineups. With 2–3 players waiting the court gets a singles lineup.
- The queue's **All** tab lists only players who can be called (waiting, then resting); players on a court appear on the court card only.
- **History cleanup.** Each past session on the History page has a **Delete** button, and **Clear all history** removes every past session at once — games, attendance and payments. Both confirm first and can't be undone; players are kept, and leaderboards, careers and learned skill ratings are rebuilt from what remains. Single games can still be deleted from a session's own page. API: `DELETE /api/sessions/:id` (ended sessions only) and `DELETE /api/sessions?all=1`.

## [1.7.0] — 2026-10-29

Smart Match changes from the 2026-10-29 algorithm review (details and
measurements: docs/algorithm.md §8, docs/simulation-sweep-report.md).

### Changed

- Smart Match learns skill from results: a rating per player (tier scale,
  shown on the career page as μ ± σ) moves with point margins and carries a
  per-session form offset; it replaces the fixed roster tier when balancing.
- Wide-range games are capped at 2 tiers unless a long-waiting player has no
  narrower option, and lopsided teammates ({5,3} vs {5,3}) score as worse games.
- When two rotation groups stop meeting (16 players on 2 courts with similar
  game lengths), Smart Match deliberately mixes them.
- The longest waiter is protected when Smart Match fills several courts and
  On Deck slots at once; only the first 5 minutes of a rest break count as
  waiting for matching.
- Small skill tiers that keep playing only among themselves are nudged to mix
  with the nearest tier.

### Fixed

- Smart Match could plan fewer lineups than free courts / On Deck slots when
  the longest waits were concentrated in a few players.

## [1.6.0] — 2026-10-29

Queue-master quality of life (roadmap v1.6) on top of the v1.5 UX polish.

### Added

- Payments: on the session page (header **Payments** link while live) enter
  the court fee and per-shuttle price, pick _everything evenly_ or _court
  evenly, shuttles by games played_, and tick who paid — shares round to whole
  pesos with a collected / total line.
- **Went home** on a queue card for players who've already played: off the
  queue, kept in attendance, Undo-able; checking them in again brings them
  back on the same entry.
- **Sub** on a live court: a waiting player takes a seat mid-game (injury);
  the player coming off rests and keeps the court time so far.
- After ending a match, the "Result saved" toast has **Fix**, which opens the
  session page where every game can be edited.
- Last call: idle courts in their final 20 minutes show "Last call · Nm left",
  and the start-match confirm warns how much rental is left.
- Newcomers' queue cards show a rough "next game ≈ Nm" estimate.
- Setup: **Last session's players** adds the previous session's attendees to
  the selection.

### Changed (v1.5 UX polish)

- The session time range in the header only shows from 1536 px wide.
- The live screen fits tablets and phones: the header wraps instead of pushing
  Smart Match / History / Pause / End Session off-screen, status chips show
  from 1280 px, the sidebar stacks under the courts below 1024 px and courts go
  single-column on phones.
- End Session warns when games are still on court or lineups on deck; ending
  discards them instead of leaving score-less rows in history.
- A match can't end blank or tied — the end-match form says why and keeps
  Confirm disabled (the API rejects it too, for end and corrections).
- Month / All-time leaderboards rank players with 3+ games first.
- Session highlights group by type (one line each); milestones start at the
  25th career game; the share recap lists at most 3 names per type.
- Session page: GP column on the leaderboard; ended sessions list games played
  per attendee instead of a stale queue status; Remove only shows for players
  without games.
- Career page: partners / head-to-head show the top 8 with "Show all".
- Queue cards no longer show the scheduler's internal fairness score or
  "0m played"; the leaderboard switch reads Session / Month / All.

### Fixed

- Starting a match (direct, from On Deck, or Smart Match) is refused while the
  session is paused, matching match end.
- Queue status changes only accept waiting / resting / left, and never mark an
  on-court or on-deck player as left.
- Checking in a player that no longer exists returns 404 instead of 500.
- Career and partner/opponent records no longer count a tie as a loss.
- Monthly attendance % counts sessions a player attended even when they predate
  the player's record.

## [1.4.2] — 2026-10-29

Stats improvements (roadmap v1.4).

### Added

- Leaderboard time windows: the sidebar leaderboard switches between this
  session, this month and all-time (`GET /api/leaderboard?since=`).
- Partner synergy & head-to-head: the career page shows win % with every
  partner, a head-to-head table against every opponent, and best/worst
  callouts (3+ games). Career CSV gains an Opponents section.
- Fairness report on the session page: fewest/median/most games, average net
  wait between games, and the three longest single waits.
- Streaks & milestones on the session page: in-session win streaks (3+),
  consecutive-session attendance streaks (3+), 10th/25th/50th/every-100th
  career game.
- Share recap: a copyable plain-text session summary for the group chat.

### Fixed

- The sidebar leaderboard's GP column was always blank.

## [1.4.1] — 2026-10-23

End-match flow polish and history navigation fixes.

### Changed

- End Match confirm dialog asks "Who won?" — picking a team opens the score
  modal with that side preset to 31 (scores start empty, never "031").
- Shuttle count in the end-match modal is a +/− stepper instead of a text input.
- Score modal labels show the team names only (no "Team N ·" prefix); score
  inputs have explicit aria-labels.

### Fixed

- The header History link no longer disappears when a session ends — it is the
  only way back to history.
- History page's ← Back returns to the live/setup view instead of itself.

## [1.3.0] — 2026-10-23

History & corrections.

### Added

- Session history browser: every ended session listed with date, headcount and
  shuttle totals; a detail page shows the final leaderboard, full games log
  (court, matchup, score, shuttles, rating) and per-player attendance. A live
  session's detail page refreshes every 10s.
- Player career page: all-time games, W/L, win %, point differential and hours
  on court, doubles partners with combined record, sessions attended, and
  monthly attendance % (missed sessions count against it).
- Corrections: edit a finished match's scores, shuttles, rating or players —
  or delete it outright — with every derived stat recomputed immediately, live
  or after the session ends. Attendance can be fixed too: remove a checked-in
  player who never played, add a missed one.
- One-click export: session detail and player career download as CSV
  (spreadsheet-friendly, `#`-commented sections) or JSON. Downloads mirror the
  pages — same builders, so they can never disagree.
- Data preservation: ending a session no longer purges drop-in players who
  have match history, so careers survive ad-hoc guests. History-less drop-ins
  still clean up as before.

## [1.2.0] — 2026-10-22

Smarter matching.

### Added

- Wave crossover: Smart Match spreads play across check-in waves instead of
  letting early and late arrivals play in separate bubbles (cohort-overlap
  objective in the match planner).
- Rotation rule settings per session — max consecutive games (1–5, default 2)
  and minimum rest games (0–3, default off) — respected by Smart Match, with a
  graceful relax so a short queue still fields a game.
- Partial-lineup lock: players already drafted into the On Deck builder keep
  their slots when you re-run Smart add; the planner fills the rest around
  them (slate-only, up to 3 picks).

## [1.1.0] — 2026-10-22

Session polish.

### Added

- Undo toast on check-in, match start, and On Deck actions (single level).
- Pause session: freezes all countdowns and clocks for a break; resume shifts
  every timer forward as if no time passed.
- Bulk check-in: multi-select players in the check-in panel, one confirmation.
- Idle-court nudge banner when a court sits free with a slate staged (or 4+
  players waiting with none).
- Keyboard shortcuts — `c` check-in, `s` promote next slate, `e` end longest
  game, `?` cheatsheet; ignored while typing.
- Draft restore: an in-progress court lineup survives a browser refresh.
- Player names on every team reference: end-match confirm gate and score
  labels, start toasts.
- Per-session check-in order: alphabetical (default) or arrival.

## [1.0.0] — 2026-10-16

First public release.

### Added

- One-screen session setup: name, whole-hour start, 1–16 courts with per-court
  rental hours and staggered opens, alphabetical player pool with search /
  select-all / tier filter / inline edit.
- Live courts: drag-and-drop 2×2 lineup drafting, confirm-gated match starts,
  per-court rental countdown with mid-match extend, team rearranging.
- On Deck slate (up to 3): manual builder, Smart Match plan review, reorder,
  auto-promotion to the next free court.
- Smart Match: dry-run-first heuristic (wait time, games played, skill
  variance, team balance, pair redundancy); never writes unconfirmed.
- Fair queue: net-wait clocks (playing time excluded), rest/wake (buttons +
  drag), alphabetical check-in, remove-with-confirm for waiting/resting.
- Shuttles: 1 per game by default, + New shuttle manual extras, per-match
  override at match end.
- Two-step end match (confirm → scores, shuttles, star rating).
- Live leaderboard (games, W/L, win %, point differential) and session stats.
- Real-time sync across browsers via SSE; dark theme.
- Docker deployment with non-root runtime and healthcheck; one-line install script.
- Test suite: unit, API-level, Playwright e2e (230+ scenarios).
