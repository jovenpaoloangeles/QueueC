import assert from "node:assert/strict";
import { parseRoster } from "./roster.js";

// plain text, skills by comma or tab, header, comments, dupes, comma-in-name
let r = parseRoster(
  "name,skill\nAna Cruz, Beginner\nBen\tupper intermediate\n# note\n\nDela Paz, Elcid\nana cruz\nCara, wizard\nDan, advanced\n",
);
assert.deepEqual(r.players, [
  { name: "Ana Cruz", skill_level: "beginner" },
  { name: "Ben", skill_level: "upper_intermediate" },
  { name: "Dela Paz, Elcid" },
  { name: "Cara, wizard" },
  { name: "Dan", skill_level: "expert" },
]);
assert.equal(r.skipped, 1);

// JSON: strings, objects with any skill key, { players } wrapper, unknown skill
r = parseRoster(
  '[ "Eve", {"name":"Finn","skill_level":"newbie"}, {"name":"Gus","level":"Pro"}, {"name":""} ]',
);
assert.deepEqual(r.players, [{ name: "Eve" }, { name: "Finn", skill_level: "newbie" }, { name: "Gus" }]);
assert.deepEqual(r.unknownSkill, ["Gus"]);
assert.equal(r.skipped, 1);
assert.deepEqual(parseRoster('{"players":[{"name":"Hal","skill":"Lower-Intermediate"}]}').players, [
  { name: "Hal", skill_level: "lower_intermediate" },
]);

// CSV quoting and CRLF
assert.deepEqual(parseRoster('"Ivy"\r\nJo,expert\r\n').players, [
  { name: "Ivy" },
  { name: "Jo", skill_level: "expert" },
]);
assert.deepEqual(parseRoster("1. Joven\n2) Ruel Cadubla, expert\n- Cess (Bien's +1)\n10. Lars").players, [
  { name: "Joven" },
  { name: "Ruel Cadubla", skill_level: "expert" },
  { name: "Cess (Bien's +1)" },
  { name: "Lars" },
]);
assert.throws(() => parseRoster('{"nope":1}'));
console.log("roster.test ok");
