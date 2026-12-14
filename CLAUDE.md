# TITAN WORLD: guide for developers and AI assistants

A long-term, modular 3D world simulator. Three.js, strict TypeScript, Vite, Rapier
physics, IndexedDB. WebGL2 now; WebGPU may follow. Runs on Windows PCs.

## Rules from the project owner

- Keep Three.js. Do not replace it with Unreal, Unity or another engine.
- The owner is a beginner: explain in plain language, say which files changed, and give
  clear steps to run and check things.
- Ask before deleting files, overwriting unrelated work, or running destructive commands.
- Explain why a new dependency is needed before installing it. The budget is S$0.
- Never say a feature works unless it was tested. No placeholder functions that pretend.
- Check the installed library version before using an API. Do not invent methods.
- Finish one phase at a time and wait for approval before starting the next.
- The app must run after every phase.
- Original content only. No copyrighted characters, places, artwork, models or music, and
  no claim of a licence, unless the owner confirms the rights were obtained. Keep the
  code modular so licensed content could be added later.
- Graphics should look as realistic as the target computer allows.

## Phases

1. **Core engine** (done: see README)
2. World generation
3. Streaming
4. Settlements
5. Creatures
6. Population
7. Advanced simulation
8. Persistence
9. Refinement

## Commands

Use `npm.cmd`, because PowerShell may block `npm`.

- `npm.cmd run dev`: start without opening a browser
- `npm.cmd run check`: type check, unit tests, build
- `npm.cmd run test:app`: drives the real app in the installed Chrome; pictures go to
  `tests/app/output`

Adding `?automation` to the address exposes `window.titanWorld` for tests.

## Where things are

| Folder | Responsibility |
|---|---|
| `src/core` | Settings, events, fixed-step loop, and `Engine.ts`, which connects the systems |
| `src/simulation` | Clock, sun and moon positions, the list of simulated systems |
| `src/world` | Seeds, coordinates, land, rocks; `WorldManager.ts` owns the visible world |
| `src/rendering` | Sky, clouds, light, ground, grass, rocks, final picture, quality presets |
| `src/physics`, `src/player` | Rapier wrapper, walking player, flying observer |
| `src/input`, `src/ui`, `src/storage` | Keys and mouse, menus and panels, saved settings |
| `src/workers` | Background threads; messages are typed in `protocol.ts` |

## Design decisions worth knowing

- **Simulation and drawing are separate.** The simulation advances in fixed steps of 1/60 s
  and can pause. The observer moves on real time, so it also works while paused.
- **The same seed must always give the same land.** Use `WorldSeed.stream(name)` for
  randomness, never `Math.random()`.
- **Coordinates:** 1 unit = 1 metre, north is -Z. One region is 4096 m, split into 16 x 16
  cells. `WorldCoordinates.ts` can address many regions; only region 0,0 exists so far.
- **One ground height.** `sampleHeight` uses the same triangles as the picture and the
  physics. Use it so that things never float or sink.
- **One light.** Sun colour, ambient light, haze and exposure all come from the sky that
  `Atmosphere.ts` calculates. Do not add separate lights for the outdoors.
- **Shared shader values** are in `WorldShading.ts`. Materials change Three.js shaders with
  `replaceOnce`, which fails loudly if an update to Three.js changes the text it expects.
- **Clouds** are painted onto a map of the sky, a few squares per frame, then faded in.
- **Anything slow belongs in a worker.**

## Performance

The owner's computer is a Surface Go 3 (Intel UHD 615, no fan). Its graphics chip drops to
roughly half speed or less when hot, so measure after several minutes of use, not only
at the start. `AdaptiveResolution.ts` lowers the resolution to compensate. Turn off
`automaticSharpness` when comparing measurements. Press F3 for live readings.
