// Stand-ins for the node:* modules server/db.js imports. existsSync=false makes
// db.js's players.json preset loader a no-op (no roster is bundled offline).
export const existsSync = () => false;
export const readFileSync = () => {
  throw new Error("no fs offline");
};
export const dirname = (p) => String(p).replace(/\/[^/]*$/, "") || "/";
export const join = (...p) => p.join("/").replace(/\/+/g, "/");
export const fileURLToPath = (u) => String(u);
