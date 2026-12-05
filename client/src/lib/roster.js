// Parse a roster file (JSON or plain text) into [{ name, skill_level? }].
// JSON: an array of names or { name, skill_level | skill | level } objects,
// or { players: [...] }. Text/CSV: one player per line, optionally
// "Name, skill" or "Name<TAB>skill"; blank lines, "#" comments and a
// "name,…" header are skipped; list numbering/bullets ("1. ", "- ") is dropped. A trailing part that isn't a known skill stays
// part of the name ("Dela Paz, Elcid"). Unknown skills are dropped and listed
// in `unknownSkill` so the preview can say so; the server then defaults them.
import { SKILL_TIERS } from "./utils.js";

const key = (s) =>
  String(s)
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
const fold = (s) => String(s).trim().toLowerCase();

export function toSkill(raw) {
  if (raw == null || raw === "") return undefined;
  const k = key(raw);
  if (k === "advanced") return "expert";
  return SKILL_TIERS.includes(k) ? k : null; // null = given but unknown
}

function fromText(text) {
  const rows = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    const t = line.trim().replace(/^(\d+[.)]|[-*•])\s+/, ""); // "1. Ana", "- Ana"
    if (!t || t.startsWith("#")) continue;
    if (i === 0 && /^name\s*([,\t]|$)/i.test(t)) continue;
    const cut = Math.max(t.lastIndexOf(","), t.lastIndexOf("\t"));
    const tail = cut > 0 ? t.slice(cut + 1).trim() : "";
    if (tail && toSkill(tail) !== null) rows.push({ name: t.slice(0, cut), skill: tail });
    else if (tail === "" && cut > 0) rows.push({ name: t.slice(0, cut) });
    else rows.push({ name: t });
  }
  return rows;
}

function fromJson(data) {
  const list = Array.isArray(data) ? data : data?.players;
  if (!Array.isArray(list)) throw new Error("JSON must be a list of players");
  return list.map((r) =>
    typeof r === "string" ? { name: r } : { name: r?.name, skill: r?.skill_level ?? r?.skill ?? r?.level },
  );
}

/** → { players: [{ name, skill_level? }], unknownSkill: [names], skipped: n } */
export function parseRoster(text) {
  const t = String(text ?? "").trim();
  const raw = t.startsWith("[") || t.startsWith("{") ? fromJson(JSON.parse(t)) : fromText(t);
  const seen = new Set();
  const players = [];
  const unknownSkill = [];
  let skipped = 0;
  for (const r of raw) {
    const name =
      typeof r.name === "string"
        ? r.name
            .trim()
            .replace(/^"(.*)"$/, "$1")
            .trim()
        : "";
    if (!name || seen.has(fold(name))) {
      skipped++;
      continue;
    }
    seen.add(fold(name));
    const skill = toSkill(r.skill);
    if (skill === null) unknownSkill.push(name);
    players.push(skill ? { name, skill_level: skill } : { name });
  }
  return { players, unknownSkill, skipped };
}
