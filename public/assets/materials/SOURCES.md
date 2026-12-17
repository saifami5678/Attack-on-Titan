# Ready-made materials: sources

`base.bin`, `sharp.bin` and `materials.json` hold the ground and building photos in a form
that the graphics chip reads directly (BC7), with their smaller copies already made. They
were made by `tools/pack-materials.mjs` from the original photos in
[art/materials/ground](../../../art/materials/ground/SOURCES.md) and
[art/materials/structures](../../../art/materials/structures/SOURCES.md), which come from
[Poly Haven](https://polyhaven.com) and are **CC0 (public domain)**. Only their format
changed: nothing was added.

`base.bin` (about 10 MB) is always needed. `sharp.bin` (about 30 MB) holds the full-size
pictures that only the Balanced and High Quality settings use, on graphics chips that read
the packed form; it is downloaded the first time they are chosen.
