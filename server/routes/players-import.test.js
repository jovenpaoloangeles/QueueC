// POST /api/players/import: new names are created, existing names (any case)
// come back as `existing`, bad rows are a 400 with nothing written.
import assert from "node:assert/strict";

const BASE = process.env.QC_TEST_BASE ?? "http://localhost:3991";
const api = async (path, method = "GET", body) => {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, ...(await res.json().catch(() => ({}))) };
};

const tag = `IMP${Date.now().toString(36)}`;
const count = async () => (await api("/api/players")).players.length;

const before = await count();
for (const players of [
  undefined,
  [],
  [{ name: "" }],
  [{ name: `${tag} x`, skill_level: "wizard" }],
  [{ name: 7 }],
]) {
  assert.equal((await api("/api/players/import", "POST", { players })).status, 400, JSON.stringify(players));
}
assert.equal(await count(), before, "rejected imports write nothing");

await api("/api/players", "POST", { name: `${tag} Old`, skill_level: "beginner" });
const r = await api("/api/players/import", "POST", {
  players: [
    { name: `${tag} New`, skill_level: "advanced" },
    { name: `  ${tag} old ` },
    { name: `${tag} Plain` },
    { name: `${tag} NEW` },
  ],
});
assert.equal(r.status, 201);
assert.deepEqual(
  r.added.map((p) => [p.name, p.skill_level]),
  [
    [`${tag} New`, "expert"],
    [`${tag} Plain`, "intermediate"],
  ],
);
assert.deepEqual(
  r.existing.map((p) => [p.name, p.skill_level]),
  [[`${tag} Old`, "beginner"]],
  "existing player kept as-is",
);
assert.equal(await count(), before + 3);
console.log("players-import ok");
