import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

const base = process.env.OFFLINE_BASE ?? "/";
const shims = path.resolve(__dirname, "./offline/node-shims.js");

export default defineConfig({
  base,
  plugins: [
    tailwindcss(),
    react(),
    VitePWA({
      registerType: "autoUpdate",
      manifestFilename: "manifest.webmanifest",
      workbox: {
        globPatterns: ["**/*.{js,css,html,wasm,woff2,png,svg}"],
        navigateFallback: `${base}offline.html`,
      },
      manifest: {
        name: "QueueC",
        short_name: "QueueC",
        start_url: "./",
        scope: "./",
        display: "standalone",
        background_color: "#f5f5f7",
        theme_color: "#f5f5f7",
        icons: [
          { src: "icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icon-512.png", sizes: "512x512", type: "image/png" },
        ],
      },
    }),
  ],
  define: {
    "process.env": "{}",
    "import.meta.env.VITE_OFFLINE": "true",
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "bun:sqlite": path.resolve(__dirname, "./offline/bun-sqlite.js"),
      "node:fs": shims,
      "node:path": shims,
      "node:url": shims,
    },
  },
  publicDir: "public-offline",
  build: {
    outDir: "dist-offline",
    target: "es2022",
    rollupOptions: {
      input: "offline.html",
      output: {
        // server modules import each other in a cycle (sse <-> logic); keep hono a leaf
        // chunk so `new Hono()` never runs before the class is defined
        manualChunks: (id) => (id.includes("/hono/") ? "hono" : undefined),
      },
    },
  },
  server: { fs: { allow: [".."] } },
});
