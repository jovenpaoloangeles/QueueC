import { Hono } from "hono";
import automatchRouter from "./routes/automatch.js";
import courtsRouter from "./routes/courts.js";
import exportRouter from "./routes/export.js";
import matchesRouter from "./routes/matches.js";
import playersRouter from "./routes/players.js";
import queueRouter from "./routes/queue.js";
import sessionsRouter from "./routes/sessions.js";
import slateRouter from "./routes/slate.js";
import sseRouter from "./routes/sse.js";
import statsRouter from "./routes/stats.js";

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

export default app;
