/**
 * Measures how smoothly TITAN WORLD runs at fixed places, in the installed Chrome.
 *
 *   node tests/app/measure-speed.mjs [performance|balanced|high] [seconds per place] [rounds]
 *
 * The frame limit is lifted to 60 and automatic sharpness is turned off, so the numbers show
 * how much time each picture really takes. The world is kept in a profile under
 * tests/app/output, so only the first run has to create it. A small computer gets hot and
 * slows down, so compare versions in one sitting, one after the other, and run several
 * rounds to see how much the numbers wander.
 */
import { join } from 'node:path';
import { ROOT, launchApp } from './launch.mjs';

const quality = process.argv[2] ?? 'performance';
const seconds = Number(process.argv[3] ?? 8);
const rounds = Number(process.argv[4] ?? 1);
const profile = join(ROOT, 'tests', 'app', 'output', 'speed-profile');

const app = await launchApp({ userDataDir: profile });
const { page } = app;
const wait = (milliseconds) => page.waitForTimeout(milliseconds);

console.log(`Graphics: ${quality}, ${seconds} s per place, ${rounds} round(s)`);
await page.evaluate(
  (level) => window.titanWorld.configuration.update({ quality: level, automaticSharpness: false, renderScale: null, frameLimit: 60, showDebugPanel: false }),
  quality,
);
await page.waitForFunction(
  (preset) => window.titanWorld.engine.world.preset === preset,
  await page.evaluateHandle(async (level) => {
    const { QUALITY_PRESETS } = await import('/src/rendering/QualityPresets.ts');
    return QUALITY_PRESETS[level];
  }, quality),
  { timeout: 120_000 },
);
await wait(4000);

/** Places in this world, found from its plan. */
const places = await page.evaluate(() => {
  const { world } = window.titanWorld.engine;
  const { townPlan, lake } = world.plan;
  const { plaza, wall } = townPlan;
  const [a, b] = wall.corners;
  const toward = (from, to, metres) => {
    const length = Math.hypot(to.x - from.x, to.z - from.z);
    return { x: from.x + ((to.x - from.x) / length) * metres, z: from.z + ((to.z - from.z) / length) * metres };
  };
  const wallMiddle = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const street = toward(plaza, wallMiddle, 70);
  const outside = toward(plaza, wallMiddle, Math.hypot(wallMiddle.x - plaza.x, wallMiddle.z - plaza.z) + 160);
  return [
    { name: 'market square', at: plaza, look: wallMiddle },
    { name: 'street with houses', at: street, look: plaza },
    { name: 'meadow outside the wall', at: outside, look: plaza },
    { name: 'lake shore', at: toward(lake, plaza, lake.longRadius * 0.9 + 25), look: lake },
  ];
});

/** Puts the player at a place, looking at something, and lets it settle. */
async function visit(place) {
  await page.evaluate(({ at }) => {
    const { engine } = window.titanWorld;
    const Vector = engine.eye.constructor;
    const ground = engine.world.heightAt(at.x, at.z);
    if (engine.mode !== 'observe') engine.setMode('observe');
    engine.observer.teleport(new Vector(at.x + 1, ground + 3, at.z + 1));
    engine.rig.pitch = -0.9;
  }, place);
  // The eyes move to the observer only when the next picture is drawn, and the body lands
  // where the eyes look.
  await page.waitForFunction(({ at }) => Math.hypot(window.titanWorld.engine.eye.x - at.x - 1, window.titanWorld.engine.eye.z - at.z - 1) < 0.5, place);
  await page.evaluate(({ at, look }) => {
    const { engine } = window.titanWorld;
    const ground = engine.world.heightAt(at.x, at.z);
    engine.becomePlayer();
    const reached = Math.hypot(engine.player.position.x - at.x, engine.player.position.z - at.z);
    if (reached > 6) throw new Error(`The body landed ${reached.toFixed(0)} m from the place to measure`);
    const lookGround = engine.world.heightAt(look.x, look.z);
    engine.rig.yaw = Math.atan2(-(look.x - at.x), -(look.z - at.z));
    engine.rig.pitch = Math.atan2(lookGround + 10 - (ground + 1.6), Math.hypot(look.x - at.x, look.z - at.z));
  }, place);
  await wait(2500);
}

/** Average readings over some seconds. */
async function sample(duration) {
  const readings = [];
  const end = Date.now() + duration * 1000;
  while (Date.now() < end) {
    await wait(500);
    readings.push(await app.status());
  }
  const mean = (pick) => readings.reduce((sum, reading) => sum + pick(reading), 0) / readings.length;
  const gpu = readings.map((reading) => reading.render.gpuMilliseconds).filter((value) => value !== null);
  return {
    fps: mean((r) => r.framesPerSecond),
    frame: mean((r) => r.frameMilliseconds),
    cpu: mean((r) => r.cpuMilliseconds),
    gpu: gpu.length > 0 ? gpu.reduce((a, b) => a + b, 0) / gpu.length : null,
    sky: mean((r) => r.environmentMilliseconds),
    size: `${readings.at(-1).render.width}x${readings.at(-1).render.height}`,
    calls: Math.round(mean((r) => r.render.drawCalls)),
  };
}

const format = (r) =>
  `${r.fps.toFixed(1)} fps, frame ${r.frame.toFixed(1)} ms, processor ${r.cpu.toFixed(1)} ms, graphics chip ${
    r.gpu === null ? 'not measurable' : `${r.gpu.toFixed(1)} ms`
  }, ${r.calls} draw calls, ${r.size}, sky ${r.sky.toFixed(0)} ms`;

for (let round = 1; round <= rounds; round += 1) {
  if (rounds > 1) console.log(`Round ${round}`);
  for (const place of places) {
    await visit(place);
    console.log(`  ${place.name.padEnd(24)} ${format(await sample(seconds))}`);
  }
}

if (app.problems.length > 0) console.log(`Problems in the console:\n  ${app.problems.slice(0, 6).join('\n  ')}`);
await app.close();
