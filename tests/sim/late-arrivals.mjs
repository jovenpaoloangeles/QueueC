// Late-arrival event sim: the real server routes (in-process, simulated clock)
// run one evening and report fairness + variety.
//
//   bun tests/sim/late-arrivals.mjs [seed] [serverDir]
//
// Scenario: 20 players (skill mix of a typical night), LATE of them arrive at a
// random time in the first ARRIVE_BY minutes; Court 1 is rented 3 h, Court 2
// the first 2 h. Games to POINTS (31 or 21) last ≈ 13.8 / 9.6 min. The queue master taps Smart Match
// whenever a court sits free with ≥ 4 players waiting; otherwise the deck's
// auto-promotion/refill runs the night. Prints one JSON line.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const seed = Number(process.argv[2] ?? 1);
const serverDir = resolve(process.argv[3] ?? join(import.meta.dir, "../../server"));
const LATE = Number(process.env.LATE ?? 8);
const ARRIVE_BY = Number(process.env.ARRIVE_BY ?? 90); // minutes
const SKILLS = [
  ...Array(4).fill("upper_intermediate"),
  ...Array(8).fill("intermediate"),
  ...Array(4).fill("lower_intermediate"),
  ...Array(4).fill("beginner"),
];

let s = seed >>> 0;
const rnd = () => {
  s = (s + 0x6d2b79f5) >>> 0;
  let t = s;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

// game length (min) by points to win — same model as wellness-event.mjs
const POINTS = Number(process.env.POINTS ?? 31);
const F = POINTS === 21 ? { mu: 9.6, sd: 1.5, lo: 6, hi: 14.5 } : { mu: 13.8, sd: 2.1, lo: 8.5, hi: 20.5 };
const gameMinutes = () => {
  const z = Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  return Math.min(F.hi, Math.max(F.lo, F.mu + F.sd * z));
};

// simulated clock — every Date.now() in the server code reads it
const T0 = 1_800_000_000; // epoch s
let clock = T0;
Date.now = () => clock * 1000;

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), "qc-late-")), "sim.db");
process.env.PLAYERS_PATH = "/nonexistent";
const { default: app } = await import(join(serverDir, "app.js"));
const { default: db } = await import(join(serverDir, "db.js"));

const api = async (path, method = "GET", body) => {
  const res = await app.fetch(
    new Request(`http://sim/api${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
  return res.json().catch(() => ({}));
};

// players, shuffled skills; the first LATE in shuffled order arrive late
const order = SKILLS.map((sk, i) => ({ sk, i, r: rnd() })).sort((a, b) => a.r - b.r);
const people = [];
for (const [n, { sk }] of order.entries()) {
  const { player } = await api("/players", "POST", { name: `P${n + 1}`, skill_level: sk });
  people.push({ id: player.id, skill: sk, arrive: n < LATE ? 5 + rnd() * (ARRIVE_BY - 5) : 0 });
}

const { session } = await api("/sessions", "POST", {
  name: "sim",
  points_to_win: POINTS,
  scheduled_start: T0,
  scheduled_end: T0 + 3 * 3600,
  courts: [
    { label: "Court 1", duration_minutes: 180 },
    { label: "Court 2", duration_minutes: 120 },
  ],
});
const sid = session.id;
const entryOf = new Map(); // player id → entry id
const checkin = async (p) => {
  const r = await api(`/sessions/${sid}/checkin`, "POST", { player_id: p.id });
  entryOf.set(p.id, r.entry?.id ?? r.queue_entry?.id ?? r.id);
};
for (const p of people.filter((p) => p.arrive === 0)) await checkin(p);
await api(`/sessions/${sid}/start`, "PATCH");

const pending = people.filter((p) => p.arrive > 0).sort((a, b) => a.arrive - b.arrive);
const endAt = new Map(); // match id → epoch s
let taps = 0;
let idleCourtMin = 0;

const live = () =>
  db.prepare("SELECT * FROM matches WHERE session_id = ? AND state = 'active' AND ended_at IS NULL").all(sid);
const openCourts = () =>
  db
    .prepare(
      "SELECT * FROM courts WHERE session_id = ? AND enabled = 1 AND (expires_at IS NULL OR expires_at > ?)",
    )
    .all(sid, clock);
const waitingCount = () =>
  db.prepare("SELECT COUNT(*) n FROM queue_entries WHERE session_id = ? AND status = 'waiting'").get(sid).n;

const queueMaster = async () => {
  const busy = new Set(live().map((m) => m.court_number));
  const free = openCourts().filter((c) => !busy.has(c.id) && clock < c.expires_at - 10 * 60);
  if (free.length && waitingCount() >= 4) {
    taps++;
    await api(`/sessions/${sid}/automatch`, "POST", {});
    // MODE=nodeck: the queue master only ever fills courts (no lineups on deck)
    if (process.env.MODE === "nodeck")
      for (const m of db.prepare("SELECT id FROM matches WHERE session_id = ? AND state = 'slated'").all(sid))
        await api(`/matches/${m.id}/slate`, "DELETE");
  }
  for (const m of live()) if (!endAt.has(m.id)) endAt.set(m.id, clock + Math.round(gameMinutes() * 60));
};

await queueMaster();
const END = T0 + 3 * 3600;
while (true) {
  const nextEnd = Math.min(...[...endAt].filter(([id]) => live().some((m) => m.id === id)).map(([, t]) => t));
  const nextArr = pending.length ? T0 + Math.round(pending[0].arrive * 60) : Infinity;
  const next = Math.min(nextEnd, nextArr);
  if (!Number.isFinite(next) || next > END + 30 * 60) break;
  // idle accounting: open courts with nobody on them while ≥ 4 are around
  const busyN = live().length;
  const openN = openCourts().filter((c) => clock < c.expires_at).length;
  if (waitingCount() >= 4) idleCourtMin += (Math.max(0, openN - busyN) * (next - clock)) / 60;
  clock = next;
  if (next === nextArr) await checkin(pending.shift());
  else {
    const id = [...endAt].find(([mid, t]) => t === next && live().some((m) => m.id === mid))[0];
    const t1 = rnd() < 0.5;
    await api(`/matches/${id}/end`, "PATCH", { team1_score: t1 ? 21 : 15, team2_score: t1 ? 15 : 21 });
  }
  await queueMaster();
}

// ---- metrics ----
const games = db
  .prepare("SELECT * FROM matches WHERE session_id = ? AND ended_at IS NOT NULL ORDER BY started_at, id")
  .all(sid);
const entries = db.prepare("SELECT id, player_id FROM queue_entries WHERE session_id = ?").all(sid);
const pidOf = new Map(entries.map((e) => [e.id, e.player_id]));
const quartets = new Map();
const pairs = new Map();
const played = new Map(people.map((p) => [p.id, []]));
const endedOf = new Map();
for (const g of games) {
  const t1 = [g.team1_p1, g.team1_p2].map((e) => pidOf.get(e));
  const t2 = [g.team2_p1, g.team2_p2].map((e) => pidOf.get(e));
  const q = [...t1, ...t2].sort((a, b) => a - b).join("-");
  quartets.set(q, (quartets.get(q) ?? 0) + 1);
  for (const t of [t1, t2]) {
    const k = t.sort((a, b) => a - b).join("-");
    pairs.set(k, (pairs.get(k) ?? 0) + 1);
  }
  for (const p of [...t1, ...t2]) played.get(p).push(g.started_at);
  for (const p of [...t1, ...t2]) (endedOf.get(p) ?? endedOf.set(p, []).get(p)).push(g.ended_at);
}
const present = (p) => Math.max(1, END - (T0 + p.arrive * 60)) / 3600; // hours on site
const rate = people.map((p) => played.get(p.id).length / present(p));
const onTime = people.filter((p) => p.arrive === 0).map((p) => played.get(p.id).length);
const late = people.filter((p) => p.arrive > 0);
const firstWait = late.map((p) => {
  const first = played.get(p.id)[0];
  return first == null ? null : (first - (T0 + p.arrive * 60)) / 60;
});
if (process.env.DEBUG)
  for (const p of people)
    console.error(
      `${p.skill.padEnd(20)} arrive ${String(Math.round(p.arrive)).padStart(3)}m  games ${played.get(p.id).length}  starts ${played
        .get(p.id)
        .map((t) => Math.round((t - T0) / 60))
        .join(",")}`,
    );
// longest stretch a player sat out: arrival → first game, game → next game,
// last game → the end of the night
const sitOut = people.map((p) => {
  const starts = played.get(p.id);
  const ends = endedOf.get(p.id) ?? [];
  const marks = [T0 + p.arrive * 60, ...starts.flatMap((t, i) => [t, ends[i]]), END];
  let worst = 0;
  for (let i = 0; i < marks.length; i += 2) worst = Math.max(worst, marks[i + 1] - marks[i]);
  return worst / 60;
});
const r1 = (x) => Math.round(x * 10) / 10;
console.log(
  JSON.stringify({
    seed,
    games: games.length,
    distinctQuartets: quartets.size,
    maxSameQuartet: Math.max(...quartets.values()),
    maxSamePair: Math.max(...pairs.values()),
    pairsRepeated3plus: [...pairs.values()].filter((n) => n >= 3).length,
    onTimeGamesMin: Math.min(...onTime),
    onTimeGamesMax: Math.max(...onTime),
    gamesPerHourMin: r1(Math.min(...rate)),
    gamesPerHourMax: r1(Math.max(...rate)),
    lateFirstWaitMax: r1(Math.max(...firstWait.map((w) => w ?? 999))),
    lateNeverPlayed: firstWait.filter((w) => w == null).length,
    longestSitOut: r1(Math.max(...sitOut)),
    sitOver45: sitOut.filter((m) => m > 45).length,
    smartMatchTaps: taps,
    idleCourtMin: Math.round(idleCourtMin),
  }),
);
