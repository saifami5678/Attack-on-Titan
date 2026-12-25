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
  code modular so licensed content could be added later. Downloaded assets must be CC0 or
  similar (such as US National Park Service recordings, which are public domain), and each
  folder lists its sources in `SOURCES.md`.
- Graphics should look as realistic as the target computer allows.

## Phases

The owner set the order of Phases 2 to 4; the rest follows the original plan and may change.

1. **Core engine** (done): land, sky, light, clock, physics, controls, menus
2. **Water, town, walls, trees and a playable person** (done: see README)
3. **Living world** (approved, being built), in this order: natural movement on stairs, slopes
   and when running; better terrain; sounds (wind, birds, water, footsteps) and separate calm
   music; townspeople with a daily life; Titans; then speed work. The first five are done,
   together with a first round of speed work (ready-made materials, kept world, frame limit).
   Part 6 (owner's request, 2026-12-18): a grapple gear for moving around, like the gear in
   AoT but an original design with no blades and no fighting (done), then the speed work.
   Owner's requests of 2026-12-21, in this order: playable on GitHub Pages; both hooks at
   once with the mouse, swinging on hooks with a stronger gas push that cannot lift anybody,
   and natural legs in the air; a lowest setting for weak computers, faster loading and no
   buildings popping in (with the speed work); natural legs when walking and running; going
   inside homes; a taller, grander wall, a denser town of 3 to 5 storey houses, livelier
   streets and sharper graphics on strong computers; bigger, more numerous and more
   realistic Titans. Fighting Titans was chosen too. Done so far: Pages, hooks and swinging,
   the speed work, more and bigger Titans, and (2026-12-22) fighting with two knives: only a
   cut to the back of the neck counts, enough cuts fell a Titan, and another comes later;
   then natural legs when walking and running, and going inside homes (ground floor); then
   realism: a denser town of four and five storeys near the market, a 40 m wall with grander
   gatehouses, livelier streets, and sharper pictures on Balanced and High.
   Owner's choices: a caught player fades out and wakes up safe inside the walls, with no gore;
   Titans are original and unclothed; music and sounds are CC0 recordings. Owner's request of
   2026-12-23, in this order: realistic Titans (chosen: real skin, muscles and faces with the
   chest and the part between the legs plain, hair, more kinds of bodies), then speed work,
   then a richer day and night sky (sunrise and sunset colours, a slow twilight, more stars).
   All three are done.
4. **Storyline** (owner's request; needs its own plan)
5. Streaming of more regions, advanced simulation, persistence, refinement

Steam: the owner wants to publish there, but only after the lag is fixed and all phases are
done. Steam charges a fee per game, which the S$0 budget does not cover yet.

## Commands

Use `npm.cmd`, because PowerShell may block `npm`.

- `npm.cmd run dev`: the development server, without opening a browser
- `npm.cmd run start` (and `start-titan-world.bat`): plays the finished build, rebuilt only
  when a source changed (`tools/start.mjs`); it reaches the menu about twice as fast
- `npm.cmd run check`: type check, unit tests, build
- `npm.cmd run test:app`: drives the real app in the installed Chrome; pictures go to
  `tests/app/output`
- `npm.cmd run test:published`: builds, then plays the build from a sub-address as GitHub
  Pages serves it (`tests/app/check-published.mjs`)

Adding `?automation` to the address exposes `window.titanWorld` for tests.

**Publishing.** The game is public at https://saifami5678.github.io/Titan-world/ (repository
`saifami5678/Titan-world`). Every push to `main` runs `.github/workflows/pages.yml`: `npm run
check`, then the build goes online. The build uses relative addresses (`base: './'` in
`vite.config.ts`) and the game finds its own files from `document.baseURI`, so never write
addresses that start with `/`.

## Where things are

| Folder | Responsibility |
|---|---|
| `src/core` | Settings, events, fixed-step loop, inspection, and `Engine.ts`, which connects the systems |
| `src/simulation` | Clock, sun and moon positions, the list of simulated systems |
| `src/world` | Seeds, coordinates, land, rocks, water shapes, trees; `WorldManager.ts` owns the visible world |
| `src/world/landscape` | The plan of the world: river, lake and streams, town site, streets, houses, roads, farms, forests |
| `src/world/structures` | Shapes of houses and their ground floors inside (`HouseInteriors.ts`), the great wall, the hall, the bridge and street furniture, plus their solid shapes |
| `src/rendering` | Sky, clouds, light, ground, grass, rocks, water, trees, buildings, people's skin, final picture, quality presets |
| `src/people` | Human body and skeleton, walking, running, jumping and swimming movement, feet placement; the townspeople's figures and their baked movements (`Figures.ts`, `CrowdPoses.ts`, `Clips.ts`) |
| `src/people/town` | Townspeople: who lives where and what they do each hour (`Residents.ts`), the street network (`StreetMap.ts`), things to walk round (`Obstacles.ts`), everybody's movement (`Population.ts`) |
| `src/titans` | Titans: where they can walk and how they find a way (`TitanLand.ts`), the wall and gates they keep out of (`WallShape.ts`), their solid body (`TitanBody.ts`), their behaviour, cuts and falls (`TitanSystem.ts`); drawn by `src/rendering/TitanDrawing.ts` |
| `src/physics` | Rapier wrapper; tree trunks become solid only near the player, and so do the rooms inside houses (`HouseRooms.ts`) |
| `src/player` | The walking body, the drawn person, the follow camera, becoming the player, the flying observer; the grapple gear (`GrappleGear.ts` hooks, wires and gas, `HookSearch.ts` what a hook meets, `GearModel.ts` the belt, reels and bottle); its wires are drawn by `src/rendering/GearDrawing.ts`; the two knives (`Knives.ts` the slashes, `KnifeModel.ts` their shape) |
| `src/audio` | Everything heard: wind made in code, animals, water, footsteps, the knives (made in code, `KnifeSounds.ts`), music (`SoundSystem.ts` connects them) |
| `src/input`, `src/ui`, `src/storage` | Keys and mouse, menus and panels, saved settings, the kept world (`WorldStore.ts`) and downloads kept in the browser (`Downloads.ts`) |
| `src/workers` | Background threads; messages are typed in `protocol.ts` |
| `tools` | One-off scripts that turned downloaded CC0 files into the people (`build-human`, `build-townspeople`, `townspeople-pictures`), the Titans (`build-titans`, `titans-pictures`) and tree pictures, packed the materials (`pack-materials`), and shortened two recordings (`cut-mp3`); `world-version.mjs` is used by every build |
| `art/materials` | The original ground and building photos with their sources; the game reads the packed copies in `public/assets/materials` |

## Design decisions worth knowing

- **Simulation and drawing are separate.** The simulation advances in fixed steps of 1/60 s
  and can pause. The observer moves on real time, so it also works while paused. The
  player's body is part of the simulation: it stops when paused and waits when left.
- **The same seed must always give the same world.** Use `WorldSeed.stream(name)` or
  `SeededRandom` for randomness, never `Math.random()`.
- **Coordinates:** 1 unit = 1 metre, +X east, north is -Z. Yaw 0 looks north; positive
  yaw turns left. One region is 4096 m. Only region 0,0 exists so far.
- **One ground height.** `sampleHeight` uses the same triangles as the picture and the
  physics. Use it so that things never float or sink. The water surface is drawn on the
  same triangles, so `sampleHeight(waterLevels, x, z)` gives the drawn water height.
- **How the land is made** (`TerrainGenerator.ts`): `TerrainShape` gives the broad shape
  (valley, foothills, ridged mountains with rock layers; `chooseCharacter` varies it per
  seed). Rain then carves valleys on a coarse grid and gullies on the fine one, the soil is
  smoothed, and loose stone slides down to 34° (`slideScree`). Near the region's edge the
  result fades back to `TerrainShape`, so it meets the distant land exactly.
- **Streams** (`Streams.ts`) are traced like running water: straight down the slope, filling
  hollows until they spill (`flood`), round the town, into the river, the lake or an earlier
  stream. They are narrower than the 4 m height samples, so tests judge them by the drawn
  water, and trees keep clear of every stream point (`buildClearance`).
- **One light.** Sun colour, ambient light, haze and exposure all come from the sky that
  `Atmosphere.ts` calculates. Do not add separate lights for the outdoors. Street lamps
  are drawn by the shaders, not as Three.js lights.
- **Shared shader values** are in `WorldShading.ts`. Materials change Three.js shaders with
  `replaceOnce`, which fails loudly if an update to Three.js changes the text it expects.
- **Clouds** are painted onto a map of the sky, a few squares per frame, then faded in.
  They are lit by the sun and the moon as they shine 3 km up (`cloudSunlight`,
  `cloudMoonlight` from `lightOfMoment`), so they glow red after sunset.
- **Dusk and night.** The moon is about 300 times brighter than a real one
  (`MOON_ILLUMINANCE`) and is let in only as dusk fades (`moonShare`, by the sun 8 degrees
  down); any brighter and it would outshine dusk. Below the light of dusk the exposure
  still opens, more slowly (`adaptedExposure`), up to `NIGHT_EXPOSURE`, so the land fades
  over the whole twilight. `sky.test.ts` checks that it never brightens again on the way
  into night. Stars sit on a sphere that turns with `skyTurn` (the local sidereal angle, so
  the sun keeps its place among them); `Sky.ts` shows each only when it stands out from the
  sky behind it, and draws the Milky Way where the real galaxy lies.
- **Anything slow belongs in a worker.** The town, roads and forests are planned in the
  world worker.
- **People** are a skinned mesh made from MakeHuman CC0 data (`tools/build-human.mjs`).
  Movement is calculated, not played from recordings: `Gait` decides the rhythm,
  `Footwork` locks each foot to a spot in the world while it carries weight, `HumanPose`
  and `PoseSolver` bend the joints to reach those spots. Body frame: X left, Y up, Z forward.
  Steps come quicker while a standing leg is stretched (`Footwork.strain`, reported by
  `HumanMotion`), so that turns and braking never turn into lunges. A swinging leg bends at
  least as far as `swingFold` says (gait-laboratory knee angles): runners fold the leg under
  the body after push-off and land with a bent knee instead of reaching with a locked one,
  and a walker stands almost straight on the supporting leg in mid-stance (`placeHips`).
  Changes of pace must never make a foot jump: `HumanMotion.keepRhythm` eases the cadence
  and the running share (the hips use the instant one), and `Footwork` moves each swing and
  stance on by the time left until its own phase comes round, so a changing period never
  shifts a foot. Where a foot will land is predicted from the body's acceleration
  (`travel`), so a braking runner does not land far ahead, and the aimed ground point is
  eased, not the lead. On stopping, the step in progress is finished (`settling`) and the
  closing step bends its knee (`stepShare`). On stairs (`stepOnStairs` in `Gait.ts`) a
  step is one stair walking, two running; a foot rises before it moves forward going up and
  lands toes first going down, `keepClear` lifts it over edges, and a spot is frozen late
  in the swing. Raised heels roll over the ball of the foot (`ankleAt`). Walking sideways,
  a foot is kept from crossing the other's line, less so the more the body runs. The
  controller turns a run round in under a tenth of a second, so a planted foot can be left
  far behind: once the hips would have to sink more than `LET_GO` to reach it (its
  `overreach`, reported by `placeHips`), it pushes off at once instead.
  Check changes with `people.test.ts` ('bends the knees as people do', 'changes of pace,
  stairs and side steps') and side pictures.
- **Stairs are two things.** Bodies, cameras and rays meet a smooth ramp; feet find hidden
  step blocks (`onlyForFeet` in `Solids.ts`, collision group `FOOTING` in
  `PhysicsManager.ts`). Queries that are not about feet must pass `SOLID_SEARCH`.
- **Physics safeguards.** Rapier's character controller sometimes lets a body sink into large
  flat solid shapes when landing, or stops it dead on them. `PlayerController` therefore
  lifts the body back with a ray (`riseOutOfGround`) and retries a blocked step slightly
  higher, but only on ground that is walkable. Rapier also slides a body back along a
  slope, so the controller measures the ground's tilt with a ray and asks for more movement
  uphill. Tests in `tests/unit/player.test.ts` and
  `world.test.ts` cover sinking, stumbling and climbing cliffs; run them after any change.
- **Sound** (`src/audio`) starts only after the first click or key press: creating an
  `AudioContext` earlier makes Chrome print a warning, which fails the app test. It uses
  Three.js's `AudioListener` and plain Web Audio nodes. Recordings are mixed to one channel
  and evened out in loudness while loading (`SoundLibrary.ts`), so levels in the code mean
  the same for every file; loops are made seamless there too. Rivers, streams and the lake
  shore are lists of sound points (`WaterSounds.ts`); `hearSpread` adds them up into one
  loudness and direction per kind of water, five times a second. Music is streamed through
  an `<audio>` element, because a decoded piece would take about 90 MB. Wind is noise made
  in code. World sounds fall silent with the world (paused, or the menu during a visit);
  music does not. The app tests run Chrome with `--mute-audio` and read the levels from
  `engine.sound.status` and `outputLevel()`.
- **Loading needs rest from drawing.** While new graphics or another person load behind the
  menu, `Engine.pacePictures` draws only about two pictures a second. At full speed, drawing
  starves the loader on a small computer: four switches took 101 s instead of 42 s.
- **Townspeople.** `planTownLife` (`TownLife.ts`, about 0.7 s) decides from the seed who
  lives where and what each person does at every hour, and finds walkable routes between
  their duties. `Population` moves them by the world clock: close to the viewer every
  step, with giving way, and every sixth step further off; people out of sight are moved
  along when the clock runs too fast to walk, or is set by hand. Their movements are not solved live like the
  player's: `CrowdPoses.ts` calculates five loops (walk, stand, talk, tend, hoe) once per
  figure in a worker, using the same `HumanMotion`, and stores them in a float texture of
  bone matrices. `Crowd.ts` draws them with one instanced draw call per figure and level
  of detail (four levels, the coarser ones also for shadows), skinned in the shader
  (`CrowdMaterial.ts`). How many are drawn in detail comes from `preset.crowd`. People
  near the player become solid capsules (`PeopleBodies.ts`), and `Inspector` can name them.
  Carriers take goods from the stalls to houses all day and neighbours talk on doorsteps,
  so the streets are never empty. Where a route folds back on itself, `walk` moves the point
  a walker aims at on ahead; otherwise they would only creep on (a farmer once took 59 s
  for 29 m).
- **Town and wall.** `TownPlan.typesAt` chooses house types by district: in the first 42%
  of the way from the market to the wall the tall types of four and five storeys, then a
  middle ring, then lower houses by the wall (`TOWN_CENTRE_TYPES` and the others in
  `HouseTypes.ts`). The walkway is `WALL.height` (40 m) above the smoothed ground. A
  staircase is one straight flight of about 60 m (`stairRun`), so it goes on the longest of
  the three sections after each gate. Pale bands (`COURSES`), buttresses, the gatehouse
  pillars and windows are only drawn: the solid wall stays a plain sloped block, so hooks
  never catch on decoration.
- **Final picture** (`PostProcessing.ts`). Without multisampling, FXAA smooths the edges.
  With it (Balanced, High), the picture is sharpened a little instead (contrast-adaptive,
  `preset.sharpening`), which also takes away the softness of drawing fewer pixels.
- **Titans** (`src/titans`). `TitanLand` judges the land in 16 m squares (slopes over a
  giant's stride, deep water, the densest forest, farm buildings, the wall and the space
  before the gates are closed; small cut-off pockets are closed too) and finds ways with A*.
  `TitanSystem` keeps ten to twenty of them (`countOn(day)`), 5 to 22 m tall, each with
  fixed looks per seed; they come and go more than 700 m from the viewer (when the world
  opens, anywhere beyond 250 m, fading in, some already at the wall), and mostly keep
  within `GATHER` (800 m) outside the wall, where they can be seen from its top. Even the
  biggest follows slower than the player runs (tested). States: rest, roam, wall, follow,
  reach, leave. They move on real seconds, like the townspeople. `WallShape.keepOut` and
  `keepFromGates` are applied after every move, and Titans never come closer than
  `keepsFromPeople` to a townsperson outside the walls; townspeople there run indoors
  (`Population.takeCover`) when one is within 260 m. Only the player can be caught:
  `TitanSystem.player` is set by `Engine` only in Play mode, and `onCatch` starts the
  fade-out, the move to `WorldManager.findSafePlace` and `forget()`. Titans are drawn with
  the townspeople's baked-pose shader code (`POSE_FUNCTIONS` in `CrowdMaterial.ts`), with
  their own pose texture: walk, stand, reach and fall (`TITAN_CLIP`). Their looks: eight
  figures (`tools/build-titans.mjs`) whose hair, eyebrows and eyes share one picture
  (`titans_colour.jpg`, loaded at twice `preset.crowd.textureSize`, at most 2048). The skin
  has no picture: the build stores per point how red it is (lips above one half) and how
  thin (veins), and `TitanDrawing`'s shader makes blotches, spots, veins and, close by on
  glossy presets, fine bumps (`TITAN_BUMPS`) from noise on the body at rest, so they move
  with it. Each Titan's `looks` (`chooseLooks`) are a tone between two `TITAN_SKIN_TONES`,
  a hair colour of the townspeople's `HAIR_COLOURS` (grey or white for old figures), an
  eye colour (an offset of `EYE_STEP` in the picture) and a shift of the marks. Their solid body
  (`TitanBody.ts`, `TitanShape`) is a few capsules and a ball in shares of the height, bent
  with the reach (`reachBend`), plus one lying capsule once fallen; `firstOnRay` finds it for
  hooks and the aim mark, and `fend` pushes the player's three body balls out of it before
  each move (`PlayerController.fend`). Unit tests for all of this are in
  `tests/unit/townspeople.test.ts`; the fall pose is tested in `crowd.test.ts`.
- **Fighting** (owner's choices of 2026-12-22: defeat after hits, back of the neck only,
  two knives, no blood or gore, townspeople never hurt). `Knives` (`src/player/Knives.ts`)
  slashes with the hands in turn on F or the middle mouse button (`BUTTON_TAPS`), at most one
  slash queued, and bends the arms in `HumanMotion.adjust`; the blades (`KnifeModel.ts`) hang
  from the hand bones. At `STRIKE_AT` of each slash `Engine.strike` sends the stroke, from
  the shoulders `BLADE_REACH` forward, to `TitanSystem.cut`. A cut counts only within
  `KNIFE_REACH` (plus the neck's thickness) of the nape and from behind it (`FROM_BEHIND`)
  or right beside it; anything else that touches the body is a glance. `cutsToFell(height)`
  cuts (3 to 6) fell a Titan: each one makes it flinch and stops a reach; the last starts
  `fell()`: the state `fall` plays the fall clip (kneeling at `FALL_KNEES`, on its face at
  `FALL_BODY`, both with a thud), lies `LIES_SECONDS`, fades, and the same slot gets a new
  Titan with other looks (`generation`) after 120 to 300 s, out of sight. Tests:
  `townspeople.test.ts` ('fighting a Titan'), `knives.test.ts`, `input.test.ts`, and the
  app test's "Knives" check, which hooks a Titan's neck and cuts it.
- **Grapple gear** (`src/player/GrappleGear.ts`). Each reel winds its wire in at most
  `WIND_SPEED` (15 m/s, 27 with gas) and pulls with up to 30 m/s² until the wearer comes that
  fast; it never holds anybody back, so swings and falls keep their speed. A holding wire
  only gets shorter (`propel` removes outward velocity). While the gear carries the body,
  `PlayerController` is `flying`: it keeps its momentum (air drag, a little steering, top
  speed 42 m/s) instead of easing to a walk, and blocked movement takes that part of the
  velocity away. A hook that bites something that moves, such as a Titan, keeps its
  `Carrier` and asks it for the bitten point every step (`CarriedPoint.where`); it comes
  back once the carrier no longer `holds` (a falling Titan). A hook that bites a wall's
  face looks for a top up to 4.5 m above it (`HookSearch.ts`, `ledge`), and measures how far
  anything below that top juts out (`front`), such as the great wall's parapets on brackets. Near the hook the wearer climbs
  over the edge, keeping out past what juts out until above the top, also past parapets,
  and the hook lets go on top. A climb comes up no faster than it takes to rise about a
  metre above the edge, and above the top the wire pays out instead of pulling back. Gas is
  used only to wind fast and to push in the air, and the push works only once the gear has
  lifted the body, so an ordinary jump with Shift held stays a jump. A push starts with a
  burst (`BURST`), and its upward part never exceeds `BOOST_UP`, less than gravity: gas
  carries the wearer far but only hooks keep them up (the owner's choice). `Engine` reads the
  controls each fixed step (left/right mouse button or Q/E, Space, Shift; the right button
  zooms only in Observe mode), and `HUD` shows the gas and whether a hook would hold where
  the view points. Browsers report a second mouse button only as a pointer movement, so
  `InputManager` compares the `buttons` of every pointer event (`buttonChanges`). On the
  wires the body takes its pose from its velocity (`HumanMotion.followFlight`): fast level
  flight lays it forwards with the legs trailing, a steep pull or hanging keeps it upright,
  and a body dragged along the ground faster than 5 m/s skims as if towed on skis, without
  steps. Tests are in `tests/unit/gear.test.ts`, `input.test.ts` and `people.test.ts`.
- **Ready-made materials.** Ground and building photos are packed beforehand
  (`tools/pack-materials.mjs`) into BC7, which the graphics chip reads directly, with all
  smaller copies made. `MaterialLibrary` downloads `base.bin` always and `sharp.bin` only for
  1024-pixel presets; `Downloads.ts` keeps them in the browser's Cache Storage. Chips
  without BC7 get them unpacked, at the small size only.
- **The world is kept.** Creating it takes half a minute or more on a small computer, so the
  result is stored in IndexedDB (`WorldStore`). Its version is a hash of everything in
  `src/world` and `src/workers` (`tools/world-version.mjs`), so any change there creates
  the world anew.
- **Fewer pictures, less heat.** `FRAME_LIMITS` caps drawing at 30 per second on Performance
  (the menu's "Pictures per second"), which keeps a fanless tablet from throttling.
  `WallHorizon` hides what the town wall covers. Shaders are compiled in parallel behind
  the menu (`prepare()` with `compileAsync`). Boulders of one shape share one solid shape.
  `PhysicsManager.step` runs Rapier's `physicsPipeline.step` itself instead of
  `World.step`, which afterwards visits every one of the thousands of colliders twice
  (`mapNewSoftBodies`, needed only for soft bodies, which this game has none of). With
  townspeople moving nearby that took nearly half the processor's time at the market square
  (12.9 fps before, 34 after).
- **Nothing pops in.** Houses, street furniture and the landmarks (wall sections, towers,
  bridge, hall) are drawn by `InstancedParts`, which changes a building's shape gradually:
  over a band of 10% of the change distance (at least 3 m) the coarser shape dithers in as
  the finer one dithers out (`createStructureMaterial(..., fading)`, `aFade`). The far shape
  of a landmark keeps its shadow within 1.6 shadow ranges. Bigger street furniture is seen
  from further away (`PROP_SIZE`, `PROP_REACH` in `Structures.ts`). Lists of what is drawn
  are chosen again only after the view moves 0.8 m or turns, so everything chosen keeps a
  margin for that (`ViewMargin.ts`), and nothing at the edge of the picture goes missing.
  Tests are in `tests/unit/shapes.test.ts`.
- **Homes** (ground floor only). `HouseInteriors.ts` plans each house type once, the same
  every time: rooms divided by inner walls, ways kept free between the doors, furniture
  along the walls, and one night light per room (the hearth's fire, or a lantern hung over
  the middle). Its shape is drawn only within `INSIDE_REACH` (5 m) of the viewer, as a
  sudden finest level of `InstancedParts` without a fade, and kept while a door is open.
  Surfaces indoors are marked by `aLook.w` of 1 or more (on anything but glass); the part
  above 1 is how near the room's light is, which the structure shader uses at night. Moss,
  mud and street lamps leave them alone, and sunlight reaches them only through what casts
  shadows, so ceilings and inner walls must cast them. The shadow test has about 18 cm of
  slack (the light's bias), so a hidden floor 30 cm above the ceiling (`drawFloorAbove`)
  keeps the sun off the joists and the tops of the walls. `Engine` brightens the picture
  indoors by day while the eyes adapt (`INDOOR_BRIGHTENING`). The player's body is lit to
  match (`lightIndoors`, `WorldManager.roomLightOn`, the `uRoom` uniform of `HumanMaterial`). From afar a house is one solid
  block (tagged `house` in `StructureSolids.ts`); `HouseRooms` swaps it for walls, floor and
  furniture within 26 m of the player. Door steps follow the stairs pattern (a step only for
  feet, a ramp for the body), because Rapier stopped bodies at a wide flat step. Doors are
  drawn apart (`DoorLeaves.ts`) and swing inwards when the player comes within 2.3 m.
  `WorldManager.isIndoors` and `floorAt` serve sounds (quieter outdoor sounds, footsteps on
  stone, or on earth in a barn), and the grass leaves house footprints bare. Tests:
  `tests/unit/interiors.test.ts`.
- **Settings have a version** (`settingsVersion` in `Configuration.ts`). When a default
  must change for people who already saved settings, raise it and add a step to
  `upgradeSettings`.

## Performance

The owner's computer is a Surface Go 3 (Intel UHD 615, no fan). Its graphics chip drops to
roughly half speed or less when hot, so measure after several minutes of use, not only
at the start, and compare versions in the same session. `AdaptiveResolution.ts` lowers
the resolution to compensate. Turn off `automaticSharpness` when comparing measurements.
Press F3 for live readings.

Measured on the Performance preset at full sharpness after Phase 2: flying 60 fps, walking
in the meadows and streets 43 to 60 fps (Phase 1: 55 to 60). Graphics time on the ground
is about 17 to 22 ms against 13 to 16 ms in Phase 1. The largest costs are the ground
shader (about 4 ms), houses in the streets (2 to 4 ms), the lake surface (about 2.5 ms) and
dense forest seen from inside. Look there first when making it faster.

`node tests/app/measure-speed.mjs [quality] [seconds] [rounds]` measures four fixed places.
Until 2026-12-22 it put the body where the camera had been before, not at the place named
(the eyes follow a teleport only at the next picture), so earlier figures per place are
unreliable. On 2026-12-22, Performance at its own sharpness (0.62), the processor busy with
other programs: market square 26 to 36 fps (graphics chip 22 to 26 ms), street 27 fps
(33 ms), lake shore 19 fps (50 ms), and the "meadow" spot, which is under trees, 12 fps
(77 ms). Among trees, the leaves take about two thirds of the graphics chip's time: many
layers of leaf cards, each lit. Their cost follows the number of pixels, not the number
of trees. Measured and dropped, so do not try them again unchanged: hiding single tree
pictures behind the wall in their vertex shader (slower), dissolving leaves within 2.5 m
of the eyes (no faster), and drawing tree depth first so that only the nearest leaf is
lit (no faster, presumably because the leaf shader must still discard). Compare versions
by switching them back and forth in one sitting; this machine's speed drifts too much for
anything else.

On Lowest and Performance, leaves are lit at the corners of their cards and look once into
the shadow map (`preset.simpleLeaves`, the defines `TREE_VERTEX_LIGHT` and
`TREE_QUICK_SHADOW` in `TreeMaterial.ts`); bark keeps three.js's lighting. Measured on
2026-12-25 by switching it in turns: under trees 53 to 62 ms instead of 65 to 68, at the
lake shore 31 to 40 ms instead of 38 to 48, and the pictures look the same. Also measured
then, and not worth changing: drawing the sun's shadow map costs 0 to 2 ms in town and about
5 ms at the lake shore; bringing solid trees in from 42 to 24 m saves only about a tenth; the
sky and mountain-shadow calculation takes 40 to 60 ms in a browser worker (0.5 to 3 s while
the game runs, because it waits for the processor), once every 1.6 s at the usual clock
speed, and switching it off changed the frame time by about 1 ms.
