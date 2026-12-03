navigator.storage?.persist?.();

// Dynamic imports: the DB engine must exist before server/db.js runs.
const { engine } = await import("./bun-sqlite.js");
const { default: app } = await import("../../server/app.js");
const { currentState } = await import("../../server/routes/sse.js");
const { installTransport } = await import("./transport.js");
installTransport(app, engine, currentState);
await import("../src/main.jsx");
