// Run via `bun run test:server` (throwaway server on :3991)
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL ?? "http://localhost:3991/api";
const SUFFIX = Date.now().toString(36);

async function mkSession(playerCount, courtCount, tag = "PlanP") {
  const session = (
    await fetch(`${BASE}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "AutomatchTest",
        scheduled_start: 1000,
        scheduled_end: 2000,
        court_count: courtCount,
      }),
    }).then((r) => r.json())
  ).session;
  const entries = [];
  for (let i = 0; i < playerCount; i++) {
    const p = (
      await fetch(`${BASE}/players`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: `${tag}${i}-${SUFFIX}`, skill_level: "intermediate" }),
      }).then((r) => r.json())
    ).player;
    const e = (
      await fetch(`${BASE}/sessions/${session.id}/checkin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ player_id: p.id }),
      }).then((r) => r.json())
    ).entry;
    entries.push(e);
  }
  await fetch(`${BASE}/sessions/${session.id}/start`, { method: "PATCH" });
  return session;
}

async function snap() {
  const r = await fetch(`${BASE}/sse`);
  const reader = r.body.getReader();
  const chunk = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  return JSON.parse(
    chunk
      .split("\n")
      .find((l) => l.startsWith("data: "))
      .slice(6),
  );
}

// dry_run / plan contract
async function planTests() {
  const session = await mkSession(12, 2);
  const post = (body) =>
    fetch(`${BASE}/sessions/${session.id}/automatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    const { courts } = await fetch(`${BASE}/sessions/${session.id}/courts`).then((r) => r.json());
    const dry = await post({ dry_run: true });
    assert.equal(dry.status, 200);
    const { plan } = await dry.json();
    assert.deepEqual(
      plan.matches.map((m) => m.court_id),
      courts.map((c) => c.id),
    );
    assert.equal(plan.slate.length, 1);
    for (const m of plan.matches) {
      assert.equal(m.format, "doubles");
      assert.equal(m.team1.length, 2);
      assert.equal(m.team2.length, 2);
    }
    let st = await snap();
    assert.equal(st.activeMatches.length, 0, "dry run started nothing");
    assert.equal(st.slatedMatches.length, 0, "dry run slated nothing");
    assert.equal(st.queue.filter((q) => q.status === "waiting").length, 12, "dry run left everyone waiting");

    // stale plan -> 409, nothing written
    const victim = plan.matches[0].team1[0];
    await fetch(`${BASE}/queue/${victim}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resting" }),
    });
    const staleRes = await post({ plan });
    assert.equal(staleRes.status, 409, "stale plan rejected");
    assert.equal((await staleRes.json()).error, "Queue changed — review and try again");
    assert.equal((await snap()).activeMatches.length, 0, "stale plan wrote nothing");
    await fetch(`${BASE}/queue/${victim}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "waiting" }),
    });

    // run with the returned plan reproduces it exactly
    const plan2 = (await (await post({ dry_run: true })).json()).plan;
    const run = await post({ plan: plan2 });
    assert.equal(run.status, 200);
    const body = await run.json();
    assert.equal(body.started, 2);
    assert.equal(body.slated, true);
    assert.equal(body.slated_count, 1);
    assert.equal(body.slate_ids?.length, 1, "slate ids returned for undo");
    assert.deepEqual(body.match_ids?.length, 2, "started match ids returned for undo");
    st = await snap();
    assert.deepEqual(
      body.match_ids.slice().sort((a, b) => a - b),
      st.activeMatches.map((m) => m.id).sort((a, b) => a - b),
      "match_ids are exactly the matches that were started",
    );
    for (const m of plan2.matches) {
      const am = st.activeMatches.find((x) => x.court_number === m.court_id);
      assert.ok(am, "planned court has a match");
      assert.deepEqual([am.team1_p1, am.team1_p2].filter(Boolean), m.team1);
      assert.deepEqual([am.team2_p1, am.team2_p2].filter(Boolean), m.team2);
    }
    const sl = st.slatedMatches[0];
    assert.deepEqual([sl.team1_p1, sl.team1_p2], plan2.slate[0].team1);
    assert.deepEqual([sl.team2_p1, sl.team2_p2], plan2.slate[0].team2);
    // re-running the now-stale plan is rejected
    assert.equal((await post({ plan: plan2 })).status, 409);
  } finally {
    await fetch(`${BASE}/sessions/${session.id}/end`, { method: "PATCH" });
  }
}

// multiple slates / SLATE_CAP / slate_only
async function multiSlateTests() {
  const session = await mkSession(20, 1, "MultiP");
  const post = (body) =>
    fetch(`${BASE}/sessions/${session.id}/automatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  try {
    // 20 players, 1 court: 4 play, 16 left -> capped at 3 slates (12), 4 stay waiting
    const { plan } = await (await post({ dry_run: true })).json();
    assert.equal(plan.matches.length, 1);
    assert.equal(plan.slate.length, 3, "cap of 3 slates planned");
    const all = [...plan.matches, ...plan.slate].flatMap((m) => [...m.team1, ...m.team2]);
    assert.equal(new Set(all).size, 16, "no player planned twice");
    let st = await snap();
    assert.equal(st.slatedMatches.length, 0, "dry run wrote nothing");

    // slate_only is honored even when the client plan carries court matches:
    // with the matches dropped there is nothing left to write → 409, the free
    // court stays free, nobody leaves the waiting queue
    const guard = await post({ plan: { matches: plan.matches, slate: [] }, slate_only: true });
    assert.equal(guard.status, 409, "slate_only drops court matches → nothing to write");
    st = await snap();
    assert.equal(st.activeMatches.length, 0, "slate_only never starts a court match");
    assert.equal(
      st.queue.filter((q) => q.status === "waiting").length,
      20,
      "slate_only left everyone waiting",
    );

    // slate_only: no court starts, still capped
    const so = (await (await post({ dry_run: true, slate_only: true })).json()).plan;
    assert.equal(so.matches.length, 0);
    assert.equal(so.slate.length, 3);

    // run slate_only plan: creates 3 slates, starts no match
    const r = await post({ plan: so, slate_only: true });
    assert.equal(r.status, 200);
    const rb = await r.json();
    assert.equal(rb.started, 0);
    assert.equal(rb.slated_count, 3);
    st = await snap();
    assert.equal(st.slatedMatches.length, 3);
    assert.equal(st.activeMatches.length, 0);
    assert.deepEqual(
      st.slatedMatches.map((m) => m.slate_seq),
      [1, 2, 3],
    );

    // existing slates count toward the cap: nothing more to plan, run -> 409
    const again = (await (await post({ dry_run: true, slate_only: true })).json()).plan;
    assert.equal(again.slate.length, 0, "cap includes existing slates");
    assert.equal((await post({ slate_only: true })).status, 409);

    // a plan that would exceed the cap is rejected as stale
    assert.equal((await post({ plan: { matches: [], slate: so.slate.slice(0, 1) } })).status, 409);
    // normal run fills the free court only (cap reached -> no extra slate)
    const full = await post({});
    const fullBody = await full.json();
    assert.equal(fullBody.started, 1);
    assert.equal(fullBody.slated, false);
    assert.equal(fullBody.slated_count, 0);
  } finally {
    await fetch(`${BASE}/sessions/${session.id}/end`, { method: "PATCH" });
  }
}

// Deck auto-refill: a match ending never moves the deck onto the court (it
// waits for the queue master's ▶ Start). If the deck is in use when a game
// ends, it is topped back up to SLATE_CAP from the waiting queue — but only
// with 8+ waiting, so the matcher has a choice and the 4 who just finished
// aren't replayed together. ▶ Start, ✕ Cancel and an empty deck do not refill.
async function refillTests() {
  const api = (path, method = "GET", body) =>
    fetch(`${BASE}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    }).then((r) => r.json().then((data) => ({ status: r.status, ...data })));
  const ids4 = (m) => [m.team1_p1, m.team1_p2, m.team2_p1, m.team2_p2].filter(Boolean);
  const num = (xs) => xs.slice().sort((a, b) => a - b);
  const end = (id) => api(`/matches/${id}/end`, "PATCH", { team1_score: 21, team2_score: 15 });
  const waitingCount = async () => (await snap()).queue.filter((q) => q.status === "waiting").length;
  const startMatch = (sid, courtId, ids) =>
    api("/matches", "POST", {
      session_id: sid,
      court_number: courtId,
      team1_p1: ids[0],
      team1_p2: ids[1] ?? null,
      team2_p1: ids[2],
      team2_p2: ids[3] ?? null,
    });
  // end the live game, then ▶ Start the top deck lineup on the freed court
  const endAndGo = async (st, courtId) => {
    await end(st.activeMatches[0].id);
    const mid = await snap();
    assert.equal(mid.activeMatches.length, 0, "ending a game leaves the court empty");
    const top = mid.slatedMatches[0];
    const r = await api(`/matches/${top.id}/start`, "POST", { court_id: courtId });
    assert.equal(r.status, 200, "deck lineup started by hand");
  };
  const slate = (sid, ids) =>
    api("/matches/slate", "POST", {
      session_id: sid,
      team1_p1: ids[0],
      team1_p2: ids[1],
      team2_p1: ids[2],
      team2_p2: ids[3],
    });

  // A. 16 players, 1 court — the deck returns to the cap after every promotion
  let session = await mkSession(16, 1, "RefillP");
  try {
    const w = (await snap()).queue.map((e) => e.id);
    const { courts } = await api(`/sessions/${session.id}/courts`);
    let st;
    await startMatch(session.id, courts[0].id, w.slice(0, 4));
    await slate(session.id, w.slice(4, 8));
    await slate(session.id, w.slice(8, 12));
    await slate(session.id, w.slice(12, 16));
    st = await snap();
    assert.equal(st.slatedMatches.length, 3, "setup: deck full");

    await endAndGo(st, courts[0].id);
    st = await snap();
    assert.deepEqual(ids4(st.activeMatches[0]), w.slice(4, 8), "the top lineup was promoted");
    assert.equal(st.slatedMatches.length, 2, "only the 4 who just finished are waiting — no refill");
    assert.equal(await waitingCount(), 4);

    await endAndGo(st, courts[0].id);
    st = await snap();
    assert.deepEqual(ids4(st.activeMatches[0]), w.slice(8, 12), "the next lineup was promoted");
    assert.equal(st.slatedMatches.length, 2, "8 waiting → one lineup planned");
    assert.equal(await waitingCount(), 4);
    const fresh = num(ids4(st.slatedMatches.at(-1)));
    assert.notDeepEqual(fresh, num(w.slice(0, 4)), "the refill mixes the two finished groups…");
    assert.notDeepEqual(fresh, num(w.slice(4, 8)), "…instead of replaying either one");
  } finally {
    await api(`/sessions/${session.id}/end`, "PATCH");
  }

  // B. 8 players, 1 court — the four returners alone are not re-planned
  session = await mkSession(8, 1, "RefillB");
  try {
    const w = (await snap()).queue.map((e) => e.id);
    const { courts } = await api(`/sessions/${session.id}/courts`);
    await startMatch(session.id, courts[0].id, w.slice(0, 4));
    await slate(session.id, w.slice(4, 8));
    let st = await snap();
    await endAndGo(st, courts[0].id);
    st = await snap();
    assert.deepEqual(ids4(st.activeMatches[0]), w.slice(4, 8), "the deck lineup was promoted");
    assert.equal(
      st.slatedMatches.length,
      0,
      "the four returners are not re-planned as a lineup by themselves",
    );
    assert.equal(await waitingCount(), 4);
  } finally {
    await api(`/sessions/${session.id}/end`, "PATCH");
  }

  // B2. 9 players, 1 court, nothing On Deck — lineups built by hand: a game
  // ending does not start planning the deck
  session = await mkSession(9, 1, "RefillB2");
  try {
    const w = (await snap()).queue.map((e) => e.id);
    const { courts } = await api(`/sessions/${session.id}/courts`);
    await startMatch(session.id, courts[0].id, w.slice(0, 4));
    await end((await snap()).activeMatches[0].id);
    const st = await snap();
    assert.equal(st.slatedMatches.length, 0, "an empty deck stays empty");
    assert.equal(await waitingCount(), 9);
  } finally {
    await api(`/sessions/${session.id}/end`, "PATCH");
  }

  // C. ▶ Start does not refill — the deck is left as the QM arranged it
  session = await mkSession(12, 1, "RefillC");
  try {
    const w = (await snap()).queue.map((e) => e.id);
    const { courts } = await api(`/sessions/${session.id}/courts`);
    const { slate: s1 } = await slate(session.id, w.slice(0, 4));
    const started = await api(`/matches/${s1.id}/start`, "POST", { court_id: courts[0].id });
    assert.equal(started.status, 200, "setup: lineup started by hand");
    assert.equal(
      (await snap()).slatedMatches.length,
      0,
      "manual start left the deck alone (8 still waiting)",
    );
  } finally {
    await api(`/sessions/${session.id}/end`, "PATCH");
  }

  // C. ✕ Cancel does not refill — a lineup the QM removed is not re-planned
  session = await mkSession(12, 1, "RefillC");
  try {
    const w = (await snap()).queue.map((e) => e.id);
    const { slate: s1 } = await slate(session.id, w.slice(0, 4));
    await fetch(`${BASE}/matches/${s1.id}/slate`, { method: "DELETE" }); // 204, no body
    assert.equal((await snap()).slatedMatches.length, 0, "cancel left the deck empty");
  } finally {
    await api(`/sessions/${session.id}/end`, "PATCH");
  }

  // D. Fewer than 4 waiting after a promotion → nothing to refill with
  session = await mkSession(7, 1, "RefillD");
  try {
    const w = (await snap()).queue.map((e) => e.id);
    const { courts } = await api(`/sessions/${session.id}/courts`);
    await startMatch(session.id, courts[0].id, [w[0], null, w[1], null]); // singles: 2 on court
    await slate(session.id, w.slice(2, 6)); // 4 on deck
    let st = await snap();
    await endAndGo(st, courts[0].id);
    st = await snap();
    assert.equal(st.activeMatches[0].format, "doubles", "the deck lineup was promoted");
    assert.equal(st.slatedMatches.length, 0, "3 waiting is not a lineup — nothing refilled");
    assert.equal(await waitingCount(), 3);
  } finally {
    await api(`/sessions/${session.id}/end`, "PATCH");
  }
}

// "↻ Rerun deck": every lineup is released and re-planned so none of the old
// pairings survives; the live match is untouched; bad combinations are 400s.
async function rerunTests() {
  const session = await mkSession(16, 1, "RerunP");
  const post = (body) =>
    fetch(`${BASE}/sessions/${session.id}/automatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const ids4 = (m) => [m.team1_p1, m.team1_p2, m.team2_p1, m.team2_p2].filter(Boolean);
  const num = (xs) => xs.slice().sort((a, b) => a - b);
  const pairsOf = (m) =>
    [
      [m.team1_p1, m.team1_p2],
      [m.team2_p1, m.team2_p2],
    ].map((p) => num(p).join("-"));
  try {
    await post({ plan: (await (await post({ dry_run: true })).json()).plan }); // 1 court match + 3 on deck
    let st = await snap();
    assert.equal(st.slatedMatches.length, 3, "setup: deck full");
    const liveId = st.activeMatches[0].id;
    const oldPairs = new Set(st.slatedMatches.flatMap(pairsOf));
    const stagedBefore = num(st.slatedMatches.flatMap(ids4));

    const res = await post({ rerun_deck: true });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.replaced, 3);
    assert.equal(body.slated_count, 3);
    assert.equal(body.slate_ids.length, 3);

    st = await snap();
    assert.equal(st.slatedMatches.length, 3, "deck re-planned to the cap");
    assert.equal(st.activeMatches.length, 1);
    assert.equal(st.activeMatches[0].id, liveId, "the live match is untouched");
    for (const m of st.slatedMatches) {
      for (const p of pairsOf(m)) assert.ok(!oldPairs.has(p), `old pairing ${p} must not survive a rerun`);
    }
    assert.deepEqual(
      num(st.slatedMatches.flatMap(ids4)),
      stagedBefore,
      "the same twelve players are on deck",
    );
    assert.deepEqual(
      st.slatedMatches.map((m) => m.slate_seq),
      [1, 2, 3],
      "deck renumbered from 1",
    );

    // rerun_deck is a whole-deck operation — it cannot be previewed or narrowed
    assert.equal((await post({ rerun_deck: true, dry_run: true })).status, 400);
    assert.equal((await post({ rerun_deck: true, plan: { matches: [], slate: [] } })).status, 400);
  } finally {
    await fetch(`${BASE}/sessions/${session.id}/end`, { method: "PATCH" });
  }
}

async function run() {
  // End any stray unended session first
  const active = await fetch(`${BASE}/sessions/active`).then((r) => r.json());
  if (active.session) {
    await fetch(`${BASE}/sessions/${active.session.id}/end`, { method: "PATCH" });
  }

  await planTests();
  await multiSlateTests();
  await refillTests();
  await rerunTests();

  // 1) Create a session with 3 courts, check in 14 waiting players, start session, and disable Court 3
  const session = (
    await fetch(`${BASE}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "AutomatchTest",
        scheduled_start: 1000,
        scheduled_end: 2000,
        court_count: 3,
      }),
    }).then((r) => r.json())
  ).session;

  try {
    const entries = [];
    for (let i = 0; i < 14; i++) {
      const p = (
        await fetch(`${BASE}/players`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: `AutoP${i}-${SUFFIX}`, skill_level: "intermediate" }),
        }).then((r) => r.json())
      ).player;
      const e = (
        await fetch(`${BASE}/sessions/${session.id}/checkin`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ player_id: p.id }),
        }).then((r) => r.json())
      ).entry;
      entries.push(e);
    }

    await fetch(`${BASE}/sessions/${session.id}/start`, { method: "PATCH" });

    const { courts } = await fetch(`${BASE}/sessions/${session.id}/courts`).then((r) => r.json());
    assert.equal(courts.length, 3, "Expected 3 courts created");
    const [court1, court2, court3] = courts;

    const disableRes = await fetch(`${BASE}/courts/${court3.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: 0 }),
    });
    assert.equal(disableRes.status, 200, "Expected 200 when disabling Court 3");

    // 2) Call POST /api/sessions/:id/automatch -> 200, { started: 2, slated: true }
    const autoRes1 = await fetch(`${BASE}/sessions/${session.id}/automatch`, { method: "POST" });
    assert.equal(autoRes1.status, 200, "Expected 200 on first automatch");
    const autoBody1 = await autoRes1.json();
    assert.equal(autoBody1.started, 2);
    assert.equal(autoBody1.slated, true);
    assert.equal(autoBody1.slated_count, 1);

    // 3) Verify via SSE: 2 active matches on Courts 1 & 2 (none on Court 3), 1 slated match, 2 waiting players remaining
    const sseRes = await fetch(`${BASE}/sse`);
    const reader = sseRes.body.getReader();
    const chunk = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    const dataLine = chunk.split("\n").find((l) => l.startsWith("data: "));
    const state = JSON.parse(dataLine.slice(6));

    assert.equal(state.activeMatches.length, 2, "Expected 2 active matches started");
    const activeCourtIds = state.activeMatches.map((m) => m.court_number).sort((a, b) => a - b);
    assert.deepEqual(
      activeCourtIds,
      [court1.id, court2.id].sort((a, b) => a - b),
      "Expected active matches on Courts 1 & 2 only",
    );
    assert.ok(!activeCourtIds.includes(court3.id), "Expected no active match on disabled Court 3");

    assert.equal(state.slatedMatches.length, 1, "Expected 1 slated match created");
    const slatedMatch = state.slatedMatches[0];
    const slatedSlotIds = [
      slatedMatch.team1_p1,
      slatedMatch.team1_p2,
      slatedMatch.team2_p1,
      slatedMatch.team2_p2,
    ].filter(Boolean);
    assert.equal(slatedSlotIds.length, 4, "Expected 4 staged players in slated match");

    const waitingEntries = state.queue.filter((q) => q.status === "waiting");
    const playingEntries = state.queue.filter((q) => q.status === "playing");
    assert.equal(playingEntries.length, 8, "Expected 8 playing entries");
    assert.equal(waitingEntries.length, 2, "Expected 2 waiting players remaining (14 - 8 - 4 = 2)");

    // 4) Call POST /api/sessions/:id/automatch a second time right away -> 409
    const autoRes2 = await fetch(`${BASE}/sessions/${session.id}/automatch`, { method: "POST" });
    assert.equal(
      autoRes2.status,
      409,
      "Expected 409 on second automatch when no free courts and already slated",
    );
  } finally {
    // 5) Clean up in try / finally
    await fetch(`${BASE}/sessions/${session.id}/end`, { method: "PATCH" });
  }

  console.log("automatch.test.js: all assertions passed");
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
