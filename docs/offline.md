# Offline single-iPad build

A second build of QueueC that runs **entirely in the browser**: the same server route code runs in the page
(`bun:sqlite` is replaced by a shim over sql.js, `fetch("/api/...")` and `EventSource("/api/sse")` are
answered in-page), and the database is saved to IndexedDB after every write. The Bun server build is
unchanged and remains the choice for multi-device events.

## What it is and is not

- One iPad, no network after the first visit, no second device.
- No second queue master, no viewers, no shared screen.
- Data lives only on that iPad (browser storage). **Back up after each event** (setup screen, "Back up data").
- To load the roster, put a `.txt` (one name per line, optionally `Name, skill`) or `.json` file in the iPad's
  Files app and use **Import…** on the setup screen.
- Safari can evict site data of a site that is not installed: add it to the Home Screen (the app also asks the
  browser for persistent storage).

## Build

```sh
bun run install:all
OFFLINE_BASE=/QueueC/ bun run --cwd client build:offline
```

Static files land in `client/dist-offline`. `OFFLINE_BASE` is the URL subpath (default `/`; GitHub Pages
needs `/QueueC/`).

## Hosting (GitHub Pages)

One time: repo **Settings → Pages → Source: GitHub Actions**. Then run the **Deploy offline app** workflow
(Actions tab) or push a `v*` tag. The app is at `https://jovenpaoloangeles.github.io/QueueC/`.

## On the iPad

1. Open the URL once in Safari with Wi-Fi on.
2. Share → **Add to Home Screen**.
3. Open QueueC from the Home Screen icon once while online, so the service worker caches everything.
4. From then on it works with Wi-Fi off.

## Moving data

- **Back up data** downloads `queuec-backup-YYYY-MM-DD.db`; **Restore…** replaces everything on the iPad with
  such a file (the page reloads and migrations run on the restored data).
- A `queuec.db` from the server build can be restored into it (stop the server first so the WAL is
  checkpointed).

## Manual checks (not automated)

On the real iPad: Add to Home Screen, airplane mode, run a session end to end; check drag-and-drop and the
score form by touch.

## For developers

- New `bun:sqlite` API use in `server/` must be added to `client/offline/sqlite-core.js` and its unit test.
- New `node:*` imports or `process.env` reads in server code need an entry in `client/offline/node-shims.js`
  (or must stay in `server/index.js`).
- New routers go in `server/app.js`, which both builds share.
- Any new client-to-server channel besides `fetch("/api/...")` and `EventSource("/api/sse")` needs a branch in
  `client/offline/transport.js`.
- Tests: `bun run --cwd tests test:offline`.
