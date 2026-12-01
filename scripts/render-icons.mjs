// Renders public/icons/icon.svg into the PNG sizes the PWA manifest and iOS need.
// Usage: node scripts/render-icons.mjs   (uses the locally installed Playwright Chromium)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

// Playwright is pre-installed globally in dev containers; createRequire honours NODE_PATH.
const { chromium } = createRequire(import.meta.url)('playwright');

const svg = readFileSync(new URL('../public/icons/icon.svg', import.meta.url), 'utf8');
const out = (f) => new URL(`../public/icons/${f}`, import.meta.url).pathname;
const browser = await chromium.launch();
const page = await browser.newPage();

async function render(file, size, { maskable = false, square = false } = {}) {
  await page.setViewportSize({ width: size, height: size });
  // Maskable icons need the glyph inside the 80% safe zone on a full-bleed background.
  const inner = maskable ? Math.round(size * 0.72) : size;
  const bg = maskable || square ? '#B84A27' : 'transparent';
  const body = svg.replace('<svg ', `<svg width="${inner}" height="${inner}" `).replace(square || maskable ? 'rx="12"' : '__', 'rx="0"');
  await page.setContent(`<html><body style="margin:0;display:grid;place-items:center;width:${size}px;height:${size}px;background:${bg}">${body}</body></html>`);
  await page.screenshot({ path: out(file), omitBackground: !maskable && !square });
}

await render('icon-192.png', 192);
await render('icon-512.png', 512);
await render('icon-maskable-512.png', 512, { maskable: true });
await render('apple-touch-icon.png', 180, { square: true }); // iOS rounds corners itself
await browser.close();
console.log('icons written');
