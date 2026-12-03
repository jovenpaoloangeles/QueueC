import assert from "node:assert/strict";
import initSqlJs from "sql.js";
import { makeDatabase } from "./sqlite-core.js";

const SQL = await initSqlJs();
const db = makeDatabase(SQL);

db.exec(
  "CREATE TABLE p (id INTEGER PRIMARY KEY, n TEXT, f INTEGER); CREATE TABLE c (id INTEGER PRIMARY KEY, p_id INTEGER REFERENCES p(id));",
);
const r1 = db.prepare("INSERT INTO p (n) VALUES (?)").run("a");
assert.deepEqual(r1, { changes: 1, lastInsertRowid: 1 });
assert.equal(db.prepare("INSERT INTO p (n) VALUES (?)").run("b").lastInsertRowid, 2);
assert.equal(db.prepare("SELECT * FROM p WHERE id = ?").get(99), null);
assert.deepEqual(db.prepare("SELECT n FROM p ORDER BY id").all(), [{ n: "a" }, { n: "b" }]);

db.prepare("INSERT INTO p (n, f) VALUES (?, ?)").run(undefined, true);
db.prepare("INSERT INTO p (n, f) VALUES (?, ?)").run("z", false);
assert.deepEqual(db.prepare("SELECT n, f FROM p WHERE id = 3").get(), { n: null, f: 1 });
assert.equal(db.prepare("SELECT f FROM p WHERE id = 4").get().f, 0);

const count = () => db.prepare("SELECT COUNT(*) AS c FROM p").get().c;
const base = count();
assert.throws(
  db.transaction(() => {
    db.prepare("INSERT INTO p (n) VALUES ('x')").run();
    throw new Error("boom");
  }),
  /boom/,
);
assert.equal(count(), base);

db.transaction(() => {
  db.prepare("INSERT INTO p (n) VALUES ('outer')").run();
  try {
    db.transaction(() => {
      db.prepare("INSERT INTO p (n) VALUES ('inner')").run();
      throw new Error("inner");
    })();
  } catch {}
})();
assert.equal(count(), base + 1);
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM p WHERE n = 'inner'").get().c, 0);
assert.equal(db.transaction(() => 42)(), 42);

assert.throws(() => db.prepare("INSERT INTO c (p_id) VALUES (999)").run());
const bytes = db.export();
assert.throws(() => db.prepare("INSERT INTO c (p_id) VALUES (999)").run());

const db2 = makeDatabase(SQL, bytes);
assert.deepEqual(db2.prepare("SELECT n FROM p WHERE id <= 2 ORDER BY id").all(), [{ n: "a" }, { n: "b" }]);
assert.equal(db2.prepare("SELECT COUNT(*) AS c FROM p").get().c, count());

// a bad restore file is rejected and leaves the current data readable
const dbR = makeDatabase(SQL, bytes);
dbR.exec(
  "CREATE TABLE players (id INTEGER); CREATE TABLE sessions (id INTEGER); INSERT INTO players VALUES (7);",
);
assert.throws(() => dbR.replace(new Uint8Array([1, 2, 3])), /Not a QueueC backup/);
assert.equal(dbR.prepare("SELECT id FROM players").get().id, 7);
dbR.replace(dbR.export()); // a valid backup is accepted
assert.equal(dbR.prepare("SELECT id FROM players").get().id, 7);

console.log("bun-sqlite.test.js: all assertions passed");
