# Plan 015: A second, offline build of QueueC that runs entirely in the browser on one iPad

> **Executor instructions**: Follow this plan step by step. Run every
> verification command and confirm the expected result before moving to the
> next step. If anything in the "STOP conditions" section occurs, stop and
> report — do not improvise. When done, update the status row for this plan
> in `plans/README.md` — unless a reviewer dispatched you and told you they
> maintain the index.
>
> **Base**: branch `advisor/014-ponytail-cleanup` (commit `c10dab7`) — or
> `master`, if master has since been fast-forwarded to it. Start with
> `git checkout -b advisor/015-offline-ipad-build advisor/014-ponytail-cleanup`.
>
> **Drift check (run first)**:
> `git diff --stat c10dab7..HEAD -- server/index.js server/db.js server/routes/sse.js client/src/api.js client/src/hooks/useSSE.js client/src/lib/download.js client/src/main.jsx client/vite.config.js client/package.json`
> Empty = no drift. Otherwise compare the excerpts below to live code; a mismatch is a STOP condition.

## Status

- **Priority**: P2 (new capability the maintainer asked for)
- **Effort**: L (new build target; most of it is glue, but there are many pieces)
- **Risk**: MED for the new build; **LOW for the existing build** (the only shared-code edits are a behavior-neutral `server/app.js` extraction and two `import.meta.env.VITE_OFFLINE`-guarded buttons)
- **Depends on**: 010–014 (base branch above)
- **Category**: feature / new build target
- **Planned at**: commit `c10dab7`, 2026-12-03

## Why this matters

QueueC (badminton queue manager) today is a **Bun server** (Hono routes + `bun:sqlite`) plus a **React/Vite client** that talks to it over HTTP (`fetch("/api/...")`) and gets live state over Server-Sent Events (`EventSource("/api/sse")`). Every action needs that server reachable.

The maintainer wants to run QueueC **on one iPad with no internet and no other device**: open it once from **GitHub Pages** (`https://jovenpaoloangeles.github.io/QueueC/` — the repo is public, Pages is free) with Wi-Fi on, add it to the Home Screen, then use it with Wi-Fi off. This must be a **second build**, not a replacement — the Bun server build stays exactly as it is for multi-device events.

The design that keeps code shared: the **same server route code runs inside the page**.
- `bun:sqlite` → a small shim with the same API over **sql.js** (SQLite compiled to WASM; synchronous API like `bun:sqlite`, so no route needs `await`).
- The Hono `app` → called in-page via `app.fetch(request)`; a `window.fetch` wrapper routes `/api/*` URLs to it, so **no client code changes** for the 50-odd API calls.
- `EventSource("/api/sse")` → a tiny in-page class that emits `currentState()` (already exported by `server/routes/sse.js`) every second and after every write.
- Persistence: after every write, the whole database (`db.export()` bytes, typically < 1 MB) is saved to **IndexedDB**; on boot it's loaded back.
- Hosting: a GitHub Actions workflow builds the offline app and publishes it to GitHub Pages. Pages serves it from a **subpath** (`/QueueC/`), so the build takes its base path from `OFFLINE_BASE` (default `/`), and the offline e2e tests run under `/QueueC/` to catch path bugs.
- Offline: a service worker (via `vite-plugin-pwa`) precaches every built asset including the `.wasm`; a web-app manifest makes it installable to the Home Screen.

Known, accepted limits of this build (document them; don't engineer around them): one device only (no second QM, no viewers); data lives only on that iPad (hence Backup/Restore); Safari may evict site data of a non-installed site — installing to the Home Screen and calling `navigator.storage.persist()` mitigate it.

## Current state (verified at `c10dab7`)

The client reaches the server in exactly three places:

- `client/src/api.js:1-24`:

  ```js
  const BASE = "/api";

  async function req(method, path, body) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) { ... err.status = res.status; err.data = data; throw err; }
    if (res.status === 204) return null;
    return res.json();
  }
  ```
- `client/src/lib/download.js:4`: `const res = await fetch(\`/api${path}\`);` (CSV/JSON export downloads).
- `client/src/hooks/useSSE.js:14-25`:

  ```js
      es = new EventSource("/api/sse");
      es.addEventListener("state", (e) => {
        onConnRef.current?.(true);
        try {
          onMessageRef.current(JSON.parse(e.data));
        } catch {}
      });
      es.onerror = () => { onConnRef.current?.(false); es.close(); retryTimer = setTimeout(connect, 3000); };
  ```

  Cleanup calls `es?.close()`.

Server side:

- `server/index.js` mounts ten routers on a Hono `app`, then `setInterval(broadcast, 1000)`, a static-file catch-all using `Bun.file`, and `Bun.serve(...)`:

  ```js
  const app = new Hono();

  app.route("/api/sessions", sessionsRouter);
  app.route("/api/players", playersRouter);
  app.route("/api", queueRouter);
  app.route("/api", slateRouter);
  app.route("/api/matches", matchesRouter);
  app.route("/api", statsRouter);
  app.route("/api/sse", sseRouter);
  app.route("/api", courtsRouter);
  app.route("/api", automatchRouter);
  app.route("/api", exportRouter);
  ```
- `server/db.js:1-11`:

  ```js
  import { Database } from "bun:sqlite";
  import { existsSync, readFileSync } from "node:fs";
  import { dirname, join } from "node:path";
  import { fileURLToPath } from "node:url";

  const __dirname = dirname(fileURLToPath(import.meta.url));
  const dbPath = process.env.DB_PATH ?? join(__dirname, "../queuec.db");
  const db = new Database(dbPath);

  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  ```

  `db.js:419-431` reads an optional `players.json` preset via `existsSync`/`readFileSync` (missing file = no-op). `db.js` is the **only** server file that uses `node:*` modules or `process.env`; the routes and `server/logic/*` import only `hono` and relative files (verified by grep).
- `bun:sqlite` API surface used across `server/` (non-test): `db.prepare(sql)` ×146 then `.get(...params)` / `.all(...params)` / `.run(...params)`; `db.exec(sql)` ×47 (some multi-statement schema blocks); `db.transaction(fn)` ×23 (called as `db.transaction(() => {...})()`; `sessions.js` POST **uses its return value**; transactions may nest — e.g. a route transaction calling a helper that opens its own); `.run()` result fields `lastInsertRowid` ×24 and `changes` ×1 (`queue.js:255`). Params are positional `?`, passed spread.
- `server/routes/sse.js`: `export function broadcast()` (writes to its private `clients` set — a no-op when empty) and `export function currentState()` (pure DB read → the state object). Its `GET /` handler uses a Bun-only `ReadableStream({ type: "direct" })` — **the offline build must not call `/api/sse` through Hono**; the EventSource shim replaces it.
- `client/vite.config.js`: plugins `tailwindcss()`, `react()`; alias `@` → `./src`; dev proxy `/api` → `:3001`. `client/package.json` scripts: `dev`, `build` (`vite build` → `client/dist`), `preview`. Deps live in `client/node_modules`; `hono` lives in `server/node_modules` (Vite resolves it from the importing file's location, so server files bundle fine as long as `bun install --cwd server` has run).
- `client/src/components/SetupScreen.jsx` is the screen shown when no session is active (before and after an event) — the place for Backup/Restore.
- Tests: Playwright e2e in `tests/e2e` (config `tests/playwright.config.js`, `testDir: "./e2e"`, per-worker Bun servers on `PW_BASE_PORT`+index); unit scripts chained in `tests/package.json` `test:unit` (plain `bun` scripts using `node:assert/strict`, e.g. `tests/unit/ratings.test.js`); server API tests via `bun run --cwd tests test:server`. CI: `.github/workflows/ci.yml` runs biome, client build, test:server, test:unit, e2e.
- No image tools (`convert`, `rsvg-convert`) are installed; Playwright (in `tests/node_modules`) is available for rendering PNG icons.

## Commands you will need

| Purpose                           | Command                                                                                                         | Expected                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Install                           | `bun install && bun install --cwd server && bun install --cwd client && bun install --cwd tests`                | exit 0                                                                                 |
| Lint                              | `bunx biome ci .`                                                                                               | exit 0                                                                                 |
| Main build (must stay unaffected) | `bun run --cwd client build`                                                                                    | exit 0                                                                                 |
| Main build has no offline code    | `grep -rlE "sql-wasm\|initSqlJs\|queuec-offline" client/dist`                                                   | no output                                                                              |
| Offline build                     | `bun run --cwd client build:offline`                                                                            | exit 0, writes `client/dist-offline/` incl. `sw.js`, `manifest.webmanifest`, a `.wasm` |
| Unit                              | `bun run --cwd tests test:unit`                                                                                 | exit 0                                                                                 |
| Server tests                      | `bun run --cwd tests test:server`                                                                               | exit 0                                                                                 |
| Offline e2e                       | `bun run --cwd tests test:offline`                                                                              | all pass                                                                               |
| Touched existing e2e              | `cd tests && PW_BASE_PORT=3600 bunx playwright test e2e/22-setup-pool.spec.js e2e/43-*.spec.js --reporter=line` | all pass                                                                               |

Never run tests against port 3001 (a live container). Full main e2e suite: once at the end, backgrounded: `cd tests && PW_BASE_PORT=3600 bun run test:e2e`.

## Scope

**In scope (new files)**: `client/vite.offline.config.js`, `client/offline.html`, `client/offline/` (`main.js`, `bun-sqlite.js`, `node-shims.js`, `idb.js`, `transport.js`, `bun-sqlite.test.js`), `client/public-offline/` (icons), `server/app.js`, `tests/playwright.offline.config.js`, `tests/offline/offline.spec.js`, `tests/scripts/make-icons.mjs` (one-off icon renderer), `.github/workflows/pages.yml`, `docs/offline.md`.
**In scope (edits)**: `server/index.js` (import `app` from `./app.js` — behavior-neutral), `client/package.json` + `client/bun.lock` (deps `sql.js`, `vite-plugin-pwa`; script `build:offline`), `client/src/components/SetupScreen.jsx` (Backup/Restore, guarded), `tests/package.json` (`test:offline`, add the shim test to `test:unit`), `.gitignore` (`dist-offline/`), `.github/workflows/ci.yml` (one offline step), `README.md` (one link to `docs/offline.md`), `CHANGELOG.md`.
**Out of scope**: every route file in `server/routes/`, `server/db.js`, `server/logic/*`, `client/src/api.js`, `client/src/hooks/useSSE.js`, all other client components, `Dockerfile`. If a step seems to need one of these changed, STOP. Don't trigger a Pages deploy or change repo settings (the maintainer's action); don't bundle any `players*.json`.

## Git workflow

Branch `advisor/015-offline-ipad-build`; one commit per step, e.g. `feat(offline): bun:sqlite shim over sql.js`. Do not push.

## Steps

### Step 1: Extract the Hono app into `server/app.js` (behavior-neutral)

Create `server/app.js` containing the ten router imports, `const app = new Hono();`, the ten `app.route(...)` lines exactly as in `index.js`, and `export default app;`. In `server/index.js`, delete those lines and `import app from "./app.js";` — keep `setInterval(broadcast, 1000)` (still importing `broadcast` from `./routes/sse.js`), the static catch-all (`app.get("*", ...)`) and `Bun.serve` in `index.js`.

**Verify**: `bun run --cwd tests test:server` exit 0; `bunx biome ci .` exit 0.

### Step 2: The `bun:sqlite` shim over sql.js, with a unit test

`bun add --cwd client -d sql.js vite-plugin-pwa` (vite-plugin-pwa must support Vite 5 — if the resolved version's peer range excludes `vite@5`, pin the newest that includes it).

Create `client/offline/bun-sqlite.js` exporting **`makeDatabase(SQL, bytes)`** (pure, testable) and a **`Database`** class (what `server/db.js` imports). Requirements, matching `bun:sqlite` as the routes use it:

- `makeDatabase(SQL, bytes)` returns an object wrapping `new SQL.Database(bytes ?? undefined)` and runs `PRAGMA foreign_keys = ON`.
- `prepare(sql)` returns a **lazy** statement `{ get, all, run }`: each call does `inner.prepare(sql)`, binds, steps, and **frees** the statement in a `finally`. (Lazy because `export()` below closes and reopens the sql.js handle, which invalidates long-lived statements; some modules prepare once at import time.)
- Binding: positional spread args. Convert `true/false` → `1/0` and `undefined` → `null` before binding (sql.js rejects booleans/undefined; Bun accepts them).
- `get(...p)` → first row as an object (`stmt.getAsObject()` after a true `step()`), or **`null`** when there's no row.
- `all(...p)` → array of row objects.
- `run(...p)` → `{ changes: inner.getRowsModified(), lastInsertRowid: <SELECT last_insert_rowid()> }`.
- `exec(sql)` → `inner.exec(sql)` (handles multi-statement strings); return `undefined`.
- `transaction(fn)` → returns `(...args) => { ... }` that runs `fn(...args)` inside `SAVEPOINT sp<depth>` / `RELEASE` (rollback with `ROLLBACK TO sp<depth>; RELEASE sp<depth>` and rethrow on error), tracking depth so **nested** transactions work, and **returns `fn`'s return value**.
- `export()` → `Uint8Array` via `inner.export()`, then re-run `PRAGMA foreign_keys = ON` (sql.js resets pragmas on export).
- `replace(bytes)` → close the inner db, open a new one from `bytes`, re-apply the pragma (used by Restore).

The **`Database`** class: `constructor()` ignores its path argument and returns the singleton created at module load. Module top level (top-level `await` is fine — the offline build targets `es2022`):
```js
import initSqlJs from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { idbGet } from "./idb.js";
const SQL = await initSqlJs({ locateFile: () => wasmUrl });
export const engine = makeDatabase(SQL, await idbGet("db"));
export class Database {
  constructor() {
    return engine;
  }
}
```
Keep the `SQL`/wasm init out of `makeDatabase` so the unit test can run it under Bun with `initSqlJs()` from node_modules (no `?url` import there — put the top-level boot in a separate module if Bun can't parse `?url`: e.g. `bun-sqlite.js` = boot + class, `sqlite-core.js` = `makeDatabase`; then the test imports `sqlite-core.js` only. Add `sqlite-core.js` to the in-scope list if you do this).

Create `client/offline/idb.js` (~20 lines, no dependency): `idbGet(key)` / `idbSet(key, value)` on database `queuec-offline`, object store `kv`.

Create `client/offline/bun-sqlite.test.js` (plain bun script, `node:assert/strict`, pattern of `tests/unit/ratings.test.js`): with `initSqlJs()` and `makeDatabase(SQL)`, assert: `exec` of a two-statement `CREATE TABLE` string works; `run` returns `lastInsertRowid` 1 then 2 and `changes` 1; `get` with no match returns `null`; `all` returns objects; booleans bind as 1/0 and `undefined` as NULL; a failing `transaction` rolls back its writes and rethrows; a nested transaction whose inner part throws (caught by the outer fn) keeps the outer writes; `transaction(() => 42)()` returns 42; a foreign-key violation throws, and still throws **after** `export()`; `export()` → `makeDatabase(SQL, bytes)` round-trips the rows. Print `bun-sqlite.test.js: all assertions passed`. Append ` && bun ../client/offline/bun-sqlite.test.js` to `test:unit` in `tests/package.json`.

**Verify**: `bun run --cwd tests test:unit` exit 0 and prints the new line.

### Step 3: Node shims, the transport, and the offline entry

- `client/offline/node-shims.js`: export `existsSync = () => false`, `readFileSync = () => { throw new Error("no fs offline"); }`, `dirname = (p) => String(p).replace(/\/[^/]*$/, "") || "/"`, `join = (...p) => p.join("/").replace(/\/+/g, "/")`, `fileURLToPath = (u) => String(u)`. (With `existsSync` false, `db.js`'s preset loader is a no-op — no roster is bundled.)
- `client/offline/transport.js` exports `installTransport(app, engine, currentState)`:
  - Wrap `window.fetch`: if the resolved URL is same-origin and its path starts with `/api/`, build `new Request(new URL(input, location.origin), init)` and `return app.fetch(req)`; otherwise call the original fetch. After a **non-GET** `/api/` call resolves, `await idbSet("db", engine.export())` **before** returning the response (so a killed tab never loses an acknowledged write), then emit state (below).
  - Replace `window.EventSource` with a class `LocalEventSource` (for any other URL, delegate to the original `EventSource`): keeps a listener map; `addEventListener("state", fn)`; `close()` unsubscribes. A module-level `emit()` calls `currentState()` once and dispatches `{ data: JSON.stringify(state) }` to every open instance's `state` listeners. Emit on `setTimeout(0)` after construction, every 1000 ms (`setInterval`, like `server/index.js`), and after each write.
  - Two offline-only routes handled in the wrapper **before** Hono: `GET /api/offline/backup` → `new Response(engine.export(), { headers: { "Content-Type": "application/vnd.sqlite3", "Content-Disposition": "attachment; filename=queuec-backup.db" } })`; `POST /api/offline/restore` (body = raw bytes) → `engine.replace(new Uint8Array(await req.arrayBuffer()))`, `await idbSet("db", engine.export())`, respond `204`; the client reloads the page so `db.js` re-runs its migrations on the restored data.
- `client/offline/main.js`: `navigator.storage?.persist?.()`; `const { engine } = await import("./bun-sqlite.js")`; then `await import` `server/app.js` (default `app`) and `server/routes/sse.js` (`currentState`) — dynamic imports so the DB exists before `db.js` runs; `installTransport(app, engine, currentState)`; finally `await import("../src/main.jsx")`.
- `client/offline.html`: copy of `client/index.html` with the script `src="/offline/main.js"` (Vite prefixes the base path), plus `<link rel="apple-touch-icon" href="%BASE_URL%icon-180.png">` (Vite's HTML `%BASE_URL%` replacement — public files are not otherwise base-prefixed reliably), `<meta name="apple-mobile-web-app-capable" content="yes">`, `<meta name="theme-color" content="#f5f5f7">`. (The PWA plugin injects the manifest link.)

**Verify**: `bunx biome ci .` exit 0.

### Step 4: The offline Vite config and build script

`client/vite.offline.config.js` — same `plugins` and `@` alias as `client/vite.config.js`, plus:
- `define: { "process.env": "{}", "import.meta.env.VITE_OFFLINE": "true" }`
- `resolve.alias` additions: `"bun:sqlite"` → `client/offline/bun-sqlite.js`; `"node:fs"`, `"node:path"`, `"node:url"` → `client/offline/node-shims.js`.
- `base: process.env.OFFLINE_BASE ?? "/"` (GitHub Pages needs `/QueueC/`).
- `build: { outDir: "dist-offline", target: "es2022", rollupOptions: { input: "offline.html" } }`, `publicDir: "public-offline"`, `server.fs.allow: [".."]` (server files live outside `client/`).
- `VitePWA({ registerType: "autoUpdate", manifestFilename: "manifest.webmanifest", workbox: { globPatterns: ["**/*.{js,css,html,wasm,woff2,png,svg}"], navigateFallback: `${base}offline.html`}, manifest: { name: "QueueC", short_name: "QueueC", start_url: "./", scope: "./", display: "standalone", background_color: "#f5f5f7", theme_color: "#f5f5f7", icons: [192, 512 png entries, relative`src`like`"icon-192.png"`] } })` — where `base` is the same value as the config's `base`.
- Add `"build:offline": "vite build --config vite.offline.config.js && cp dist-offline/offline.html dist-offline/index.html"` to `client/package.json` (Pages serves `index.html` at `/QueueC/`; offline, the service worker's `navigateFallback` serves the precached `offline.html` for any navigation, so `index.html` needn't be precached); add `dist-offline/` to `.gitignore`.

Icons: write `tests/scripts/make-icons.mjs` that uses Playwright's chromium to screenshot the same "Q" SVG as the favicon in `client/index.html` at 180, 192 and 512 px into `client/public-offline/icon-{size}.png`; run it once (`bun tests/scripts/make-icons.mjs` from repo root, `tests/node_modules` must resolve `playwright`) and commit the PNGs.

**Verify**: `bun run --cwd client build:offline` exit 0; `ls client/dist-offline` shows `index.html`, `offline.html`, `sw.js`, `manifest.webmanifest`, `icon-512.png`, and `find client/dist-offline -name "*.wasm"` prints one file; `bun run --cwd client build` exit 0 and the "no offline code" grep prints nothing.

### Step 5: Backup / Restore on the setup screen (offline build only)

In `client/src/components/SetupScreen.jsx`, render — only when `import.meta.env.VITE_OFFLINE` — a small row near the screen's existing secondary actions with two buttons matching the file's existing secondary-button styling:
- **Back up data** (`data-testid="offline-backup"`): `fetch("/api/offline/backup")` → blob → download as `queuec-backup-YYYY-MM-DD.db` (reuse the blob-download pattern in `client/src/lib/download.js` — read it first).
- **Restore…** (`data-testid="offline-restore"`): a hidden `<input type="file" accept=".db,application/vnd.sqlite3,application/octet-stream" data-testid="offline-restore-input">`; on change, `window.confirm("Replace all data on this iPad with the backup?")`, then `fetch("/api/offline/restore", { method: "POST", body: file })`, then `location.reload()`.

In the main build `import.meta.env.VITE_OFFLINE` is `undefined`, so Vite drops the block.

**Verify**: both builds exit 0; the "no offline code" grep on `client/dist` prints nothing; `grep -c offline-backup client/dist/assets/*.js` → 0 for every file.

### Step 6: Offline e2e suite

`tests/playwright.offline.config.js`: `testDir: "./offline"`, one worker, chromium only, `use.baseURL: "http://localhost:4310/QueueC/"`, `webServer: { command: "bunx vite preview --config vite.offline.config.js --port 4310 --strictPort", cwd: "../client", env: { OFFLINE_BASE: "/QueueC/" }, url: "http://localhost:4310/QueueC/", reuseExistingServer: false }`. Add `"test:offline": "OFFLINE_BASE=/QueueC/ bun run --cwd ../client build:offline && bunx playwright test --config=playwright.offline.config.js"` to `tests/package.json`.

`tests/offline/offline.spec.js` — each test gets a fresh browser context (= empty IndexedDB). Seed data through the **page's** patched fetch, e.g. `await page.evaluate(async () => (await fetch("/api/players", { method: "POST", headers: {"Content-Type":"application/json"}, body: JSON.stringify({ name: "Ann", skill_level: "intermediate" }) })).json())`. Read the shapes of `POST /api/sessions`, `/checkin`, `/start`, `POST /api/matches`, `PATCH /api/matches/:id/end` from `tests/helpers.js` (`fullSetup`) and `server/routes/*.js` — don't guess.
- **O.1** `page.goto("./")` (= `/QueueC/`, what Pages serves; use relative paths in every `goto`) → the setup screen renders (pick a stable element `tests/e2e/22-setup-pool.spec.js` uses); `fetch("/api/sessions/active")` in the page → `{ session: null }`.
- **O.2** Seed 4 players, a session with 1 court, check all 4 in, start the session; start a doubles match via API; end it via the UI score form (pattern: `tests/e2e/55-worst-case.spec.js` 55.2) → the court shows no live match and the 4 players show 1 game each (assert via in-page `fetch` of state or the visible UI).
- **O.3** After O.2-style seeding, `page.reload()` → the same session is still active with its finished match (data came back from IndexedDB).
- **O.4** `await page.evaluate(() => navigator.serviceWorker.ready)`, `await context.setOffline(true)`, `page.reload()` → the app renders and a write (e.g. create a player) succeeds.
- **O.5** With seeded data and no active session (end it), click `offline-backup` (capture `page.waitForEvent("download")`, save to a temp path); create an extra player; `setInputFiles` on `offline-restore-input` with the saved file (auto-accept the confirm via `page.once("dialog", d => d.accept())`); after the reload, the extra player is gone and the seeded ones are back.

**Verify**: `bun run --cwd tests test:offline` → 5 passed.

### Step 7: Docs, CI, changelog

- `docs/offline.md`: what the offline build is and isn't (one iPad, no second device, data on the iPad, back up after each event); build: `bun run install:all && bun run --cwd client build:offline` → static files in `client/dist-offline`; hosting: one-time, repo **Settings → Pages → Source: GitHub Actions**; then run the **Deploy offline app** workflow (Actions tab) or push a `v*` tag; the app is at `https://jovenpaoloangeles.github.io/QueueC/`; on the iPad: open it once online in Safari → Share → **Add to Home Screen** → open from the icon once while online (so the service worker caches everything) → after that it works with Wi-Fi off; a `queuec.db` from the server build can be restored into it (stop the server first so the WAL is checkpointed).
- `.github/workflows/pages.yml` (name: `Deploy offline app`): triggers `workflow_dispatch` and `push: tags: ['v*']` (never on every master push); `permissions: { contents: read, pages: write, id-token: write }`; `concurrency: { group: pages, cancel-in-progress: true }`; job `deploy` with `environment: { name: github-pages, url: ${{ steps.deployment.outputs.page_url }} }`; steps: `actions/checkout@v4`, `oven-sh/setup-bun@v2` (match the bun setup in `ci.yml`), `bun install --cwd server`, `bun install --cwd client`, `OFFLINE_BASE=/QueueC/ bun run --cwd client build:offline`, `actions/configure-pages@v5`, `actions/upload-pages-artifact@v3` with `path: client/dist-offline`, `actions/deploy-pages@v4` (`id: deployment`). Don't run it — it deploys publicly; the maintainer triggers it.
- `README.md`: one line linking `docs/offline.md`.
- `.github/workflows/ci.yml`: after the existing e2e step, add a step `bun run --cwd tests test:offline` (chromium is already installed there).
- `CHANGELOG.md` `## [Unreleased]` → `### Added`: "Offline single-iPad build (`build:offline`): the whole app runs in the browser, works without a network after the first visit, with Backup/Restore."

**Verify**: `bunx biome ci .` exit 0.

### Step 8: Main build regression check

Run `bun run --cwd tests test:server`, `bun run --cwd tests test:unit`, the "Touched existing e2e" command, then the full main e2e suite once, backgrounded.

**Verify**: all exit 0 / all pass.

## Test plan

- Unit: `client/offline/bun-sqlite.test.js` (Step 2) — the shim's API parity with `bun:sqlite` as the routes use it.
- E2E: `tests/offline/offline.spec.js` O.1–O.5 (Step 6) — boot, a full game, persistence across reload, offline reload, backup/restore.
- Regression: existing server/unit/e2e suites unchanged and green (Step 8).
- Manual (maintainer, after merge — list in `docs/offline.md`, not automatable here): on the real iPad, Safari → Add to Home Screen → airplane mode → run a session end to end; check drag-and-drop and the score form by touch.

## Done criteria

- [ ] `bunx biome ci .` exit 0
- [ ] `bun run --cwd client build` exit 0 and `grep -rlE "sql-wasm|initSqlJs|queuec-offline" client/dist` prints nothing
- [ ] `bun run --cwd client build:offline` exit 0; `client/dist-offline` contains `sw.js`, `manifest.webmanifest`, one `.wasm`, `icon-180.png`, `icon-192.png`, `icon-512.png`
- [ ] `bun run --cwd tests test:unit` and `test:server` exit 0
- [ ] `bun run --cwd tests test:offline` → 5 passed
- [ ] Full main e2e suite passes
- [ ] `git diff --stat c10dab7..HEAD -- server/routes server/db.js server/logic client/src/api.js client/src/hooks` → empty
- [ ] `.github/workflows/pages.yml` exists, triggers only on `workflow_dispatch` and `v*` tags, uploads `client/dist-offline`
- [ ] CHANGELOG `### Added` bullet; `plans/README.md` row updated

## STOP conditions

- A route or `server/logic` module turns out to need a Bun or Node API beyond `bun:sqlite` and the three `node:*` modules shimmed here — report which; don't edit the route.
- The shim can't reproduce a `bun:sqlite` behavior a route relies on (e.g. a statement result shape, a binding type) and fixing it would mean editing route code.
- sql.js's `export()` breaks something the lazy-statement + pragma re-apply design doesn't cover (e.g. an open transaction during export).
- `vite-plugin-pwa` has no version compatible with Vite 5 — report; don't upgrade Vite in this plan.
- Hono's `app.fetch` misbehaves in the browser bundle (e.g. needs a Node global).
- The main build's output or any existing test changes behavior.

## Maintenance notes

- **Any new `bun:sqlite` API use in `server/`** (e.g. `db.query()`, `.values()`, named `$params`, `.finalize()`) must be added to the shim and its unit test, or the offline build breaks while the server build stays green — the CI `test:offline` step is the tripwire.
- New `node:*` imports or `process.env` reads in server code need a shim entry, or must stay in `server/index.js` (which the offline build doesn't import).
- `server/app.js` is now the single list of mounted routers for both builds; new routers go there, not in `index.js`.
- Any new client→server channel besides `fetch("/api/...")` and `EventSource("/api/sse")` needs a matching branch in `client/offline/transport.js`.
- Data-at-rest is the IndexedDB key `queuec-offline/kv/db` on one device; schema migrations in `server/db.js` run on every boot, so old backups restore forward.
