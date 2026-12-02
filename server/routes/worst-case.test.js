// "Prepared for the worst" — API-level abuse a real event can throw at QueueC:
// two Queue Masters racing on the same action, garbage input, and the server
// dying mid-event. Boots its own throwaway server on :3994 (restarted mid-test
// on the same DB) — never :3001.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const PORT = 3994;
const BASE = `http://localhost:${PORT}`;
const dbPath = join(tmpdir(), `queuec-worst-${process.pid}.db`);
const rmDb = () => {
  for (const s of ["", "-wal", "-shm"]) rmSync(dbPath + s, { force: true });
};
rmDb();

let server;
async function boot() {
  server = spawn("bun", ["server/index.js"], {
    cwd: root,
    stdio: "ignore",
    env: {
      ...process.env,
      DB_PATH: dbPath,
      PLAYERS_PATH: join(root, "tests/fixtures/players.json"),
      NODE_ENV: "test",
      PORT: String(PORT),
    },
  });
  const deadline = Date.now() + 30000;
  for (;;) {
    try {
      if ((await fetch(`${BASE}/api/sessions/active`)).ok) return;
    } catch {}
    if (server.exitCode !== null) throw new Error("server exited early");
    if (Date.now() > deadline) throw new Error("server start timeout");
    await new Promise((r) => setTimeout(r, 100));
  }
}
async function kill() {
  const gone = new Promise((r) => server.once("exit", r));
  server.kill("SIGKILL"); // a pulled plug, not a graceful shutdown
  await gone;
}

const api = async (path, method = "GET", body, raw) => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : {},
    body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
};

async function freshSession(courts = 2, n = 8) {
  const stray = (await api("/api/sessions/active")).session;
  if (stray) await api(`/api/sessions/${stray.id}/end`, "PATCH");
  const now = Math.floor(Date.now() / 1000);
  const { session } = await api("/api/sessions", "POST", {
    name: "Worst case",
    scheduled_start: now,
    scheduled_end: now + 7200,
    court_count: courts,
  });
  const { players } = await api("/api/players");
  const entries = [];
  for (const p of players.slice(0, n)) {
    entries.push((await api(`/api/sessions/${session.id}/checkin`, "POST", { player_id: p.id })).entry);
  }
  await api(`/api/sessions/${session.id}/start`, "PATCH");
  const { courts: cs } = await api(`/api/sessions/${session.id}/courts`);
  return { sid: session.id, entries, courts: cs, players };
}

// every live player is in at most one live match, and every court holds at most one
async function assertNoDoubleBooking(sid, label) {
  const res = await fetch(`${BASE}/api/sse`);
  const reader = res.body.getReader();
  let buf = "";
  while (!buf.includes("\n\n")) buf += new TextDecoder().decode((await reader.read()).value);
  reader.cancel();
  const state = JSON.parse(buf.split("data: ")[1].split("\n")[0]);
  const live = state.session?.id === sid ? state.activeMatches : [];
  const seen = new Set();
  const courts = new Set();
  for (const m of live) {
    assert.ok(!courts.has(m.court_number), `${label}: two live matches on court ${m.court_number}`);
    courts.add(m.court_number);
    for (const e of [m.team1_p1, m.team1_p2, m.team2_p1, m.team2_p2].filter(Boolean)) {
      assert.ok(!seen.has(e), `${label}: entry ${e} is in two live matches`);
      seen.add(e);
    }
  }
  return { live, state };
}

async function main() {
  await boot();

  // 1. two QMs press "Start match" with the same four players at once
  {
    const { sid, entries, courts } = await freshSession();
    const [a, b, c2, d] = entries.map((e) => e.id);
    const body = (court) => ({
      session_id: sid,
      court_number: court,
      team1_p1: a,
      team1_p2: b,
      team2_p1: c2,
      team2_p2: d,
    });
    const rs = await Promise.all([
      api("/api/matches", "POST", body(courts[0].id)),
      api("/api/matches", "POST", body(courts[1].id)),
    ]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 400], "only one of two racing starts wins");
    await assertNoDoubleBooking(sid, "race start");
  }

  // 2. two QMs start different lineups on the SAME court at once
  {
    const { sid, entries, courts } = await freshSession();
    const ids = entries.map((e) => e.id);
    const rs = await Promise.all(
      [0, 4].map((o) =>
        api("/api/matches", "POST", {
          session_id: sid,
          court_number: courts[0].id,
          team1_p1: ids[o],
          team1_p2: ids[o + 1],
          team2_p1: ids[o + 2],
          team2_p2: ids[o + 3],
        }),
      ),
    );
    assert.deepEqual(rs.map((r) => r.status).sort(), [201, 409], "one court, one match");
    await assertNoDoubleBooking(sid, "race court");
  }

  // 3. a match can't list one player twice, nor use a court of another session / no court
  {
    const { sid, entries, courts } = await freshSession();
    const [a, b, c2] = entries.map((e) => e.id);
    const dup = await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[0].id,
      team1_p1: a,
      team1_p2: b,
      team2_p1: a,
      team2_p2: c2,
    });
    assert.equal(dup.status, 400, "same player on both teams is rejected");
    const ghost = await api("/api/matches", "POST", {
      session_id: sid,
      court_number: 999999,
      team1_p1: a,
      team1_p2: b,
      team2_p1: entries[2].id,
      team2_p2: entries[3].id,
    });
    assert.equal(ghost.status, 400, "a court that isn't in this session is rejected");
  }

  // 4. double "End match" (two tabs, or a double tap) counts the game once
  {
    const { sid, entries, courts } = await freshSession();
    const ids = entries.map((e) => e.id);
    const { match } = await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[0].id,
      team1_p1: ids[0],
      team1_p2: ids[1],
      team2_p1: ids[2],
      team2_p2: ids[3],
    });
    const rs = await Promise.all([
      api(`/api/matches/${match.id}/end`, "PATCH", { team1_score: 21, team2_score: 15 }),
      api(`/api/matches/${match.id}/end`, "PATCH", { team1_score: 21, team2_score: 18 }),
    ]);
    assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409], "second end of the same match is refused");
    const { state } = await assertNoDoubleBooking(sid, "double end");
    assert.equal(state.queue.find((e) => e.id === ids[0]).games_played, 1, "the game counts once");
  }

  // 5. Smart Match pressed on two devices at once never double-books
  {
    const { sid } = await freshSession(2, 12);
    await Promise.all([
      api(`/api/sessions/${sid}/automatch`, "POST", {}),
      api(`/api/sessions/${sid}/automatch`, "POST", {}),
      api(`/api/sessions/${sid}/automatch`, "POST", {}),
    ]);
    const { live } = await assertNoDoubleBooking(sid, "triple automatch");
    assert.ok(live.length <= 2, "never more live matches than courts");
  }

  // 6. a burst of check-ins for the same player (flaky Wi-Fi retries) makes one entry
  {
    const { sid, players } = await freshSession(1, 0);
    const p = players[10];
    const rs = await Promise.all(
      Array.from({ length: 6 }, () => api(`/api/sessions/${sid}/checkin`, "POST", { player_id: p.id })),
    );
    assert.equal(rs.filter((r) => r.status === 201).length, 1, "exactly one check-in succeeds");
    const { state } = await assertNoDoubleBooking(sid, "burst");
    assert.equal(state.queue.filter((e) => e.player_id === p.id).length, 1, "one queue entry");
  }

  // 7. court trouble mid-game: delete refused, switching it off lets the game finish
  {
    const { sid, entries, courts } = await freshSession();
    const ids = entries.map((e) => e.id);
    const { match } = await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[0].id,
      team1_p1: ids[0],
      team1_p2: ids[1],
      team2_p1: ids[2],
      team2_p2: ids[3],
    });
    assert.equal(
      (await api(`/api/courts/${courts[0].id}`, "DELETE")).status,
      409,
      "no deleting a busy court",
    );
    assert.equal((await api(`/api/courts/${courts[0].id}`, "PATCH", { enabled: 0 })).status, 200);
    const end = await api(`/api/matches/${match.id}/end`, "PATCH", { team1_score: 21, team2_score: 9 });
    assert.equal(end.status, 200, "the game on a switched-off court still ends");
    const next = await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[0].id,
      team1_p1: ids[4],
      team1_p2: ids[5],
      team2_p1: ids[6],
      team2_p2: ids[7],
    });
    assert.equal(next.status, 400, "a switched-off court takes no new game");
    // a player on court can't be removed or sent home
    const onCourt = (await api(`/api/sessions/${sid}/detail`)).attendance; // sanity: endpoint alive
    assert.ok(Array.isArray(onCourt));
  }

  // 8. playing players can't be removed, sent home, or rested
  {
    const { sid, entries, courts } = await freshSession();
    const ids = entries.map((e) => e.id);
    await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[0].id,
      team1_p1: ids[0],
      team1_p2: ids[1],
      team2_p1: ids[2],
      team2_p2: ids[3],
    });
    assert.equal((await api(`/api/queue/${ids[0]}`, "DELETE")).status, 409);
    for (const status of ["left", "resting", "waiting"]) {
      assert.equal((await api(`/api/queue/${ids[0]}/status`, "PATCH", { status })).status, 409, status);
    }
  }

  // 9. garbage input is a 4xx, never a 500 (or a crash)
  {
    const { sid, entries } = await freshSession(1, 4);
    const junk = [
      ["/api/sessions", "POST", undefined, "{not json"],
      ["/api/sessions", "POST", { name: "x".repeat(5000), scheduled_start: "soon", scheduled_end: 1 }],
      ["/api/sessions", "POST", { name: "Z", scheduled_start: 1, scheduled_end: 2, court_count: 99 }],
      [`/api/sessions/${sid}/checkin`, "POST", { player_id: "abc" }],
      [`/api/sessions/${sid}/checkin`, "POST", { player_id: 999999 }],
      ["/api/sessions/999999/checkin", "POST", { player_id: 1 }],
      [`/api/queue/${entries[0].id}/status`, "PATCH", { status: "teleported" }],
      ["/api/queue/999999/status", "PATCH", { status: "left" }],
      ["/api/matches", "POST", { session_id: sid }],
      ["/api/matches", "POST", undefined, "[]"],
      ["/api/matches/999999/end", "PATCH", { team1_score: 21, team2_score: 5 }],
      ["/api/matches/abc/end", "PATCH", { team1_score: -1, team2_score: "21" }],
      ["/api/players", "POST", { name: "   " }],
      ["/api/players", "POST", { name: "Ok", skill_level: "godlike" }],
      ["/api/players/999999", "PATCH", { name: "Ghost" }],
      ["/api/courts/999999", "PATCH", { enabled: 0 }],
      ["/api/courts/999999", "DELETE"],
      ["/api/sessions/999999/end", "PATCH"],
      ["/api/sessions/999999", "DELETE"],
      [`/api/sessions/${sid}/courts`, "POST", { expires_at: "tonight" }],
    ];
    for (const [path, method, body, raw] of junk) {
      const r = await api(path, method, body, raw);
      assert.ok(r.status >= 400 && r.status < 500, `${method} ${path} → ${r.status}, expected 4xx`);
    }
    assert.equal((await api("/api/sessions/active")).status, 200, "server still up after the junk");
  }

  // 10. hostile / odd names are stored verbatim (React escapes them on render)
  {
    const odd = ['<img src=x onerror="alert(1)">', "Zoë O'Brien-Ñúñez 🏸", "  padded  "];
    for (const name of odd) {
      const r = await api("/api/players", "POST", { name, skill_level: "beginner" });
      assert.equal(r.status, 201, `accepts ${name}`);
      assert.equal(r.player.name, name.trim(), "stored verbatim (trimmed)");
    }
    const dupe = await api("/api/players", "POST", { name: "ZOË O'BRIEN-ÑÚÑEZ 🏸" });
    assert.equal(dupe.status, 409, "case-insensitive duplicate refused");
  }

  // 11. the server dies mid-event (power cut): everything is still there on reboot
  {
    const { sid, entries, courts } = await freshSession(2, 10);
    const ids = entries.map((e) => e.id);
    const { match } = await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[0].id,
      team1_p1: ids[0],
      team1_p2: ids[1],
      team2_p1: ids[2],
      team2_p2: ids[3],
    });
    const done = await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[1].id,
      team1_p1: ids[4],
      team1_p2: ids[5],
      team2_p1: ids[6],
      team2_p2: ids[7],
    });
    await api(`/api/matches/${done.match.id}/end`, "PATCH", { team1_score: 21, team2_score: 19 });
    await api(`/api/queue/${ids[8]}/status`, "PATCH", { status: "resting" });
    const before = (await assertNoDoubleBooking(sid, "pre-crash")).state;

    await kill();
    await boot();

    const active = (await api("/api/sessions/active")).session;
    assert.equal(active?.id, sid, "the live session survives a crash");
    const after = (await assertNoDoubleBooking(sid, "post-crash")).state;
    const pick = (s) =>
      s.queue
        .map((e) => `${e.id}:${e.status}:${e.games_played}`)
        .sort()
        .join(",");
    assert.equal(pick(after), pick(before), "queue identical after reboot");
    const end = await api(`/api/matches/${match.id}/end`, "PATCH", { team1_score: 22, team2_score: 20 });
    assert.equal(end.status, 200, "the in-progress game can still be scored after reboot");
  }

  // 12. ending the session with games on court and players away leaves a clean slate
  {
    const { sid, entries, courts, players } = await freshSession(2, 8);
    const ids = entries.map((e) => e.id);
    await api("/api/matches", "POST", {
      session_id: sid,
      court_number: courts[0].id,
      team1_p1: ids[0],
      team1_p2: ids[1],
      team2_p1: ids[2],
      team2_p2: ids[3],
    });
    await api(`/api/sessions/${sid}/checkin`, "POST", { player_id: players[20].id, away: true });
    assert.equal((await api(`/api/sessions/${sid}/end`, "PATCH")).status, 200);
    assert.equal((await api("/api/sessions/active")).session ?? null, null, "no live session left");
    const late = await api(`/api/sessions/${sid}/checkin`, "POST", { player_id: players[21].id });
    assert.ok(late.status >= 400 && late.status < 500, "no check-ins into an ended session");
    const again = await api(`/api/sessions/${sid}/end`, "PATCH");
    assert.ok(again.status < 500, "ending twice is harmless");
    const next = await freshSession(1, 4);
    assert.equal(
      (await assertNoDoubleBooking(next.sid, "next")).state.queue.length,
      4,
      "next session starts clean",
    );
  }

  console.log("worst-case: all scenarios ok");
}

try {
  await main();
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  server?.kill("SIGKILL");
  rmDb();
}
