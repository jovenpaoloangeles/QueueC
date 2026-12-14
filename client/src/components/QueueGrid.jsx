import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { drag, moveBefore } from "@/lib/dnd";
import { cn } from "@/lib/utils";
import { cancelSlate, checkinPlayer, getPlayers, removeEntry, setEntryStatus, slateMatch } from "../api.js";
import PlayerCard from "./PlayerCard.jsx";
import PlayerSearchAdd from "./PlayerSearchAdd.jsx";
import { useToast } from "./Toast.jsx";

// mockup .queue-tabs: All = everyone who can be called (waiting, then resting),
// Wait = waiting only, Rest = resting only. Players on a court are on no tab —
// the court card is where they are.
const TABS = [
  { id: "all", label: "All", testid: "queue-tab-all" },
  { id: "wait", label: "Wait", testid: "queue-tab-wait" },
  { id: "rest", label: "Rest", testid: "queue-tab-rest" },
];

export default function QueueGrid({
  etas,
  session,
  queue,
  waitSeconds,
  playSeconds,
  selection,
  draftedIds = new Set(),
  onSelectionChange,
  onReorder,
  onPlayersChanged,
  checkinOpen,
  onCheckinOpenChange,
  onSlated,
}) {
  const [allPlayers, setAllPlayers] = useState([]);
  const [playersLoading, setPlayersLoading] = useState(true);
  const [playersError, setPlayersError] = useState(false);
  // check-in panel open state lives in App (keyboard `c` needs to reach it)
  const showCheckin = checkinOpen ?? false;
  const setShowCheckin = onCheckinOpenChange ?? (() => {});
  const [order, setOrder] = useState([]);
  const [tab, setTab] = useState("all");
  const [filter, setFilter] = useState("");
  // confirm-dialog target: { kind: "remove" | "home", entry }
  const [pending, setPending] = useState(null);
  const [removing, setRemoving] = useState(false);
  const [arriving, setArriving] = useState(false);
  const toast = useToast();
  const [slating, setSlating] = useState(false);

  // tap 4 players, then one button: the lineup goes On Deck in tap order
  // (1st + 2nd vs 3rd + 4th) — no dragging across a long queue
  async function addSelectionToDeck() {
    if (slating || selection.length !== 4) return;
    setSlating(true);
    try {
      const [a, b, c, d] = selection;
      const { slate } = await slateMatch({
        session_id: session.id,
        team1_p1: a,
        team1_p2: b,
        team2_p1: c,
        team2_p2: d,
      });
      onSelectionChange([]);
      onSlated?.();
      toast("Added to On Deck", "success", {
        undo: () =>
          cancelSlate(slate.id).then(
            () => true,
            () => false,
          ),
      });
    } catch (err) {
      toast(err?.data?.error ?? "Could not add to On Deck", "error"); // selection kept to retry
    } finally {
      setSlating(false);
    }
  }

  // "Not here yet" → arrived: a fresh check-in, so their wait starts now.
  // Undo puts a single mis-tap back on the not-here list.
  async function arrive(entries) {
    if (arriving) return;
    setArriving(true);
    let done = 0;
    let last = null;
    let lastSrc = null;
    const failed = [];
    for (const e of entries) {
      try {
        last = (await checkinPlayer(session.id, e.player_id))?.entry;
        lastSrc = e;
        done++;
      } catch (err) {
        if (err?.status !== 409) failed.push(e.name); // 409 = already arrived elsewhere
      }
    }
    setArriving(false);
    if (failed.length) toast(`Could not check in ${failed.join(", ")}`, "error");
    else if (done === 1 && last) {
      const { player_id, name } = lastSrc;
      toast(`${name} arrived — wait starts now`, "success", {
        undo: () =>
          removeEntry(last.id)
            .then(() => checkinPlayer(session.id, player_id, { away: true }))
            .then(
              () => true,
              // e.g. already put on a court — say why, don't just go quiet
              (err) => {
                toast(err?.data?.error ?? "Could not undo", "error");
                return false;
              },
            ),
      });
    } else if (done > 1) toast(`${done} players arrived — wait starts now`, "success");
  }

  // check-in undo: if the entry is already gone (another client checked them
  // out), say so instead of toasting a false "Undone" — OnDeckStrip convention
  const undoRemove = (entryId) =>
    removeEntry(entryId)
      .then(() => true)
      .catch((err) => {
        if (err?.status === 404) {
          toast("Already removed — nothing to undo", "info");
          return false; // handled its own failure — don't clobber with "Undone"
        }
      });

  // the confirm target left the queue (moved or removed on another device):
  // close the dialog rather than act on a stale card
  useEffect(() => {
    if (pending && !queue.some((e) => e.id === pending.entry.id && ["waiting", "resting"].includes(e.status)))
      setPending(null);
  }, [queue, pending]);

  // a selected player who leaves the queue (removed, went home or put on a
  // court on another device) leaves the selection too, so "N selected" and
  // Add to On Deck never count a ghost. Identity-stable when nothing changes.
  useEffect(() => {
    if (queue.length === 0) return; // first paint, before SSE: keep a restored selection
    const here = new Set(
      queue.filter((e) => e.status === "waiting" || e.status === "resting").map((e) => e.id),
    );
    if (selection.some((id) => !here.has(id))) onSelectionChange((prev) => prev.filter((id) => here.has(id)));
  }, [queue, selection, onSelectionChange]);

  // order survives SSE pushes (every 1s) so an optimistic drag doesn't snap
  // back — but when the id SET changes (check-in insert, removal) the server's
  // order is the truth: alphabetical inserts land mid-list, not at the end
  useEffect(() => {
    setOrder((prev) => {
      const server = queue.map((e) => e.id);
      if (prev.length === 0) return server;
      const known = new Set(prev);
      const sameSet = server.length === prev.length && server.every((id) => known.has(id));
      return sameSet ? prev : server;
    });
  }, [queue]);

  function loadPlayers() {
    setPlayersLoading(true);
    setPlayersError(false);
    getPlayers()
      .then((d) => setAllPlayers(d.players))
      .catch(() => setPlayersError(true))
      .finally(() => setPlayersLoading(false));
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount-only — loadPlayers is redefined each render
  useEffect(() => {
    loadPlayers();
  }, []);

  function toggleSelect(entryId) {
    if (draftedIds.has(entryId)) return; // already drafted onto a court — selecting would double-book them
    if (selection.includes(entryId)) {
      onSelectionChange((prev) => prev.filter((id) => id !== entryId));
    } else if (selection.length < 4) {
      onSelectionChange([...selection, entryId]);
    }
  }

  // benching must also leave the selection, or handleStartMatch would put a
  // resting player on court
  function bench(id) {
    setEntryStatus(id, "resting")
      .then(() => onSelectionChange((prev) => prev.filter((s) => s !== id)))
      .catch((err) => toast(err?.data?.error ?? "Could not update", "error"));
  }

  // Rest/Wake toggle on a queue row: waiting → resting (also leaves the
  // selection), resting → waiting. 409s (playing/staged) surface as toasts.
  function toggleRest(entry) {
    const next = entry.status === "resting" ? "waiting" : "resting";
    setEntryStatus(entry.id, next)
      .then(() => {
        if (next === "resting") onSelectionChange((prev) => prev.filter((s) => s !== entry.id));
      })
      .catch((err) => toast(err?.data?.error ?? "Could not update", "error"));
  }

  // v1.6 gone home: off the queue (status left), kept in attendance; Undo puts
  // them back as they were, and checking them in again later revives them too
  function goneHome(entry) {
    setPending(null);
    setEntryStatus(entry.id, "left")
      .then(() => {
        onSelectionChange((prev) => prev.filter((s) => s !== entry.id));
        toast(`${entry.name} went home`, "info", {
          undo: () =>
            setEntryStatus(entry.id, entry.status).then(
              () => true,
              () => false,
            ),
        });
      })
      .catch((err) => toast(err?.data?.error ?? "Could not update", "error"));
  }

  // Remove (check-in undo): the card's Remove only arms the confirm dialog;
  // the server refuses playing entries (409) and its card never shows the button.
  function removePlayer(entry) {
    if (removing) return;
    setRemoving(true);
    removeEntry(entry.id)
      .then(() => onSelectionChange((prev) => prev.filter((s) => s !== entry.id)))
      .catch((err) => toast(err?.data?.error ?? "Could not remove player", "error"))
      .finally(() => {
        setRemoving(false);
        setPending(null);
      });
  }

  // drafted entries (court draft / on-deck builder) leave the list entirely —
  // they are not merely disabled
  const notDrafted = (e) => !draftedIds.has(e.id);
  const home = pending?.kind === "home";
  const waiting = queue.filter((e) => e.status === "waiting" && notDrafted(e));
  const resting = queue.filter((e) => e.status === "resting" && notDrafted(e));
  const fq = filter.trim().toLowerCase();
  // queue order = setup pick order, which "All here" keeps (arrival-order sessions);
  // the chips themselves read alphabetically so a name is quick to find
  const away = queue.filter((e) => e.status === "away" && (!fq || (e.name ?? "").toLowerCase().includes(fq)));
  const awayChips = [...away].sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  // click-selected OR drag-drafted players both count as "picked" for the header line
  const pickedCount = new Set([...selection, ...draftedIds]).size;

  const list = useMemo(() => {
    const idx = new Map(order.map((id, i) => [id, i]));
    const byOrder = (a, b) => (idx.get(a.id) ?? 1e9) - (idx.get(b.id) ?? 1e9);
    const base = tab === "wait" ? waiting : tab === "rest" ? resting : [...waiting, ...resting];
    const q = filter.trim().toLowerCase();
    if (tab === "all") {
      // groups stay intact (resting after waiting); each group keeps its own order
      return [waiting, resting].flatMap((g) =>
        g.filter((e) => !q || (e.name ?? "").toLowerCase().includes(q)).sort(byOrder),
      );
    }
    return base.filter((e) => !q || (e.name ?? "").toLowerCase().includes(q)).sort(byOrder);
  }, [waiting, resting, order, tab, filter]);

  function handleDropOnPlayer(dragId, targetId) {
    if (drag.current?.status === "playing") return; // playing cards don't reorder the queue
    if (drag.current?.status === "resting") {
      setEntryStatus(dragId, "waiting")
        .then(() => onSelectionChange((prev) => prev.filter((s) => s !== dragId)))
        .catch((err) => toast(err?.data?.error ?? "Could not update", "error"));
      return;
    }
    const next = moveBefore(order, dragId, targetId);
    setOrder(next);
    // full session order, every entry id exactly once, built after the local reorder
    const waitingIds = new Set(waiting.map((e) => e.id));
    const waitingInOrder = next.filter((id) => waitingIds.has(id));
    const restingIds = resting.map((e) => e.id);
    const playingIds = queue.filter((e) => e.status === "playing").map((e) => e.id);
    onReorder([...waitingInOrder, ...restingIds, ...playingIds]);
  }

  // the front of the waiting order is the next lineup (draft is-next cards)
  const nextIds = useMemo(() => {
    const idx = new Map(order.map((id, i) => [id, i]));
    return new Set(
      [...waiting]
        .sort((a, b) => (idx.get(a.id) ?? 1e9) - (idx.get(b.id) ?? 1e9))
        .slice(0, 4)
        .map((e) => e.id),
    );
  }, [waiting, order]);

  const tabCount = (id) =>
    id === "wait" ? waiting.length : id === "rest" ? resting.length : waiting.length + resting.length;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="min-w-0 text-[15px] font-bold tracking-tight text-foreground">
          Queue · <span className="font-mono tabular-nums">{waiting.length}</span> Waiting
          {pickedCount > 0 && (
            <span data-testid="selection-count" className="ml-2 text-xs font-semibold text-primary">
              {pickedCount} selected → {pickedCount === 2 ? "Singles" : pickedCount === 4 ? "Doubles" : "..."}
            </span>
          )}
        </h2>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="ghost"
            size="sm"
            data-testid="checkin-toggle"
            className="rounded-full bg-secondary px-3.5 font-medium text-foreground hover:bg-secondary/70 dark:hover:bg-secondary/70"
            onClick={() => setShowCheckin((v) => !v)}
          >
            + Check In
          </Button>
        </div>
      </div>

      {/* draft .seg: quiet pill container, active segment lifts on bg-card */}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Input
          type="search"
          aria-label="Filter queue"
          placeholder="Filter queue…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-8 w-44 rounded-full border-border bg-card text-xs"
        />
        <div className="flex items-center rounded-[9px] bg-secondary p-0.5">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              data-testid={t.testid}
              aria-pressed={tab === t.id}
              onClick={() => setTab(t.id)}
              className={cn(
                "rounded-[7px] px-3 py-1.5 text-xs transition-colors duration-150",
                tab === t.id
                  ? "bg-card font-semibold text-foreground shadow-sm"
                  : "font-medium text-muted-foreground hover:text-foreground",
              )}
            >
              {t.label}{" "}
              <span
                className={cn(
                  "font-mono tabular-nums",
                  tab === t.id ? "text-foreground/70" : "text-muted-foreground",
                )}
              >
                ({tabCount(t.id)})
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* search-driven check-in: nothing listed until the user types — the old
          full pool dump is gone. Stays open for multi-add; PlayerSearchAdd
          clears the query after each check-in / register. Rendered as a quiet
          card so it never outshines the white queue cards. */}
      {showCheckin && (
        <div
          data-testid="checkin-panel"
          className="flex flex-col gap-2 rounded-lg border border-border bg-secondary/50 p-3"
        >
          {playersLoading ? (
            <div className="flex gap-2">
              <Skeleton className="h-8 w-full" />
            </div>
          ) : playersError ? (
            // pool failed to load — register-new-player still works via
            // PlayerSearchAdd, but the failure must be visible with a way out
            <div className="flex flex-col gap-2" data-testid="checkin-error">
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Couldn&apos;t load players.</span>
                <Button variant="outline" size="xs" className="rounded-full" onClick={loadPlayers}>
                  Retry
                </Button>
              </div>
              <PlayerSearchAdd
                session={session}
                queue={queue}
                players={[]}
                onPlayersChanged={onPlayersChanged}
                onCheckedIn={(p, entryId) =>
                  toast(
                    `Checked in: ${p.name}`,
                    "success",
                    entryId != null ? { undo: () => undoRemove(entryId) } : undefined,
                  )
                }
                inputTestid="checkin-search"
                requireConfirm
                placeholder="Search or add player…"
                maxMatches={8}
              />
            </div>
          ) : (
            <PlayerSearchAdd
              session={session}
              queue={queue}
              players={allPlayers}
              onPlayersChanged={onPlayersChanged}
              multi
              onCheckedIn={(p, entryId) =>
                toast(
                  `Checked in: ${p?.name}`,
                  "success",
                  entryId != null ? { undo: () => undoRemove(entryId) } : undefined,
                )
              }
              inputTestid="checkin-search"
              requireConfirm
              placeholder="Search or add player…"
              hint="Type to search registered players"
              maxMatches={8}
            />
          )}
        </div>
      )}

      {/* picked in setup but not at the venue yet — tap a name when they walk in */}
      {away.length > 0 && (
        <div
          data-testid="away-strip"
          className="flex flex-wrap items-center gap-1.5 rounded-lg border border-dashed border-border px-3 py-2"
        >
          <span className="mr-1 text-xs font-semibold text-muted-foreground">
            Not here yet · <span className="font-mono tabular-nums">{away.length}</span>
            <span className="font-normal"> — tap when they arrive</span>
          </span>
          {awayChips.map((e) => (
            <button
              key={e.id}
              type="button"
              data-testid="away-chip"
              disabled={arriving}
              onClick={() => arrive([e])}
              className="rounded-full border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-wash-green disabled:opacity-50"
            >
              {e.name}
            </button>
          ))}
          {away.length > 1 && (
            <Button
              variant="ghost"
              size="xs"
              data-testid="away-all"
              disabled={arriving}
              className="ml-auto rounded-full text-primary"
              onClick={() => arrive(away)}
            >
              All here
            </Button>
          )}
        </div>
      )}

      {/* auto-fill at ≥252px like the draft .queue-grid; 2 cols below md */}
      <div
        data-queue-list
        // dropping a resting chip on empty list space wakes it (rows handle their own drops)
        onDragOver={(e) => {
          if (drag.current?.status === "resting") e.preventDefault();
        }}
        onDrop={(e) => {
          if (e.defaultPrevented || drag.current?.status !== "resting") return;
          e.preventDefault();
          handleDropOnPlayer(drag.current.entryId, null);
        }}
        className="grid auto-rows-min grid-cols-2 gap-2.5 md:grid-cols-[repeat(auto-fill,minmax(252px,1fr))]"
      >
        {list.map((entry) => (
          <PlayerCard
            key={entry.id}
            entry={entry}
            waitSecs={waitSeconds.get(entry.id) ?? 0}
            etaSecs={etas?.get(entry.id)}
            playSecs={playSeconds?.get(entry.id) ?? 0}
            isNext={nextIds.has(entry.id)}
            selectionIndex={selection.indexOf(entry.id)}
            onClick={(e) => {
              if (entry.status !== "waiting") return; // resting rows are not selectable
              if (e.shiftKey) {
                if (!draftedIds.has(entry.id)) bench(entry.id);
              } else {
                toggleSelect(entry.id);
              }
            }}
            onDropOn={handleDropOnPlayer}
            onToggleRest={toggleRest}
            onRemove={(entry) => setPending({ kind: "remove", entry })}
            onGoneHome={(entry) => setPending({ kind: "home", entry })}
          />
        ))}
      </div>

      {selection.length > 0 && (
        /* pinned to the bottom of the screen while picking, wherever the queue is scrolled */
        <div
          data-testid="selection-bar"
          className="sticky bottom-3 z-10 flex flex-wrap items-center gap-2 self-center rounded-full border border-border bg-card/95 px-3 py-1.5 shadow-lift backdrop-blur"
        >
          <span className="px-1 text-xs font-semibold text-foreground">
            {selection.length} selected
            {selection.length !== 4 && (
              <span className="font-normal text-muted-foreground"> · pick 4 for On Deck</span>
            )}
          </span>
          <Button
            size="sm"
            className="rounded-full"
            data-testid="selection-to-deck"
            disabled={selection.length !== 4 || slating}
            onClick={addSelectionToDeck}
          >
            Add to On Deck
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full"
            data-testid="selection-clear"
            onClick={() => onSelectionChange([])}
          >
            Clear
          </Button>
        </div>
      )}
      {/* Remove / Went home confirm gate: the card buttons only arm this dialog.
          Esc/backdrop = keep. One dialog grid-wide; it closes itself if the
          card leaves the queue (moved or removed on another device). */}
      <Dialog
        open={pending != null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <DialogContent
          className="sm:max-w-xs"
          data-testid={home ? "gone-home-dialog" : "remove-player-dialog"}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {!home && <span aria-hidden="true">✕</span>}
              {home ? `${pending?.entry.name} went home?` : `Remove ${pending?.entry.name}?`}
            </DialogTitle>
            <DialogDescription>
              {home
                ? "They leave the queue but keep their games and stats. Check them in again if they come back."
                : "They leave the queue and are checked out of this session."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid={home ? "gone-home-abort" : "remove-player-abort"}
              onClick={() => setPending(null)}
            >
              Keep
            </Button>
            <Button
              type="button"
              variant={home ? "default" : "destructive"}
              size="sm"
              data-testid={home ? "gone-home-confirm" : "remove-player-confirm"}
              disabled={removing}
              onClick={() => (home ? goneHome(pending.entry) : removePlayer(pending.entry))}
            >
              {home ? "Went home" : "Remove player"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
