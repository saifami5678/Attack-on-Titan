/**
 * Starts TITAN WORLD for playing (start-titan-world.bat and `npm.cmd run start`).
 *
 * It plays the finished build, which reaches the main menu about twice as fast as the
 * development server (measured on a Surface Go 3: 6 to 8.5 s against 13 to 18 s), because
 * that one prepares every code file each time the page opens. The build is made again only
 * when something it is made from has changed since the last one.
 *
 *   node tools/start.mjs [--no-open]   (--no-open: do not open the browser, for tests)
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, preview } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
/** Everything the build is made from. */
const SOURCES = ['src', 'public', 'index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'tools/world-version.mjs'];

/** Time of the latest change to a file, or to anything in a folder (folders change when files are removed). */
function latestChange(path) {
  const info = statSync(path);
  if (!info.isDirectory()) return info.mtimeMs;
  let latest = info.mtimeMs;
  for (const name of readdirSync(path)) latest = Math.max(latest, latestChange(join(path, name)));
  return latest;
}

const finished = join(root, 'dist', 'index.html');
const changed = Math.max(...SOURCES.map((path) => join(root, path)).filter(existsSync).map(latestChange));
if (!existsSync(finished) || statSync(finished).mtimeMs < changed) {
  console.log('  Preparing the game after an update. This happens once and takes up to a minute.\n');
  await build({ root, logLevel: 'warn' });
}
const server = await preview({ root, preview: { open: !process.argv.includes('--no-open') } });
server.printUrls();
