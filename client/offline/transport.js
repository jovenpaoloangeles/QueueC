import { idbSet } from "./idb.js";

export function installTransport(app, engine, currentState) {
  const realFetch = window.fetch.bind(window);
  const RealEventSource = window.EventSource;
  const sources = new Set();

  const emit = () => {
    if (!sources.size) return;
    const e = { data: JSON.stringify(currentState()) };
    for (const s of sources) for (const fn of s.listeners) fn(e);
  };
  const persist = () => idbSet("db", engine.export());

  class LocalEventSource {
    constructor(url) {
      // biome-ignore lint/correctness/noConstructorReturn: delegate non-/api/sse URLs to the real EventSource
      if (!String(url).startsWith("/api/sse")) return new RealEventSource(url);
      this.listeners = [];
      this.onerror = null;
      sources.add(this);
      setTimeout(emit, 0);
    }
    addEventListener(type, fn) {
      if (type === "state") this.listeners.push(fn);
    }
    close() {
      sources.delete(this);
    }
  }
  window.EventSource = LocalEventSource;
  setInterval(emit, 1000);

  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return realFetch(input, init);
    const req = new Request(url, input instanceof Request && !init ? input : init);

    if (url.pathname === "/api/offline/backup") {
      return new Response(engine.export(), {
        headers: {
          "Content-Type": "application/vnd.sqlite3",
          "Content-Disposition": "attachment; filename=queuec-backup.db",
        },
      });
    }
    if (url.pathname === "/api/offline/restore" && req.method === "POST") {
      try {
        engine.replace(new Uint8Array(await req.arrayBuffer()));
      } catch {
        return new Response(JSON.stringify({ error: "Not a QueueC backup" }), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      await persist();
      return new Response(null, { status: 204 });
    }

    const res = await app.fetch(req);
    if (req.method !== "GET") {
      await persist();
      emit();
    }
    return res;
  };
}
