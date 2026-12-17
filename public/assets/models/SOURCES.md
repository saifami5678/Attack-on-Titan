# People: sources

`woman.glb`, `man.glb` and their pictures (`*_colour.jpg`, `*_detail.jpg`) were made by
`tools/build-human.mjs` and `tools/human-pictures.mjs` from open MakeHuman data. Every
file used is released under **CC0 (public domain)**: free for any use, no credit
required. Downloaded 2026-12-14.

| What | From | Licence |
|---|---|---|
| Base body, body-shape targets (sex, age, muscle, height, proportions), skeleton | The `makehuman/data` folder of https://github.com/makehumancommunity/makehuman | CC0, see `LICENSE.ASSETS.md` in that repository |
| Skins `young_lightskinned_female` and `young_lightskinned_male`, hair `ponytail01` and `short02`, eyebrows `eyebrow010` and `eyebrow012`, clothes `male_casualsuit05`, shoes `shoes03` | The MakeHuman system asset pack `makehuman_system_assets_cc0.zip`, from https://static.makehumancommunity.org/assets/assetpacks/makehuman_system_assets.html | CC0 |

How they were changed: body shapes mixed, clothes fitted to the body, parts that are
hidden under clothes removed, a simpler skeleton for walking and swimming, all
pictures combined into one colour picture and one detail picture per person.

## Townspeople (`townspeople/`)

`townspeople.bin`, `townspeople.json` and the pictures `<figure>_colour.jpg` and
`<figure>_detail.jpg` of the nine figures were made by `tools/build-townspeople.mjs` and
`tools/townspeople-pictures.mjs` from the same CC0 data and asset pack, plus these body-shape targets (downloaded 2026-12-17):

| What | From | Licence |
|---|---|---|
| Body-shape targets for age, weight and origin (`macrodetails/universal-*`, `macrodetails/*-old-*` and `macrodetails/height/*-old-*`) | `makehuman/data/targets/macrodetails` in https://github.com/makehumancommunity/makehuman | CC0, see `LICENSE.ASSETS.md` in that repository |
| Skins of young, middle-aged and old people of African, Asian and European origin; hair `short01` to `short04`, `braid01`, `bob01`, `bob02`, `ponytail01`; eyebrows `eyebrow009`, `eyebrow010`, `eyebrow012`; eyes `low-poly`; clothes `male_casualsuit01`, `male_casualsuit03`, `male_casualsuit05`, `male_worksuit01`, `female_elegantsuit01`, hat `fedora01`, shoes `shoes03` | `makehuman_system_assets_cc0.zip` (see above) | CC0 |

Changed in the same ways as the two people above. In addition: clothes and hair are painted
grey so that each townsperson wears their own colours, the hat is repainted as felt or
straw, a dress is lengthened into a long skirt, and the spear and the hoe are simple
shapes made by the build script itself. Every movement of the townspeople is calculated by
this project's own code (`src/people/CrowdPoses.ts`).

## Titans (`titans/`)

`titans.bin` and `titans.json` hold the five Titan figures (lanky, heavy, broad, aged and
slight). They were made by `tools/build-titans.mjs` from the same CC0 data as the people
above: the base body, the body-shape targets for sex, age, muscle, weight and height, the
skeleton, and the eyes `low-poly` from `makehuman_system_assets_cc0.zip`. No skin
pictures, hair or clothes are used.

How they were changed: each body is a mix of the male and female shapes of one build; the
skin of the trunk, arms and legs is smoothed until no detail of a real body is left
(nipples, navel and groin are pressed flat), so that they look like shop mannequins; holes
that the people's build leaves under the clothes are closed; the soles of the feet are
set on the ground. Their colours are chosen by the game. Their movements (walking,
standing, reaching down) are calculated by this project's own code
(`src/people/CrowdPoses.ts`), and their footsteps are made in code
(`src/audio/TitanSteps.ts`).

The Titans are original designs: they do not copy the giants of any film, series, book or
game.

Not used: MakeHuman's program code (AGPL) and the walking animations that come with it
(`animations/walks/*.bvh`, AGPL). Every movement of the people in this world (walking,
running, jumping, swimming) is calculated by this project's own code in `src/people`.

The two people, the nine townspeople and the five Titans are original: they do not depict any real person
or any character from a film, series or game.
