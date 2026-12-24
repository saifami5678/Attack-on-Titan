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

/** The check that was running when each console problem appeared, for finding its cause. */
const problemTimes = new Map();

async function check(name, run) {
  const seen = app?.problems.length ?? 0;
  try {
    const detail = await run();
    passes += 1;
    console.log(`  ok    ${name}${detail ? `  (${detail})` : ''}`);
  } catch (error) {
    failures += 1;
    console.log(`  FAIL  ${name}\n        ${error instanceof Error ? error.message : error}`);
  }
  for (const problem of app?.problems.slice(seen) ?? []) if (!problemTimes.has(problem)) problemTimes.set(problem, name);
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
const sound = () => page.evaluate(() => structuredClone(window.titanWorld.engine.sound.status));
/** How loud the app's sound output is right now (root mean square, 0 to 1). */
const loudness = () => page.evaluate(() => window.titanWorld.engine.sound.outputLevel());

/** Puts the observer somewhere and points the view at something, in world metres. */
const fly = (from, to) =>
  page.evaluate(
    ([eye, target]) => {
      const { engine } = window.titanWorld;
      if (engine.mode !== 'observe') engine.setMode('observe');
      const Vector = engine.eye.constructor;
      engine.observer.teleport(new Vector(eye.x, eye.y, eye.z));
      const [x, y, z] = [target.x - eye.x, target.y - eye.y, target.z - eye.z];
      engine.rig.yaw = Math.atan2(-x, -z);
      engine.rig.pitch = Math.atan2(y, Math.hypot(x, z));
    },
    [from, to],
  );

/** Places in the generated world that the tests visit. */
const places = () =>
  page.evaluate(() => {
    const { world } = window.titanWorld.engine;
    const { lake, townPlan } = world.plan;
    const [a, b] = townPlan.wall.corners;
    const middle = { x: a.x * 0.6 + b.x * 0.4, z: a.z * 0.6 + b.z * 0.4 };
    const at = ({ x, z }) => ({ x, y: world.heightAt(x, z), z });
    return {
      lake: { x: lake.x, y: lake.level, z: lake.z },
      plaza: at(townPlan.plaza),
      wall: at(middle),
    };
  });

/** How far the player's feet are above the land below them, in metres. */
const feetAboveLand = () =>
  page.evaluate(() => {
    const { status, world } = window.titanWorld.engine;
    return status.body.y - world.heightAt(status.body.x, status.body.z);
  });

const angleBetween = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

async function hold(keys, milliseconds) {
  for (const key of keys) await page.keyboard.down(key);
  await wait(milliseconds);
  const during = await app.status();
  for (const key of keys) await page.keyboard.up(key);
  return during;
}

/** Average brightness of the land (the lower half of the view), 0 to 255. */
async function landBrightness(name, area = 'land') {
  const image = await page.screenshot({ path: join(OUTPUT, `${name}.png`) });
  // 'land' is the lower half of the view; 'view' is everything between the bars at the top
  // and the bottom, sky included, so that a street lamp nearby cannot outweigh the night.
  const [from, rows] = area === 'land' ? [24, 14] : [4, 34];
  return page.evaluate(async ({ data, from, rows }) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = new OffscreenCanvas(64, 43);
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0, 64, 43);
    const pixels = context.getImageData(0, from, 64, rows).data;
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 4) sum += (pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3;
    return sum / (pixels.length / 4);
  }, { data: image.toString('base64'), from, rows });
}

console.log('\nMain menu');
await check('opens on the main menu with the world behind it', async () => {
  expect(await page.locator('.menu.is-open').isVisible(), 'the menu is not visible');
  const { mode, render } = await app.status();
  expect(mode === 'menu', `mode is ${mode}`);
  expect(render.triangles > 10_000, `only ${render.triangles} triangles drawn`);
  await page.screenshot({ path: join(OUTPUT, 'menu.png') });
});

await check('sound waits for the first click, as browsers require', async () => {
  const { state } = await sound();
  expect(state === 'waiting for a click', `sound is ${state}`);
});

await check('the menu lets you choose who you are', async () => {
  for (const name of ['man', 'woman']) {
    await page.locator(`[data-character="${name}"]`).click();
    await page.waitForFunction(
      (wanted) => {
        const { engine, configuration } = window.titanWorld;
        return configuration.settings.character === wanted && engine.body.avatar?.character === wanted;
      },
      name,
      // Dressing another person takes about ten seconds on a small computer, more when it is busy.
      { timeout: 90_000 },
    );
    await wait(1200);
    await page.screenshot({ path: join(OUTPUT, `menu-${name}.png`) });
  }
});

console.log('\nPlay mode');
await check('the Play button puts you in the player\'s body', async () => {
  await page.locator('button[data-mode="play"]').click();
  await wait(1800);
  const { mode, grounded } = await app.status();
  expect(mode === 'play', `mode is ${mode}`);
  expect(grounded, 'the player is not standing on the ground');
  expect(await page.locator('.hud.is-open').isVisible(), 'the in-game interface is not visible');
});

await check('W walks at a sensible speed', async () => {
  const before = await app.status();
  const started = Date.now();
  const during = await hold(['KeyW'], 2000);
  // On a busy computer the key may be let go a little late, so this goes by the time it was held.
  const held = (Date.now() - started) / 1000;
  const moved = flatDistance(before.body, (await app.status()).body);
  expect(during.speed > 1.2 && during.speed < 1.8, `speed is ${during.speed.toFixed(2)} m/s`);
  expect(moved > 2 && moved < 1.8 * held + 0.5, `moved ${moved.toFixed(2)} m in ${held.toFixed(1)} s`);
  return `${during.speed.toFixed(2)} m/s, ${moved.toFixed(1)} m in ${held.toFixed(1)} s`;
});

await check('S, A and D walk in their own directions, and the body turns that way', async () => {
  for (const [key, side] of [['KeyS', 180], ['KeyA', -90], ['KeyD', 90]]) {
    const before = await app.status();
    const during = await hold([key], 1500);
    const { body } = await app.status();
    const went = (Math.atan2(body.x - before.body.x, before.body.z - body.z) * 180) / Math.PI;
    const wanted = before.headingDegrees + side;
    expect(flatDistance(before.body, body) > 1, `${key} moved only ${flatDistance(before.body, body).toFixed(2)} m`);
    expect(angleBetween(went, wanted) < 25, `${key} went towards ${went.toFixed(0)} instead of ${wanted.toFixed(0)} degrees`);
    expect(angleBetween(during.body.facingDegrees, wanted) < 25, `${key}: the body faces ${during.body.facingDegrees.toFixed(0)} instead of ${wanted.toFixed(0)} degrees`);
  }
});

await check('Shift runs faster', async () => {
  const during = await hold(['ShiftLeft', 'KeyW'], 1800);
  expect(during.speed > 4.6 && during.speed < 5.6, `speed is ${during.speed.toFixed(2)} m/s`);
  return `${during.speed.toFixed(1)} m/s`;
});

await check('Space jumps and the player lands again', async () => {
  await wait(900);
  const start = (await app.status()).body.y;
  // Held for a moment, and watched until the body is down again: a busy computer may draw
  // only a few pictures a second, and the jump happens on the next of them.
  await page.keyboard.down('Space');
  await wait(100);
  await page.keyboard.up('Space');
  let highest = 0;
  const started = Date.now();
  while (Date.now() - started < 3000) {
    await wait(25);
    const { body, grounded } = await app.status();
    highest = Math.max(highest, body.y - start);
    if (highest > 0.3 && grounded) break;
  }
  await wait(600);
  const after = await app.status();
  expect(highest > 0.3 && highest < 0.7, `rose ${highest.toFixed(2)} m`);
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
    lowest = Math.min(lowest, await feetAboveLand());
  }
  await page.keyboard.up('KeyW');
  await page.keyboard.up('ShiftLeft');
  expect(lowest > -0.2, `the feet were ${lowest.toFixed(2)} m above the land`);
  return `lowest feet ${lowest.toFixed(2)} m above the land`;
});

await check('C changes between third and first person, and the wheel changes the distance', async () => {
  const eyeToFeet = async () => {
    const { position, body } = await app.status();
    return { aside: flatDistance(position, body), up: position.y - body.y };
  };
  await wait(800);
  const behind = await eyeToFeet();
  await page.mouse.move(640, 400);
  await page.mouse.wheel(0, 500);
  await wait(1200);
  const further = await eyeToFeet();
  await page.mouse.wheel(0, -500);
  await page.keyboard.press('KeyC');
  await wait(1200);
  const inside = await eyeToFeet();
  await page.screenshot({ path: join(OUTPUT, 'first-person.png') });
  await page.keyboard.press('KeyC');
  await wait(1200);
  const back = await eyeToFeet();
  await page.screenshot({ path: join(OUTPUT, 'third-person.png') });
  expect(behind.aside > 1.5, `the third-person view is only ${behind.aside.toFixed(2)} m away`);
  expect(further.aside > behind.aside * 1.15, `the wheel changed the distance from ${behind.aside.toFixed(2)} to ${further.aside.toFixed(2)} m`);
  expect(inside.aside < 0.5 && inside.up > 1.4 && inside.up < 1.85, `the eyes are ${inside.up.toFixed(2)} m up and ${inside.aside.toFixed(2)} m aside`);
  expect(back.aside > 1.5, 'the view did not go back behind the player');
  return `eyes ${inside.up.toFixed(2)} m above the ground`;
});

await check('moving the mouse turns the view', async () => {
  await page.mouse.move(640, 400);
  const before = (await app.status()).headingDegrees;
  await page.mouse.down();
  await page.mouse.move(840, 400, { steps: 8 });
  await wait(200);
  await page.mouse.up();
  const turned = angleBetween((await app.status()).headingDegrees, before);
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
  expect(flatDistance(before.body, after.body) < 0.01, 'the player moved while paused');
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
  const views = {};
  const waits = [];
  for (const [name, hour] of [['noon', 12], ['dusk', 18.6], ['midnight', 0.1]]) {
    await setHour(hour);
    // The sky is calculated in a worker, which takes a few seconds on a small, hot computer.
    const started = Date.now();
    await page.waitForFunction(() => window.titanWorld.engine.world.lightFollowsClock, null, { timeout: 30_000 });
    waits.push(Date.now() - started);
    await wait(1500);
    levels[name] = await landBrightness(name);
    views[name] = await landBrightness(name, 'view');
  }
  expect(levels.noon > levels.dusk * 1.15, `noon ${levels.noon} is not clearly brighter than dusk ${levels.dusk}`);
  // The sky at dusk is still bright, while a street lamp may light the ground beside the
  // player at night: so night is judged by the whole view.
  expect(views.dusk > views.midnight * 1.15, `midnight ${views.midnight} is not clearly darker than dusk ${views.dusk} (whole view)`);
  const shown = Object.entries(levels).map(([name, level]) => `${name} ${level.toFixed(0)}`).join(', ');
  return `${shown}; light followed after ${waits.map((ms) => (ms / 1000).toFixed(1)).join(', ')} s`;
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

console.log('\nSound');
await check('sound started with the first click and every recording loaded', async () => {
  await page.waitForFunction(
    () => {
      const { loaded, expected, failed } = window.titanWorld.engine.sound.status;
      return expected > 0 && (loaded === expected || failed.length > 0);
    },
    null,
    { timeout: 30_000 },
  );
  const { state, loaded, expected, failed } = await sound();
  expect(state === 'running', `sound is ${state}`);
  expect(failed.length === 0, `could not load: ${failed.join(', ')}`);
  return `${loaded} of ${expected} recordings`;
});

await check('walking and running are heard, with steps that match the ground', async () => {
  // Notes the ground below each foot at the moment it lands, next to the sound it made.
  await page.evaluate(() => {
    const { sound: system, world } = window.titanWorld.engine;
    window.heardSteps = [];
    system.footfall = (spot, speed, waterDepth) => {
      const ground = world.describeGround(spot.x, spot.z);
      Object.getPrototypeOf(system).footfall.call(system, spot, speed, waterDepth);
      const raised = !ground || spot.y > ground.height + 0.25;
      window.heardSteps.push({ kind: raised ? 'a building' : ground.kind, waterDepth, heard: system.status.lastStep });
    };
  });
  let level = 0;
  await page.keyboard.down('KeyW');
  for (let i = 0; i < 8; i += 1) {
    await wait(250);
    level = Math.max(level, await loudness());
  }
  await page.keyboard.up('KeyW');
  await wait(400);
  const steps = await page.evaluate(() => {
    delete window.titanWorld.engine.sound.footfall;
    return window.heardSteps;
  });
  const right = {
    Meadow: 'grass', 'Mossy hillside': 'grass', 'Bare rock': 'stone', 'Cobbled street': 'stone', 'a building': 'stone',
    'Dirt road': 'dirt', 'Forest floor': 'dirt', Snow: 'snow', 'Loose stones': 'gravel',
  };
  const dry = steps.filter((step) => step.waterDepth === 0);
  expect(dry.length >= 2, `only ${dry.length} footsteps on dry ground in 2 s`);
  const wrong = dry.find((step) => step.heard !== right[step.kind]);
  expect(!wrong, `a step on ${wrong?.kind} sounded like ${wrong?.heard}`);
  expect(level > 0.002, `the output is silent (${level})`);
  const pairs = new Set(dry.map((step) => `${step.kind}: ${step.heard}`));
  return `${dry.length} steps, ${[...pairs].join(', ')}`;
});

await check('birds sing at dawn, crickets chirp at night', async () => {
  await setHour(5.4);
  await wait(2500);
  const dawn = (await sound()).levels;
  await setHour(23.5);
  await wait(2500);
  const night = (await sound()).levels;
  await setHour(10);
  expect(dawn.dawnChorus > 0.05, `the dawn chorus is at ${dawn.dawnChorus}`);
  expect(night.dawnChorus < 0.02, `the dawn chorus still sings at night (${night.dawnChorus})`);
  expect(night.crickets > 0.05, `the crickets are at ${night.crickets}`);
  expect(dawn.breeze > 0.05, `the wind is at ${dawn.breeze}`);
  return `dawn chorus ${dawn.dawnChorus.toFixed(2)}, crickets ${night.crickets.toFixed(2)}, wind ${dawn.breeze.toFixed(2)}`;
});

await check('music plays after its silence and stops when switched off', async () => {
  await page.evaluate(() => window.titanWorld.engine.sound.endMusicSilence());
  await page.waitForFunction(() => window.titanWorld.engine.sound.status.music.state === 'playing', null, { timeout: 5000 });
  await wait(2500);
  const playing = await sound();
  expect(playing.music.problems.length === 0, playing.music.problems.join(', '));
  await page.evaluate(() => window.titanWorld.configuration.update({ musicOn: false }));
  await wait(3500);
  const stopped = await sound();
  await page.evaluate(() => window.titanWorld.configuration.update({ musicOn: true }));
  expect(stopped.music.state === 'resting', `the music is ${stopped.music.state}`);
  return `played "${playing.music.piece}"`;
});

await check('the world falls silent while paused', async () => {
  await page.evaluate(() => window.titanWorld.configuration.update({ musicOn: false }));
  await wait(3200);
  const running = await loudness();
  await page.keyboard.press('KeyP');
  await wait(2000);
  const paused = await loudness();
  await page.keyboard.press('KeyP');
  await page.evaluate(() => window.titanWorld.configuration.update({ musicOn: true }));
  expect(running > 0.0005, `the world is silent even when running (${running})`);
  expect(paused < running * 0.05, `paused ${paused}, running ${running}`);
  return `output ${running.toFixed(4)} running, ${paused.toFixed(5)} paused`;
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

console.log('\nBecoming the player');
const { lake, plaza, wall } = await places();

await check('B puts you into the body at the place you point at', async () => {
  await fly({ x: plaza.x + 45, y: plaza.y + 60, z: plaza.z + 30 }, { x: plaza.x + 8, y: plaza.y, z: plaza.z + 5 });
  await wait(1500);
  await page.keyboard.press('KeyB');
  await wait(3500);
  const { mode, body, grounded, position } = await app.status();
  await page.screenshot({ path: join(OUTPUT, 'plaza.png') });
  expect(mode === 'play', `mode is ${mode}`);
  expect(grounded, 'the player is not standing');
  const off = flatDistance(body, { x: plaza.x + 8, z: plaza.z + 5 });
  expect(off < 6, `landed ${off.toFixed(1)} m away from the place`);
  expect(flatDistance(position, body) < 9, 'the view is not with the player');
  return `${off.toFixed(1)} m from the aim, after flying 80 m`;
});

await check('V leaves the body standing there, and V returns to it', async () => {
  const before = (await app.status()).body;
  await page.keyboard.press('KeyV');
  await wait(900);
  await hold(['KeyW', 'KeyE'], 1500);
  const away = await app.status();
  expect(away.mode === 'observe', `mode is ${away.mode}`);
  expect(flatDistance(away.body, before) < 0.1, 'the body walked away');
  expect(flatDistance(away.position, before) > 10, 'the observer did not fly away');
  await page.keyboard.press('KeyV');
  await wait(2800);
  const back = await app.status();
  expect(back.mode === 'play', `mode is ${back.mode}`);
  expect(flatDistance(back.position, back.body) < 9, 'the view did not return to the body');
});

await check('the top of the great wall carries the player', async () => {
  await fly({ x: wall.x + 6, y: wall.y + 70, z: wall.z + 4 }, wall);
  await wait(1200);
  await page.keyboard.press('KeyB');
  await wait(3000);
  const height = await feetAboveLand();
  const { grounded } = await app.status();
  await page.screenshot({ path: join(OUTPUT, 'wall-top.png') });
  expect(grounded, 'the player is not standing');
  expect(height > 6, `stands only ${height.toFixed(1)} m above the land`);
  return `${height.toFixed(1)} m above the land`;
});

await check('the player swims in the lake and keeps the head above water', async () => {
  await fly({ x: lake.x, y: lake.y + 40, z: lake.z + 12 }, lake);
  await wait(1200);
  await page.keyboard.press('KeyB');
  await wait(3500);
  const before = (await app.status()).body;
  expect(before.medium === 'water', `the body is on ${before.medium}`);
  const splashes = (await sound()).splashes;
  const during = await hold(['KeyW'], 3000);
  const { body } = await app.status();
  await page.screenshot({ path: join(OUTPUT, 'swimming.png') });
  const moved = flatDistance(before, body);
  expect(moved > 1.5 && moved < 4, `swam ${moved.toFixed(1)} m in 3 s`);
  expect(body.waterDepth > 1.2 && body.waterDepth < 1.65, `the water reaches ${body.waterDepth.toFixed(2)} m up`);
  const strokes = (await sound()).splashes - splashes;
  expect(strokes >= 2, `only ${strokes} swimming strokes were heard`);
  return `${during.speed.toFixed(2)} m/s, ${strokes} strokes heard`;
});

await check('the lake shore and the river are heard from where they are', async () => {
  // The middle of the lake is far from every shore; the bank of the river is right beside it.
  const lakeMiddle = (await sound()).levels.lake;
  const bank = await page.evaluate(() => {
    const { river } = window.titanWorld.engine.world.plan;
    const point = river[Math.floor(river.length / 2)];
    return { x: point.x + point.halfWidth + 4, z: point.z, level: point.level };
  });
  const ground = await page.evaluate(({ x, z }) => window.titanWorld.engine.world.heightAt(x, z), bank);
  await fly({ x: bank.x, y: Math.max(ground, bank.level) + 1.7, z: bank.z }, { x: bank.x - 20, y: bank.level, z: bank.z });
  await wait(2500);
  const atRiver = (await sound()).levels;
  // Back into the swimmer's body, as the following tests expect.
  await page.keyboard.press('KeyV');
  await wait(2800);
  expect(atRiver.river > 0.25, `the river is at ${atRiver.river} on its bank`);
  return `lake ${lakeMiddle.toFixed(2)} from its middle, river ${atRiver.river.toFixed(2)} on its bank`;
});

await page.keyboard.press('KeyV');
await wait(900);

console.log('\nTownspeople');
await check('townspeople go about their day in the town', async () => {
  await setHour(10);
  await wait(2000);
  await fly({ x: plaza.x + 26, y: plaza.y + 1.7, z: plaza.z + 4 }, { x: plaza.x, y: plaza.y + 1.2, z: plaza.z });
  await wait(2500);
  await page.screenshot({ path: join(OUTPUT, 'townspeople.png') });
  const { townspeople: people } = await app.status();
  expect(people.total > 150, `only ${people.total} people live in the town`);
  expect(people.outside > people.total * 0.4, `only ${people.outside} are outside at 10:00`);
  expect(people.walking > 5, `only ${people.walking} are walking`);
  expect(people.drawn > 10 && people.detailed > 0, `${people.drawn} are drawn, ${people.detailed} in detail`);
  return `${people.outside} of ${people.total} outside, ${people.walking} walking, ${people.drawn} drawn`;
});

await check('a townsperson can be inspected, and the others walk on', async () => {
  const target = await page.evaluate(() => {
    const { engine } = window.titanWorld;
    const { eye } = engine;
    const away = (p) => Math.hypot(p.x - eye.x, p.z - eye.z);
    const [person] = engine.world.population.people
      .filter((p) => p.shown > 0.99 && !p.path && away(p) > 3)
      .sort((a, b) => away(a) - away(b));
    return { x: person.x, y: person.y + 1.2 * person.resident.looks.size, z: person.z };
  });
  // From close beside them, so that nobody stands in between.
  await fly({ x: target.x + 2.2, y: target.y + 0.3, z: target.z + 1.3 }, target);
  await wait(800);
  await page.evaluate(() => window.titanWorld.engine.inspect());
  await wait(400);
  const text = (await page.locator('.inspection').innerText()).replace(/\s+/g, ' ');
  await page.screenshot({ path: join(OUTPUT, 'townsperson.png') });
  expect(/Townsperson|Market seller|Craftsperson|Guard|Farmer/.test(text), `the panel says: ${text}`);
  const walkers = () =>
    page.evaluate(() =>
      window.titanWorld.engine.world.population.people
        .filter((p) => p.path && p.shown > 0.99)
        .slice(0, 20)
        .map(({ id, x, z }) => ({ id, x, z })),
    );
  const before = await walkers();
  await wait(3000);
  const after = await walkers();
  const moved = before.filter((a) => {
    const b = after.find((other) => other.id === a.id);
    return b && flatDistance(a, b) > 1;
  }).length;
  expect(moved > 3, `only ${moved} of ${before.length} walkers moved in 3 s`);
  return `${text.slice(0, 48)}; ${moved} of ${before.length} walkers moved`;
});

console.log('\nTitans');
/**
 * The Titan nearest to the observer that is fully there and stands in the open, where no tree,
 * wall or hill hides it from in front and the ground before and behind it is open, outside the
 * walls; else simply the nearest. A Titan staring at the great wall does not count: the places
 * in front of it are in the town, behind the wall. Titans walk on real seconds, so where they
 * are differs from one run to the next.
 */
const nearestTitan = () =>
  page.evaluate(() => {
    const { engine } = window.titanWorld;
    const { eye, world, physics } = engine;
    const { land } = world.titans;
    const Vector = eye.constructor;
    const away = (t) => Math.hypot(t.x - eye.x, t.z - eye.z);
    const active = world.titans.titans.filter((t) => t.active && t.shown > 0.99).sort((a, b) => away(a) - away(b));
    const unhidden = (from, to) => {
      const direction = new Vector(to.x - from.x, to.y - from.y, to.z - from.z);
      const length = direction.length();
      const start = new Vector(from.x, from.y, from.z);
      direction.normalize();
      return world.treeOnRay(start, direction, length) === null && physics.castRay(start, direction, length) === null;
    };
    // The places that the checks below look from and stand at.
    const inTheOpen = (t) => {
      const ahead = (metres, side) => {
        const x = t.x - Math.sin(t.yaw) * metres + side;
        const z = t.z - Math.cos(t.yaw) * metres;
        return { x, y: world.heightAt(x, z) + 1.6, z };
      };
      const chest = { x: t.x, y: t.y + 0.55 * t.height, z: t.z };
      const view = ahead(2.2 * t.height + 8, 0);
      view.y = Math.max(view.y, t.y + 0.6 * t.height);
      const spot = ahead(16, 3);
      const behind = ahead(-(12 + 0.3 * t.height), 0);
      const open = (p) => land.canopyAt(p.x, p.z) < 0.15 && land.isOpen(p.x, p.z) && !land.wall.isInside(p.x, p.z);
      return land.canopyAt(t.x, t.z) < 0.15 && open(spot) && open(behind) && !land.wall.isInside(view.x, view.z) && unhidden(view, chest) && unhidden(spot, chest);
    };
    const titan = active.find(inTheOpen) ?? active[0];
    return titan && { id: titan.id, x: titan.x, y: titan.y, z: titan.z, height: titan.height, yaw: titan.yaw, count: active.length, open: inTheOpen(titan) };
  });

await check('Titans roam outside the walls, and one can be seen and inspected', async () => {
  const titan = await nearestTitan();
  expect(titan, 'there is no Titan in the land');
  expect(titan.count >= 10 && titan.count <= 20, `${titan.count} Titans are in the land`);
  // Hold the world still, then look at the Titan from in front of it.
  await page.evaluate(() => window.titanWorld.engine.clock.setPaused(true));
  try {
    const away = 2.2 * titan.height + 8;
    const eye = { x: titan.x - Math.sin(titan.yaw) * away, z: titan.z - Math.cos(titan.yaw) * away };
    eye.y = Math.max(titan.y + 0.6 * titan.height, (await page.evaluate(({ x, z }) => window.titanWorld.engine.world.heightAt(x, z), eye)) + 2);
    await fly(eye, { x: titan.x, y: titan.y + 0.55 * titan.height, z: titan.z });
    await wait(1500);
    await page.screenshot({ path: join(OUTPUT, 'titan.png') });
    const { titans } = await app.status();
    expect(titans.drawn > 0, `no Titan is drawn${titan.open ? '' : ' (no Titan stood in the open)'}`);
    await page.evaluate(() => window.titanWorld.engine.inspect());
    await wait(400);
    const text = (await page.locator('.inspection').innerText()).replace(/\s+/g, ' ');
    expect(/Titan/.test(text), `the panel says: ${text}${titan.open ? '' : ' (no Titan stood in the open)'}`);
    const outside = await page.evaluate(() => {
      const { titans } = window.titanWorld.engine.world;
      return titans.titans.filter((t) => t.active).every((t) => !titans.land.wall.isInside(t.x, t.z));
    });
    expect(outside, 'a Titan is inside the walls');
    // How long the map of where Titans may walk takes to make here, while the world opens.
    const landMs = await page.evaluate(() => {
      const { world } = window.titanWorld.engine;
      const Land = world.titans.land.constructor;
      const started = performance.now();
      new Land(world.data, world.plan);
      return performance.now() - started;
    });
    return `${titan.count} Titans; ${titans.drawn} drawn; land map ${landMs.toFixed(0)} ms; ${text.slice(0, 60)}${titan.open ? '' : ' (no Titan stood in the open)'}`;
  } finally {
    // Whatever happened, the world runs on for the checks after this one.
    await page.evaluate(() => window.titanWorld.engine.clock.setPaused(false));
  }
});

await check('a Titan catches a player who stands still; they wake up safe inside the walls', async () => {
  const titan = await nearestTitan();
  // In front of the Titan, a little to the side, so that it has to turn and reach.
  const spot = { x: titan.x - Math.sin(titan.yaw) * 16 + 3, z: titan.z - Math.cos(titan.yaw) * 16 };
  spot.y = await page.evaluate(({ x, z }) => window.titanWorld.engine.world.heightAt(x, z), spot);
  await fly({ x: spot.x + 3, y: spot.y + 4, z: spot.z + 3 }, spot);
  await wait(300);
  await page.evaluate(() => window.titanWorld.engine.becomePlayer());
  await wait(300);
  expect((await app.status()).mode === 'play', 'the player was not placed in front of the Titan');
  const started = Date.now();
  await page.waitForFunction(() => window.titanWorld.engine.status.caught, null, { timeout: 60_000 }).catch(() => {
    throw new Error(`not caught within 60 s${titan.open ? '' : '; no Titan stood in the open'}`);
  });
  const caughtAfter = (Date.now() - started) / 1000;
  await wait(1250);
  const dark = await landBrightness('caught');
  await page.waitForFunction(() => !window.titanWorld.engine.status.caught, null, { timeout: 10_000 });
  await wait(600);
  const awake = await page.evaluate(() => {
    const { engine } = window.titanWorld;
    const { body, titans, mode } = engine.status;
    return {
      inside: engine.world.titans.land.wall.isInside(body.x, body.z),
      following: titans.following,
      mode,
      notice: document.querySelector('.notice')?.textContent ?? '',
    };
  });
  const light = await landBrightness('woken-up');
  expect(dark < 12, `the picture is not dark while caught (${dark.toFixed(0)})`);
  expect(awake.inside, 'the player did not wake up inside the walls');
  expect(awake.mode === 'play', `the mode is ${awake.mode}`);
  expect(awake.following === 0, `${awake.following} Titans still follow the player`);
  expect(/inside the walls/.test(awake.notice), `the notice says: ${awake.notice}`);
  expect(light > dark + 20, `the picture did not come back (${light.toFixed(0)})`);
  return `caught after ${caughtAfter.toFixed(0)} s; brightness ${dark.toFixed(0)} while dark, ${light.toFixed(0)} after waking`;
});

console.log('\nGrapple gear');
/** Points the view at a place in the world. */
const lookAt = (target) =>
  page.evaluate((t) => {
    const { engine } = window.titanWorld;
    const [x, y, z] = [t.x - engine.eye.x, t.y - engine.eye.y, t.z - engine.eye.z];
    engine.rig.yaw = Math.atan2(-x, -z);
    engine.rig.pitch = Math.atan2(y, Math.hypot(x, z));
  }, target);

await check('a hook holds on the great wall and pulls the player up onto its walkway', async () => {
  // A plain stretch of the wall, without a gate or stairs, and open ground in front of it.
  const place = await page.evaluate(() => {
    const { engine } = window.titanWorld;
    const { world, physics } = engine;
    const Vector = engine.eye.constructor;
    const { wall: town, plaza: middle } = world.plan.townPlan;
    const busy = new Set([...town.gates.map((gate) => gate.section), ...town.stairSections]);
    for (let i = 0; i < town.corners.length; i += 1) {
      if (busy.has(i)) continue;
      const [a, b] = [town.corners[i], town.corners[(i + 1) % town.corners.length]];
      const wall = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      const top = physics.castRay(new Vector(wall.x, 400, wall.z), new Vector(0, -1, 0), 400);
      if (!top || top.thing !== 'great wall') continue;
      const inward = new Vector(middle.x - wall.x, 0, middle.z - wall.z).normalize();
      for (const distance of [14, 18, 22, 11, 26]) {
        const x = wall.x + inward.x * distance;
        const z = wall.z + inward.z * distance;
        const y = world.heightAt(x, z);
        const below = physics.castRay(new Vector(x, y + 40, z), new Vector(0, -1, 0), 45);
        if (!below || below.thing !== 'ground' || below.point.y > y + 0.3) continue;
        // Nothing in the way from there to the wall's face, low or high.
        const toward = inward.clone().negate();
        const low = physics.castRay(new Vector(x, y + 1.6, z), toward, distance + 5);
        const high = physics.castRay(new Vector(x, top.point.y - 1.5, z), toward, distance + 5);
        if (low?.thing !== 'great wall' || high?.thing !== 'great wall') continue;
        return { spot: { x, y, z }, walkway: top.point.y, face: high.point };
      }
    }
    return null;
  });
  expect(place !== null, 'no plain stretch of the wall with open ground before it');
  const { spot, walkway, face } = place;
  // Coming from Play mode, the view first glides out of the body; B waits until it is done.
  await fly({ x: spot.x + 2, y: spot.y + 6, z: spot.z + 2 }, spot);
  await wait(1500);
  await page.evaluate(() => window.titanWorld.engine.becomePlayer());
  await wait(1800);
  // Turning the view swings the camera round behind the player, which moves the eye: aim again.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await lookAt(face);
    await wait(500);
    if ((await app.status()).gear.aim === 'holds') break;
  }
  const before = await app.status();
  expect(before.mode === 'play', `mode is ${before.mode}`);
  expect(flatDistance(before.body, spot) < 4, `the player landed ${flatDistance(before.body, spot).toFixed(0)} m from the spot`);
  expect(before.gear.aim === 'holds', `the mark says a hook ${before.gear.aim}`);
  await page.keyboard.down('KeyQ');
  await page.keyboard.down('Space');
  let held = false;
  let highest = -Infinity;
  // Gas refills quickly on the ground inside the walls, so the lowest it went is what counts.
  let lowestGas = 1;
  let pictured = false;
  const started = Date.now();
  // A busy computer draws few pictures and the world then runs slower than the clock, so
  // this waits until the player stands on the walkway, or at most 15 seconds.
  while (Date.now() - started < 15_000) {
    await wait(250);
    const { gear, body, grounded } = await app.status();
    held ||= gear.left === 'holding';
    highest = Math.max(highest, body.y);
    lowestGas = Math.min(lowestGas, gear.gas);
    if (!pictured && Date.now() - started > 900) {
      pictured = true;
      await page.screenshot({ path: join(OUTPUT, 'gear-climbing.png') });
    }
    if (held && grounded && gear.left !== 'holding' && Math.abs(body.y - walkway) < 1.5) break;
  }
  await page.keyboard.up('Space');
  await page.keyboard.up('KeyQ');
  await wait(600);
  const after = await app.status();
  await page.screenshot({ path: join(OUTPUT, 'gear-on-the-wall.png') });
  expect(held, 'the hook never held');
  expect(after.grounded, 'the player is not standing');
  expect(Math.abs(after.body.y - walkway) < 1.5, `the feet are at ${after.body.y.toFixed(1)} m (at most ${highest.toFixed(1)} m), the walkway at ${walkway.toFixed(1)} m`);
  expect(lowestGas < 1, 'no gas was used to reel in');
  return `up ${(walkway - spot.y).toFixed(0)} m onto the walkway; gas went down to ${(lowestGas * 100).toFixed(0)}%`;
});

await check('the gear is heard, and the mark shows when a hook would not reach', async () => {
  const { hookShots, hookBites } = await sound();
  expect(hookShots >= 1, 'no hook was heard leaving its reel');
  expect(hookBites >= 1, 'no hook was heard biting');
  await page.evaluate(() => {
    window.titanWorld.engine.rig.pitch = 1.2;
  });
  await wait(500);
  const { gear } = await app.status();
  expect(gear.aim === 'out of reach', `aiming at the sky, the mark says a hook ${gear.aim}`);
  return `${hookShots} hooks fired, ${hookBites} arrived`;
});

console.log('\nKnives');
await check('the knives slash at F; behind a Titan, hooked to its neck, they cut it', async () => {
  // A Titan in the open that stands still and pays the player no attention.
  const titan = await nearestTitan();
  expect(titan, 'there is no Titan in the land');
  await page.evaluate((id) => {
    const { titans } = window.titanWorld.engine.world;
    titans.forget(10_000);
    const t = titans.titans.find((candidate) => candidate.id === id);
    Object.assign(t, { state: 'rest', timer: 10_000, speed: 0 });
  }, titan.id);
  const nape = () =>
    page.evaluate((id) => {
      const { titans } = window.titanWorld.engine.world;
      return titans.napeOf(titans.titans.find((t) => t.id === id));
    }, titan.id);
  const cuts = () => page.evaluate((id) => window.titanWorld.engine.world.titans.titans.find((t) => t.id === id).cuts, titan.id);
  // Behind it, on the ground.
  const back = 12 + 0.3 * titan.height;
  const spot = { x: titan.x + Math.sin(titan.yaw) * back, z: titan.z + Math.cos(titan.yaw) * back };
  spot.y = await page.evaluate(({ x, z }) => window.titanWorld.engine.world.heightAt(x, z), spot);
  await fly({ x: spot.x, y: spot.y + 5, z: spot.z }, spot);
  await page.waitForFunction((s) => Math.hypot(window.titanWorld.engine.eye.x - s.x, window.titanWorld.engine.eye.z - s.z) < 1, spot);
  await wait(500);
  await page.evaluate(() => window.titanWorld.engine.becomePlayer());
  await wait(1500);
  expect((await app.status()).mode === 'play', 'the player was not placed behind the Titan');
  // A slash in the air: heard, and nothing is cut.
  try {
    const heard = (await sound()).knifeSounds;
    await page.keyboard.press('KeyF');
    await wait(900);
    expect((await sound()).knifeSounds > heard, 'no slash was heard');
    expect((await cuts()) === 0, 'a slash in the air cut the Titan');
    // A hook in the back of its neck, reeled in. Turning the view swings the camera round
    // behind the player, which moves the eye, so it aims again until the view points at the
    // neck and the mark says it holds (the land behind the Titan holds too).
    let aim = '';
    let off = Infinity;
    for (let attempt = 0; attempt < 10 && (aim !== 'holds' || off > 0.02); attempt += 1) {
      await lookAt(await nape());
      await wait(500);
      aim = (await app.status()).gear.aim;
      off = await page.evaluate((id) => {
        const { engine } = window.titanWorld;
        const { titans } = engine.world;
        const at = titans.napeOf(titans.titans.find((t) => t.id === id));
        const to = new engine.eye.constructor(at.x - engine.eye.x, at.y - engine.eye.y, at.z - engine.eye.z);
        return engine.rig.forward.angleTo(to);
      }, titan.id);
    }
    if (aim !== 'holds' || off > 0.02) await page.screenshot({ path: join(OUTPUT, 'knives-aim.png') });
    expect(off <= 0.02, `the view could not be turned to the back of the neck (${off.toFixed(2)} rad away)`);
    expect(aim === 'holds', `aimed at the back of the neck, the mark says a hook ${aim}`);
    await page.keyboard.down('KeyE');
    await page.keyboard.down('Space');
    let near = Infinity;
    const started = Date.now();
    while (Date.now() - started < 15_000) {
      await wait(250);
      const at = await nape();
      await lookAt(at);
      const { body } = await app.status();
      near = Math.hypot(body.x - at.x, body.y + 1.4 - at.y, body.z - at.z);
      if (near < 2.6) break;
    }
    await page.keyboard.up('Space');
    expect(near < 2.6, `the hook brought the player no nearer than ${near.toFixed(1)} m to the back of the neck`);
    expect((await app.status()).gear.right === 'holding', 'the hook let go of the Titan');
    for (let i = 0; i < 3 && (await cuts()) === 0; i += 1) {
      await lookAt(await nape());
      await page.keyboard.press('KeyF');
      await wait(900);
    }
    await page.keyboard.up('KeyE');
    await page.screenshot({ path: join(OUTPUT, 'knives-cut.png') });
    const notice = await page.evaluate(() => document.querySelector('.notice')?.textContent ?? '');
    const made = await cuts();
    expect(made >= 1, `no cut landed; the notice says: ${notice}`);
    expect(/back of the neck|falls/.test(notice), `the notice says: ${notice}`);
    return `a ${titan.height.toFixed(0)} m Titan; "${notice}"`;
  } finally {
    // Whatever happened, let go of the keys and let the Titans notice people again.
    await page.keyboard.up('Space');
    await page.keyboard.up('KeyE');
    await page.evaluate(() => window.titanWorld.engine.world.titans.forget(0));
  }
});

console.log('\nHomes');
await check('a door opens as the player walks up to a house, and the player walks in', async () => {
  await setHour(11);
  // A house near the market square with open, level ground before its front door.
  const target = await page.evaluate(() => {
    const { engine } = window.titanWorld;
    const { world, physics } = engine;
    const Vector = engine.eye.constructor;
    const { plaza } = world.plan.townPlan;
    const houses = [...world.houses.list].sort((a, b) => Math.hypot(a.x - plaza.x, a.z - plaza.z) - Math.hypot(b.x - plaza.x, b.z - plaza.z));
    for (const house of houses.slice(0, 80)) {
      const [door] = world.houses.doorwaysOf(house);
      const out = new Vector(door.outX, 0, door.outZ);
      const spot = { x: door.x + out.x * 3.2, z: door.z + out.z * 3.2 };
      const ground = world.heightAt(spot.x, spot.z);
      if (ground === null || Math.abs(ground - house.y) > 0.4) continue;
      const hit = physics.castRay(new Vector(spot.x, house.y + 1.2, spot.z), out.clone().negate(), 6);
      if (!hit || hit.distance < 2.6) continue;
      return { number: house.number, spot: { x: spot.x, y: ground, z: spot.z }, yaw: Math.atan2(out.x, out.z) };
    }
    return null;
  });
  expect(target, 'no house near the market square has open ground before its door');
  await fly({ x: target.spot.x, y: target.spot.y + 4, z: target.spot.z }, target.spot);
  await page.waitForFunction((s) => Math.hypot(window.titanWorld.engine.eye.x - s.x, window.titanWorld.engine.eye.z - s.z) < 1, target.spot);
  await wait(500);
  await page.evaluate(() => window.titanWorld.engine.becomePlayer());
  await page.waitForFunction(() => window.titanWorld.engine.status.mode === 'play', null, { timeout: 20_000 });
  // The view glides down to the body and tilts on the way: face the door once it has arrived.
  await page.waitForFunction(() => !window.titanWorld.engine.glide.active, null, { timeout: 20_000 });
  await page.evaluate((yaw) => Object.assign(window.titanWorld.engine.rig, { yaw, pitch: -0.08 }), target.yaw);
  const doorAngle = () => page.evaluate((n) => Math.max(0, ...window.titanWorld.engine.world.doorAngles(n)), target.number);
  expect((await doorAngle()) === 0, 'the door was open before anybody came');
  const started = Date.now();
  let opened = 0;
  let inside = false;
  await page.keyboard.down('KeyW');
  try {
    while (Date.now() - started < 20_000 && !inside) {
      await wait(100);
      opened = Math.max(opened, await doorAngle());
      inside = await page.evaluate(() => {
        const { engine } = window.titanWorld;
        const { body } = engine.status;
        return engine.world.isIndoors(body.x, body.y + 1, body.z);
      });
    }
  } finally {
    await page.keyboard.up('KeyW');
  }
  const seconds = (Date.now() - started) / 1000;
  await wait(1500);
  await page.screenshot({ path: join(OUTPUT, 'home-inside.png') });
  const { houseRooms } = await app.status();
  expect(opened > 1, `the door opened only to ${opened.toFixed(2)} rad`);
  expect(inside, 'the player did not get inside the house');
  expect(houseRooms > 0, 'no house nearby has rooms');
  return `house ${target.number}: the door swung to ${opened.toFixed(2)} rad, inside after ${seconds.toFixed(1)} s`;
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
  expect(after.mode === before.mode, `mode is ${after.mode}, was ${before.mode}`);
  expect(flatDistance(before.position, after.position) < 1, 'the position changed');
});

await check('every graphics setting works', async () => {
  const sizes = [];
  for (const level of ['balanced', 'high', 'lowest', 'performance']) {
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
  // Creating a world takes half a minute on a small computer, and much longer while it is busy.
  await page.waitForFunction(() => !document.querySelector('#loading.is-open'), null, {
    timeout: 300_000,
  });
  const after = await sample();
  expect(before.some((height, i) => Math.abs(height - after[i]) > 5), 'the land is the same');
  await page.screenshot({ path: join(OUTPUT, 'new-seed.png') });
});

console.log('\nRestarting the browser');
const problems = [...app.problems];
await check('settings are kept after closing and reopening', async () => {
  await page.evaluate(() =>
    window.titanWorld.configuration.update({
      mouseSensitivity: 1.35, dayLengthMinutes: 30, character: 'man', view: 'first',
    }),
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
  const counted = new Map();
  for (const problem of problems) counted.set(problem, (counted.get(problem) ?? 0) + 1);
  const listed = [...counted].map(([problem, times]) => `${problem}${times > 1 ? ` (${times} times)` : ''}${problemTimes.has(problem) ? `, during "${problemTimes.get(problem)}"` : ''}`);
  expect(problems.length === 0, listed.slice(0, 8).join('\n        '));
});

await app.close();
try {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
} catch (error) {
  console.log(`Could not remove the temporary profile ${profile}: ${error}`);
}
console.log(`\n${passes} passed, ${failures} failed. Pictures: ${OUTPUT}`);
process.exitCode = failures > 0 ? 1 : 0;
