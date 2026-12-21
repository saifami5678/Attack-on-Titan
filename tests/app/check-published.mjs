/**
 * Checks the built game the way GitHub Pages serves it: from a sub-address such as
 * https://<name>.github.io/Titan-world/. Serves `dist` there, opens it in the installed
 * Chrome with an empty profile (like a first visit), enters Play and reports files that
 * were missing or asked for outside the sub-address, and console problems.
 *
 * Run: npm.cmd run test:published   (builds first; a picture goes to tests/app/output)
 */
import { createReadStream, existsSync, mkdirSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';
import { ROOT, SCREEN } from './launch.mjs';

const SUB = '/Titan-world/';
const DIST = join(ROOT, 'dist');
const OUTPUT = join(ROOT, 'tests', 'app', 'output');
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.bin': 'application/octet-stream',
};

if (!existsSync(join(DIST, 'index.html'))) {
  console.error('No build found: run npm.cmd run build first.');
  process.exit(1);
}

// Like GitHub Pages: the folder without its slash is sent on to the address with it, and
// ranges are answered, which the music player asks for.
const server = createServer((request, response) => {
  const { pathname, search } = new URL(request.url, 'http://x');
  const path = decodeURIComponent(pathname);
  if (path === SUB.slice(0, -1)) {
    // The rest of the address, such as ?automation, goes along.
    response.writeHead(301, { location: SUB + search }).end();
    return;
  }
  if (!path.startsWith(SUB)) {
    response.writeHead(404).end();
    return;
  }
  const file = normalize(join(DIST, path.slice(SUB.length) || 'index.html'));
  if (!file.startsWith(DIST) || !existsSync(file) || !statSync(file).isFile()) {
    response.writeHead(404).end();
    return;
  }
  const size = statSync(file).size;
  const headers = { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'accept-ranges': 'bytes' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '');
  if (range) {
    const start = range[1] ? Number(range[1]) : size - Number(range[2]);
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    response.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    createReadStream(file, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...headers, 'content-length': size });
  createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--mute-audio'],
});
const context = await browser.newContext({
  viewport: { width: SCREEN.width, height: SCREEN.height },
  deviceScaleFactor: SCREEN.scale,
});
const page = await context.newPage();
const problems = [];
const outside = new Set();
/** Everything the game wrote to the console, shown when the check stops. */
const messages = [];
page.on('console', (message) => {
  messages.push(`${message.type()}: ${message.text()}`);
  if (message.type() === 'error' || message.type() === 'warning') problems.push(`${message.type()}: ${message.text()}`);
});
page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));
page.on('requestfailed', (request) => problems.push(`failed: ${request.url()} (${request.failure()?.errorText})`));
/** Bytes sent by the server, as a first visit downloads them. */
let downloaded = 0;
page.on('response', (response) => {
  const url = new URL(response.url());
  if (url.origin !== origin) return;
  downloaded += Number(response.headers()['content-length'] ?? 0);
  // The address without its slash is only sent on, as GitHub Pages does.
  if (!url.pathname.startsWith(SUB) && response.status() !== 301) outside.add(url.pathname);
  if (response.status() >= 400) problems.push(`missing: ${url.pathname} (${response.status()})`);
});

let failed = false;
const report = (ok, text) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${text}`);
  if (!ok) failed = true;
};

try {
  const started = Date.now();
  // Without the slash, as people may type it.
  await page.goto(`${origin}${SUB.slice(0, -1)}?automation`, { timeout: 90_000 });
  const progress = setInterval(async () => {
    const text = await page.locator('#loading').textContent().catch(() => '');
    console.log(`      ${Math.round((Date.now() - started) / 1000)} s: ${text.trim().replace(/\s+/g, ' ')}`);
  }, 15_000);
  await page.waitForFunction(
    () => window.titanWorld?.engine && !document.querySelector('#loading.is-open'),
    null,
    { timeout: 300_000 },
  ).finally(() => clearInterval(progress));
  console.log(`      ready after ${Math.round((Date.now() - started) / 1000)} s (first visit, world created); ${(downloaded / 1e6).toFixed(0)} MB downloaded`);
  report(await page.locator('.menu.is-open').isVisible(), 'the main menu opens');

  await page.locator('button[data-mode="play"]').click();
  await page.waitForTimeout(3000);
  const { mode, grounded, render } = await page.evaluate(() => structuredClone(window.titanWorld.engine.status));
  report(mode === 'play' && grounded, `Play puts you on the ground (mode ${mode}, grounded ${grounded})`);
  report(render.triangles > 10_000, `the world is drawn (${render.triangles} triangles)`);
  mkdirSync(OUTPUT, { recursive: true });
  await page.screenshot({ path: join(OUTPUT, 'published.png') });

  report(outside.size === 0, `every file comes from under ${SUB}${outside.size ? `: ${[...outside].join(', ')}` : ''}`);
  report(problems.length === 0, `no missing files or console problems${problems.length ? `:\n        ${problems.join('\n        ')}` : ''}`);
} catch (error) {
  report(false, `stopped: ${error.message.split('\n')[0]}`);
  const loading = await page.locator('#loading').textContent().catch(() => null);
  if (loading) console.log(`      the loading screen says: ${loading.trim().replace(/\s+/g, ' ')}`);
  if (outside.size) console.log(`      asked for outside ${SUB}: ${[...outside].join(', ')}`);
  for (const problem of problems) console.log(`      ${problem}`);
  console.log('      last messages from the game:');
  for (const message of messages.slice(-15)) console.log(`        ${message.slice(0, 300)}`);
  await page.screenshot({ path: join(OUTPUT, 'published.png') }).catch(() => {});
} finally {
  await context.close();
  await browser.close();
  server.close();
}
process.exit(failed ? 1 : 0);
