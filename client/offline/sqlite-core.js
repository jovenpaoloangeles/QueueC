// bun:sqlite-compatible wrapper over a sql.js database (only the API server/ uses).
const norm = (p) => p.map((v) => (v === true ? 1 : v === false ? 0 : v === undefined ? null : v));

export function makeDatabase(SQL, bytes) {
  let inner;
  let depth = 0;
  const open = (b) => {
    inner = new SQL.Database(b ?? undefined);
    inner.run("PRAGMA foreign_keys = ON");
  };
  open(bytes);

  // Lazy: export()/replace() invalidate the sql.js handle, so never hold statements.
  const withStmt = (sql, params, fn) => {
    const st = inner.prepare(sql);
    try {
      const p = norm(params);
      if (p.length) st.bind(p);
      return fn(st);
    } finally {
      st.free();
    }
  };

  return {
    prepare(sql) {
      return {
        get: (...p) => withStmt(sql, p, (st) => (st.step() ? st.getAsObject() : null)),
        all: (...p) =>
          withStmt(sql, p, (st) => {
            const rows = [];
            while (st.step()) rows.push(st.getAsObject());
            return rows;
          }),
        run: (...p) =>
          withStmt(sql, p, (st) => {
            st.step();
            const changes = inner.getRowsModified();
            const r = inner.exec("SELECT last_insert_rowid()");
            return { changes, lastInsertRowid: r[0].values[0][0] };
          }),
      };
    },
    exec(sql) {
      inner.exec(sql);
    },
    transaction(fn) {
      return (...args) => {
        const sp = `sp${depth++}`;
        inner.exec(`SAVEPOINT ${sp}`);
        try {
          const out = fn(...args);
          inner.exec(`RELEASE ${sp}`);
          return out;
        } catch (e) {
          inner.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
          throw e;
        } finally {
          depth--;
        }
      };
    },
    export() {
      const out = inner.export();
      inner.run("PRAGMA foreign_keys = ON"); // sql.js resets pragmas on export
      return out;
    },
    replace(bytes) {
      // validate in a temp handle first so a bad file leaves the current data untouched
      let probe;
      try {
        probe = new SQL.Database(bytes);
        const t = probe.exec("SELECT name FROM sqlite_master WHERE type='table'");
        const names = (t[0]?.values ?? []).map((r) => r[0]);
        if (!names.includes("players") || !names.includes("sessions")) throw new Error("missing tables");
      } catch {
        throw new Error("Not a QueueC backup");
      } finally {
        probe?.close();
      }
      inner.close();
      depth = 0;
      open(bytes);
    },
  };
}
