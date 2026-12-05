import { useRef, useState } from "react";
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
import { parseRoster } from "@/lib/roster";
import { cn, TIER_CLASS, titleCaseSkill } from "@/lib/utils";
import { importPlayers } from "../api.js";

const fold = (s) => s.trim().toLowerCase();

// "Import…" on the setup screen: pick a .txt/.csv/.json roster, preview it,
// then register the new names and select everyone in the file.
export default function ImportPlayers({ players, onImported }) {
  const toast = useToast();
  const input = useRef(null);
  const [roster, setRoster] = useState(null);
  const [busy, setBusy] = useState(false);

  const read = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const r = parseRoster(await file.text());
      if (!r.players.length) return toast("No player names found in that file", "error");
      setRoster(r);
    } catch {
      toast("Couldn't read that file — use one name per line, or a JSON list", "error");
    }
  };

  const known = new Set(players.map((p) => fold(p.name)));
  const rows = roster?.players ?? [];
  const fresh = rows.filter((r) => !known.has(fold(r.name))).length;

  const confirm = async () => {
    setBusy(true);
    try {
      const { added, existing } = await importPlayers(rows);
      await onImported([...added, ...existing].map((p) => p.id));
      toast(`Imported ${added.length} new · selected ${added.length + existing.length}`);
      setRoster(null);
    } catch (err) {
      toast(err.data?.error ?? "Import failed", "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="xs"
        className="mr-auto rounded-full"
        data-testid="import-players"
        onClick={() => input.current?.click()}
      >
        Import…
      </Button>
      <input
        ref={input}
        type="file"
        hidden
        accept=".txt,.csv,.json,text/plain,text/csv,application/json"
        data-testid="import-players-input"
        onChange={read}
      />
      <Dialog open={!!roster} onOpenChange={(o) => !o && setRoster(null)}>
        <DialogContent className="sm:max-w-md shadow-lift" data-testid="import-dialog">
          <DialogHeader>
            <DialogTitle>Import {rows.length} players?</DialogTitle>
            <DialogDescription data-testid="import-summary">
              {fresh} new · {rows.length - fresh} already registered. Everyone in the file will be selected.
            </DialogDescription>
          </DialogHeader>
          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto text-xs" data-testid="import-rows">
            {rows.map((r) => (
              <li key={r.name} className="flex items-center gap-1.5 rounded-md bg-secondary px-2.5 py-1">
                <span className="font-medium">{r.name}</span>
                {known.has(fold(r.name)) ? (
                  <span className="text-muted-foreground">already registered</span>
                ) : (
                  <span className={cn("tier", TIER_CLASS[r.skill_level ?? "intermediate"])}>
                    {titleCaseSkill(r.skill_level ?? "intermediate")}
                  </span>
                )}
              </li>
            ))}
          </ul>
          {(roster?.unknownSkill.length > 0 || roster?.skipped > 0) && (
            <p className="text-2xs text-muted-foreground" data-testid="import-notes">
              {roster.unknownSkill.length > 0 &&
                `Unknown skill for ${roster.unknownSkill.join(", ")} — set to Intermediate. `}
              {roster.skipped > 0 && `${roster.skipped} blank or repeated line(s) skipped.`}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" className="rounded-full" onClick={() => setRoster(null)}>
              Cancel
            </Button>
            <Button
              size="sm"
              className="rounded-full"
              autoFocus
              data-testid="import-confirm"
              disabled={busy}
              onClick={confirm}
            >
              {busy ? "Importing…" : `Import & select ${rows.length}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
