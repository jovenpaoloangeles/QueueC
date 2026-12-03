// One-off: render the favicon "Q" to PNG icons. Run from repo root: bun tests/scripts/make-icons.mjs
import { mkdirSync } from "node:fs";
import { chromium } from "playwright";

const svg =
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='#f5f5f7'/><text x='16' y='24' font-family='sans-serif' font-size='24' font-weight='700' text-anchor='middle' fill='#1d1d1f'>Q</text></svg>";
const out = new URL("../../client/public-offline/", import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
for (const size of [180, 192, 512]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(
    `<style>html,body{margin:0;background:#f5f5f7}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`,
  );
  await page.screenshot({ path: `${out}icon-${size}.png` });
  await page.close();
}
await browser.close();
