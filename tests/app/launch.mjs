/**
 * Starts the app and opens it in the Chrome that is already installed on this PC,
 * in an invisible window with its own temporary profile.
 */
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

export const ROOT = fileURLToPath(new URL('../../', import.meta.url));

/** The Surface Go 3's screen: 1920 x 1280 shown at 150%. */
export const SCREEN = { width: 1280, height: 853, scale: 1.5 };

export async function launchApp(options = {}) {
  const { settings = {}, screen = SCREEN, userDataDir } = options;
  const server = await createServer({
    root: ROOT,
    logLevel: 'error',
    server: { port: 5188, strictPort: false, hmr: false },
  });
  await server.listen();
  const address = server.resolvedUrls?.local[0];
  if (!address) throw new Error('The development server did not report its address');

  const contextOptions = {
    viewport: { width: screen.width, height: screen.height },
    deviceScaleFactor: screen.scale,
  };
  // Sound plays, but silently, so that tests do not make noise.
  const launchOptions = { channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--ignore-gpu-blocklist', '--mute-audio'] };
  const browser = userDataDir ? null : await chromium.launch(launchOptions);
  const context = browser
    ? await browser.newContext(contextOptions)
    : await chromium.launchPersistentContext(userDataDir, { ...launchOptions, ...contextOptions });
  const page = context.pages()[0] ?? (await context.newPage());

  const problems = [];
  page.on('console', (message) => {
    if (message.type() === 'error' || message.type() === 'warning') {
      problems.push(`${message.type()}: ${message.text()}`);
    }
  });
  page.on('pageerror', (error) => problems.push(`uncaught: ${error.message}`));

  const open = async () => {
    // The first visit has every module prepared by the server, which takes a while on a busy PC.
    await page.goto(`${address}?automation`, { timeout: 90_000 });
    await page.waitForFunction(
      () => window.titanWorld?.engine && !document.querySelector('#loading.is-open'),
      null,
      { timeout: 120_000 },
    );
  };
  await open();
  if (Object.keys(settings).length > 0) {
    await page.evaluate((patch) => window.titanWorld.configuration.update(patch), settings);
  }

  return {
    page,
    problems,
    open,
    status: () => page.evaluate(() => structuredClone(window.titanWorld.engine.status)),
    close: async () => {
      await context.close();
      await browser?.close();
      await server.close();
    },
  };
}
