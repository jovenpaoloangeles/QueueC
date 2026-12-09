import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useToast } from "@/components/Toast";
import {
  abortMatch,
  autoMatch,
  cancelSlate,
  endSession,
  setQueueOrder,
  startMatch,
  startSlateOnCourt,
} from "./api.js";
import CareerPage from "./components/CareerPage.jsx";
import CourtsRow from "./components/CourtsRow.jsx";
import EndMatchModal from "./components/EndMatchModal.jsx";
import Header from "./components/Header.jsx";
import HistoryPage from "./components/HistoryPage.jsx";
import OnDeckStrip from "./components/OnDeckStrip.jsx";
import QueueGrid from "./components/QueueGrid.jsx";
import SessionDetailPage from "./components/SessionDetailPage.jsx";
import SetupScreen from "./components/SetupScreen.jsx";
import ShortcutCheatsheet from "./components/ShortcutCheatsheet.jsx";
import StartMatchConfirmDialog from "./components/StartMatchConfirmDialog.jsx";
import StatsSidebar from "./components/StatsSidebar.jsx";
import useHashRoute from "./hooks/useHashRoute.js";
import { useSSE } from "./hooks/useSSE.js";
import { useTimers } from "./hooks/useTimers.js";
import { EMPTY_DRAFT } from "./lib/dnd.js";
import { nextFreeCourt, waitEtas } from "./lib/eta.js";
import { fmtDur, freeCourts, idleNudgeSec, lastCallMins, nudgeKind, sessionPhase } from "./lib/utils.js";

function LiveView() {
  const [sseData, setSseData] = useState({
    session: null,
    queue: [],
    activeMatches: [],
    slatedMatches: [],
    courts: [],
    stats: null,
    serverTime: null,
  });
  const [selection, setSelection] = useState([]);
  // per-court lineup drafts: { [courtId]: [team1_p1, team1_p2, team2_p1, team2_p2] }
  // drag-flow only — the click-to-select `selection` above stays untouched for that flow
  const [drafts, setDrafts] = useState({});
  // live entry ids in the OnDeckStrip slate editor's draft — folded into
  // draftedIds so a court draft can't hold the same entry mid-edit
  const [slateDraftIds, setSlateDraftIds] = useState([]);
  // live entry ids in the On Deck "Add to On Deck" builder (manual assign)
  const [builderDraftIds, setBuilderDraftIds] = useState([]);
  // bumped after a live register-new-player so QueueGrid refetches the pool
  const [playersVersion, setPlayersVersion] = useState(0);
  // session id already restored from sessionStorage (one restore per session)
  const restoredRef = useRef(null);
  // On Deck collapsible — plain local state, nothing persisted
  const [deckOpen, setDeckOpen] = useState(false);

  const { session, queue, activeMatches, slatedMatches = [], courts, stats } = sseData;
  const toast = useToast();
  // Pending start awaiting confirmation:
  //  { kind:'manual', courtId, sel, source, matches } | { kind:'promote', slateId, courtId, matches }
  const [pending, setPending] = useState(null);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [cheatsheetOpen, setCheatsheetOpen] = useState(false);
  // keyboard `e` target: {match, courtLabel} for the App-level EndMatchModal
  const [endTarget, setEndTarget] = useState(null);
  const [pendingBusy, setPendingBusy] = useState(false);
  const [smartBusy, setSmartBusy] = useState(false);

  const resolveTeam = (ids) =>
    ids.map((id) => {
      const e = queue.find((q) => q.id === id);
      return { name: e?.name ?? "?", skill_level: e?.skill_level };
    });

  // header "✨ Smart Match": one click. Each free court's lineup is poured into
  // that court's four slots for review — nothing starts until the QM presses
  // Start match on the card (one tap; drag players in or out first). The rest
  // land on On Deck, topping it up to the deck cap. A court that already holds
  // a draft is left alone. Undo clears the poured slots and the new lineups.
  async function handleSmartMatch() {
    if (!session || smartBusy) return;
    setSmartBusy(true);
    try {
      const { plan } = await autoMatch(session.id, { dry_run: true });
      if (!plan || (!plan.matches.length && !plan.slate.length)) {
        toast("Nothing to auto-match", "info");
        return;
      }
      const busy = new Set(Object.values(drafts).flat().filter(Boolean));
      const poured = {};
      for (const m of plan.matches) {
        const ids = [...m.team1, ...m.team2];
        if ((drafts[m.court_id] ?? EMPTY_DRAFT).some(Boolean) || ids.some((id) => busy.has(id))) continue;
        // singles: one player a side, in each team's first slot
        poured[m.court_id] = m.team1.length === 1 ? [m.team1[0], null, m.team2[0], null] : ids;
      }
      setDrafts((prev) => ({ ...prev, ...poured }));
      const r = plan.slate.length
        ? await autoMatch(session.id, { plan: { matches: [], slate: plan.slate }, slate_only: true })
        : { slated_count: 0, slate_ids: [] };
      const nCourts = Object.keys(poured).length;
      const what = [
        nCourts ? `${nCourts} lineup${nCourts === 1 ? "" : "s"} ready on court — check, then Start` : "",
        r.slated_count ? `${r.slated_count} added to On Deck` : "",
      ]
        .filter(Boolean)
        .join(" · ");
      if (!what) {
        toast("Nothing to auto-match", "info");
        return;
      }
      toast(what, "success", {
        duration: 10000,
        undo: () => {
          setDrafts((prev) => {
            const next = { ...prev };
            for (const [courtId, ids] of Object.entries(poured)) {
              // only clear a court whose slots are still exactly what was poured
              if ((next[courtId] ?? EMPTY_DRAFT).every((v, i) => v === ids[i])) next[courtId] = EMPTY_DRAFT;
            }
            return next;
          });
          // a lineup that already left the deck (404) has nothing left to take back
          return Promise.all(
            (r.slate_ids ?? []).map((id) =>
              cancelSlate(id).catch((err) => {
                if (err?.status !== 404) throw err;
              }),
            ),
          ).then(() => true);
        },
      });
    } catch (err) {
      toast(err?.data?.error ?? (err?.status ? err.message : "Auto-match failed"), "error");
    } finally {
      setSmartBusy(false);
    }
  }

  // On Deck "✨ Smart add" / builder "✨ Smart Match": slate-only dry run whose
  // first slate is poured into the On Deck builder for review — the builder IS
  // the review surface, so no confirm dialog and nothing is slated here.
  // Returns the 4 entry ids to fill (or null after toasting why not).
  async function handleSmartFill(locked = [], exclude = []) {
    if (!session) return null;
    try {
      const { plan } = await autoMatch(session.id, {
        dry_run: true,
        slate_only: true,
        ...(locked.length ? { locked } : {}),
        ...(exclude.length ? { excluded: exclude } : {}),
      });
      const ids = plan?.slate?.[0]
        ? [plan.slate[0].team1[0], plan.slate[0].team1[1], plan.slate[0].team2[0], plan.slate[0].team2[1]]
        : null;
      if (!ids || ids.some((id) => id == null)) {
        toast(
          locked.length
            ? "Nothing to add — no fair quartet around your picks"
            : exclude.length
              ? "Nothing to add — no other fair quartet available"
              : "Nothing to add — need 4 waiting players",
          "info",
        );
        return null;
      }
      return ids;
    } catch (err) {
      toast(err?.data?.error ?? (err?.status ? err.message : "Smart add failed"), "error");
      return null;
    }
  }

  async function confirmPending() {
    if (!pending || pendingBusy) return;
    if (pending.kind === "promote") {
      setPendingBusy(true);
      try {
        await startSlateOnCourt(pending.slateId, pending.courtId);
      } catch (err) {
        toast(err?.data?.error ?? "Could not start lineup", "error");
      } finally {
        setPendingBusy(false);
        setPending(null);
      }
      return;
    }
    const { courtId, sel, source } = pending;
    setPendingBusy(true);
    try {
      await handleStartMatch(courtId, sel, source);
    } finally {
      setPendingBusy(false);
      setPending(null);
    }
  }

  async function handleEndSession() {
    if (!session) return;
    try {
      await endSession(session.id);
      setDrafts({});
      setSelection([]);
      setSlateDraftIds([]);
      setBuilderDraftIds([]);
    } catch (err) {
      toast(err?.data?.error ?? "Could not end session", "error");
    }
  }

  const clearDraft = useCallback(
    (courtId) =>
      setDrafts((prev) => {
        if (!prev[courtId]?.some(Boolean)) return prev;
        return { ...prev, [courtId]: EMPTY_DRAFT };
      }),
    [],
  );

  const clearSlot = useCallback(
    (courtId, slotIdx) =>
      setDrafts((prev) => {
        const cur = prev[courtId];
        if (!cur || cur[slotIdx] == null) return prev;
        return { ...prev, [courtId]: cur.map((v, i) => (i === slotIdx ? null : v)) };
      }),
    [],
  );

  // A new session invalidates every draft entry id (ids come from the old session's queue)
  useEffect(() => {
    setDrafts((prev) => (Object.keys(prev).length ? {} : prev));
    setSelection([]);
    setSlateDraftIds([]);
    setBuilderDraftIds([]);
  }, []);

  // Stale-draft pruning: a draft slot can outlive its entry (started elsewhere,
  // check-in undone, slated into a match). Keep waiting/resting entries — the
  // QM may still be assembling that lineup. A court that stops being free
  // (a match started on it from On Deck or another tablet, switched off,
  // rental over) no longer shows its slots, so its whole draft is released —
  // otherwise those players are hidden from the queue with nowhere on screen.
  // Runs every SSE tick; identity-stable when nothing needs pruning so it
  // never causes a render loop.
  useEffect(() => {
    const status = new Map(queue.map((e) => [e.id, e.status]));
    const free = new Set(freeCourts(courts, activeMatches, Math.floor(Date.now() / 1000)).map((c) => c.id));
    setDrafts((prev) => {
      let changed = false;
      const next = {};
      for (const [courtId, slots] of Object.entries(prev)) {
        const shown = free.has(Number(courtId));
        const pruned = slots.map((id) => {
          if (id != null && !shown) {
            changed = true;
            return null;
          }
          const st = id != null ? status.get(id) : "waiting";
          if (st !== "waiting" && st !== "resting") {
            changed = true;
            return null;
          }
          return id;
        });
        next[courtId] = pruned;
      }
      return changed ? next : prev;
    });
  }, [queue, courts, activeMatches]);

  // Late-game restore: drafts+selection survive a refresh, per session id.
  // Load once per session id; write on every change; gone when the session ends.
  useEffect(() => {
    if (!session || restoredRef.current === session.id) return;
    restoredRef.current = session.id;
    try {
      const saved = JSON.parse(sessionStorage.getItem(`queuec.drafts.${session.id}`) ?? "null");
      if (saved) {
        setDrafts(saved.drafts ?? {});
        setSelection(saved.selection ?? []);
      }
    } catch {} // corrupted blob = no restore
  }, [session?.id, session]);
  useEffect(() => {
    if (!session || sessionPhase(session) === "ended") return;
    sessionStorage.setItem(`queuec.drafts.${session.id}`, JSON.stringify({ drafts, selection }));
  }, [session?.id, session?.ended_at, drafts, selection, session]);
  // session ended or gone (SSE sends null after an end) → nothing left to
  // restore; hadSessionRef keeps the pre-SSE "no session yet" frame from wiping
  const hadSessionRef = useRef(false);
  useEffect(() => {
    if (!session) {
      if (hadSessionRef.current) {
        for (const k of Object.keys(sessionStorage)) {
          if (k.startsWith("queuec.drafts.")) sessionStorage.removeItem(k);
        }
      }
      return;
    }
    hadSessionRef.current = true;
    if (sessionPhase(session) === "ended") {
      for (const k of Object.keys(sessionStorage)) {
        if (k.startsWith("queuec.drafts.")) sessionStorage.removeItem(k);
      }
    }
  }, [session?.id, session?.ended_at, session]);

  // Every entry id currently sitting in any court's draft OR in the OnDeck
  // strip's slate edit draft — excluded from the header waiting count so
  // drafted players don't look available.
  const draftedIds = useMemo(
    () => new Set([...Object.values(drafts).flat().filter(Boolean), ...slateDraftIds, ...builderDraftIds]),
    [drafts, slateDraftIds, builderDraftIds],
  );

  // Manual start gate: validate, then open the confirm dialog. Nothing starts
  // (and the draft/selection stays intact) until the user confirms.
  function requestStartMatch(courtNumber, sel, source = "selection") {
    if (!session) return false;
    const status = new Map(queue.map((e) => [e.id, e.status]));
    const validIds = sel.filter((id) => status.get(id) === "waiting");
    if (validIds.length !== 2 && validIds.length !== 4) {
      toast("Not enough available players", "error");
      return false;
    }
    const team1 = validIds.length === 2 ? [validIds[0]] : validIds.slice(0, 2);
    const team2 = validIds.length === 2 ? [validIds[1]] : validIds.slice(2);
    const court = courts.find((c) => c.id === courtNumber);
    setPending({
      kind: "manual",
      courtId: courtNumber,
      sel,
      source,
      matches: [
        {
          courtLabel: court?.label ?? `Court ${courtNumber}`,
          lastCall: lastCallMins(court, Math.floor(Date.now() / 1000)),
          format: validIds.length === 2 ? "singles" : "doubles",
          team1: resolveTeam(team1),
          team2: resolveTeam(team2),
        },
      ],
    });
    return true;
  }

  // sel: 2 ids → singles (each on its own team), 4 ids → doubles in slot order.
  // source: 'draft' | 'selection' — only the lineup actually used is cleared on
  // success, so a draft-based start never wipes an unrelated selection (and vice
  // versa). A failed start keeps the selection/draft so the QM can fix and retry.
  async function handleStartMatch(courtNumber, sel, source = "selection") {
    if (!session) return false;
    // Stale guard: a draft slot or selection can reference a player who already
    // started elsewhere since the last SSE tick — never double-book them.
    const status = new Map(queue.map((e) => [e.id, e.status]));
    const validIds = sel.filter((id) => status.get(id) === "waiting");
    // anything but a full 2 or 4 lineup can't start (3 is a partial doubles)
    if (validIds.length !== 2 && validIds.length !== 4) {
      toast("Not enough available players", "error");
      return false;
    }
    const mapped = validIds.length === 2 ? [validIds[0], null, validIds[1], null] : validIds;
    const [t1p1, t1p2, t2p1, t2p2] = mapped;
    try {
      const { match } = await startMatch({
        session_id: session.id,
        court_number: courtNumber,
        team1_p1: t1p1,
        team1_p2: t1p2 ?? null,
        team2_p1: t2p1,
        team2_p2: t2p2 ?? null,
      });
      if (source === "draft") clearDraft(courtNumber);
      else setSelection([]);
      const label = sseData.courts.find((c) => c.id === courtNumber)?.label ?? `Court ${courtNumber}`;
      toast(
        `Started on ${label}`,
        "success",
        match
          ? {
              undo: () =>
                abortMatch(match.id)
                  .then(() => true)
                  .catch((err) => {
                    if (err?.status !== 404 && err?.status !== 409) throw err; // Toast reports it
                    toast("Already ended — nothing to undo", "info");
                    return false; // handled its own failure — don't clobber with an error toast
                  }),
            }
          : undefined,
      );
      return true;
    } catch (err) {
      toast(err?.data?.error ?? "Could not start match", "error");
      return false;
    }
  }

  // Slot drop → per-court draft on an idle court (live courts render no lineup
  // matrix). The 4th name opens the start confirmation; pre-building a lineup
  // for the next free court lives in the On Deck builder.
  function handleDropOnSlot(courtId, slotIdx, entryId) {
    const draft = drafts[courtId] ?? EMPTY_DRAFT;
    if (draft[slotIdx] != null) return; // slot busy — clear it with ✕ first
    if (draft.includes(entryId)) return; // already drafted on this court
    if (draftedIds.has(entryId)) return; // drafted on another court
    const next = draft.map((v, i) => (i === slotIdx ? entryId : v));
    setDrafts((prev) => ({ ...prev, [courtId]: next }));
    if (next.filter(Boolean).length === 4) {
      requestStartMatch(courtId, next, "draft"); // confirm dialog; draft cleared on confirmed success
    }
  }

  // Legacy court-level drop target ([data-drop^="court-"]) → first empty slot.
  // A full court changes nothing (doubles at 4, singles via the Start Singles button).
  function handleDropOnCourt(courtId, entryId) {
    const draft = drafts[courtId] ?? EMPTY_DRAFT;
    const idx = draft.findIndex((v) => v == null);
    if (idx === -1) return;
    handleDropOnSlot(courtId, idx, entryId);
  }

  const handleReorder = useCallback(
    (newOrder) => {
      setQueueOrder(session.id, newOrder).catch((err) =>
        toast(err?.data?.error ?? "Could not reorder queue", "error"),
      ); // SSE keeps the truth
    },
    [session?.id, toast],
  );

  const [connected, setConnected] = useState(true);
  useSSE(
    useCallback((data) => setSseData(data), []),
    setConnected,
  );

  useEffect(() => {
    document.title = session?.name ? `${session.name} · QueueC` : "QueueC";
  }, [session?.name]);

  const { waitSeconds, playSeconds } = useTimers(
    sseData.serverTime,
    sseData.queue,
    sseData.activeMatches,
    sseData.session?.paused_at,
  );

  // v1.6 "when do I play?": ETA per waiting player, longest wait first.
  // Courts in use count as usable (they free up); only those still in rental.
  const nowSec = sseData.serverTime ?? Math.floor(Date.now() / 1000);
  const etas = waitEtas({
    waitingIds: (sseData.queue ?? [])
      .filter((e) => e.status === "waiting")
      .sort((a, b) => (waitSeconds.get(b.id) ?? 0) - (waitSeconds.get(a.id) ?? 0))
      .map((e) => e.id),
    slates: slatedMatches.length,
    usableCourts: freeCourts(courts, [], nowSec).length,
    freeNow: freeCourts(courts, activeMatches, nowSec).length > 0,
    nextFreeSecs: nextFreeCourt(courts, activeMatches, nowSec)?.secs,
  });

  // Idle-court nudge: how long the nudge condition has held without a break.
  // useTimers re-renders App every second, so no extra ticker; hidden while
  // paused (ruled cosmetic — a paused session is already "nudged" everywhere).
  const freeSinceRef = useRef(null);
  const nowRender = Math.floor(Date.now() / 1000);
  const nudge =
    sessionPhase(session) !== "paused"
      ? nudgeKind(
          sseData.courts,
          sseData.activeMatches,
          (sseData.slatedMatches ?? []).length,
          sseData.queue?.filter((e) => e.status === "waiting").length ?? 0,
          nowRender,
        )
      : null;
  if (nudge) {
    if (freeSinceRef.current == null) freeSinceRef.current = nowRender;
  } else {
    freeSinceRef.current = null;
  }
  const nudgeIdleSecs = freeSinceRef.current == null ? 0 : nowRender - freeSinceRef.current;
  const showNudge = nudge != null && nudgeIdleSecs >= idleNudgeSec();

  // ---- keyboard shortcuts (queue-master keys; ignored while typing) ----
  function promoteNextSlate() {
    const slate = slatedMatches[0];
    const free = freeCourts(courts, activeMatches, Math.floor(Date.now() / 1000));
    if (!slate || !free.length) {
      toast("Nothing to promote", "info");
      return;
    }
    setPending({
      kind: "promote",
      slateId: slate.id,
      courtId: free[0].id,
      matches: [
        {
          courtLabel: free[0].label ?? `Court ${free[0].id}`,
          lastCall: lastCallMins(free[0], Math.floor(Date.now() / 1000)),
          format: slate.format,
          team1: [
            { name: slate.team1_p1_name, skill_level: slate.team1_p1_skill },
            ...(slate.team1_p2_name
              ? [{ name: slate.team1_p2_name, skill_level: slate.team1_p2_skill }]
              : []),
          ],
          team2: [
            { name: slate.team2_p1_name, skill_level: slate.team2_p1_skill },
            ...(slate.team2_p2_name
              ? [{ name: slate.team2_p2_name, skill_level: slate.team2_p2_skill }]
              : []),
          ],
        },
      ],
    });
  }

  function endLongestMatch() {
    const live = [...activeMatches].sort((a, b) => (a.started_at ?? 0) - (b.started_at ?? 0))[0];
    if (!live) {
      toast("No active match to end", "info");
      return;
    }
    const nameOf = (id) => queue.find((e) => e.id === id)?.name;
    const joinTeam = (ids) => ids.filter(Boolean).map(nameOf).join(" & ");
    setEndTarget({
      match: live,
      courtLabel: courts.find((c) => c.id === live.court_number)?.label ?? `Court ${live.court_number}`,
      teamNames: {
        team1: joinTeam([live.team1_p1, live.team1_p2]),
        team2: joinTeam([live.team2_p1, live.team2_p2]),
      },
    });
  }

  // close the score form if its match ended on another device
  useEffect(() => {
    if (endTarget && !activeMatches.some((m) => m.id === endTarget.match.id)) setEndTarget(null);
  }, [endTarget, activeMatches]);

  // handler identity refreshed each render; listener registered once
  const keyHandlerRef = useRef(() => {});
  keyHandlerRef.current = (e) => {
    const t = e.target;
    if (
      t instanceof HTMLElement &&
      (["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) || t.isContentEditable)
    )
      return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (pending || cheatsheetOpen || endTarget) return; // a dialog owns the keyboard
    if (e.key === "c") {
      e.preventDefault();
      setCheckinOpen(true);
    } else if (e.key === "s") {
      e.preventDefault();
      promoteNextSlate();
    } else if (e.key === "e") {
      e.preventDefault();
      endLongestMatch();
    } else if (e.key === "?") {
      e.preventDefault();
      setCheatsheetOpen((v) => !v);
    }
  };
  useEffect(() => {
    const onKey = (e) => keyHandlerRef.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // `c` opens the panel and lands focus in the search input; the panel shows a
  // skeleton until the player pool loads, so poll until the input mounts
  useEffect(() => {
    if (!checkinOpen) return;
    const id = setInterval(() => {
      const el = document.querySelector('[data-testid="checkin-search"]');
      if (el) {
        el.focus();
        clearInterval(id);
      }
    }, 100);
    return () => clearInterval(id);
  }, [checkinOpen]);

  return (
    <div className="flex min-h-screen flex-col bg-background">
      <Header
        session={session}
        sseData={sseData}
        draftedIds={draftedIds}
        onSmartMatch={handleSmartMatch}
        onEndSession={session ? handleEndSession : undefined}
        onCheatsheet={() => setCheatsheetOpen(true)}
      />
      {showNudge && (
        <div
          data-testid="idle-nudge"
          role="status"
          className="flex items-center justify-center gap-2 bg-wash-amber px-4 py-1.5 text-xs font-semibold text-amber animate-pulse"
        >
          {nudge.kind === "staged"
            ? `Court free for ${fmtDur(nudgeIdleSecs)} — a slate is waiting on deck`
            : `Court free for ${fmtDur(nudgeIdleSecs)} — 4+ players waiting, nothing slated`}
        </div>
      )}
      {!connected && (
        <div
          data-testid="sse-reconnecting"
          role="status"
          className="bg-muted px-4 py-1 text-center text-xs text-muted-foreground"
        >
          Reconnecting…
        </div>
      )}
      {/* serverTime is null until the first SSE frame: without this gate a
          remount (e.g. ← Back from History) flashed the setup screen over a
          live session for a frame */}
      {sseData.serverTime != null && (!session || sessionPhase(session) === "draft") && (
        <SetupScreen draft={session} />
      )}
      {session && sessionPhase(session) !== "draft" && (
        <div className="flex flex-1 flex-col lg:flex-row lg:items-start">
          {/* one scrolling column: Courts → Queue → On Deck at natural height —
              the queue sits between its two drop targets (courts above,
              On Deck below) so dragging a player needs less scrolling */}
          <main className="flex min-w-0 flex-1 flex-col gap-4 p-4">
            <CourtsRow
              session={session}
              courts={courts}
              activeMatches={activeMatches}
              queue={queue}
              playSeconds={playSeconds}
              selection={selection}
              drafts={drafts}
              draftedIds={draftedIds}
              onStartMatch={requestStartMatch}
              onStartDraft={(courtId, ids) => handleStartMatch(courtId, ids, "draft")}
              onDropPlayer={handleDropOnCourt}
              onDropSlot={handleDropOnSlot}
              onClearSlot={clearSlot}
              onClearDraft={clearDraft}
              serverTime={sseData.serverTime ?? Math.floor(Date.now() / 1000)}
            />
            <QueueGrid
              session={session}
              queue={queue}
              waitSeconds={waitSeconds}
              etas={etas}
              playSeconds={playSeconds}
              selection={selection}
              draftedIds={draftedIds}
              onSelectionChange={setSelection}
              onReorder={handleReorder}
              playersVersion={playersVersion}
              onPlayersChanged={() => setPlayersVersion((v) => v + 1)}
              checkinOpen={checkinOpen}
              onCheckinOpenChange={setCheckinOpen}
              onSlated={() => setDeckOpen(true)}
            />
            <OnDeckStrip
              key={session.id}
              slatedMatches={slatedMatches}
              queue={queue}
              draftedIds={draftedIds}
              onEditDraftChange={setSlateDraftIds}
              onBuilderDraftChange={setBuilderDraftIds}
              onSmartFill={handleSmartFill}
              sessionId={session.id}
              courts={courts}
              activeMatches={activeMatches}
              open={deckOpen}
              onToggleOpen={() => setDeckOpen((o) => !o)}
            />
          </main>
          {/* fixed stats sidebar: own scroll, never scrolls with the page */}
          <aside className="shrink-0 border-t border-border bg-card lg:sticky lg:top-14 lg:h-[calc(100vh-3.5rem)] lg:w-72 lg:overflow-y-auto lg:border-l lg:border-t-0">
            <StatsSidebar stats={stats} session={session} />
          </aside>
        </div>
      )}
      {endTarget && (
        <EndMatchModal
          match={endTarget.match}
          courtLabel={endTarget.courtLabel}
          teamNames={endTarget.teamNames}
          onClose={() => setEndTarget(null)}
          pointsToWin={session?.points_to_win}
        />
      )}
      <ShortcutCheatsheet open={cheatsheetOpen} onOpenChange={setCheatsheetOpen} />
      {pending && (
        <StartMatchConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open && !pendingBusy) setPending(null);
          }}
          matches={pending.matches}
          busy={pendingBusy}
          onConfirm={confirmPending}
        />
      )}
    </div>
  );
}

// v1.3 route switch: the live view keeps every hook subscription (SSE, timers,
// shortcuts) to itself; history views render without them. LiveView is the
// pre-v1.3 App body, unchanged.
export default function App() {
  const route = useHashRoute();
  if (route.name === "history") return <HistoryPage />;
  if (route.name === "session") return <SessionDetailPage id={route.id} />;
  if (route.name === "player") return <CareerPage id={route.id} />;
  return <LiveView />;
}
