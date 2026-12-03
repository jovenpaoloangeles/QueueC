// tests/playwright.offline.config.js — the single-iPad build, served by `vite preview` under /QueueC/
// (the GitHub Pages subpath) so path bugs show up here.
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./offline",
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: {
    headless: true,
    viewport: { width: 1280, height: 800 },
    browserName: "chromium",
    baseURL: "http://localhost:4310/QueueC/",
  },
  webServer: {
    command: "bunx vite preview --config vite.offline.config.js --port 4310 --strictPort",
    cwd: "../client",
    env: { OFFLINE_BASE: "/QueueC/" },
    url: "http://localhost:4310/QueueC/",
    reuseExistingServer: false,
  },
});
