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

Not used: MakeHuman's program code (AGPL) and the walking animations that come with it
(`animations/walks/*.bvh`, AGPL). Every movement of the people in this world (walking,
running, jumping, swimming) is calculated by this project's own code in `src/people`.

The two people are original: they do not depict any real person or any character from a
film, series or game.
