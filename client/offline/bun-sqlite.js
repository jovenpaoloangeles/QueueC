import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { idbGet } from "./idb.js";
import { makeDatabase } from "./sqlite-core.js";

const SQL = await initSqlJs({ locateFile: () => wasmUrl });
export const engine = makeDatabase(SQL, await idbGet("db"));
export class Database {
  constructor() {
    // biome-ignore lint/correctness/noConstructorReturn: singleton so db.js's `new Database(path)` shares one engine
    return engine;
  }
}
