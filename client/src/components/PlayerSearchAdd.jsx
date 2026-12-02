import { useState } from "react";
import { useToast } from "@/components/Toast";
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
import { cn, SKILL_TIERS, TIER_CLASS, titleCaseSkill } from "@/lib/utils";
import { checkinPlayer, createPlayer, removeEntry } from "../api.js";

export function SkillChip({ level }) {
  return (
    <span className={cn("tier", TIER_CLASS[level] ?? TIER_CLASS.intermediate)}>{titleCaseSkill(level)}</span>
  );
}

// Unified Search-and-Add Combobox: 1-click check-in for pool matches,
// register-and-check-in for brand-new names. Shared by SetupScreen and the
// live check-in popover in QueueGrid.
// Pre-session mode (no `session`): nothing is checked in yet — picking a match or
// registering a new player calls `onPick(player)` so the setup screen can mark
// the player selected; `selectedIds` plays the role of the queue for duplicates.
// `inputTestid`/`placeholder`/`hint`/`maxMatches` only decorate the embedding
// surface (live popover) — setup keeps its defaults.
// `requireConfirm` (live check-in): gate the add behind an "Add <name> to the
// pool?" dialog — register-new confirms before the create+checkin pair fires.
export default function PlayerSearchAdd({
  session,
  queue = [],
  players,
  onPlayersChanged,
  onCheckedIn,
  selectedIds = [],
  onPick,
  inputTestid,
  placeholder,
  hint,
  maxMatches = Infinity,
  requireConfirm = false,
  multi = false,
}) {
  const [searchQuery, setSearchQuery] = useState("");
  const [newPlayerSkill, setNewPlayerSkill] = useState("intermediate");
  const [registering, setRegistering] = useState(false);
  // multi mode: chips toggle into a pending batch; the "Check in (n)" button
  // routes the batch through the same confirm dialog as single adds
  const [picked, setPicked] = useState(new Set());
  // pending confirm: { playerId } for an existing registrant, { name, skill }
  // for register-new (player not created until confirmed), or
  // { batch: [{ playerId, name }, ...] } for a multi-select check-in
  const [pending, setPending] = useState(null);
  const toast = useToast();

  // Normalized search & duplicate checks
  const pre = !session;
  // not-here-yet players are still checkable — checking them in is their arrival
  const here = queue.filter((e) => e.status !== "away");
  const inQueue = new Set(pre ? selectedIds : here.map((e) => e.player_id));
  const pool = players.filter((p) => !inQueue.has(p.id));
  const normQuery = searchQuery.trim().toLowerCase();
  const activeDuplicate = normQuery
    ? pre
      ? players.find((p) => inQueue.has(p.id) && p.name.trim().toLowerCase() === normQuery)
      : here.find((e) => e.name.trim().toLowerCase() === normQuery)
    : null;
  const exactPoolMatch = normQuery ? pool.find((p) => p.name.trim().toLowerCase() === normQuery) : null;
  // count from the full pool, render only the first maxMatches — the label
  // must not lie when matches exceed the cap
  const matchingAll = normQuery ? pool.filter((p) => p.name.toLowerCase().includes(normQuery)) : [];
  const matchingPool = matchingAll.slice(0, maxMatches);

  async function handleQuickCheckIn(playerId) {
    if (multi && !pre) {
      setPicked((prev) => {
        const next = new Set(prev);
        if (next.has(playerId)) next.delete(playerId);
        else next.add(playerId);
        return next;
      });
      return;
    }
    if (pre) {
      const found = players.find((p) => p.id === playerId);
      setSearchQuery("");
      if (found) onPick?.(found);
      return;
    }
    if (requireConfirm) {
      const found = players.find((p) => p.id === playerId);
      if (found) setPending({ playerId, name: found.name });
      return;
    }
    doCheckIn(playerId);
  }

  async function doCheckIn(playerId, created = null) {
    let entryId;
    try {
      ({ entryId } = { entryId: (await checkinPlayer(session.id, playerId))?.entry?.id });
    } catch (err) {
      toast(err?.data?.error ?? "Could not check in", "error");
      return;
    }
    setSearchQuery("");
    // a just-registered player isn't in the (stale) pool yet — pass them through
    onCheckedIn?.(players.find((p) => p.id === playerId) ?? created, entryId);
  }

  // multi mode batch: the "Check in (n)" button routes through the confirm
  // dialog like every other live check-in; execution is sequential (409
  // duplicates skipped), one toast for the whole batch with an undo that
  // removes every entry created here.
  async function doBulkCheckIn() {
    if (!picked.size) return;
    if (requireConfirm) {
      const names = [...picked].map((playerId) => ({
        playerId,
        name: players.find((p) => p.id === playerId)?.name,
      }));
      // a single pick behaves exactly like the one-click confirm gate
      setPending(
        names.length === 1 ? { playerId: names[0].playerId, name: names[0].name } : { batch: names },
      );
      return;
    }
    setRegistering(true);
    const entryIds = [];
    let failed = 0;
    try {
      for (const playerId of picked) {
        try {
          const { entry } = await checkinPlayer(session.id, playerId);
          entryIds.push(entry.id);
        } catch {
          failed++;
        }
      }
      setPicked(new Set());
      setSearchQuery("");
      toast(
        failed
          ? `Checked in ${entryIds.length} players — ${failed} skipped (already active)`
          : `Checked in ${entryIds.length} players`,
        entryIds.length ? "success" : "info",
        entryIds.length
          ? {
              undo: () =>
                Promise.allSettled(entryIds.map((id) => removeEntry(id))).then((results) =>
                  results.every((res) => res.status === "fulfilled" || res.reason?.status === 404),
                ),
            }
          : undefined,
      );
    } finally {
      setRegistering(false);
    }
  }

  // The confirm gate's Add: create first for register-new, then check in.
  async function confirmPending() {
    if (!pending) return;
    setRegistering(true);
    try {
      if (pending.batch) {
        const entryIds = [];
        let failed = 0;
        for (const { playerId } of pending.batch) {
          try {
            const { entry } = await checkinPlayer(session.id, playerId);
            entryIds.push(entry.id);
          } catch {
            failed++;
          }
        }
        setPicked(new Set());
        setSearchQuery("");
        toast(
          failed
            ? `Checked in ${entryIds.length} players — ${failed} skipped (already active)`
            : `Checked in ${entryIds.length} players`,
          entryIds.length ? "success" : "info",
          entryIds.length
            ? {
                undo: () =>
                  Promise.allSettled(entryIds.map((id) => removeEntry(id))).then((results) =>
                    results.every((res) => res.status === "fulfilled" || res.reason?.status === 404),
                  ),
              }
            : undefined,
        );
        return;
      }
      let playerId = pending.playerId;
      let created = null;
      if (!playerId) {
        const { player } = await createPlayer({ name: pending.name, skill_level: pending.skill });
        playerId = player.id;
        created = player;
        onPlayersChanged?.();
      }
      await doCheckIn(playerId, created);
      onPlayersChanged?.();
    } catch (err) {
      toast(err?.data?.error ?? "Could not register player", "error");
      // refresh pool
      onPlayersChanged?.();
    } finally {
      setRegistering(false);
      setPending(null);
    }
  }

  async function handleRegisterAndCheckIn(e) {
    e.preventDefault();
    const trimmed = searchQuery.trim();
    if (!trimmed || activeDuplicate || exactPoolMatch) return;
    if (!pre && requireConfirm) {
      setPending({ name: trimmed, skill: newPlayerSkill });
      return;
    }
    setRegistering(true);
    let entryId;
    try {
      const { player } = await createPlayer({ name: trimmed, skill_level: newPlayerSkill });
      if (pre) onPick?.(player);
      else {
        const { entry } = await checkinPlayer(session.id, player.id);
        entryId = entry?.id;
      }
      setSearchQuery("");
      onPlayersChanged?.();
      if (!pre) onCheckedIn?.(player, entryId);
    } catch (err) {
      toast(err?.data?.error ?? "Could not register player", "error");
      // refresh pool
      onPlayersChanged?.();
    } finally {
      setRegistering(false);
    }
  }

  return (
    <div className="flex flex-col gap-2" data-testid="search-add-combobox">
      <Input
        type="text"
        data-testid={inputTestid}
        placeholder={
          placeholder ??
          (pre
            ? "Search player to select, or type a new name to register..."
            : "Search player to check in, or type a new name to register...")
        }
        aria-label="Search or add player"
        className="rounded-full bg-card"
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
      />
      {!normQuery && hint && (
        <div className="text-2xs text-muted-foreground" data-testid="checkin-hint">
          {hint}
        </div>
      )}
      {normQuery && (
        <div className="flex flex-col gap-2 rounded-md border border-border bg-background/60 p-2 text-xs">
          {activeDuplicate && (
            <div
              className="flex items-center justify-between text-destructive"
              data-testid="duplicate-session-error"
            >
              <span>
                Player &ldquo;{activeDuplicate.name}&rdquo; is already{" "}
                {pre ? "selected" : "active in this session"}.
              </span>
              <Button size="xs" className="rounded-full" disabled>
                Add Player
              </Button>
            </div>
          )}

          {matchingPool.length > 0 && (
            <div className="flex flex-col gap-1" data-testid="combobox-matches">
              <span className="text-2xs uppercase tracking-wider text-muted-foreground">
                {pre ? "1-Click Select" : "1-Click Check-In"} ({matchingAll.length})
              </span>
              <div className="flex flex-wrap gap-1.5">
                {matchingPool.map((p) => {
                  const isExact = exactPoolMatch?.id === p.id;
                  const isPicked = picked.has(p.id);
                  return (
                    <Button
                      key={p.id}
                      variant={isPicked || isExact ? "default" : "outline"}
                      size="xs"
                      className="rounded-full"
                      aria-pressed={isPicked}
                      onClick={() => handleQuickCheckIn(p.id)}
                    >
                      {p.name}
                      <SkillChip level={p.skill_level} />
                    </Button>
                  );
                })}
              </div>
              {multi && picked.size > 0 && (
                <div className="border-t border-border/60 pt-2">
                  <Button
                    size="xs"
                    className="rounded-full"
                    disabled={registering}
                    data-testid="bulk-checkin-btn"
                    onClick={doBulkCheckIn}
                  >
                    {registering ? "..." : `Check in (${picked.size})`}
                  </Button>
                </div>
              )}
            </div>
          )}

          {!activeDuplicate && !exactPoolMatch && (
            <form
              onSubmit={handleRegisterAndCheckIn}
              className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2"
              data-testid="register-new-player-prompt"
            >
              <span className="text-foreground">
                Register <strong>&ldquo;{searchQuery.trim()}&rdquo;</strong> as New Player:
              </span>
              <select
                aria-label="New player skill level"
                className="rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground skill-info"
                value={newPlayerSkill}
                onChange={(e) => setNewPlayerSkill(e.target.value)}
              >
                {SKILL_TIERS.map((s) => (
                  <option key={s} value={s}>
                    {titleCaseSkill(s)}
                  </option>
                ))}
              </select>
              <Button type="submit" size="xs" className="rounded-full" disabled={registering}>
                {registering ? "..." : "Add Player"}
              </Button>
            </form>
          )}
        </div>
      )}

      {/* confirm gate (requireConfirm, live check-in only) */}
      <Dialog
        open={!!pending}
        onOpenChange={(v) => {
          if (!v) setPending(null);
        }}
      >
        <DialogContent className="sm:max-w-xs" data-testid="checkin-confirm-dialog">
          <DialogHeader>
            <DialogTitle>
              {pending?.batch?.length > 1
                ? `Add ${pending.batch.length} players to the pool?`
                : `Add ${pending?.batch?.[0]?.name ?? pending?.name} to the pool?`}
            </DialogTitle>
            <DialogDescription>
              {pending?.batch?.length > 1
                ? pending.batch.map((b) => b.name).join(", ")
                : "They will join the session queue as waiting."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="rounded-full"
              data-testid="checkin-confirm-cancel"
              onClick={() => {
                // cancel deselects any pending batch picks so a retry restarts clean
                setPicked(new Set());
                setPending(null);
              }}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              className="rounded-full"
              autoFocus
              disabled={registering}
              data-testid="checkin-confirm-add"
              onClick={confirmPending}
            >
              Add
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
