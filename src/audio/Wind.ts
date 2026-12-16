/**
 * Wind made in code rather than recorded: a recording of wind would repeat noticeably, and
 * wind has to change with height and shelter anyway. Deep rumbling noise, filtered more or
 * less brightly as the gusts come and go, plus a thin whistle high in the mountains.
 */
import { hashText, SeededRandom } from '../world/WorldSeed';
import { makeSeamless } from './SoundMath';
import { LoopVoice } from './Voices';

const NOISE_SECONDS = 10;

/**
 * Random noise with most of its strength in the low notes. `deep` gives "brown" noise,
 * the rumble of air moving past the ears; otherwise "pink" noise, which still has a hiss.
 */
export function createNoise(context: BaseAudioContext, name: string, deep: boolean): AudioBuffer {
  const random = new SeededRandom(hashText(`sounds/${name}`));
  const rate = context.sampleRate;
  const samples = new Float32Array(Math.round(rate * NOISE_SECONDS));
  let brown = 0;
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const white = random.next() * 2 - 1;
    if (deep) {
      brown = (brown + 0.02 * white) / 1.02;
      samples[i] = brown;
    } else {
      // Paul Kellet's well-known approximation of pink noise.
      b0 = 0.99765 * b0 + white * 0.099046;
      b1 = 0.963 * b1 + white * 0.2965164;
      b2 = 0.57 * b2 + white * 1.0526913;
      samples[i] = b0 + b1 + b2 + white * 0.1848;
    }
  }
  const [loop] = makeSeamless([samples], rate * 0.5);
  let power = 0;
  for (const value of loop) power += value * value;
  const scale = 0.1 / Math.sqrt(power / loop.length);
  for (let i = 0; i < loop.length; i += 1) loop[i] *= scale;
  const buffer = context.createBuffer(1, loop.length, rate);
  buffer.copyToChannel(loop, 0);
  return buffer;
}

export class Wind {
  private readonly breeze: LoopVoice;
  private readonly whistle: LoopVoice;
  private readonly band: BiquadFilterNode;

  constructor(private readonly context: BaseAudioContext, output: AudioNode) {
    this.breeze = new LoopVoice(context, output, createNoise(context, 'wind/breeze', true), { filtered: true });
    // The whistle: hissing noise through a narrow band that wanders with the gusts.
    this.band = new BiquadFilterNode(context, { type: 'bandpass', frequency: 800, Q: 5 });
    this.band.connect(output);
    this.whistle = new LoopVoice(context, this.band, createNoise(context, 'wind/whistle', false));
  }

  /** `breeze` and `whistle` from 0 to about 1; `gust` from 0 to 1. */
  update(breeze: number, whistle: number, gust: number): void {
    this.breeze.setLevel(breeze * 0.9, 0.6);
    this.breeze.muffle(220 + 700 * gust * gust + 300 * breeze);
    // The narrow band lets through only a small share of the noise, so it needs more gain.
    this.whistle.setLevel(whistle * 2.5, 0.8);
    this.band.frequency.setTargetAtTime(520 + 650 * gust, this.context.currentTime, 0.8);
  }

  get levels(): { breeze: number; whistle: number } {
    return { breeze: this.breeze.level, whistle: this.whistle.level };
  }
}
