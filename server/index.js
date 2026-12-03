import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import app from "./app.js";
import { broadcast } from "./routes/sse.js";

// Broadcast state every second for live timers
setInterval(broadcast, 1000);

const __dirname = dirname(fileURLToPath(import.meta.url));
const publicDir = existsSync(join(__dirname, "..", "public"))
  ? join(__dirname, "..", "public")
  : join(__dirname, "..", "client", "dist");

app.get("*", async (c) => {
  if (c.req.path.startsWith("/api")) return c.notFound();
  const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
  const file = Bun.file(join(publicDir, reqPath));
  if (await file.exists()) {
    return new Response(file, {
      headers: file.type ? { "Content-Type": file.type } : {},
    });
  }
  const index = Bun.file(join(publicDir, "index.html"));
  if (await index.exists()) {
    return new Response(index, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  }
  return c.notFound();
});

const PORT = Number(process.env.PORT ?? 3001);
Bun.serve({
  port: PORT,
  idleTimeout: 0,
  fetch: app.fetch,
});
console.log(`Server running on :${PORT}`);
