/**
 * Uses the whole app the way a person would: in Chrome, with real key presses and
 * clicks. Run with `npm run test:app`. Pictures are saved in tests/app/output.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT, launchApp } from './launch.mjs';

const OUTPUT = join(ROOT, 'tests', 'app', 'output');
mkdirSync(OUTPUT, { recursive: true });
// A browser profile of its own, so your saved settings are never touched.
const profile = mkdtempSync(join(tmpdir(), 'titan-world-test-'));

let failures = 0;
let passes = 0;

async function check(name, run) {
  try {
    const detail = await run();
    passes += 1;
    console.log(`  ok    ${name}${detail ? `  (${detail})` : ''}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL  ${name}\n        ${error instanceof Error ? error.message : error}`);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

const flatDistance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

let app = await launchApp({ userDataDir: profile });
let { page } = app;
const wait = (milliseconds) => page.waitForTimeout(milliseconds);
const elapsed = () => page.evaluate(() => window.titanWorld.engine.clock.elapsedSeconds);
const setHour = (hour) =>
  page.evaluate((h) => window.titanWorld.engine.clock.setHourOfDay(h), hour);

async function hold(keys, milliseconds) {
  for (const key of keys) await page.keyboard.down(key);
  await wait(milliseconds);
  const during = await app.status();
  for (const key of keys) await page.keyboard.up(key);
  return during;
}

/** Average brightness of the land (the lower half of the view), 0 to 255. */
async function landBrightness(name) {
  const image = await page.screenshot({ path: join(OUTPUT, `${name}.png`) });
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(64, 43);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, 64, 43);
    const pixels = context.getImageData(0, 24, 64, 14).data;
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 4) sum += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
    return sum / (pixels.length / 4);
  }, image.toString('base64'));
}

console.log('\nMain menu');
await check('opens on the main menu with the world behind it', async () => {
  expect(await page.locator('.menu.is-open').isVisible(), 'the menu is not visible');
  const { mode, render } = await app.status();
  expect(mode === 'menu', `mode is ${mode}`);
  expect(render.triangles > 10_000, `only ${render.triangles} triangles drawn`);
  await page.screenshot({ path: join(OUTPUT, 'menu.png') });
});

console.log('\nPlay mode');
await check('the Play button starts first-person mode', async () => {
  await page.locator('button[data-mode="play"]').click();
  await wait(800);
  const { mode, grounded } = await app.status();
  expect(mode === 'play', `mode is ${mode}`);
  expect(grounded, 'the player is not standing on the ground');
  expect(await page.locator('.hud.is-open').isVisible(), 'the in-game interface is not visible');
});

await check('W walks at a sensible speed', async () => {
  const before = await app.status();
  const during = await hold(['KeyW'], 2000);
  const moved = flatDistance(before.position, (await app.status()).position);
  expect(during.speed > 2 && during.speed < 4.5, `speed is ${during.speed.toFixed(2)} m/s`);
  expect(moved > 3 && moved < 9, `moved ${moved.toFixed(2)} m`);
  return `${moved.toFixed(1)} m in 2 s`;
});

await check('S, A and D move in their own directions', async () => {
  for (const key of ['KeyS', 'KeyA', 'KeyD']) {
    const before = await app.status();
    await hold([key], 700);
    const moved = flatDistance(before.position, (await app.status()).position);
    expect(moved > 0.6, `${key} moved only ${moved.toFixed(2)} m`);
  }
});

await check('Shift runs faster', async () => {
  const during = await hold(['ShiftLeft', 'KeyW'], 1500);
  expect(during.speed > 5, `speed is ${during.speed.toFixed(2)} m/s`);
  return `${during.speed.toFixed(1)} m/s`;
});

await check('Space jumps and the player lands again', async () => {
  await wait(700);
  const start = (await app.status()).clearance;
  await page.keyboard.press('Space');
  let highest = 0;
  for (let i = 0; i < 14; i += 1) {
    await wait(50);
    highest = Math.max(highest, (await app.status()).clearance - start);
  }
  await wait(900);
  const after = await app.status();
  expect(highest > 0.6 && highest < 1.6, `rose ${highest.toFixed(2)} m`);
  expect(after.grounded, 'did not land');
  return `rose ${highest.toFixed(2)} m`;
});

await check('running and jumping for 12 seconds never falls through the land', async () => {
  let lowest = Infinity;
  await page.keyboard.down('ShiftLeft');
  await page.keyboard.down('KeyW');
  for (let i = 0; i < 24; i += 1) {
    if (i % 4 === 0) await page.keyboard.press('Space');
    await wait(500);
    lowest = Math.min(lowest, (await app.status()).clearance);
  }
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  expect(lowest > 1.2, `eye height dropped to ${lowest.toFixed(2)} m above ground`);
  return `lowest eye height ${lowest.toFixed(2)} m`;
});

await check('moving the mouse turns the view', async () => {
  await page.mouse.move(640, 400);
  const before = (await app.status()).headingDegrees;
  await page.mouse.down();
  await page.mouse.move(840, 400, { steps: 8 });
  await wait(200);
  await page.mouse.up();
  const after = (await app.status()).headingDegrees;
  const turned = Math.abs(((after - before + 540) % 360) - 180);
  expect(turned > 5, `turned only ${turned.toFixed(1)} degrees`);
  return `${turned.toFixed(0)} degrees`;
});

console.log('\nSimulation clock');
await check('time advances by itself', async () => {
  const before = await elapsed();
  await wait(2000);
  const passed = (await elapsed()) - before;
  expect(passed > 60 && passed < 200, `${passed.toFixed(0)} simulated seconds passed in 2 s`);
  return `${passed.toFixed(0)} simulated seconds in 2 s`;
});

await check('P pauses everything, and P resumes it', async () => {
  await page.keyboard.press('KeyP');
  await wait(300);
  const time = await elapsed();
  const before = await app.status();
  await hold(['KeyW'], 1200);
  const after = await app.status();
  expect((await elapsed()) === time, 'the clock moved while paused');
  expect(after.simulationSteps === before.simulationSteps, 'simulation steps ran while paused');
  expect(flatDistance(before.position, after.position) < 0.01, 'the player moved while paused');
  expect((await page.locator('.sim-pause').textContent()) === 'Resume', 'the button does not say Resume');
  await page.keyboard.press('KeyP');
  await wait(500);
  expect((await elapsed()) > time, 'the clock did not resume');
});

await check('] speeds time up and [ slows it down', async () => {
  await page.keyboard.press('BracketRight');
  await page.keyboard.press('BracketRight');
  const before = await elapsed();
  await wait(2000);
  const passed = (await elapsed()) - before;
  const shown = await page.locator('.sim-scale').textContent();
  await page.keyboard.press('BracketLeft');
  await page.keyboard.press('BracketLeft');
  expect(passed > 350, `only ${passed.toFixed(0)} simulated seconds passed`);
  return `shows ${shown}, ${passed.toFixed(0)} simulated seconds in 2 s`;
});

await check('daylight changes from noon to dusk to night', async () => {
  const levels = {};
  for (const [name, hour] of [['noon', 12], ['dusk', 18.6], ['midnight', 0.1]]) {
    await setHour(hour);
    await wait(2500);
    levels[name] = await landBrightness(name);
  }
  expect(levels.noon > levels.dusk * 1.15, `noon ${levels.noon} is not clearly brighter than dusk ${levels.dusk}`);
  expect(levels.dusk > levels.midnight * 1.15, `midnight ${levels.midnight} is not clearly darker than dusk ${levels.dusk}`);
  return Object.entries(levels).map(([name, level]) => `${name} ${level.toFixed(0)}`).join(', ');
});

await check('the time-of-day slider moves the sun', async () => {
  const box = await page.locator('.day-slider').boundingBox();
  if (await page.evaluate(() => Boolean(document.pointerLockElement))) {
    await page.evaluate(() => document.exitPointerLock());
    await wait(200);
  }
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height / 2);
  await wait(400);
  const hour = await page.evaluate(() => window.titanWorld.engine.clock.hourOfDay);
  expect(Math.abs(hour - 9.6) < 0.8, `hour is ${hour.toFixed(2)}`);
  return `clicked to ${hour.toFixed(1)} h`;
});

console.log('\nObserve mode');
await check('V switches to free flight, and W and E fly', async () => {
  await page.keyboard.press('KeyV');
  await wait(400);
  const before = await app.status();
  expect(before.mode === 'observe', `mode is ${before.mode}`);
  await hold(['KeyE'], 1200);
  const risen = await app.status();
  expect(risen.position.y - before.position.y > 15, `rose only ${(risen.position.y - before.position.y).toFixed(1)} m`);
  await hold(['KeyW'], 1000);
  const moved = flatDistance(risen.position, (await app.status()).position);
  expect(moved > 12, `flew only ${moved.toFixed(1)} m`);
  return `rose ${(risen.position.y - before.position.y).toFixed(0)} m, flew ${moved.toFixed(0)} m`;
});

await check('the mouse wheel changes flight speed', async () => {
  const before = await page.evaluate(() => window.titanWorld.configuration.settings.observerSpeed);
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, -300);
  await wait(400);
  const after = await page.evaluate(() => window.titanWorld.configuration.settings.observerSpeed);
  expect(after > before * 1.2, `speed went from ${before} to ${after}`);
  return `${before.toFixed(0)} to ${after.toFixed(0)} m/s`;
});

await check('the observer still flies while the simulation is paused', async () => {
  await page.keyboard.press('KeyP');
  await wait(300);
  const time = await elapsed();
  const before = await app.status();
  await hold(['KeyS'], 900);
  const moved = flatDistance(before.position, (await app.status()).position);
  expect((await elapsed()) === time, 'the clock moved');
  await page.keyboard.press('KeyP');
  expect(moved > 10, `flew only ${moved.toFixed(1)} m`);
});

await check('clicking the land inspects it', async () => {
  await page.evaluate(() => {
    window.titanWorld.engine.rig.pitch = -0.5;
  });
  await wait(300);
  await page.mouse.click(640, 400);
  await wait(500);
  await page.mouse.click(640, 400);
  await wait(400);
  const panel = page.locator('.inspection');
  if (!(await panel.isVisible())) {
    const { position, clearance } = await app.status();
    const state = await page.evaluate(() => ({
      captured: Boolean(document.pointerLockElement),
      pitch: window.titanWorld.engine.rig.pitch,
      notice: document.querySelector('.notice').textContent,
    }));
    throw new Error(`no panel appeared: ${JSON.stringify({ ...state, position, clearance })}`);
  }
  const text = (await panel.innerText()).replace(/\s+/g, ' ');
  expect(/Elevation \d+ m/.test(text), `the panel says: ${text}`);
  await page.screenshot({ path: join(OUTPUT, 'inspect.png') });
  return text.slice(0, 60);
});

console.log('\nInterface');
await check('F3 shows the debug panel and H hides the interface', async () => {
  await page.keyboard.press('F3');
  await wait(400);
  expect(await page.locator('.debug-panel').isVisible(), 'the debug panel is not visible');
  await page.screenshot({ path: join(OUTPUT, 'debug.png') });
  await page.keyboard.press('KeyH');
  await wait(300);
  expect(!(await page.locator('.sim-panel').isVisible()), 'the interface is still visible');
  await page.keyboard.press('KeyH');
  await page.keyboard.press('F3');
  await wait(300);
  expect(await page.locator('.sim-panel').isVisible(), 'the interface did not come back');
  expect(!(await page.locator('.debug-panel').isVisible()), 'the debug panel did not close');
});

await check('M opens the menu, the world waits, and Continue returns to the same place', async () => {
  const before = await app.status();
  await page.keyboard.press('KeyM');
  await wait(600);
  expect((await app.status()).mode === 'menu', 'the menu did not open');
  const time = await elapsed();
  await wait(800);
  expect((await elapsed()) === time, 'time passed behind the menu');
  await page.locator('.mode-resume').click();
  await wait(500);
  const after = await app.status();
  expect(after.mode === 'observe', `mode is ${after.mode}`);
  expect(flatDistance(before.position, after.position) < 1, 'the position changed');
});

await check('every graphics setting works', async () => {
  const sizes = [];
  for (const level of ['balanced', 'high', 'performance']) {
    await page.evaluate(() => window.titanWorld.engine.setMode('menu'));
    await page.locator(`[data-quality="${level}"]`).click();
    await page.waitForFunction(
      (name) => window.titanWorld.engine.world.preset === name,
      await page.evaluateHandle(
        async (name) => {
          const { QUALITY_PRESETS } = await import('/src/rendering/QualityPresets.ts');
          return QUALITY_PRESETS[name];
        },
        level,
      ),
      { timeout: 60_000 },
    );
    await wait(2500);
    const { render } = await app.status();
    sizes.push(`${level} ${render.width}x${render.height}`);
  }
  return sizes.join(', ');
});

await check('a new seed creates different land', async () => {
  const sample = () =>
    page.evaluate(() =>
      [-900, -300, 300, 900].map((x) => window.titanWorld.engine.world.heightAt(x, 450)),
    );
  const before = await sample();
  await page.locator('.seed-input').fill('Northern Reach');
  await page.getByRole('button', { name: 'Create world' }).click();
  await page.waitForFunction(() => document.querySelector('#loading.is-open'), null, { timeout: 5000 });
  await page.waitForFunction(() => !document.querySelector('#loading.is-open'), null, {
    timeout: 120_000,
  });
  const after = await sample();
  expect(before.some((height, i) => Math.abs(height - after[i]) > 5), 'the land is the same');
  await page.screenshot({ path: join(OUTPUT, 'new-seed.png') });
});

console.log('\nRestarting the browser');
const problems = [...app.problems];
await check('settings are kept after closing and reopening', async () => {
  await page.evaluate(() =>
    window.titanWorld.configuration.update({ mouseSensitivity: 1.35, dayLengthMinutes: 30 }),
  );
  await wait(1500);
  const before = await page.evaluate(() => ({ ...window.titanWorld.configuration.settings }));
  await app.close();
  app = await launchApp({ userDataDir: profile });
  page = app.page;
  const after = await page.evaluate(() => ({ ...window.titanWorld.configuration.settings }));
  expect(JSON.stringify(after) === JSON.stringify(before), `before ${JSON.stringify(before)}\n        after  ${JSON.stringify(after)}`);
  expect((await page.locator('.seed-input').inputValue()) === 'Northern Reach', 'the seed box is wrong');
  return `seed "${after.worldSeed}", day length ${after.dayLengthMinutes} min`;
});

await check('no errors or warnings in the browser console', async () => {
  problems.push(...app.problems);
  expect(problems.length === 0, problems.slice(0, 8).join('\n        '));
});

await app.close();
try {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
} catch (error) {
  console.log(`Could not remove the temporary profile ${profile}: ${error}`);
}
console.log(`\n${passes} passed, ${failures} failed. Pictures: ${OUTPUT}`);
process.exitCode = failures > 0 ? 1 : 0;
