# Ambience sources

Downloaded 2026-12-15. The licence of every file was read on its own page that day.

| File | Recording | Source page | Licence |
|---|---|---|---|
| `dawn-chorus.mp3` | "Dawn Chorus", early morning birdsong near Mammoth Hot Springs, by NPS/Jennifer Jerrett (file `yell-YELLDawnChorus.mp3`) | https://www.nps.gov/yell/learn/photosmultimedia/sounds-dawnchorus.htm | Public domain (US National Park Service) |
| `wind-in-trees.mp3` | "Soundscape - Lower Geyser Basin (Strong Wind)", by NPS/Peter Comley (file `yell-040201LowerGeyserBasinWindInTreesBinaural01011.mp3`), seconds 95 to 140 | https://www.nps.gov/yell/learn/photosmultimedia/sounds-soundscapes.htm | Public domain (US National Park Service) |
| `crickets.mp3` | "Crickets", Mojave National Preserve, by NPS (file `nri-Cricket.mp3`) | https://www.nps.gov/subjects/sound/sounds-crickets.htm | Public domain (US National Park Service) |
| `stream.mp3` | "Stream", Muir Woods, by NPS (file `nri-StreamMUWO.mp3`) | https://www.nps.gov/subjects/sound/sounds-stream.htm | Public domain (US National Park Service) |
| `lake-shore.mp3` | "Sea and river wave sounds" by RandomMind, waves on the Vistula river (file `VistulaShort.mp3`), seconds 20 to 50 | https://opengameart.org/content/sea-and-river-wave-sounds | CC0 |
| `river-bank.mp3` | The same recording, seconds 150 to 180 | https://opengameart.org/content/sea-and-river-wave-sounds | CC0 |

The National Park Service sound pages say: "The files available here were recorded in the
park and are in the public domain. They may be downloaded and used without limitation;
however, please credit the "National Park Service" where appropriate"
(https://www.nps.gov/yell/learn/photosmultimedia/soundlibrary.htm) and "The files are in the
public domain and may be downloaded. Enjoy, and please give the appropriate credit"
(https://www.nps.gov/subjects/sound/gallery.htm). Recordings that the Yellowstone pages
credit jointly to the NPS and the MSU Acoustic Atlas were left out, to stay on the safe side.

The shortened files were cut with `tools/cut-mp3.mjs`, which copies whole MP3 frames and
changes nothing else. All other files are unchanged. Loops are made seamless, and loudness
is evened out, by the game while it loads them (`src/audio/SoundLibrary.ts`).
