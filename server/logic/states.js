// QueueC's state machines, in one place. Pure, dependency-free: the server,
// the client (copied into the Docker client stage) and the offline build all
// import this file. db.js turns the tables below into SQLite triggers, so an
// illegal write fails loudly whichever route makes it.
//
//   Session  draft ──start──▶ live ◀──pause/resume──▶ paused
//                     │          │                       │
//                     └──end─────┴──────────end──────────┴──▶ ended
//
//   Match    slated ──promote──▶ live ──end──▶ ended
//               └─unslate→ (row deleted)  └─undo→ (row deleted)
//
//   Entry    see ENTRY below (one row per player per session)
//
//   Court    derived from the clock: off · not_open · open · last_call · closed

// ---- queue entry: queue_entries.status --------------------------------------
// away     picked for the session, not at the venue yet (arriving replaces the row)
// waiting  in the queue        staged   in a lineup On Deck
// playing  on court            resting  sitting out by choice
// left     went home (can come back)
export const ENTRY = {
  away: [],
  waiting: ["playing", "staged", "resting", "left"],
  staged: ["playing", "waiting", "left"],
  playing: ["waiting", "resting", "left"],
  resting: ["waiting", "left"],
  left: ["waiting", "resting"],
};
export const ENTRY_STATES = Object.keys(ENTRY);
export const entryCan = (from, to) => from === to || (ENTRY[from] ?? []).includes(to);

// The queue master can only set these by hand; playing/staged belong to the
// match and slate routes. Refusals are the words the UI shows.
export const MANUAL_ENTRY_STATES = ["waiting", "resting", "left"];
export function manualEntryRefusal(from, to) {
  if (from === "away") return "Not here yet — check them in when they arrive";
  if (from === "playing") {
    if (to === "left") return "Player is on court or on deck";
    if (to === "resting") return "Cannot rest a player who is on court";
    if (to === "waiting") return "Player must finish the match first";
  }
  if (from === "staged") {
    if (to === "left") return "Player is on court or on deck";
    if (to === "resting") return "Cannot rest a player drafted into a slated match";
    if (to === "waiting") return "Player is drafted into a slated match — cancel or edit the slate first";
  }
  return null;
}

/** Seconds an entry has been waiting at `now`: since their last game ended, or
 *  — before their first game — since check-in minus any court time (a sub's
 *  pre-debit). Same clock the matcher uses (smartQueue waitMinutes). */
export function waitSecs(now, e) {
  const since = e.last_played_at ?? (e.checked_in_at ?? now) + (e.total_seconds_played ?? 0);
  return Math.max(0, now - since);
}

// ---- session: started_at / paused_at / ended_at ------------------------------
export const SESSION = {
  draft: ["live", "ended"],
  live: ["paused", "ended"],
  paused: ["live", "ended"],
  ended: [],
};
export function sessionPhase(s) {
  if (!s) return null;
  if (s.ended_at != null) return "ended";
  if (s.started_at == null) return "draft";
  return s.paused_at != null ? "paused" : "live";
}

// ---- match: state ('slated' | 'active') + ended_at ---------------------------
export const MATCH = { slated: ["live"], live: ["ended"], ended: [] };
export function matchPhase(m) {
  if (m?.state === "slated") return "slated";
  if (m?.state !== "active") return null; // unknown row shape: no phase
  return m.ended_at != null ? "ended" : "live";
}

// ---- court: derived from enabled + its rental window at `now` (epoch s) ------
/** Final 20 minutes of a rental — too short for a 31-point game.
 *  ponytail: fixed 20 min, make it a session setting if clubs play to 21. */
export const LAST_CALL_SECS = 20 * 60;
export function courtPhase(c, now) {
  if (!c?.enabled) return "off";
  if (c.active_from != null && now < c.active_from) return "not_open";
  if ((c.expires_at != null && now >= c.expires_at) || (c.active_until != null && now >= c.active_until))
    return "closed";
  return c.expires_at != null && c.expires_at - now < LAST_CALL_SECS ? "last_call" : "open";
}
/** Enabled and inside its open/close window at `now`. */
export const courtOpen = (c, now) => ["open", "last_call"].includes(courtPhase(c, now));

// ---- DB enforcement ----------------------------------------------------------
// Installed on every boot (drop + create), so editing a table above is enough.
// Session "ended is final" stays route-enforced (test fixtures reopen sessions).
const q = (s) => `'${s}'`;
const entryPairs = Object.entries(ENTRY)
  .flatMap(([from, tos]) => tos.map((to) => q(`${from}>${to}`)))
  .join(", ");
export const TRIGGERS = {
  qe_status_transition: `
    CREATE TRIGGER qe_status_transition BEFORE UPDATE OF status ON queue_entries
    WHEN OLD.status != NEW.status AND (OLD.status || '>' || NEW.status) NOT IN (${entryPairs})
    BEGIN SELECT RAISE(ABORT, 'illegal queue entry transition (see server/logic/states.js)'); END`,
  match_phase_transition: `
    CREATE TRIGGER match_phase_transition BEFORE UPDATE OF state, ended_at ON matches
    WHEN (OLD.state = 'active' AND NEW.state = 'slated')
      OR (OLD.ended_at IS NOT NULL AND NEW.ended_at IS NULL)
      OR (NEW.state = 'slated' AND NEW.ended_at IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'illegal match transition (see server/logic/states.js)'); END`,
  session_phase_transition: `
    CREATE TRIGGER session_phase_transition BEFORE UPDATE OF started_at, paused_at, ended_at ON sessions
    WHEN (OLD.started_at IS NOT NULL AND NEW.started_at IS NULL)
      OR (NEW.paused_at IS NOT NULL AND (NEW.started_at IS NULL OR NEW.ended_at IS NOT NULL))
    BEGIN SELECT RAISE(ABORT, 'illegal session transition (see server/logic/states.js)'); END`,
};
